import "server-only";
import { createHmac } from "node:crypto";

/**
 * Fichiers des catalogues sur Cloudflare R2, via le relais cloudflare/worker.mjs.
 * Actif dès que R2_PUBLIC_URL et R2_SIGNING_SECRET sont définis ; sinon les
 * fichiers vont dans Supabase Storage.
 */
export interface R2Files {
  publicUrl(path: string): string;
  /** URL d'envoi à usage limité dans le temps, pour le navigateur de l'admin. */
  uploadUrl(path: string): string;
  /** Vide le dossier {slug}/. */
  purge(slug: string): Promise<void>;
}

const UPLOAD_TTL = 2 * 60 * 60; // une longue publication sur une connexion lente
const PURGE_TTL = 60;

export function getR2Files(): R2Files | null {
  const base = process.env.R2_PUBLIC_URL?.trim().replace(/\/+$/, "");
  const secret = process.env.R2_SIGNING_SECRET?.trim();
  if (!base || !secret) return null;

  const signed = (method: string, path: string, ttl: number) => {
    const exp = Math.floor(Date.now() / 1000) + ttl;
    const sig = createHmac("sha256", secret).update(`${method}\n/${path}\n${exp}`).digest("hex");
    return `${base}/${path}?exp=${exp}&sig=${sig}`;
  };

  return {
    publicUrl: (path) => `${base}/${path}`,
    uploadUrl: (path) => signed("PUT", path, UPLOAD_TTL),
    async purge(slug) {
      const res = await fetch(signed("DELETE", `${slug}/`, PURGE_TTL), {
        method: "DELETE",
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`Cloudflare R2 a répondu HTTP ${res.status}`);
    },
  };
}
