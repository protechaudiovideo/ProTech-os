// Never copy Inventory-owned text through imports, duplication or user writes.
export function withoutInventoryNote<T extends object>(input: T): T {
  const copy = { ...input } as T & { inventoryReservedNote?: unknown; inventory_reserved_note?: unknown };
  delete copy.inventoryReservedNote;
  delete copy.inventory_reserved_note;
  return copy;
}
