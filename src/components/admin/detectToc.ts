"use client";

import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  entryZones,
  findLabelPage,
  FOLIO_BOTTOM,
  FOLIO_TOP,
  folioOffset,
  groupLines,
  guessPages,
  HEADING_BOTTOM,
  isTocWord,
  looksLikeToc,
  mergeNumbers,
  numberGaps,
  normalizeText,
  pageOffset,
  readEntries,
  readFolios,
  type PlacedText,
  type TocEntry,
  type TextLine,
  type TocDraft,
  type Zone,
} from "@/lib/toc";
import { renderPage } from "./pipeline";

/**
 * Recherche du sommaire, dans le navigateur de l'admin. Trois moyens, du plus
 * sûr au moins sûr : les liens internes du PDF, son texte, puis la
 * reconnaissance des lettres dans l'image (pages Canva exportées en images).
 */

/** Pages d'un PDF ouvert ou d'un catalogue déjà publié. */
export interface TocSource {
  pageCount: number;
  /** Page dessinée à cette largeur (environ), pour la lecture. */
  draw(page: number, width: number): Promise<HTMLCanvasElement>;
  /** Image d'aperçu. */
  preview(page: number): Promise<string>;
  /** Texte et liens du PDF ; absents pour un catalogue publié, qui n'a que des images. */
  text?(page: number): Promise<{ words: PlacedText[]; width: number; height: number }>;
  links?(page: number): Promise<{ zone: Zone; target: number }[]>;
}

/** Un sommaire se trouve dans les premières pages. */
const SEARCH_PAGES = 10;
const OCR_WIDTH = 1600;
/** Les grands titres se lisent sur une image plus petite, bien plus vite. */
const OCR_TITLES_WIDTH = 800;
const PREVIEW_WIDTH = 900;
/** Au-delà, chercher les titres dans les images de toutes les pages serait trop long. */
const MAX_OCR_PAGES = 80;
const MIN_CONFIDENCE = 35;
/** Une page de sommaire a peu de texte : au-delà, pas de seconde lecture. */
const MAX_TOC_WORDS = 300;
const MIN_NUMBER_CONFIDENCE = 40;
/** Assez de pages pour confirmer la numérotation, sans tout relire. */
const MAX_FOLIO_PAGES = 24;
/** Pages lues en même temps ; chaque lecteur occupe un cœur et de la mémoire. */
const MAX_READERS = 3;

export function pdfSource(pdf: PDFDocumentProxy): TocSource {
  const previews = new Map<number, Promise<string>>();
  const draw = async (n: number, width: number) => {
    const canvas = document.createElement("canvas");
    await renderPage(await pdf.getPage(n), width, canvas);
    return canvas;
  };
  return {
    pageCount: pdf.numPages,
    draw,
    preview(n) {
      if (!previews.has(n)) previews.set(n, draw(n, PREVIEW_WIDTH).then((c) => c.toDataURL("image/webp", 0.8)));
      return previews.get(n)!;
    },
    async text(n) {
      const page = await pdf.getPage(n);
      const view = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      const words = items.flatMap((item) => {
        // Texte vertical ou penché : jamais une ligne de sommaire.
        if (!("str" in item) || !item.str.trim() || Math.abs(item.transform[1]) > 0.01) return [];
        const [x, y] = view.convertToViewportPoint(item.transform[4], item.transform[5]);
        return [{ text: item.str, x0: x, x1: x + item.width, y0: y - item.height, y1: y }];
      });
      return { words, width: view.width, height: view.height };
    },
    async links(n) {
      const page = await pdf.getPage(n);
      const view = page.getViewport({ scale: 1 });
      const found: { zone: Zone; target: number }[] = [];
      for (const a of await page.getAnnotations()) {
        if (a.subtype !== "Link" || !a.dest) continue;
        try {
          const dest = typeof a.dest === "string" ? await pdf.getDestination(a.dest) : a.dest;
          const ref: unknown = dest?.[0];
          const target = typeof ref === "number" ? ref + 1 : (await pdf.getPageIndex(ref as Parameters<typeof pdf.getPageIndex>[0])) + 1;
          const [ax, ay] = view.convertToViewportPoint(a.rect[0], a.rect[1]);
          const [bx, by] = view.convertToViewportPoint(a.rect[2], a.rect[3]);
          const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v)) / max;
          const x = clamp(Math.min(ax, bx), view.width);
          const y = clamp(Math.min(ay, by), view.height);
          const w = clamp(Math.max(ax, bx), view.width) - x;
          const h = clamp(Math.max(ay, by), view.height) - y;
          if (w > 0 && h > 0) found.push({ zone: { x, y, w, h }, target });
        } catch {
          // Destination introuvable dans le fichier : lien ignoré.
        }
      }
      return found;
    },
  };
}

export function publishedSource(urls: string[]): TocSource {
  return {
    pageCount: urls.length,
    async draw(n, width) {
      const res = await fetch(urls[n - 1]);
      if (!res.ok) throw new Error(`Page ${n} illisible (${res.status})`);
      const bitmap = await createImageBitmap(await res.blob());
      const canvas = document.createElement("canvas");
      canvas.width = Math.min(width, bitmap.width);
      canvas.height = Math.round((bitmap.height * canvas.width) / bitmap.width);
      const ctx = canvas.getContext("2d")!;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      return canvas;
    },
    preview: async (n) => urls[n - 1],
  };
}

/* ---------- Lecture d'une page ---------- */

interface ReadPage {
  lines: TextLine[];
  width: number;
  height: number;
  /** Page lue dans son image, et non dans le texte du PDF. */
  ocr: boolean;
}

type OcrWorker = import("tesseract.js").Worker;

/** Lecteur de pages ; à fermer après usage (la reconnaissance occupe de la mémoire). */
export function createReader(source: TocSource) {
  const pages = new Map<number, Promise<ReadPage>>();
  let worker: Promise<OcrWorker> | null = null;

  const startOcr = async () => {
    const { createWorker, OEM, PSM } = await import("tesseract.js");
    const w = await createWorker("fra", OEM.LSTM_ONLY, {
      workerPath: "/ocr/worker.min.js",
      corePath: "/ocr",
      langPath: "/ocr",
      workerBlobURL: false,
      cacheMethod: "none",
    });
    // Texte dispersé : un sommaire est rarement un paragraphe.
    await w.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
    return w;
  };

  const recognize = async (w: OcrWorker, canvas: HTMLCanvasElement): Promise<PlacedText[]> => {
    const { data } = await w.recognize(canvas, {}, { blocks: true });
    return (data.blocks ?? []).flatMap((b) =>
      b.paragraphs.flatMap((p) =>
        p.lines.flatMap((l) =>
          l.words
            .filter((word) => word.confidence >= MIN_CONFIDENCE || isTocWord(word.text))
            .map((word) => ({ text: word.text, x0: word.bbox.x0, y0: word.bbox.y0, x1: word.bbox.x1, y1: word.bbox.y1 })),
        ),
      ),
    );
  };

  /** `thorough` : seconde lecture, ligne par ligne, qui voit les numéros isolés au bout des pointillés. */
  const readImage = async (n: number, width: number, thorough: boolean): Promise<ReadPage> => {
    const canvas = await source.draw(n, width);
    const w = await (worker ??= startOcr());
    let words = await recognize(w, canvas);
    if (thorough && words.length && words.length <= MAX_TOC_WORDS) {
      const { PSM } = await import("tesseract.js");
      await w.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
      try {
        words = mergeNumbers(words, await recognize(w, canvas));
      } finally {
        await w.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
      }
    }
    const read = { lines: groupLines(words), width: canvas.width, height: canvas.height, ocr: true };
    canvas.width = canvas.height = 0;
    return read;
  };

  const readPage = async (n: number): Promise<ReadPage> => {
    const text = await source.text?.(n);
    const letters = text?.words.reduce((sum, w) => sum + w.text.trim().length, 0) ?? 0;
    // Quelques lettres seulement (numéro de page…) : le reste est sans doute dans l'image.
    if (text && letters >= 40) return { lines: groupLines(text.words), width: text.width, height: text.height, ocr: false };
    return readImage(n, OCR_WIDTH, true);
  };

  return {
    read(n: number) {
      if (!pages.has(n)) pages.set(n, readPage(n));
      return pages.get(n)!;
    },
    /** Relit en grand les numéros manquants : un chiffre seul au bout d'une ligne échappe souvent à la première lecture. */
    async fillNumbers(n: number, entries: TocEntry[]) {
      const gaps = numberGaps(entries, source.pageCount);
      if (!gaps.length) return;
      const { PSM } = await import("tesseract.js");
      const w = await (worker ??= startOcr());
      const canvas = await source.draw(n, OCR_WIDTH);
      const crop = document.createElement("canvas");
      const ctx = crop.getContext("2d")!;
      await w.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE, tessedit_char_whitelist: "0123456789." });
      try {
        for (const { entry, box, min, max } of gaps) {
          const ch = box.y1 - box.y0;
          // Cadre de plus en plus serré : les pointillés collés au chiffre gênent la lecture.
          for (const share of [1, 0.62, 0.42]) {
            const cw = (box.x1 - box.x0) * share;
            const zoom = 60 / ch;
            crop.width = Math.round(cw * zoom) + 40;
            crop.height = 100;
            ctx.fillStyle = "#fff";
            ctx.fillRect(0, 0, crop.width, crop.height);
            ctx.imageSmoothingQuality = "high";
            ctx.drawImage(canvas, box.x1 - cw, box.y0, cw, ch, 20, 20, cw * zoom, 60);
            const { data } = await w.recognize(crop);
            const value = Number(/(\d{1,3})\.?$/.exec(data.text.replace(/\s/g, ""))?.[1]);
            if (data.confidence < MIN_NUMBER_CONFIDENCE || !(value >= min && value <= max)) continue;
            entry.printed = value;
            entry.x1 = Math.max(entry.x1, box.x1);
            break;
          }
        }
      } finally {
        await w.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, tessedit_char_whitelist: "" });
        canvas.width = canvas.height = 0;
      }
    },
    /** Numéros imprimés en haut ou en bas d'une page. */
    async folios(n: number): Promise<number[]> {
      if (await this.hasText(n)) {
        const { lines, height } = await this.read(n);
        return readFolios(lines, height);
      }
      // Seules les deux bandes utiles sont lues, agrandies : bien plus rapide que la page entière.
      const page = await source.draw(n, OCR_WIDTH);
      const top = Math.round(page.height * FOLIO_TOP);
      const bottom = Math.round(page.height * (1 - FOLIO_BOTTOM));
      const strip = document.createElement("canvas");
      const zoom = 1.5;
      strip.width = page.width * zoom;
      strip.height = (top + bottom) * zoom;
      const ctx = strip.getContext("2d")!;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(page, 0, 0, page.width, top, 0, 0, strip.width, top * zoom);
      ctx.drawImage(page, 0, page.height - bottom, page.width, bottom, 0, top * zoom, strip.width, bottom * zoom);
      page.width = page.height = 0;
      const { data } = await (await (worker ??= startOcr())).recognize(strip, {}, { blocks: true });
      strip.width = strip.height = 0;
      const lines = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
      const words = lines.flatMap((l) => l.words.map((w) => ({ text: w.text, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 })));
      // Toute la bande compte : avec une hauteur de 1, chaque ligne est « en bas ».
      return readFolios(groupLines(words), 1);
    },
    /** Grands titres d'une page déjà lue, ou lue rapidement. */
    async titles(n: number): Promise<TextLine[]> {
      return (pages.has(n) || (await this.hasText(n)) ? await this.read(n) : await readImage(n, OCR_TITLES_WIDTH, false)).lines;
    },
    /** Lignes du haut de la page, lues en grand : les en-têtes de marque sont souvent petits. */
    async headings(n: number): Promise<TextLine[]> {
      if (pages.has(n) || (await this.hasText(n))) {
        const { lines, height } = await this.read(n);
        return lines.filter((l) => (l.y0 + l.y1) / 2 < HEADING_BOTTOM * height);
      }
      const page = await source.draw(n, OCR_WIDTH);
      const top = document.createElement("canvas");
      top.width = page.width;
      top.height = Math.round(page.height * HEADING_BOTTOM);
      top.getContext("2d")!.drawImage(page, 0, 0);
      page.width = page.height = 0;
      const words = await recognize(await (worker ??= startOcr()), top);
      top.width = top.height = 0;
      return groupLines(words);
    },
    /** Vrai si la page se lit sans reconnaissance d'image (immédiat). */
    async hasText(n: number) {
      const text = await source.text?.(n);
      return (text?.words.reduce((sum, w) => sum + w.text.trim().length, 0) ?? 0) >= 40;
    },
    async close() {
      const w = worker;
      worker = null;
      await (await w?.catch(() => null))?.terminate();
    },
  };
}
export type PageReader = ReturnType<typeof createReader>;

/* ---------- Recherche ---------- */

const checkAbort = (signal: AbortSignal) => signal.throwIfAborted();

/** Rubriques d'une page donnée, qu'elle ressemble ou non à un sommaire. */
export async function readTocPage(source: TocSource, reader: PageReader, n: number): Promise<TocDraft[]> {
  const links = (await source.links?.(n)) ?? [];
  if (links.length >= 3) {
    const text = await source.text!(n);
    return links.map(({ zone, target }) => {
      const inside = text.words.filter((w) => {
        const cx = (w.x0 + w.x1) / 2 / text.width;
        const cy = (w.y0 + w.y1) / 2 / text.height;
        return cx >= zone.x && cx <= zone.x + zone.w && cy >= zone.y && cy <= zone.y + zone.h;
      });
      const label = groupLines(inside).map((l) => l.text).join(" ");
      return { page: n, ...zone, target, label: label.replace(/[\s.·•…_-]*\d{0,3}$/, "").trim() || `Page ${target}` };
    });
  }
  const { lines, width, height, ocr } = await reader.read(n);
  const entries = readEntries(lines, source.pageCount);
  if (ocr) {
    // Un ou deux chiffres pour toute une liste : des dessins pris pour des numéros.
    const numbered = entries.filter((e) => e.printed !== null).length;
    if (numbered < 0.4 * entries.length) for (const e of entries) e.printed = null;
    await reader.fillNumbers(n, entries);
  }
  const zones = entryZones(entries, lines, width, height);
  return entries.map((e, i) => ({ page: n, ...zones[i], label: e.text, target: e.printed }));
}

/** Cherche le sommaire dans les premières pages. Liste vide s'il n'y en a pas. */
export async function detectToc(source: TocSource, reader: PageReader, signal: AbortSignal): Promise<TocDraft[]> {
  const last = Math.min(source.pageCount, SEARCH_PAGES);

  if (source.links) {
    for (let n = 1; n <= last; n++) {
      checkAbort(signal);
      // Un sommaire mène à plusieurs pages ; « retour au début » en bas de page, à une seule.
      const targets = new Set((await source.links(n)).map((l) => l.target).filter((t) => t !== n));
      if (targets.size >= 3) return readTocPage(source, reader, n);
    }
  }

  for (let n = Math.min(2, last); n <= last; n++) {
    checkAbort(signal);
    const { lines } = await reader.read(n);
    if (!looksLikeToc(lines, source.pageCount)) continue;
    const drafts = await readTocPage(source, reader, n);
    // Long sommaire, sur plusieurs pages.
    for (let more = n + 1; more <= Math.min(source.pageCount, n + 5) && drafts.some((d) => d.target !== null); more++) {
      checkAbort(signal);
      if (!looksLikeToc((await reader.read(more)).lines, source.pageCount)) break;
      drafts.push(...(await readTocPage(source, reader, more)));
    }
    return drafts;
  }
  return [];
}

/** Pages complétées, et ce qui les confirme. */
export interface Completed {
  drafts: TocDraft[];
  /** « links » : liens du PDF ; « folios » : numéros imprimés sur les pages ; « titles » : titres retrouvés. */
  checkedBy: "links" | "folios" | "titles" | null;
  /** Décalage corrigé entre les numéros imprimés et les pages du fichier. */
  offset: number;
}

/**
 * Rend les pages cohérentes. « Page 5 » dans un sommaire désigne la page qui
 * porte le numéro 5, pas forcément la cinquième du fichier : les numéros
 * imprimés sur les pages donnent l'écart, à défaut les titres retrouvés dans
 * les pages. Les rubriques sans numéro sont cherchées par leur titre.
 */
export async function completeToc(
  source: TocSource,
  reader: PageReader,
  drafts: TocDraft[],
  signal: AbortSignal,
  onProgress: (done: number, total: number) => void,
): Promise<Completed> {
  const count = Math.max(1, Math.min(MAX_READERS, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
  const helpers = Array.from({ length: count - 1 }, () => createReader(source));
  try {
    return await completeWith([reader, ...helpers], source, drafts, signal, onProgress);
  } finally {
    await Promise.all(helpers.map((h) => h.close()));
  }
}

async function completeWith(
  readers: PageReader[],
  source: TocSource,
  drafts: TocDraft[],
  signal: AbortSignal,
  onProgress: (done: number, total: number) => void,
): Promise<Completed> {
  const [reader] = readers;
  /** Partage les pages entre les lecteurs ; résultats rangés dans l'ordre des pages. */
  const readAll = async <T,>(list: number[], total: number, read: (r: PageReader, n: number) => Promise<T>): Promise<Map<number, T>> => {
    const results = new Map<number, T>();
    let next = 0;
    await Promise.all(
      readers.map(async (r) => {
        while (next < list.length) {
          checkAbort(signal);
          const n = list[next++];
          results.set(n, await read(r, n));
          if (!signal.aborted) onProgress(++done, total);
        }
      }),
    );
    return new Map(list.map((n) => [n, results.get(n)!]));
  };
  let done = 0;
  const tocPages = new Set(drafts.map((d) => d.page));
  const missing = drafts.some((d) => d.target === null);
  // Les liens du PDF mènent déjà aux vraies pages.
  if (!missing && ((await source.links?.(drafts[0]?.page ?? 1)) ?? []).length >= 3) return { drafts, checkedBy: "links", offset: 0 };

  const all = Array.from({ length: source.pageCount }, (_, i) => i + 1);
  const step = Math.max(1, Math.ceil(all.length / MAX_FOLIO_PAGES));
  const sampled = drafts.some((d) => d.target !== null) ? all.filter((n) => n > 1 && n % step === 0) : [];
  const titled: number[] = [];
  for (const n of all) {
    if (tocPages.has(n)) continue;
    // Dans des images, chercher les titres est long : seulement s'il manque des pages.
    if ((await reader.hasText(n)) || (missing && source.pageCount <= MAX_OCR_PAGES)) titled.push(n);
  }
  const total = sampled.length + titled.length;
  onProgress(0, total);
  const folios = await readAll(sampled, total, (r, n) => r.folios(n));
  const read = await readAll(titled, total, (r, n) => r.titles(n));

  const found = drafts.map((d) => findLabelPage(d.label, read, tocPages));
  const pairs = drafts.flatMap((d, i) => (d.target !== null && found[i] !== null ? [{ printed: d.target, found: found[i]! }] : []));

  // Titres introuvables tels quels : les en-têtes des pages, relus en grand, donnent une piste.
  let guesses: (number | null)[] = [];
  if (drafts.some((d, i) => d.target === null && found[i] === null)) {
    const after = Math.max(...tocPages);
    const headed = titled.filter((n) => n > after);
    const headings = await readAll(headed, total + headed.length, (r, n) => r.headings(n));
    guesses = guessPages(drafts.map((d) => d.label), headings, after);
  }
  const byFolio = folioOffset(folios);
  const offset = byFolio ?? pageOffset(pairs);
  const confirmed = pairs.filter((p) => p.found === p.printed + offset).length;
  return {
    drafts: drafts.map((d, i) => {
      if (d.target === null) {
        if (found[i] !== null || guesses[i] == null) return { ...d, target: found[i] };
        return { ...d, target: guesses[i], guess: true };
      }
      const shifted = d.target + offset;
      // Hors du catalogue : mieux vaut demander la page que d'ouvrir la mauvaise.
      return { ...d, target: shifted >= 1 && shifted <= source.pageCount ? shifted : null };
    }),
    checkedBy: byFolio !== null ? "folios" : confirmed >= 2 && confirmed > pairs.length / 2 ? "titles" : null,
    offset,
  };
}

/** Même rubrique, même si l'admin a déjà corrigé la page. */
export const sameDraft = (a: TocDraft, b: TocDraft) => a.page === b.page && a.x === b.x && a.y === b.y && normalizeText(a.label) === normalizeText(b.label);
