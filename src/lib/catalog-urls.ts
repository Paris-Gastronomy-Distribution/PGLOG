/**
 * Conventions de chemins du stockage des fichiers.
 * Partagé entre le viewer (lecture) et l'admin (upload).
 */

/** Largeur des pages affichées par défaut (px) : nettes à 100 % sur la plupart des écrans. */
export const PAGE_RENDER_WIDTH = 1600;

/**
 * Largeur des pages haute définition (px), chargées par le lecteur seulement
 * quand l'écran ou le zoom le demande. Les pages par défaut en sont une
 * réduction (suréchantillonnage : texte et filets plus fins).
 */
export const PAGE_HD_WIDTH = 3200;

/** Taille maximale du PDF accepté dans l'administration. */
export const MAX_PDF_BYTES = 500 * 1024 * 1024;

/** Place gratuite sur Cloudflare R2, tous catalogues confondus (Go décimaux, comme la facturation). */
export const FREE_STORAGE_BYTES = 10_000_000_000;

/**
 * Taille maximale d'UN fichier envoyé (voir aussi MAX_BYTES dans
 * cloudflare/worker.mjs). Un PDF plus lourd est envoyé en morceaux : un envoi
 * interrompu ne reprend qu'un morceau, et le relais les sert en un seul fichier.
 */
export const MAX_STORED_FILE_BYTES = 50 * 1024 * 1024;
export const PDF_PART_BYTES = 25 * 1024 * 1024;
export const MAX_PDF_PARTS = Math.ceil(MAX_PDF_BYTES / PDF_PART_BYTES);

/** Ratio A4 portrait, utilisé si un catalogue n'a pas de dimensions connues. */
export const FALLBACK_PAGE_SIZE = { width: 1600, height: 2263 } as const;

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isValidSlug(slug: string): boolean {
  return slug.length > 0 && slug.length <= 80 && SLUG_PATTERN.test(slug);
}

const pageName = (pageNumber: number) => `page-${String(pageNumber).padStart(3, "0")}`;

export const pagePath = (slug: string, pageNumber: number) => `${slug}/${pageName(pageNumber)}.webp`;
/** Dans le même dossier (pas de sous-dossier) : la suppression d'un catalogue vide un seul niveau. */
export const pageHdPath = (slug: string, pageNumber: number) => `${slug}/${pageName(pageNumber)}-hd.webp`;
export const coverPath = (slug: string) => `${slug}/cover.webp`;
export const ogImagePath = (slug: string) => `${slug}/og.jpg`;
export const pdfPath = (slug: string) => `${slug}/${slug}.pdf`;
/** Morceau n (base 1) d'un PDF trop lourd pour un seul fichier. */
export const pdfPartPath = (slug: string, part: number) => `${slug}/${slug}.part-${part}.pdf`;
/** Toutes les destinations possibles du PDF : fichier unique, ou morceaux. */
export const pdfUploadPaths = (slug: string) => [
  pdfPath(slug),
  ...Array.from({ length: MAX_PDF_PARTS }, (_, i) => pdfPartPath(slug, i + 1)),
];

/** Ajoute un paramètre de version pour invalider les caches si un slug est réutilisé. */
export function withVersion(url: string, version: string | number): string {
  return `${url}${url.includes("?") ? "&" : "?"}v=${version}`;
}

/**
 * `pdf_url` d'un PDF en morceaux : l'URL habituelle, plus `parts=<nombre>`
 * (aucune colonne supplémentaire en base).
 */
export function withPdfParts(pdfUrl: string, parts: number): string {
  return parts > 1 ? `${pdfUrl}${pdfUrl.includes("?") ? "&" : "?"}parts=${parts}` : pdfUrl;
}

/** URLs à télécharger pour obtenir le PDF : une seule, ou une par morceau, dans l'ordre. */
export function pdfDownloadUrls(pdfUrl: string, slug: string): string[] {
  const parts = Number(/[?&]parts=(\d+)/.exec(pdfUrl)?.[1] ?? 1);
  // Le relais Cloudflare rassemble lui-même les morceaux : un seul lien suffit.
  const joined = !pdfUrl.includes("/api/dev-storage/");
  if (parts <= 1 || joined) return [pdfDownloadUrl(pdfUrl, slug)];
  return Array.from({ length: parts }, (_, i) => pdfUrl.replace(/\.pdf(?=\?)/, `.part-${i + 1}.pdf`));
}

/**
 * URL qui force le téléchargement avec un nom de fichier propre.
 * Le relais Cloudflare accepte `?download=<nom>`
 * (en-tête Content-Disposition).
 */
export function pdfDownloadUrl(pdfUrl: string, slug: string): string {
  if (pdfUrl.includes("/api/dev-storage/")) return pdfUrl;
  return `${pdfUrl}${pdfUrl.includes("?") ? "&" : "?"}download=${encodeURIComponent(`${slug}.pdf`)}`;
}
