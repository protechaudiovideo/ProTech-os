import { reviewedMinutes } from './reviewed-minutes';
import { catalogMinutes } from './device-minutes';
import { isBulkWire } from './bulk-wire';

type Part = { id?: string; name?: string; manufacturer?: string; model?: string; sku?: string; category?: string };
const normalize = (v = '') => v.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const partKey = (p: Part) => [p.manufacturer,p.sku || p.model || p.name].map(normalize).join('|');

// A zero in the source list is different from an explicit zero on
// a reviewed quote. Look up defaults only for a new catalog selection.
export function reviewedDeviceMinutes(product: Part) {
  return reviewedMinutes[partKey(product)];
}

export function defaultCatalogHours(product: Part, hours: number) {
  const value = hours === 0 && reviewedDeviceMinutes(product);
  return value ? Math.round((value[0] + value[1]) * 100 / 60) / 100 : hours;
}

// The catalog owns the total. Use a role split only on a matching part and
// matching duration. A local change cannot silently inherit an older split.
export function deviceDefaults(product: Part, hours: number, preserveZero = false) {
  if (!Number.isFinite(hours) || hours < 0 || hours > 100 || !(product.sku || product.manufacturer || product.model) ||
    isBulkWire({ ...product, name: product.name ?? '' })) return;
  const minutes = hours === 0.125 ? 7.5 : Math.round(hours * 60);
  // Preserve sub-minute placeholders and unusual manual entries exactly.
  if (Math.abs(hours * 60 - minutes) > 0.301) return;
  const key = partKey(product);
  const missing = reviewedMinutes[key];
  if (!hours && !preserveZero && missing)
    return { installMinutes: missing[0], programmingMinutes: missing[1] };
  const split = catalogMinutes[key] ?? missing;
  if (split && split[0] + split[1] === minutes)
    return { installMinutes: split[0], programmingMinutes: split[1] };
  return { installMinutes: minutes, programmingMinutes: 0 };
}
