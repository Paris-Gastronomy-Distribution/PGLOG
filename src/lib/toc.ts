/**
 * Sommaire cliquable : types partagés, et lecture d'une page de sommaire à
 * partir de ses mots et de leur position (texte du PDF ou reconnaissance dans l'image).
 */

/** Zone en fractions de la page (0 à 1). */
export interface Zone {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Rubrique cliquable. Les pages sont comptées à partir de 1. */
export interface TocLink extends Zone {
  /** Page du sommaire qui porte la zone. */
  page: number;
  /** Page à ouvrir. */
  target: number;
  label: string;
}

/** Rubrique enregistrée : la page à ouvrir est peut-être encore à indiquer (null). */
export type TocDraft = Omit<TocLink, "target"> & {
  target: number | null;
  /** Page déduite d'un mot en tête de page : à confirmer par l'admin. */
  guess?: true;
};

/** Mot (ou suite de mots) placé sur la page, dans une unité quelconque. */
export interface PlacedText {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const MAX_TOC_LINKS = 300;
const MAX_LABEL = 160;

const round = (v: number) => Math.round(v * 10_000) / 10_000;

/** Liste validée, prête à enregistrer ; null si une valeur est incorrecte. */
export function checkTocDrafts(value: unknown, pageCount: number): TocDraft[] | null {
  if (!Array.isArray(value) || value.length > MAX_TOC_LINKS) return null;
  const links: TocDraft[] = [];
  for (const v of value as Partial<TocDraft>[]) {
    const isPage = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= pageCount;
    if (!v || !isPage(v.page) || !(v.target === null || isPage(v.target)) || typeof v.label !== "string") return null;
    const box = [v.x, v.y, v.w, v.h];
    if (!box.every((n) => typeof n === "number" && n >= 0 && n <= 1) || !v.w || !v.h) return null;
    if (v.x! + v.w > 1.001 || v.y! + v.h > 1.001) return null;
    links.push({
      page: v.page,
      target: v.target,
      label: v.label.trim().slice(0, MAX_LABEL),
      x: round(v.x!),
      y: round(v.y!),
      w: round(v.w),
      h: round(v.h),
      ...(v.guess === true && v.target !== null ? { guess: true as const } : {}),
    });
  }
  return links;
}

/** Rubriques utilisables par le lecteur : celles dont la page est connue. */
export const readyLinks = (drafts: TocDraft[]) => drafts.filter((d): d is TocLink => d.target !== null);

/** Minuscules, sans accents ni ponctuation : pour comparer deux titres. */
export const normalizeText = (s: string) =>
  s
    .toLowerCase()
    .replace(/œ/g, "oe")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/* ---------- Lignes ---------- */

export interface TextLine extends PlacedText {
  /** Hauteur des lettres. */
  size: number;
}

const LEADER = /^[\s.·•…_–—-]{2,}$|^[.·•…]$/;
const PAGE_ONLY = /^(?:p\.?|pages?|pp\.?)?\s*(\d{1,3})(?:\s*(?:[-–à]|et)\s*\d{1,3})?$/i;
const TITLE = /^(?:le |notre |votre )?(?:sommaire|table des matieres|table of contents|contents|index|au menu|plan du catalogue)\b/;

/** Mots d'un titre de sommaire : gardés même lus avec peu de certitude (grandes lettres décoratives). */
export const isTocWord = (text: string) => /^(?:sommaire|table|des|matieres|contents|index)$/.test(normalizeText(text));

/** Réunit deux lectures de la même page : la seconde n'ajoute que les numéros que la première n'a pas vus. */
export function mergeNumbers(first: PlacedText[], second: PlacedText[]): PlacedText[] {
  const seen = (w: PlacedText) =>
    first.some((f) => {
      const ox = Math.min(w.x1, f.x1) - Math.max(w.x0, f.x0);
      const oy = Math.min(w.y1, f.y1) - Math.max(w.y0, f.y0);
      return ox > 0.3 * Math.min(w.x1 - w.x0, f.x1 - f.x0) && oy > 0.3 * Math.min(w.y1 - w.y0, f.y1 - f.y0);
    });
  return [...first, ...second.filter((w) => PAGE_ONLY.test(w.text.trim()) && !seen(w))];
}

/** Regroupe les mots en lignes, coupées aux grands espaces (colonnes) sauf s'ils sont comblés par des pointillés. */
export function groupLines(words: PlacedText[]): TextLine[] {
  const rows: { cy: number; h: number; items: PlacedText[] }[] = [];
  const sorted = words.filter((w) => w.text.trim() && w.x1 > w.x0 && w.y1 > w.y0).sort((a, b) => a.y0 + a.y1 - b.y0 - b.y1);
  for (const w of sorted) {
    const cy = (w.y0 + w.y1) / 2;
    const h = w.y1 - w.y0;
    // Les pointillés et la ponctuation n'ont presque pas de hauteur : ils rejoignent la ligne qui les entoure.
    const row = rows.findLast((r) => Math.abs(r.cy - cy) < 0.5 * Math.max(Math.min(r.h, h), 0.6 * Math.max(r.h, h) * (LEADER.test(w.text) ? 1.4 : 0)));
    if (!row) rows.push({ cy, h, items: [w] });
    else {
      row.items.push(w);
      if (!LEADER.test(w.text) && h > row.h) Object.assign(row, { h, cy });
    }
  }

  const lines: TextLine[] = [];
  for (const { items } of rows) {
    let line: TextLine | null = null;
    let reach = 0;
    for (const w of items.sort((a, b) => a.x0 - b.x0)) {
      const text = w.text.trim();
      if (LEADER.test(text)) {
        if (line) reach = Math.max(reach, w.x1);
        continue;
      }
      const h = w.y1 - w.y0;
      if (line && w.x0 - reach < 1.6 * Math.max(line.size, h)) {
        line.text += (w.x0 - reach > 0.08 * h || reach > line.x1 ? " " : "") + text;
        line.x1 = Math.max(line.x1, w.x1);
        line.y0 = Math.min(line.y0, w.y0);
        line.y1 = Math.max(line.y1, w.y1);
        line.size = Math.max(line.size, h);
      } else {
        line = { ...w, text, size: h };
        lines.push(line);
      }
      reach = Math.max(reach, line.x1);
    }
  }
  return lines;
}

/* ---------- Rubriques ---------- */

export interface TocEntry extends PlacedText {
  size: number;
  /** Numéro de page imprimé, s'il y en a un. */
  printed: number | null;
}

export const findTocTitle = (lines: TextLine[]) =>
  lines.filter((l) => TITLE.test(normalizeText(l.text)) && l.text.length < 40).sort((a, b) => b.size - a.size)[0];

/** Sépare « Produits frais ..... 5 » ou « 5  Produits frais » en titre et numéro. */
function splitNumber(text: string, pageCount: number): { label: string; lead: number | null; trail: number | null } {
  const inRange = (n: string | undefined) => (n && +n >= 1 && +n <= pageCount ? +n : null);
  let label = text.replace(/[\s.·•…_]{3,}/g, " … ").trim();
  let trail: number | null = null;
  let lead: number | null = null;
  const end = /^(.*?\p{L}.*?)(?:\s*…\s*|\s+[-–—|:]?\s*|\s*[.:]\s*)(?:p\.?|pages?|pp\.?)?\s*(\d{1,3})(?:\s*[-–à]\s*\d{1,3})?$/iu.exec(label);
  if (end && (trail = inRange(end[2])) !== null) label = end[1];
  const begin = /^(?:p\.?|pages?)?\s*(\d{1,3})(?:\s*[-–à]\s*\d{1,3})?[\s.:)|–—-]+(.*\p{L}.*)$/iu.exec(label);
  if (begin && (lead = inRange(begin[1])) !== null) label = begin[2];
  return { label: label.replace(/[\s….·:|–—-]+$/u, "").replace(/^[\s….·:|–—•-]+/u, ""), lead, trail };
}

const overlapX = (a: PlacedText, b: PlacedText) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
const letters = (s: string) => (s.match(/\p{L}/gu) ?? []).length;
const include = (a: PlacedText, b: PlacedText) => {
  a.x0 = Math.min(a.x0, b.x0);
  a.y0 = Math.min(a.y0, b.y0);
  a.x1 = Math.max(a.x1, b.x1);
  a.y1 = Math.max(a.y1, b.y1);
};
const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1] ?? 0;

/** Rubriques d'une page de sommaire, dans l'ordre de lecture. */
export function readEntries(lines: TextLine[], pageCount: number): TocEntry[] {
  const title = findTocTitle(lines);
  const body = lines
    .filter((l) => l !== title && (!title || l.y0 > title.y0))
    .sort((a, b) => (Math.abs(a.y0 - b.y0) < 0.5 * Math.min(a.size, b.size) ? a.x0 - b.x0 : a.y0 - b.y0));

  type Piece = TocEntry & { lead: number | null };
  const entries: Piece[] = [];
  const numbers: (PlacedText & { n: number; size: number })[] = [];
  for (const l of body) {
    const alone = PAGE_ONLY.exec(l.text);
    if (alone) {
      if (+alone[1] >= 1 && +alone[1] <= pageCount) numbers.push({ ...l, n: +alone[1] });
      continue;
    }
    const { label, lead, trail } = splitNumber(l.text, pageCount);
    if (letters(label) < 3) continue;
    entries.push({ ...l, text: label, printed: trail, lead });
  }

  // Titre écrit sur deux lignes : « Épicerie fine / & Gastronomie ».
  for (let i = 0; i < entries.length; i++) {
    const a = entries[i];
    for (let j = i + 1; j < entries.length; j++) {
      const b = entries[j];
      const gap = b.y0 - a.y1;
      if (gap > 0.9 * a.size) break;
      if (gap < -0.5 * a.size || overlapX(a, b) <= 0 || a.printed !== null || b.lead !== null) continue;
      if (Math.max(a.size, b.size) > 1.5 * Math.min(a.size, b.size)) continue;
      const follows = /^(?:[&+/,(]|(?:et|de|du|des|d['’]|à|au|aux|en|pour|sur)\b)/u.test(b.text) || /(?:[&,+/-]|\b(?:et|de|du|des|à|au|aux|la|le|les|en|pour))$/iu.test(a.text);
      if (!follows) continue;
      a.text = `${a.text} ${b.text}`;
      a.printed = b.printed;
      include(a, b);
      entries.splice(j--, 1);
    }
  }

  // Numéros isolés : sur la même ligne que le titre, sinon juste en dessous.
  const sameRow = (n: PlacedText, e: PlacedText) => Math.min(n.y1, e.y1) - Math.max(n.y0, e.y0) > 0.4 * Math.min(n.y1 - n.y0, e.y1 - e.y0);
  const onRight = numbers.filter((n) => entries.some((e) => sameRow(n, e) && e.x1 <= n.x0));
  const onLeft = numbers.filter((n) => entries.some((e) => sameRow(n, e) && e.x0 >= n.x1));
  // En colonnes, un numéro a des titres des deux côtés : la première position de la page fait foi.
  const numbersFirst = onLeft.length > onRight.length;
  for (const n of numbers) {
    const free = entries.filter((e) => e.printed === null);
    const row = free
      .filter((e) => sameRow(n, e) && (numbersFirst ? e.x0 >= n.x1 : e.x1 <= n.x0))
      .sort((a, b) => (numbersFirst ? a.x0 - b.x0 : b.x1 - a.x1))[0];
    const below = free
      .filter((e) => n.y0 >= e.y1 - 0.3 * e.size && n.y0 - e.y1 < 1.6 * e.size && overlapX(n, e) > 0)
      .sort((a, b) => b.y1 - a.y1)[0];
    const owner = row ?? below;
    if (!owner) continue;
    owner.printed = n.n;
    include(owner, n);
  }

  // Un numéro en tête est une page, sauf s'il ne fait que compter les rubriques (1, 2, 3…).
  const leads = entries.filter((e) => e.lead !== null);
  const counting = leads.length > 0 && leads.every((e, i) => e.lead === i + 1);
  if (!counting) for (const e of leads) e.printed ??= e.lead;

  const numbered = entries.filter((e) => e.printed !== null);
  if (numbered.length >= 3 && numbered.length >= 0.4 * entries.length) return numberedList(entries, numbered);

  // Sans numéros : on garde les titres de la taille dominante (ni slogan, ni pied de page).
  const size = median(entries.map((e) => e.size));
  return entries.filter((e) => e.size > 0.7 * size && e.size < 1.7 * size && e.text.length <= 90);
}

/**
 * Liste numérotée : les lignes sans numéro sont la première moitié d'un titre
 * trop long, ou une rubrique dont le numéro n'a pas été lu. Le reste
 * (slogan, pied de page, logo) n'a pas la même taille.
 */
function numberedList<T extends TocEntry>(entries: T[], numbered: T[]): T[] {
  const size = median(numbered.map((e) => e.size));
  const list = entries.filter((e) => e.size > 0.6 * size && (e.printed !== null || (e.size < 1.7 * size && e.text.length > 3)));
  const steps = list.slice(1).map((e, i) => e.y0 - list[i].y0).filter((d) => d > 0.5 * size);
  const step = median(steps);
  for (let i = 0; i + 1 < list.length; i++) {
    const [a, b] = [list[i], list[i + 1]];
    if (a.printed !== null) continue;
    const sameLine = Math.abs(a.y0 - b.y0) < 0.5 * size;
    const wrapped = b.y0 - a.y0 < 0.8 * step && Math.abs(a.x0 - b.x0) < 2 * size;
    if (!sameLine && !wrapped) continue;
    b.text = `${a.text} ${b.text}`;
    include(b, a);
    list.splice(i, 1);
    i = Math.max(-1, i - 2);
  }
  // Après la dernière rubrique numérotée, une ligne sans numéro est une note.
  const last = Math.max(...numbered.map((e) => e.y1));
  return list.filter((e) => e.printed !== null || e.y0 < last);
}

/**
 * Endroits où un numéro devrait se trouver mais n'a pas été lu : au bout de la
 * ligne, dans la colonne des autres numéros. `min` et `max` : valeurs possibles
 * d'après les rubriques voisines.
 */
export function numberGaps(entries: TocEntry[], pageCount: number): { entry: TocEntry; box: Omit<PlacedText, "text">; min: number; max: number }[] {
  const numbered = entries.filter((e) => e.printed !== null);
  if (numbered.length < 3) return [];
  const rising = numbered.slice(1).filter((e, i) => e.printed! >= numbered[i].printed!).length >= 0.8 * (numbered.length - 1);
  return entries.flatMap((entry, i) => {
    if (entry.printed !== null) return [];
    const right = Math.min(...numbered.map((e) => e.x1).filter((x) => x > entry.x1 - 0.5 * entry.size));
    if (!Number.isFinite(right)) return [];
    const s = median(numbered.map((e) => e.size));
    // Bas de la dernière ligne du titre : c'est là qu'est le numéro.
    const box = { x0: right - 2.2 * s, x1: right + 0.6 * s, y0: Math.max(entry.y0, entry.y1 - 1.2 * s) - 0.35 * s, y1: entry.y1 + 0.35 * s };
    const before = entries.slice(0, i).findLast((e) => e.printed !== null)?.printed ?? 1;
    const after = entries.slice(i + 1).find((e) => e.printed !== null)?.printed ?? pageCount;
    return [{ entry, box, min: rising ? before : 1, max: rising ? after : pageCount }];
  });
}

/** Une page ressemble-t-elle à un sommaire ? */
export function looksLikeToc(lines: TextLine[], pageCount: number): boolean {
  const entries = readEntries(lines, pageCount);
  if (findTocTitle(lines)) return entries.length >= 2;
  const pages = entries.flatMap((e) => (e.printed === null ? [] : [e.printed]));
  if (pages.length < 4 || pages.length < 0.8 * entries.length) return false;
  const rising = pages.slice(1).filter((p, i) => p >= pages[i]).length;
  return new Set(pages).size >= 4 && rising >= 0.8 * (pages.length - 1);
}

/** Zones cliquables : un peu plus larges que le texte, et étendues vers le pictogramme éventuel au-dessus. */
export function entryZones(entries: TocEntry[], lines: TextLine[], width: number, height: number): Zone[] {
  const spaced = entries.every((e) => e.printed === null);
  // Les pictogrammes sont parfois lus comme des signes isolés : seuls les vrais mots comptent.
  const texts: PlacedText[] = [...lines.filter((l) => letters(l.text) >= 3), ...entries];
  return entries.map((e) => {
    const pad = 0.3 * e.size;
    // Moitié de l'espace libre jusqu'au texte voisin : les zones ne se chevauchent jamais.
    const above = texts.filter((l) => l !== e && l.y1 <= e.y0 + pad && overlapX(l, e) > 0).reduce((m, l) => Math.max(m, l.y1), 0);
    const below = texts.filter((l) => l !== e && l.y0 >= e.y1 - pad && overlapX(l, e) > 0).reduce((m, l) => Math.min(m, l.y0), height);
    const up = Math.min(spaced ? 3 * e.size : pad, Math.max(0, (e.y0 - above) / 2));
    const down = Math.min(pad, Math.max(0, (below - e.y1) / 2));
    const x0 = Math.max(0, e.x0 - pad);
    const y0 = Math.max(0, e.y0 - up);
    const x1 = Math.min(width, e.x1 + pad);
    const y1 = Math.min(height, e.y1 + down);
    return { x: x0 / width, y: y0 / height, w: (x1 - x0) / width, h: (y1 - y0) / height };
  });
}

/* ---------- Page de chaque rubrique ---------- */

/** Page où figure un titre : celle où il est écrit le plus gros. */
export function findLabelPage(label: string, pages: ReadonlyMap<number, TextLine[]>, except: ReadonlySet<number>): number | null {
  const wanted = normalizeText(label);
  if (wanted.length < 5) return null;
  let best: { page: number; score: number } | null = null;
  for (const [page, lines] of pages) {
    if (except.has(page)) continue;
    const biggest = Math.max(...lines.map((l) => l.size), 0);
    lines.forEach((l, i) => {
      // Un titre peut tenir sur deux lignes.
      const own = normalizeText(l.text);
      const two = normalizeText(`${l.text} ${lines[i + 1]?.text ?? ""}`);
      const exact = own === wanted || two === wanted;
      if (!exact && !own.startsWith(`${wanted} `)) return;
      const score = l.size / biggest + (exact ? 1 : 0);
      if (!best || score > best.score + 0.05) best = { page, score };
    });
  }
  return (best as { page: number } | null)?.page ?? null;
}

/** Partie haute d'une page, où se trouvent les titres de chapitre (fraction de la hauteur). */
export const HEADING_BOTTOM = 0.35;

/** Quelques mots sans point final : un titre, et non la fin d'une phrase. */
const isHeading = (l: TextLine) => normalizeText(l.text).split(" ").length <= 3 && !/[.,;:]\s*$/.test(l.text);

const keywords = (s: string) => normalizeText(s).split(" ").filter((w) => w.length >= 6).map((w) => w.replace(/s$/, ""));

/**
 * Rubriques dont le titre exact n'est nulle part : première page, après le
 * sommaire, dont un en-tête court reprend un mot du titre (« Ingrédients &
 * Préparations » → « Ingrédients techniques »). Un mot commun à plusieurs
 * rubriques, ou présent en tête de la plupart des pages, ne désigne rien.
 */
export function guessPages(labels: string[], headings: ReadonlyMap<number, TextLine[]>, after: number): (number | null)[] {
  const pages = [...headings]
    .filter(([page]) => page > after)
    .sort((a, b) => a[0] - b[0])
    .map(([page, lines]) => ({
      page,
      words: new Set(lines.filter(isHeading).flatMap((l) => keywords(l.text))),
    }));
  const perLabel = labels.map((l) => new Set(keywords(l)));
  return perLabel.map((words) => {
    const own = [...words].filter((w) => perLabel.filter((o) => o.has(w)).length === 1 && pages.filter((p) => p.words.has(w)).length <= pages.length / 2);
    return pages.find((p) => own.some((w) => p.words.has(w)))?.page ?? null;
  });
}

/** Haut et bas de page, où se trouvent les numéros (fractions de la hauteur). */
export const FOLIO_TOP = 0.07;
export const FOLIO_BOTTOM = 0.9;

/** Nombres isolés en haut ou en bas d'une page : l'un d'eux est sans doute son numéro. */
export function readFolios(lines: PlacedText[], height: number): number[] {
  return lines.flatMap((l) => {
    const cy = (l.y0 + l.y1) / 2 / height;
    const n = /^[-–—|•\s]*(?:p\.?|page)?\s*0*(\d{1,3})[-–—|•\s]*$/i.exec(l.text)?.[1];
    return n && +n > 0 && (cy < FOLIO_TOP || cy > FOLIO_BOTTOM) ? [+n] : [];
  });
}

/**
 * Écart entre la place d'une page dans le fichier et le numéro imprimé dessus,
 * si plusieurs pages le confirment ; null si les pages ne sont pas numérotées.
 */
export function folioOffset(folios: ReadonlyMap<number, number[]>): number | null {
  const votes = new Map<number, number>();
  let numbered = 0;
  for (const [page, numbers] of folios) {
    if (numbers.length) numbered++;
    for (const n of new Set(numbers)) votes.set(page - n, (votes.get(page - n) ?? 0) + 1);
  }
  const [best, second] = [...votes].sort((a, b) => b[1] - a[1]);
  if (!best || best[1] < 3 || best[1] < 0.5 * numbered || best[1] === second?.[1]) return null;
  return best[0];
}

/** Écart constant entre les numéros imprimés et les vraies pages du fichier (couverture non comptée…). */
export function pageOffset(pairs: { printed: number; found: number }[]): number {
  const votes = new Map<number, number>();
  for (const { printed, found } of pairs) votes.set(found - printed, (votes.get(found - printed) ?? 0) + 1);
  const [offset, count] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
  return count >= 2 && count > pairs.length / 2 ? offset : 0;
}
