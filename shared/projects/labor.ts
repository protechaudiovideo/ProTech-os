import { isDroppedItem, type DroppedItemFields } from './item-visibility';

type LaborItem = DroppedItemFields & {
  itemName?: string | null;
  qtyInstalled?: number | null;
  prewireHoursPerUnit?: number | null;
  installHoursPerUnit?: number | null;
  programmingHoursPerUnit?: number | null;
};

export function laborQuantity(item: LaborItem, planned = false) {
  if (item.itemName?.startsWith('[Add ') || isDroppedItem(item) ||
      item.lastUpdatedStatus1?.trim().toLowerCase() === 'returned') return 0;
  const required = item.qtyRequired ?? 0;
  return Math.max(0, planned ? required : item.qtyInstalled ?? (item.installed === 'Yes' ? required : 0));
}

// Sum unrounded line estimates. A blank rate is unknown, while an explicit zero
// means this activity isn't needed. Partial estimates show the known subtotal.
function summarize(items: readonly LaborItem[], planned: boolean) {
  // Prewire is optional. Its absence does not invalidate a two-trade estimate.
  let prewire: number | undefined;
  let install = 0, programming = 0, missingItems = 0;
  let hasInstall = false, hasProgramming = false;
  for (const item of items) {
    const quantity = laborQuantity(item, planned);
    if (!quantity) continue;
    const { installHoursPerUnit: i, programmingHoursPerUnit: p } = item;
    if (item.prewireHoursPerUnit != null) prewire = (prewire ?? 0) + item.prewireHoursPerUnit * quantity;
    if (i == null || p == null) missingItems++;
    if (i != null) { hasInstall = true; install += i * quantity; }
    if (p != null) { hasProgramming = true; programming += p * quantity; }
  }
  const hours = (value: number, known: boolean) =>
    known || !missingItems ? Number(value.toFixed(6)) : null;
  return {
    ...(prewire != null && { prewireHours: Number(prewire.toFixed(6)) }),
    installHours: hours(install, hasInstall),
    programmingHours: hours(programming, hasProgramming),
    totalHours: hours(install + programming + (prewire ?? 0), hasInstall || hasProgramming || prewire != null),
    missingItems,
  };
}

export const laborSummary = (items: readonly LaborItem[]) => summarize(items, false);
export type AllowanceLabor = { installHours: number; programmingHours: number };
export function plannedLaborSummary(items: readonly LaborItem[], allowance?: AllowanceLabor) {
  if (!allowance || !(allowance.installHours || allowance.programmingHours)) return summarize(items, true);
  return summarize([...items, { qtyRequired: 1, installHoursPerUnit: allowance.installHours,
    programmingHoursPerUnit: allowance.programmingHours }], true);
}
