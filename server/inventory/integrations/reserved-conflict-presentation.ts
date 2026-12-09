import type { Item } from "@shared/schema/inventory";

export const STOCK_CONFLICT_TITLE = "Stock conflict";
export const MOUNT_CONFLICT_TITLE = "Needs mount / stock conflict";
export type MountEvidence = { field: "category" | "tags"; value: string } | null;

// Exact existing field values only. A product name never participates.
export function mountEvidence(item: Pick<Item, "category" | "tags">): MountEvidence {
  if (item.category.toLowerCase() === "mount") return { field: "category", value: item.category };
  const tag = item.tags?.find(value => value.toLowerCase() === "mount");
  return tag === undefined ? null : { field: "tags", value: tag };
}

export function conflictTitle(evidence: MountEvidence[]) {
  return evidence.some(Boolean) ? MOUNT_CONFLICT_TITLE : STOCK_CONFLICT_TITLE;
}

export function plainLabel(value: string) {
  return value.replace(/<[^>]*>/g, "").replace(/[<>\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}
