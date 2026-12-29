import "server-only";
import { isHosted } from "../site";
import { createCloudflareStore } from "./cloudflare-store";
import { createLocalStore } from "./local-store";
import type { CatalogStore } from "./types";

/**
 * En ligne : base D1 et stockage R2 de Cloudflare. Sur votre ordinateur
 * (npm run dev), stockage local sur le disque pour pouvoir tout tester.
 */
export function getStore(): CatalogStore {
  return isHosted() ? createCloudflareStore() : createLocalStore();
}
