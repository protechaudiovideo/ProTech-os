/**
 * Pickup Location 1/2 are locked to the active `pickup_location` dropdown
 * options. These helpers are pure: callers supply the active option values
 * (read from the dropdown settings at write time, never hardcoded).
 */
export const PICKUP_FIELDS = ["pickupLocation1", "pickupLocation2"] as const;
export type PickupField = typeof PICKUP_FIELDS[number];

export const PICKUP_FIELD_LABELS: Record<PickupField, string> = {
  pickupLocation1: "Pickup Location 1",
  pickupLocation2: "Pickup Location 2",
};

/** Machine-readable code on HTTP 400 bodies for a rejected pickup value. */
export const INVALID_PICKUP_LOCATION_CODE = "invalid_pickup_location";

/** Auto-fill spellings used when the dropdown lacks a matching option. */
export const ON_SITE_PICKUP = "On-site";
export const LOCKER_PICKUP = "Locker";

const key = (value: string) => value.trim().toLowerCase();

/**
 * Returns "" for an empty value, the official dropdown spelling for a
 * case/whitespace-insensitive match, or null when the value is not allowed.
 */
export function canonicalPickupLocation(value: string | null | undefined, allowed: readonly string[]): string | null {
  if (value === null || value === undefined || value.trim() === "") return "";
  const wanted = key(value);
  return allowed.find(option => key(option) === wanted) ?? null;
}

/** Official spelling of `fallback` from the dropdown, else `fallback` itself. */
export function officialPickupSpelling(fallback: string, allowed: readonly string[]): string {
  return canonicalPickupLocation(fallback, allowed) || fallback;
}

export function invalidPickupMessage(field: PickupField, value: string, allowed: readonly string[]): string {
  const options = allowed.length > 0 ? allowed.join(", ") : "(none configured)";
  return `${PICKUP_FIELD_LABELS[field]} "${value}" is not an allowed pickup location. ` +
    `Allowed options: ${options}. Leave it empty to clear it.`;
}

export interface PickupValidationError {
  field: PickupField;
  value: string;
  message: string;
  allowedOptions: string[];
}

/**
 * Validates and canonicalizes the pickup fields present in `data` in place.
 * Fields that are absent are untouched. When `stored` is given (an update),
 * a value equal (ignoring case/whitespace) to the stored value is kept
 * exactly as stored, so items with older nonstandard values stay editable.
 */
export function applyPickupRules(
  data: Record<string, unknown>,
  allowed: readonly string[],
  stored?: Partial<Record<PickupField, string | null | undefined>> | null,
): PickupValidationError | null {
  for (const field of PICKUP_FIELDS) {
    if (!(field in data) || data[field] === undefined) continue;
    const raw = data[field] === null ? "" : String(data[field]);
    if (raw.trim() === "") { data[field] = ""; continue; }
    const current = stored?.[field];
    if (stored && current !== null && current !== undefined && key(current) === key(raw)) {
      data[field] = current;
      continue;
    }
    const canonical = canonicalPickupLocation(raw, allowed);
    if (canonical === null) {
      return {
        field,
        value: raw,
        message: invalidPickupMessage(field, raw, allowed),
        allowedOptions: [...allowed],
      };
    }
    data[field] = canonical;
  }
  return null;
}

/**
 * Import variant: unknown values become empty instead of failing. Returns
 * the rejected entries so the caller can log them.
 */
export function sanitizeImportedPickups(
  data: Record<string, unknown>,
  allowed: readonly string[],
): Array<{ field: PickupField; value: string }> {
  const dropped: Array<{ field: PickupField; value: string }> = [];
  for (const field of PICKUP_FIELDS) {
    if (!(field in data) || data[field] === undefined || data[field] === null) continue;
    const raw = String(data[field]);
    const canonical = canonicalPickupLocation(raw, allowed);
    if (canonical === null) {
      dropped.push({ field, value: raw });
      data[field] = "";
    } else {
      data[field] = canonical;
    }
  }
  return dropped;
}
