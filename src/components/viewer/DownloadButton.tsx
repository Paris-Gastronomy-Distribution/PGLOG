"use client";

import { useRef, useState } from "react";
import type { PdfDownload } from "@/lib/types";
import { DownloadIcon } from "./icons";

/** Récupère les morceaux d'un gros PDF, dans l'ordre, et les rassemble à l'identique. */
async function fetchParts(urls: string[], onProgress: (percent: number) => void): Promise<Blob> {
  const parts: Blob[] = [];
  for (const [i, url] of urls.entries()) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    parts.push(await res.blob());
    onProgress(Math.round(((i + 1) / urls.length) * 100));
  }
  return new Blob(parts, { type: "application/pdf" });
}

function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  // Laisse au navigateur le temps d'enregistrer le fichier.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Lien direct pour un PDF en un seul fichier ; bouton qui rassemble les morceaux au-delà de 50 Mo. */
export function DownloadButton({ download, onError }: { download: PdfDownload; onError: () => void }) {
  const [percent, setPercent] = useState<number | null>(null);
  const busy = useRef(false);

  if (download.urls.length === 1) {
    return (
      <a className="v-btn v-btn--accent" href={download.urls[0]} download aria-label="Télécharger le PDF">
        <DownloadIcon />
        <span className="v-btn-label">Télécharger</span>
      </a>
    );
  }

  const start = async () => {
    if (busy.current) return;
    busy.current = true;
    setPercent(0);
    try {
      saveBlob(await fetchParts(download.urls, setPercent), download.fileName);
    } catch (err) {
      console.error(err);
      onError();
    } finally {
      busy.current = false;
      setPercent(null);
    }
  };

  return (
    <button
      type="button"
      className="v-btn v-btn--accent"
      onClick={start}
      aria-busy={percent !== null}
      aria-label={percent === null ? "Télécharger le PDF" : `Téléchargement du PDF, ${percent} %`}
    >
      <DownloadIcon />
      {percent === null ? <span className="v-btn-label">Télécharger</span> : <span>{percent} %</span>}
    </button>
  );
}
