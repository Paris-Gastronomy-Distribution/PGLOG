"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { TocDraft, Zone } from "@/lib/toc";
import type { TocSource } from "./detectToc";
import { TrashIcon } from "./icons";
import { Button, IconButton, inputClass, Spinner } from "./ui";
import type { TocState } from "./useToc";

/** Image d'une page, chargée à la demande. */
function PageImage({ source, page, className, alt }: { source: TocSource; page: number; className: string; alt: string }) {
  const [image, setImage] = useState<{ page: number; src: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    source.preview(page).then(
      (src) => !cancelled && setImage({ page, src }),
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [source, page]);
  // eslint-disable-next-line @next/next/no-img-element -- image locale ou déjà optimisée
  return image?.page === page ? <img src={image.src} alt={alt} draggable={false} className={className} /> : <div className={`${className} bg-canvas`} />;
}

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? "s" : ""}`;

/** Phrase d'état, partagée par la création et la modification d'un catalogue. */
export function tocSummary({ drafts, status }: TocState): { text: string; busy: boolean; missing: number } {
  const missing = drafts.filter((d) => d.target === null).length;
  if (status.name === "searching") return { text: "Recherche du sommaire…", busy: true, missing };
  const pages = [...new Set(drafts.map((d) => d.page))];
  const found = drafts.length ? `Sommaire page ${pages.join(", ")} : ${plural(drafts.length, "rubrique")}` : "";
  if (status.name === "matching") return { text: `${found}. Vérification des pages… ${status.done}/${status.total}`, busy: true, missing };
  if (status.name === "error" && !drafts.length) return { text: "La lecture du sommaire n'a pas abouti.", busy: false, missing };
  if (!drafts.length) return { text: "Aucun sommaire trouvé.", busy: false, missing };
  const guessed = drafts.filter((d) => d.guess).length;
  const notes = [guessed && `${plural(guessed, "page")} à vérifier`, missing && `${missing} sans page`].filter(Boolean).join(", ");
  return { text: notes ? `${found}, dont ${notes}` : `${found}, toutes cliquables`, busy: false, missing };
}

/** Dit à l'admin comment les pages ont été vérifiées. */
function checkMessage({ check, status }: TocState): string | null {
  if (!check || status.name !== "idle") return null;
  if (check.checkedBy === "links") return "Pages vérifiées : ce sont les liens du PDF.";
  if (!check.checkedBy) return null;
  const how = check.checkedBy === "folios" ? "avec les numéros imprimés sur les pages" : "avec les titres des pages";
  if (!check.offset) return `Pages vérifiées ${how}.`;
  const shift = Math.abs(check.offset);
  return `Pages vérifiées ${how}. Elles étaient décalées de ${shift} : c'est corrigé, le numéro ci-dessous est la place dans le catalogue.`;
}

/** Vérification du sommaire : zones sur la page à gauche, titres et pages à droite. */
export function TocEditor({ source, toc }: { source: TocSource; toc: TocState }) {
  const { drafts, setDrafts, readPage, detect } = toc;
  const [chosen, setChosen] = useState<number | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [drawn, setDrawn] = useState<Zone | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const page = chosen ?? drafts[0]?.page ?? Math.min(2, source.pageCount);
  const summary = tocSummary(toc);
  const checked = checkMessage(toc);

  const update = (i: number, patch: Partial<TocDraft>) => setDrafts((all) => all.map((d, j) => (j === i ? { ...d, ...patch } : d)));

  /* ---------- Nouvelle zone, dessinée à la souris ---------- */

  const at = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };
  const onDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    origin.current = at(e);
  };
  const onMove = (e: PointerEvent<HTMLElement>) => {
    const o = origin.current;
    if (!o) return;
    const p = at(e);
    setDrawn({ x: Math.min(o.x, p.x), y: Math.min(o.y, p.y), w: Math.abs(p.x - o.x), h: Math.abs(p.y - o.y) });
  };
  const onUp = () => {
    origin.current = null;
    setDrawn(null);
    if (!drawn || drawn.w < 0.02 || drawn.h < 0.008) return;
    setDrafts((all) => [...all, { page, ...drawn, target: null, label: "" }]);
    setActive(drafts.length);
  };

  const box = (z: Zone) => ({ left: `${z.x * 100}%`, top: `${z.y * 100}%`, width: `${z.w * 100}%`, height: `${z.h * 100}%` });

  return (
    <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
      <div>
        <div className="mb-3 flex items-center gap-2 text-[13px] text-slate">
          <label htmlFor="toc-page">Page du sommaire</label>
          <input
            id="toc-page"
            type="number"
            min={1}
            max={source.pageCount}
            value={page}
            onChange={(e) => {
              const n = e.target.valueAsNumber;
              if (Number.isInteger(n) && n >= 1 && n <= source.pageCount) setChosen(n);
            }}
            className={`${inputClass} !w-20 !px-3 !py-1.5`}
          />
          <Button size="sm" onClick={() => void readPage(page)} disabled={summary.busy}>
            Lire cette page
          </Button>
        </div>
        <div
          className="relative cursor-crosshair touch-none overflow-hidden rounded-lg border border-line select-none"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={() => {
            origin.current = null;
            setDrawn(null);
          }}
        >
          <PageImage source={source} page={page} alt={`Page ${page}`} className="block min-h-60 w-full" />
          {drafts.map(
            (d, i) =>
              d.page === page && (
                <span
                  key={i}
                  style={box(d)}
                  className={`pointer-events-none absolute rounded border-2 ${d.target === null ? "border-danger bg-danger/10" : "border-brand bg-brand/10"} ${active === i ? "ring-4 ring-brand/30" : ""}`}
                >
                  <span className={`absolute -top-2.5 -left-2.5 flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] font-bold text-white ${d.target === null ? "bg-danger" : "bg-brand"}`}>
                    {i + 1}
                  </span>
                </span>
              ),
          )}
          {drawn && <span style={box(drawn)} className="pointer-events-none absolute rounded border-2 border-dashed border-brand bg-brand/10" />}
        </div>
        <p className="mt-2 text-[12px] text-slate">Il manque une rubrique ? Tracez un cadre autour d&apos;elle sur la page.</p>
      </div>

      <div>
        <p className="mb-3 flex min-h-9 items-center gap-2 text-[14px] font-medium text-navy" role="status">
          {summary.busy && <Spinner />}
          {summary.text}
        </p>
        {checked && <p className="mb-3 text-[13px] text-success">✓ {checked}</p>}
        {drafts.length === 0 && !summary.busy && (
          <p className="text-[14px] leading-relaxed text-slate">
            Choisissez la page du sommaire puis « Lire cette page », ou{" "}
            <button type="button" className="font-semibold text-brand hover:underline" onClick={() => void detect()}>
              relancez la recherche
            </button>
            .
          </p>
        )}
        {drafts.some((d) => d.guess) && !summary.busy && (
          <p className="mb-3 rounded-lg bg-brand-soft px-3 py-2 text-[13px] text-navy">
            Pages marquées « à vérifier » : trouvées grâce à un mot en haut de la page. Corrigez le numéro si ce n&apos;est pas la bonne.
          </p>
        )}
        {summary.missing > 0 && !summary.busy && (
          <p className="mb-3 rounded-lg bg-brand-soft px-3 py-2 text-[13px] text-navy">
            Aucune page trouvée pour les rubriques en rouge : si elles sont dans le catalogue, écrivez le numéro à côté. Sans numéro, elles ne seront pas cliquables.
          </p>
        )}
        <ul className="max-h-[56vh] space-y-2 overflow-y-auto pr-1">
          {drafts.map((d, i) => (
            <li key={i} className="flex items-center gap-2" onFocus={() => (setActive(i), setChosen(d.page))} onMouseEnter={() => setActive(i)}>
              <span className="w-6 shrink-0 text-right text-[12px] font-semibold text-slate">{i + 1}</span>
              <input
                aria-label={`Titre de la rubrique ${i + 1}`}
                value={d.label}
                maxLength={160}
                placeholder="Titre"
                onChange={(e) => update(i, { label: e.target.value })}
                className={`${inputClass} min-w-0 flex-1 !px-3 !py-2 !text-[14px]`}
              />
              <span className={`shrink-0 text-right text-[13px] leading-tight ${d.guess ? "font-medium text-brand" : "text-slate"}`}>{d.guess ? "à vérifier : page" : "page"}</span>
              <input
                aria-label={`Page de la rubrique ${i + 1}`}
                type="number"
                min={1}
                max={source.pageCount}
                value={d.target ?? ""}
                placeholder="?"
                onChange={(e) => {
                  const n = e.target.valueAsNumber;
                  update(i, { target: Number.isInteger(n) && n >= 1 && n <= source.pageCount ? n : null, guess: undefined });
                }}
                className={`${inputClass} !w-[4.5rem] shrink-0 !px-2 !py-2 !text-[14px] ${d.target === null ? "!border-danger" : ""}`}
              />
              {d.target === null ? (
                <span className="h-12 w-[34px] shrink-0 rounded border border-dashed border-line" />
              ) : (
                <PageImage source={source} page={d.target} alt={`Aperçu de la page ${d.target}`} className="h-12 w-[34px] shrink-0 rounded border border-line object-cover" />
              )}
              <IconButton
                label={`Retirer la rubrique ${i + 1}`}
                onClick={() => {
                  setActive(null);
                  setDrafts((all) => all.filter((_, j) => j !== i));
                }}
              >
                <TrashIcon width={15} height={15} />
              </IconButton>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
