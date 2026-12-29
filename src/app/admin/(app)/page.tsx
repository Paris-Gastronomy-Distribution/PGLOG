import { Suspense } from "react";
import { CatalogList } from "@/components/admin/CatalogList";
import { Greeting } from "@/components/admin/Greeting";
import { StorageGauge } from "@/components/admin/StorageGauge";
import { toAdminCatalog } from "@/lib/catalogs";
import { getStore } from "@/lib/store";

export default async function AdminHome() {
  const rows = await getStore().list();
  const catalogs = rows.map(toAdminCatalog);

  return (
    <>
      <div className="mb-10">
        <Greeting withDate className="text-[30px] leading-tight font-bold tracking-tight text-navy sm:text-[34px]" />
      </div>
      <CatalogList catalogs={catalogs} />
      <Suspense>
        <StorageGauge />
      </Suspense>
    </>
  );
}
