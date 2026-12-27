import { reviewedMinutes } from './reviewed-minutes';
import { catalogMinutes } from './device-minutes';
import { catalogAllowances } from './catalog-allowances';
import { isBulkWire } from './bulk-wire';

type Part = { id?: string; name?: string; manufacturer?: string; model?: string; sku?: string; category?: string };
const normalize = (v = '') => v.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const partKey = (p: Part) => [p.manufacturer, p.sku || p.model || p.name].map(normalize).join('|');

// Recognized products from the earlier zero-time review must stay out of
// history-based labor guesses, even when their new allowance is still zero.
export function reviewedDeviceMinutes(product: Part) {
  const key = partKey(product);
  const reviewed = reviewedMinutes[key];
  const updated = catalogAllowances[key];
  return reviewed && updated ? ([updated[1], updated[2]] as const) : reviewed;
}

function allowance(installMinutes: number, programmingMinutes: number) {
  return {
    laborHoursPerUnit: Math.round(((installMinutes + programmingMinutes) * 100) / 60) / 100,
    deviceLabor: { installMinutes, programmingMinutes },
  };
}

// Use on a NEW selection only. The price list can have an imported duration,
// the previous zero-item review, or an already updated duration. Match exact
// parts and known totals only. Never guess a split from a product family.
export function effectiveCatalogLabor(product: Part, hours: number, preserveZero = false) {
  const unchanged = { laborHoursPerUnit: hours, deviceLabor: undefined };
  if (!Number.isFinite(hours) || hours < 0 || hours > 100 || !(product.sku || product.manufacturer || product.model))
    return unchanged;
  if (isBulkWire({ ...product, name: product.name ?? '' }))
    return { laborHoursPerUnit: 0, deviceLabor: undefined };

  const key = partKey(product);
  const reviewed = reviewedMinutes[key];
  const update = catalogAllowances[key];
  if (!hours) {
    // A deliberate zero on a quote (supply only, bundled, or excluded)
    // must never turn back into billable work.
    if (preserveZero || !reviewed) return allowance(0, 0);
    return update ? allowance(update[1], update[2]) : allowance(...reviewed);
  }
  // Allow either hundredths-of-an-hour catalog precision or the original
  // fractional hours. Keep unusual overrides and sub-minute placeholders.
  const matches = (minutes: number) => Math.abs(hours * 60 - minutes) <= 0.301;
  if (update && (matches(update[0]) || matches(update[1] + update[2])))
    return allowance(update[1], update[2]);
  const split = catalogMinutes[key] ?? reviewed;
  if (split && matches(split[0] + split[1])) return allowance(...split);

  const minutes = hours === 0.125 ? 7.5 : Math.round(hours * 60);
  if (!matches(minutes)) return unchanged;
  return { laborHoursPerUnit: hours, deviceLabor: { installMinutes: minutes, programmingMinutes: 0 } };
}

export function defaultCatalogHours(product: Part, hours: number) {
  return effectiveCatalogLabor(product, hours).laborHoursPerUnit;
}

export function deviceDefaults(product: Part, hours: number, preserveZero = false) {
  return effectiveCatalogLabor(product, hours, preserveZero).deviceLabor;
}
