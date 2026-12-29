// Equipment line status vocabulary (plan 5.1, SPN-040): the SOP list from the Projects equipment-status page.
// Statuses are stored as text in projects.items.last_updated_status_1 and offered from the editable "status"
// dropdown. "NextFab" is the display name of the stored value "Staples" (the storage moved to NextFab in
// Dec 2026): stored values stay "Staples" so package sync, Inventory and copied Replit data keep working,
// and "NextFab" typed by a person or a bot is stored as "Staples".
// "Installed" is not a status: it is the separate installed flag (and qty_installed), set only by a person.

export const EQUIPMENT_STATUSES = [
  { value: 'Not Ordered', label: 'Not Ordered', color: 'gray' },
  { value: 'Client Supplied', label: 'Client Supplied', color: 'teal' },
  { value: 'Ordered', label: 'Ordered', color: 'amber' },
  { value: 'Couriered', label: 'Couriered', color: 'orange' },
  { value: 'In Transit', label: 'In Transit', color: 'yellow' },
  { value: 'Staples', label: 'NextFab', color: 'blue' },
  { value: 'Inventory', label: 'Inventory', color: 'indigo' },
  { value: 'Locker', label: 'Locker', color: 'violet' },
  { value: 'Returned', label: 'Returned', color: 'red' },
  { value: 'Van', label: 'Van', color: 'cyan' },
  { value: 'Onsite', label: 'Onsite', color: 'green' },
] as const;

export type EquipmentStatusValue = (typeof EQUIPMENT_STATUSES)[number]['value'];

// Legacy lists can name a place or a shipment without recording how many
// units were there. Purchasing and field checks must recognize the same labels.
const equipmentKey = (value?: string | null) => (value ?? '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
const coveredLocations = new Set([
  'installed', 'staged', 'delivered', 'received', 'inventory', 'locker', 'staples',
  'nextfab', 'next fab', 'van', 'onsite', 'on site',
]);
const deliveryLabels = new Set(['ordered', 'couriered', 'in transit']);

export const isCoveredEquipmentStatus = (value?: string | null) => coveredLocations.has(equipmentKey(value));
export const isDeliveryStatus = (value?: string | null) => deliveryLabels.has(equipmentKey(value));
export const isClientSupplied = (status?: string | null, who?: string | null) =>
  /^(?:(?:client|customer) (?:supplied|provided)|(?:provided|supplied) by (?:client|customer))$/.test(equipmentKey(status)) ||
  /client|\bcustomer\b/i.test(who ?? '');

/** Matches the delivery exclusions in the equipment editor, including imported spellings. */
export function canStageItem(item: { lastUpdatedStatus1?: string | null; whoSuppliesItem?: string | null }): boolean {
  return !isClientSupplied(item.lastUpdatedStatus1, item.whoSuppliesItem) &&
    !['couriered', 'on site', 'onsite', 'returned'].includes(equipmentKey(item.lastUpdatedStatus1));
}

/** A bulk action must not move equipment already taken, staged or installed back into storage. */
export function isStageTarget(item: {
  lastUpdatedStatus1?: string | null; whoSuppliesItem?: string | null;
  inBinReady?: string | null; installed?: string | null;
}): boolean {
  return canStageItem(item) && !['yes', 'taken'].includes(equipmentKey(item.inBinReady)) &&
    equipmentKey(item.installed) !== 'yes' && !['van', 'installed'].includes(equipmentKey(item.lastUpdatedStatus1));
}

export function needsLockerConfirmation(item: { pickupLocation1?: string | null }): boolean {
  const pickup = item.pickupLocation1?.trim().toLowerCase();
  return !!pickup && pickup !== 'locker';
}

/** Stored value → display label for the few values whose name changed. */
export const STATUS_DISPLAY_LABELS: Readonly<Record<string, string>> = { staples: 'NextFab' };
/** Typed/display label → stored value. */
export const STATUS_STORED_ALIASES: Readonly<Record<string, string>> = { nextfab: 'Staples', 'next fab': 'Staples' };

/** The label to show for a stored status ("Staples" → "NextFab"); other values are shown as stored. */
export function equipmentStatusLabel(value: string | null | undefined): string {
  const v = (value ?? '').trim();
  return STATUS_DISPLAY_LABELS[v.toLowerCase()] ?? v;
}

/** The value to store for a status a person or bot sent ("NextFab" → "Staples"). */
export function normalizeEquipmentStatus(value: string): string;
export function normalizeEquipmentStatus(value: string | null | undefined): string | null | undefined;
export function normalizeEquipmentStatus(value: string | null | undefined) {
  if (typeof value !== 'string') return value;
  return STATUS_STORED_ALIASES[value.trim().toLowerCase()] ?? value;
}

/** Staged / installed values that only a person may set (plan principle 4, SPN-041). */
export const HUMAN_ONLY_ITEM_FIELDS = ['inBinReady', 'installed', 'qtyStaged', 'qtyInstalled'] as const;
export const HUMAN_REQUIRED_CODE = 'human_required';

/** True when this change would mark a line (or part of it) Staged or Installed. */
export function marksStagedOrInstalled(change: Record<string, unknown>, before?: Record<string, unknown> | null): boolean {
  const yes = (v: unknown) => typeof v === 'string' && v.trim().toLowerCase() === 'yes';
  if (yes(change.inBinReady) && !yes(before?.inBinReady)) return true;
  if (yes(change.installed) && !yes(before?.installed)) return true;
  for (const k of ['qtyStaged', 'qtyInstalled'] as const) {
    if (change[k] !== undefined && change[k] !== null && Number(change[k]) !== Number(before?.[k] ?? 0)) return true;
  }
  return false;
}
