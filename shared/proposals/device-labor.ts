import { catalogMinutes } from './device-minutes';
import { isBulkWire } from './bulk-wire';

type Part = { id?: string; name?: string; manufacturer?: string; model?: string; sku?: string; category?: string };
const normalize = (v = '') => v.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const partKey = (p: Part) => [p.manufacturer,p.sku || p.model || p.name].map(normalize).join('|');

// Unrated parts only. Exact-model prior installations or like-for-like
// product family allowances. Never apply a speculative price by name search.
const provisional: Record<string, readonly [number, number]> = {
  'control4|bond bridge driver': [0,20],
  'control4|epson universal projector driver': [0,20],
  'control4|blackwire deisgns': [0,20],
  'control4|sony universal projector driver': [0,20],
  'control4|tuya driver': [0,20],
  'unifi|uvc-g6-dome-w': [45,0],
  'unifi|up-siren-poe': [15,0],
  'ring|7g-b0f7tfnld1': [45,0],
  'ring|retrofit kit with 5-piece alarm bundle': [60,0],
  'dsc|powerg wireless magnetic contact, 915mhz': [5,0],
  'honeywell|5800rp wireless repeater': [30,0],
  'hitron|moca 2.5 adapter (2-pack)': [30,0],
  'kiwee|moca 2.5 adapter kit with 2.5g ethernet port and poe+ 30w for ethernet over coax': [15,0],
};

export function unpricedDeviceMinutes(product: Part) {
  return provisional[partKey(product)];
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
  const missing = provisional[key];
  if (!hours && !preserveZero && missing)
    return { installMinutes: missing[0], programmingMinutes: missing[1] };
  const split = catalogMinutes[key] ?? missing;
  if (split && split[0] + split[1] === minutes)
    return { installMinutes: split[0], programmingMinutes: split[1] };
  return { installMinutes: minutes, programmingMinutes: 0 };
}
