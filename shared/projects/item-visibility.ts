/**
 * PRO-303 option F: "dropped" item rows.
 *
 * A dropped row is a line that ended up with no quantity and was never acted
 * on (never ordered, never taken from the locker, no progress status, not
 * installed). The project page, the Devices view and every counter hide these
 * rows. Item APIs, MCP tools and exports still return them.
 *
 * Anything with real progress (ordered, couriered, in transit, staples,
 * inventory, locker, van, onsite, client supplied, returned, installed) is
 * never dropped, even at qty 0. Returned rows have their own existing rule.
 *
 * A null qtyRequired is treated as NOT dropped, because production data
 * cannot be checked from here to confirm null never occurs.
 */

export interface DroppedItemFields {
  qtyRequired?: number | null;
  qtyOrdered?: number | null;
  qtyFromLocker?: number | null;
  lastUpdatedStatus1?: string | null;
  installed?: string | null;
}

export const DROPPED_ITEM_STATUSES = ["", "-", "- -", "not ordered"] as const;

const isZeroOrNull = (value: number | null | undefined) =>
  value === null || value === undefined || Number(value) === 0;

export function isDroppedItem(item: DroppedItemFields): boolean {
  if (item.qtyRequired === null || item.qtyRequired === undefined) return false;
  const required = Number(item.qtyRequired);
  if (!Number.isFinite(required) || required > 0) return false;
  if (!isZeroOrNull(item.qtyOrdered)) return false;
  if (!isZeroOrNull(item.qtyFromLocker)) return false;
  const status = (item.lastUpdatedStatus1 ?? "").trim().toLowerCase();
  if (!(DROPPED_ITEM_STATUSES as readonly string[]).includes(status)) return false;
  if (item.installed === "Yes") return false;
  return true;
}

/**
 * The same rule as isDroppedItem, as a SQL condition on the items table
 * aliased as `i`. Keep both in lockstep.
 */
export const DROPPED_ITEM_SQL = `(i.qty_required IS NOT NULL AND i.qty_required <= 0`
  + ` AND COALESCE(i.qty_ordered, 0) = 0`
  + ` AND COALESCE(i.qty_from_locker, 0) = 0`
  + ` AND LOWER(TRIM(COALESCE(i.last_updated_status_1, ''))) IN ('', '-', '- -', 'not ordered')`
  + ` AND COALESCE(i.installed, 'No') != 'Yes')`;

/** Rows counted by project counters: not Returned and not dropped. */
export const COUNTED_ITEM_SQL = `(LOWER(COALESCE(i.last_updated_status_1, '')) != 'returned' AND NOT ${DROPPED_ITEM_SQL})`;

/**
 * UI list filter: removes placeholder "[Add ..." rows and dropped rows.
 * droppedCount counts only dropped rows (placeholders are not reported).
 */
export function visibleProjectItems<T extends DroppedItemFields & { itemName?: string | null }>(
  items: readonly T[],
): { visible: T[]; droppedCount: number } {
  const visible: T[] = [];
  let droppedCount = 0;
  for (const item of items) {
    if (item.itemName?.startsWith("[Add ")) continue;
    if (isDroppedItem(item)) { droppedCount++; continue; }
    visible.push(item);
  }
  return { visible, droppedCount };
}
