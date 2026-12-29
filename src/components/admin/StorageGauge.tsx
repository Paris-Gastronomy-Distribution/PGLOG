import { FREE_STORAGE_BYTES } from "@/lib/catalog-urls";
import { getStore } from "@/lib/store";

/** 96 000 000 → « 96 Mo », 1 250 000 000 → « 1,3 Go » (unités décimales, comme Cloudflare). */
function formatSize(bytes: number): string {
  if (bytes < 1e9) return `${Math.round(bytes / 1e6)} Mo`;
  return `${(bytes / 1e9).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Go`;
}

/** Place utilisée par tous les catalogues, sur les 10 Go gratuits. */
export async function StorageGauge() {
  // Simple information : une erreur de lecture ne doit pas bloquer l'accueil.
  const used = await getStore().usedBytes().catch(() => null);
  if (used === null) return null;

  const percent = Math.min(100, (used / FREE_STORAGE_BYTES) * 100);
  const almostFull = percent >= 80;
  return (
    <div className="mt-10 max-w-sm">
      <p className="flex justify-between text-[13px] text-slate">
        <span>Espace utilisé</span>
        <span className="font-semibold text-navy">
          {formatSize(used)} sur {formatSize(FREE_STORAGE_BYTES)}
        </span>
      </p>
      <div
        role="progressbar"
        aria-label="Espace utilisé"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        className="mt-2 h-1.5 overflow-hidden rounded-full bg-line"
      >
        <div className={`h-full rounded-full ${almostFull ? "bg-danger" : "bg-brand"}`} style={{ width: `${Math.max(1, percent)}%` }} />
      </div>
      <p className="mt-2 text-[13px] text-slate">
        {almostFull
          ? "Bientôt plein : au-delà de 10 Go, Cloudflare facture le stockage. Supprimez d'anciens catalogues."
          : "10 Go gratuits pour l'ensemble de vos catalogues, 500 Mo maximum par PDF."}
      </p>
    </div>
  );
}
