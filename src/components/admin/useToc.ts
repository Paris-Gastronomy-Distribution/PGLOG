"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { TocDraft } from "@/lib/toc";
import { completeToc, type Completed, createReader, detectToc, readTocPage, sameDraft, type PageReader, type TocSource } from "./detectToc";

export type TocStatus =
  | { name: "searching" }
  | { name: "matching"; done: number; total: number }
  | { name: "idle" }
  | { name: "error" };

/**
 * Sommaire en préparation. Sans sommaire déjà enregistré (`saved` null), il est
 * cherché automatiquement ; les pages corrigées par l'admin ne sont jamais écrasées.
 */
export function useToc(source: TocSource | null, saved: TocDraft[] | null) {
  const [drafts, setDrafts] = useState<TocDraft[]>(saved ?? []);
  const [status, setStatus] = useState<TocStatus>({ name: "idle" });
  /** Ce qui confirme les pages trouvées, pour l'indiquer à l'admin. */
  const [check, setCheck] = useState<Pick<Completed, "checkedBy" | "offset"> | null>(null);
  const job = useRef<AbortController | null>(null);

  /** Lance une lecture, en arrêtant la précédente. */
  const run = useCallback(
    async (find: (reader: PageReader, signal: AbortSignal) => Promise<TocDraft[]>, merge: (now: TocDraft[], found: TocDraft[]) => TocDraft[]) => {
      if (!source) return;
      job.current?.abort();
      const controller = new AbortController();
      job.current = controller;
      const { signal } = controller;
      const reader = createReader(source);
      setStatus({ name: "searching" });
      setCheck(null);
      try {
        const found = await find(reader, signal);
        signal.throwIfAborted();
        setDrafts((now) => merge(now, found));
        if (found.length) {
          const complete = await completeToc(source, reader, found, signal, (done, total) => {
            if (!signal.aborted) setStatus({ name: "matching", done, total });
          });
          signal.throwIfAborted();
          setDrafts((now) =>
            now.map((d) => {
              const i = found.findIndex((f) => sameDraft(f, d));
              return i >= 0 && d.target === found[i].target ? { ...d, target: complete.drafts[i].target, guess: complete.drafts[i].guess } : d;
            }),
          );
          setCheck({ checkedBy: complete.checkedBy, offset: complete.offset });
        }
        setStatus({ name: "idle" });
      } catch (err) {
        if (signal.aborted) return;
        console.error(err);
        setStatus({ name: "error" });
      } finally {
        void reader.close();
      }
    },
    [source],
  );

  const detect = useCallback(() => run((reader, signal) => detectToc(source!, reader, signal), (_, found) => found), [run, source]);

  /** Lit la page choisie par l'admin et remplace ses rubriques. */
  const readPage = useCallback(
    (page: number) => run((reader) => readTocPage(source!, reader, page), (now, found) => [...now.filter((d) => d.page !== page), ...found]),
    [run, source],
  );

  const stop = useCallback(() => {
    job.current?.abort();
    setStatus({ name: "idle" });
  }, []);

  useEffect(() => {
    setDrafts(saved ?? []);
    setCheck(null);
    setStatus({ name: "idle" });
    if (source && saved === null) void detect();
    return () => job.current?.abort();
  }, [source, saved, detect]);

  return { drafts, setDrafts, status, check, detect, readPage, stop };
}
export type TocState = ReturnType<typeof useToc>;
