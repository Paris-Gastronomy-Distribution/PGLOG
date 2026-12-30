import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { CatalogRow } from "../types";
import { createR2Uploads } from "./r2";
import { StoreError, type CatalogPatch, type CatalogStore, type NewCatalog } from "./types";

/** Sous-ensemble des API Cloudflare utilisées ici (liaisons de wrangler.jsonc). */
interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
interface FilesBucket {
  list(options: { prefix?: string; limit: number; cursor?: string }): Promise<{
    objects: { key: string; size: number }[];
    truncated: boolean;
    cursor?: string;
  }>;
  delete(keys: string[]): Promise<void>;
}

declare global {
  interface CloudflareEnv {
    DB: { prepare(sql: string): D1Statement };
    FILES: FilesBucket;
  }
}

/** SQLite n'a pas de booléens : 0 / 1 en base. */
type DbRow = Omit<CatalogRow, "allow_download" | "is_active" | "toc"> & {
  allow_download: number;
  is_active: number;
  toc?: string | null;
};

const fromDb = (row: DbRow): CatalogRow => ({
  ...row,
  allow_download: row.allow_download === 1,
  is_active: row.is_active === 1,
  toc: row.toc ? (JSON.parse(row.toc) as CatalogRow["toc"]) : null,
});
const toDb = (value: unknown) =>
  typeof value === "boolean" ? Number(value) : Array.isArray(value) ? JSON.stringify(value) : (value ?? null);

const PATCHABLE = ["title", "description", "accent_color", "allow_download", "pdf_url", "is_active", "toc"] as const;

/** Fiches dans la base D1, fichiers dans R2 (voir cloudflare/schema.sql et cloudflare/worker.mjs). */
export function createCloudflareStore(): CatalogStore {
  const { env } = getCloudflareContext();
  const uploads = createR2Uploads();

  async function attempt<T>(what: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (err instanceof StoreError) throw err;
      console.error(what, err);
      throw new StoreError(`${what}. Réessayez dans un instant.`);
    }
  }

  const findBy = (column: "id" | "slug", value: string) =>
    attempt("Lecture du catalogue impossible", async () => {
      const row = await env.DB.prepare(`select * from catalogs where ${column} = ?`).bind(value).first<DbRow>();
      return row ? fromDb(row) : null;
    });

  const purgeFiles = (slug: string) =>
    attempt("Suppression des fichiers impossible", async () => {
      for (;;) {
        const { objects, truncated } = await env.FILES.list({ prefix: `${slug}/`, limit: 1000 });
        if (objects.length > 0) await env.FILES.delete(objects.map((o) => o.key));
        if (!truncated) return;
      }
    });

  return {
    kind: "cloudflare",

    list: () =>
      attempt("Lecture des catalogues impossible", async () => {
        const { results } = await env.DB.prepare("select * from catalogs order by created_at desc").all<DbRow>();
        return results.map(fromDb);
      }),

    getBySlug: (slug) => findBy("slug", slug),
    getById: (id) => findBy("id", id),
    slugExists: async (slug) => (await findBy("slug", slug)) !== null,

    insert: (row: NewCatalog) =>
      attempt("Enregistrement impossible", async () => {
        const created = { ...row, id: crypto.randomUUID(), is_active: true, created_at: new Date().toISOString() };
        const columns = Object.keys(created);
        try {
          await env.DB.prepare(`insert into catalogs (${columns.join(", ")}) values (${columns.map(() => "?").join(", ")})`)
            .bind(...Object.values(created).map(toDb))
            .run();
        } catch (err) {
          if (/UNIQUE constraint failed/i.test(String(err))) {
            throw new StoreError("Ce lien est déjà utilisé par un autre catalogue.");
          }
          throw err;
        }
        return created;
      }),

    update: (id, patch: CatalogPatch) =>
      attempt("Modification impossible", async () => {
        const columns = PATCHABLE.filter((c) => patch[c] !== undefined);
        const row = await env.DB.prepare(`update catalogs set ${columns.map((c) => `${c} = ?`).join(", ")} where id = ? returning *`)
          .bind(...columns.map((c) => toDb(patch[c])), id)
          .first<DbRow>();
        if (!row) throw new StoreError("Catalogue introuvable.");
        return fromDb(row);
      }),

    async remove(id) {
      const row = await findBy("id", id);
      if (!row) return null;
      await purgeFiles(row.slug);
      await attempt("Suppression impossible", () => env.DB.prepare("delete from catalogs where id = ?").bind(id).run());
      return row;
    },

    purgeFiles,
    createUploadTargets: async (paths) => paths.map((path) => ({ path, url: uploads.uploadUrl(path) })),
    publicUrl: uploads.publicUrl,

    usedBytes: () =>
      attempt("Lecture du stockage impossible", async () => {
        let total = 0;
        let cursor: string | undefined;
        do {
          const page = await env.FILES.list({ limit: 1000, cursor });
          for (const o of page.objects) total += o.size;
          cursor = page.truncated ? page.cursor : undefined;
        } while (cursor);
        return total;
      }),
  };
}
