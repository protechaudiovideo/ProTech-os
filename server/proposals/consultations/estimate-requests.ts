import type { PendingProduct } from '@shared/estimating';
import type { DraftLine } from '@shared/schema/consultations';
import type { EstimatePass } from './estimate-ai';
import { contradictsPurchase } from './installation-ownership';

const fold = (value?: string) => (value || '').toLowerCase().replace(/[^a-z0-9+]/g, '');

// Catalog stock is not a substitute for equipment the installer
// expressly ordered to specification. A model label alone is insufficient.
export function quotedToOrder(item:PendingProduct) {
  return !!item.evidence && /\b(?:(?:built|made|cut|fabricated)[ -]to[ -](?:order|measure|size)|custom[ -](?:sized|built|fabricated)|requires? (?:a )?(?:factory|supplier|dealer|manufacturer) quote)\b/i.test(item.evidence);
}

// This only reconciles an outstanding lookup with *already verified* equipment.
// A search by itself is never a reason to add a device, infer a count or price it.
export function fulfillsRequest(item: PendingProduct, line: DraftLine) {
  const pair = /\(pair\)/i.test(line.name) && /\bpair of\b/i.test(item.evidence ?? '');
  if (
    quotedToOrder(item) || line.clientSupplied ||
    !line.priceCents ||
    !item.room ||
    fold(item.room) !== fold(line.room) ||
    !item.quantity ||
    (item.quantity !== line.quantity && !(pair && item.quantity === 2 && line.quantity === 1))
  )
    return false;
  if (item.productId) return item.productId === line.productId;
  if (item.sku)
    return (
      fold(item.sku) === fold(line.sku) && !!item.manufacturer && fold(item.manufacturer) === fold(line.manufacturer)
    );
  if (!item.evidence || contradictsPurchase(line, [item.evidence], item.room)) return false;
  if (
    line.sku === 'WP-BPP-24' &&
    /^wirepath (?:blank )?24[ -]port (?:keystone )?(?:patch )?panel$/i.test(item.query) &&
    /\b(?:24|twenty[ -]four)[ -]port\b/i.test(item.evidence) &&
    /\bwirepath\b/i.test(item.evidence)
  )
    return true;
  if (
    line.sku === 'B-660-EXT-444-40' &&
    /\bhdbaset\b/i.test(item.evidence) &&
    /\bextender\b/i.test(item.query) &&
    /\bhdbaset\b/i.test(item.query) &&
    !/\b(?:matrix|splitter|rack|[5-9]k|8k|fiber|[\d]+m|arc|ethernet|usb|cat5)\b/i.test(item.query)
  )
    return true;
  const words = (s: string): string[] =>
    s
      .toLowerCase()
      .replace(/\brack[ -]?mount(?:ed)?\b/g, 'rack mount')
      .replace(/\b(?:honeywell (?:home )?resideo|resideo honeywell(?: home)?)\b/g, 'resideo')
      .replace(/\b(?:u[ -]?biquiti uni[ -]?fi|uni[ -]?fi u[ -]?biquiti)\b/g, 'unifi')
      .replace(/\bpro[ -]series\b/g, 'proseries')
      .replace(/\bsound[ -]bar\b/g, 'soundbar')
      .replace(/\b(flood) sensor\b/g, '$1 detector')
      .replace(/\b(?:transmitter receiver|wireless|hdmi) (?=kit|flood|indoor|4k)/g, '')
      .replace(/\b(?:speakers|mounts|stakes)\b/g, (w) => w.slice(0, -1))
      .replace(/\b(inch(?:es)?|kit|series|pair|with|for|the|and)\b/g, ' ')
      .match(/[a-z0-9]+/g) ?? [];
  const label = [line.manufacturer, line.sku, line.model, line.name, line.category].join(' ');
  const terms = new Set(words(label));
  const query = words(item.query);
  const code = fold(line.sku);
  const matchesSku =
    code.length >= 4 &&
    /\d/.test(code) &&
    /[a-z]/.test(code) &&
    (fold(item.query) === code || fold(item.query) === fold(line.manufacturer) + code);
  if (matchesSku) return true;
  // Require every stated variant, size and color, and either a model or a
  // specific multiword family. An accessory doesn't fulfill its parent.
  const accessory =
    /\b(?:mount|bracket|stake|stand|adapter|driver|cover|case|charger|holder|cable|extension|extender|lens|strap|feet)\b/i;
  if (accessory.test(line.name) !== accessory.test(item.query)) return false;
  // A verified same-room purchase can fulfill an exact catalog name even
  // when that name has no brand or model number (for example Studio Soundbar).
  // Keep additional qualifiers, unresolved variants and other locations open.
  if (query.length >= 2 && fold(item.query) === fold(line.name) &&
      query.some(w => w.length >= 4 && words(item.evidence!).includes(w) && !words(item.room!).includes(w))) return true;
  if (!query.every((w) => terms.has(w))) return false;
  if (
    /\b(?:tv|display|television)\b/i.test(line.name) &&
    !/\bapple tv\b/i.test(line.name) &&
    !query.some((t) => /[a-z]/.test(t) && /\d/.test(t) && !/^[48]k$/.test(t))
  )
    return false;
  return (
    query.some((t) => /[a-z]/.test(t) && /\d/.test(t) && t.length >= 4) ||
    (query.length >= 3 && query.includes(words(line.manufacturer)[0] ?? ''))
  );
}

export function reconcileRequests(previous: PendingProduct[] | undefined, current: EstimatePass) {
  if (!previous?.length && !current.plan.pendingProducts?.length) return;
  const open = new Map<string, PendingProduct>();
  for (const item of [...(previous ?? []), ...(current.plan.pendingProducts ?? [])]) {
    if (current.plan.lines.some((line) => fulfillsRequest(item, line))) continue;
    const key = [fold(item.query), fold(item.room), item.quantity].join(':');
    const old = open.get(key);
    if (!old || (!old.evidence && item.evidence)) open.set(key, item);
  }
  const pending = [...open.values()];
  current.plan.pendingProducts = pending.length ? pending : undefined;
  current.searches = [...new Set(pending.filter(p => !quotedToOrder(p)).map((p) => p.query))];
  if (pending.length) current.plan.finished = false;
}
