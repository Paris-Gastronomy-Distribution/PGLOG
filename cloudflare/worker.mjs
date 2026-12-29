/**
 * Relais entre le site et le stockage Cloudflare R2 :
 *   GET    /{slug}/{fichier}   lecture publique (?download=nom, ?parts=n)
 *   PUT    /{slug}/{fichier}   envoi, avec une signature du site
 *   DELETE /{slug}/            vide un dossier, avec une signature du site
 *
 * Signature : HMAC-SHA256 de « méthode\nchemin\nexpiration » avec le secret
 * SIGNING_SECRET (même valeur que R2_SIGNING_SECRET côté site, voir src/lib/store/r2.ts).
 */

const TYPES = { webp: "image/webp", jpg: "image/jpeg", pdf: "application/pdf" };
const SLUG = "[a-z0-9]+(?:-[a-z0-9]+)*";
const FILE = new RegExp(`^/(${SLUG}/[a-z0-9.-]+\\.(webp|jpg|pdf))$`);
const FOLDER = new RegExp(`^/(${SLUG}/)$`);
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_PARTS = 20; // 500 Mo en morceaux de 25 Mo (voir src/lib/catalog-urls.ts)

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, PUT",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

const reply = (status, text) => new Response(text, { status, headers: { ...CORS, "cache-control": "no-store" } });

async function isSigned(req, url, secret) {
  const exp = url.searchParams.get("exp") ?? "";
  const sig = url.searchParams.get("sig") ?? "";
  if (!secret || !/^\d+$/.test(exp) || Number(exp) * 1000 < Date.now() || !/^[0-9a-f]{64}$/.test(sig)) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const bytes = Uint8Array.from(sig.match(/../g), (h) => parseInt(h, 16));
  return crypto.subtle.verify("HMAC", key, bytes, enc.encode(`${req.method}\n${url.pathname}\n${exp}`));
}

function fileHeaders(url, type) {
  const headers = new Headers({
    ...CORS,
    "content-type": type,
    // Les URLs sont versionnées (?v=) : le navigateur peut garder les fichiers.
    "cache-control": "public, max-age=604800",
    "x-content-type-options": "nosniff",
  });
  const name = url.searchParams.get("download");
  if (name && /^[a-z0-9.-]+$/.test(name)) headers.set("content-disposition", `attachment; filename="${name}"`);
  return headers;
}

/** PDF stocké en morceaux : envoyé comme un seul fichier. */
async function readParts(req, env, url, key, count, ctx) {
  const keys = Array.from({ length: count }, (_, i) => key.replace(/\.pdf$/, `.part-${i + 1}.pdf`));
  const heads = await Promise.all(keys.map((k) => env.FILES.head(k)));
  if (heads.some((h) => !h)) return reply(404, "Introuvable");
  const size = heads.reduce((sum, h) => sum + h.size, 0);
  const headers = fileHeaders(url, TYPES.pdf);
  if (req.method === "HEAD") {
    headers.set("content-length", String(size));
    return new Response(null, { headers });
  }
  const { readable, writable } = new FixedLengthStream(size);
  const copy = async () => {
    try {
      for (const k of keys) {
        const part = await env.FILES.get(k);
        if (!part) throw new Error(`Morceau manquant : ${k}`);
        await part.body.pipeTo(writable, { preventClose: true });
      }
      await writable.close();
    } catch (err) {
      await writable.abort(err).catch(() => undefined);
    }
  };
  ctx.waitUntil(copy());
  return new Response(readable, { headers });
}

async function read(req, env, url, key, type, ctx) {
  const parts = Number(url.searchParams.get("parts") ?? 1);
  if (type === TYPES.pdf && Number.isInteger(parts) && parts > 1 && parts <= MAX_PARTS) {
    return readParts(req, env, url, key, parts, ctx);
  }
  const object = req.method === "HEAD" ? await env.FILES.head(key) : await env.FILES.get(key, { onlyIf: req.headers });
  if (!object) return reply(404, "Introuvable");
  const headers = fileHeaders(url, type);
  headers.set("etag", object.httpEtag);
  if (req.method === "HEAD") {
    headers.set("content-length", String(object.size));
    return new Response(null, { headers });
  }
  return "body" in object ? new Response(object.body, { headers }) : new Response(null, { status: 304, headers });
}

async function purge(env, prefix) {
  for (;;) {
    const { objects, truncated } = await env.FILES.list({ prefix, limit: 1000 });
    if (objects.length > 0) await env.FILES.delete(objects.map((o) => o.key));
    if (!truncated) return;
  }
}

const worker = {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    const file = FILE.exec(url.pathname);
    if (req.method === "GET" || req.method === "HEAD") {
      return file ? read(req, env, url, file[1], TYPES[file[2]], ctx) : reply(404, "Introuvable");
    }

    if (req.method === "PUT" && file) {
      if (!(await isSigned(req, url, env.SIGNING_SECRET))) return reply(403, "Signature invalide");
      const size = Number(req.headers.get("content-length") ?? 0);
      if (!req.body || !(size > 0) || size > MAX_BYTES) return reply(413, "Taille de fichier invalide");
      await env.FILES.put(file[1], req.body, { httpMetadata: { contentType: TYPES[file[2]] } });
      return reply(200, "OK");
    }

    const folder = FOLDER.exec(url.pathname);
    if (req.method === "DELETE" && folder) {
      if (!(await isSigned(req, url, env.SIGNING_SECRET))) return reply(403, "Signature invalide");
      await purge(env, folder[1]);
      return reply(200, "OK");
    }
    return reply(405, "Méthode refusée");
  },
};

export default worker;
