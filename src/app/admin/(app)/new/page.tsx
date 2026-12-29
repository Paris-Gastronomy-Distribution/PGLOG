import type { Metadata } from "next";
import { NewCatalogFlow } from "@/components/admin/NewCatalogFlow";
import { getSiteUrl, isHosted } from "@/lib/site";

export const metadata: Metadata = { title: "Nouveau catalogue" };

export default function NewCatalogPage() {
  return <NewCatalogFlow siteHost={getSiteUrl().host} isLocal={!isHosted()} />;
}
