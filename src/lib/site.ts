/** true en ligne sur Cloudflare (variable CLOUDFLARE_SITE de wrangler.jsonc), false sur votre ordinateur. */
export function isHosted(): boolean {
  return process.env.CLOUDFLARE_SITE === "1";
}

/**
 * URL publique du site (liens absolus des aperçus OG / Twitter, bouton
 * « copier le lien ») : NEXT_PUBLIC_SITE_URL, définie dans .env.production,
 * sinon localhost.
 */
export function getSiteUrl(): URL {
  const value = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (value && URL.canParse(value)) return new URL(value);
  return new URL(`http://localhost:${process.env.PORT ?? 3000}`);
}
