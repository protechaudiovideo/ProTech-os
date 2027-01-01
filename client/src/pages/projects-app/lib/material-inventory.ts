import type { Item } from "@shared/schema/projects";

export type StageItem = Pick<Item,
  "id" | "itemName" | "inBinReady" | "pickupLocation1" | "lastUpdatedStatus1" | "whoSuppliesItem"
> & { updatedAt: Date | string | null };

export function stageSnapshot(item: StageItem) {
  return {
    updatedAt: item.updatedAt,
    inBinReady: item.inBinReady ?? null,
    pickupLocation1: item.pickupLocation1 ?? null,
  };
}

// Pickup, ordered quantities and purchasing coverage do not select the source.
export const inventoryStatus = (value?: string | null) => value?.trim().toLowerCase() === "inventory";
export function mustUnstage(item: Pick<Item, "lastUpdatedStatus1" | "inBinReady">) {
  return item.inBinReady?.trim().toLowerCase() === "yes" && !inventoryStatus(item.lastUpdatedStatus1);
}
export const unstageFirst = "Unstage the item before choosing Inventory.";

export function inventoryChoice(enabled: boolean, blocked: boolean) {
  return blocked ? "Inventory · Unstage first" : enabled ? "Inventory · Reserve stock" : "Inventory";
}

export function materialError(error: unknown, fallback = "Refresh the list and check the item before retrying.") {
  if (error instanceof Error) {
    try {
      const { message } = JSON.parse(error.message.replace(/^\d+: /, ""));
      if (typeof message === "string" && message.trim()) return message;
    } catch { /* A network error can leave the result uncertain. */ }
  }
  return fallback;
}
