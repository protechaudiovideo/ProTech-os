import { z } from "zod";

// Inventory links only to an existing core.products row. No catalog pricing or private
// details are needed to show stock. Keep item.name unchanged for deduction matching.
export type InventoryCatalogProduct = {
  id: string;
  name: string;
  brand: string | null;
  model: string | null;
  sku: string | null;
  category: string | null;
  productUrl: string | null;
  isActive: boolean;
};

export type InventoryCatalog =
  | { status: "linked"; source: "exact" | "manual"; product: InventoryCatalogProduct }
  | { status: "suggested"; source: "suggestion"; product: InventoryCatalogProduct }
  | { status: "standalone"; source: "dismissed"; product: null; dismissedCandidate?: InventoryCatalogProduct };

export const inventoryCatalogInput = z.object({
  productId: z.string().uuid().nullable(),
}).strict();

export const inventoryBrowseFilters = {
  productGroup: z.string().trim().min(1).max(120).optional(),
  area: z.enum(["stock", "selling", "incoming", "returns", "projects"]).optional(),
  catalogStatus: z.enum(["linked", "suggested", "standalone", "unmatched"]).optional(),
};
