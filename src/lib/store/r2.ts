import "server-only";
import { createHmac } from "node:crypto";
import { StoreError } from "./types";

/** Adresses des fichiers sur Cloudflare R2, servis et reçus par cloudflare/worker.mjs. */
export interface R2Uploads {
  publicUrl(path: string): string;
  /** URL d'envoi à usage limité dans le temps, pour le navigateur de l'admin. */
  uploadUrl(path: string): string;
}

const UPLOAD_TTL = 2 * 60 * 60; // une longue publication sur une connexion lente

export function createR2Uploads(): R2Uploads {
  const base = process.env.R2_PUBLIC_URL?.trim().replace(/\/+$/, "");
  if (!base) throw new StoreError("Le stockage n'est pas configuré (variable R2_PUBLIC_URL).");

  return {
    publicUrl: (path) => `${base}/${path}`,
    uploadUrl(path) {
      const secret = process.env.R2_SIGNING_SECRET?.trim();
      if (!secret) throw new StoreError("Le stockage n'est pas configuré (secret R2_SIGNING_SECRET).");
      const exp = Math.floor(Date.now() / 1000) + UPLOAD_TTL;
      const sig = createHmac("sha256", secret).update(`PUT\n/${path}\n${exp}`).digest("hex");
      return `${base}/${path}?exp=${exp}&sig=${sig}`;
    },
  };
}
