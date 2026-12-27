import type { PendingProduct } from '@shared/estimating';
import type { DraftLine } from '@shared/schema/consultations';
import type { EstimatePass } from './estimate-ai';
import { conditionalPurchase, contradictsPurchase, spokenMeasures } from './installation-ownership';
import { normalizePart } from '@shared/proposals/catalogIdentity';

const fold = (value?: string) => (value || '').toLowerCase().replace(/[^a-z0-9+]/g, '');

// Catalog stock is not a substitute for equipment the installer
// expressly ordered to specification. A model label alone is insufficient.
export function quotedToOrder(item: Pick<PendingProduct, 'evidence'>) {
  return !!item.evidence && /\b(?:(?:built|made|cut|fabricated)[ -]to[ -](?:order|measure|size)|custom[ -](?:sized|built|fabricated)|requires? (?:a )?(?:factory|supplier|dealer|manufacturer) quote)\b/i.test(item.evidence);
}

// Keep conflicting counts and separately quoted work distinct at intake
// and after a correction. Repetition alone never authorizes another sale.
export function requestKey(item: Pick<PendingProduct, 'query' | 'room' | 'quantity' | 'evidence'>) {
  return JSON.stringify([normalizePart(item.query), normalizePart(item.room), item.quantity, quotedToOrder(item)]);
}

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

// Check entire room labels. For example, "Garden" is not evidence for "Den".
export function lookupLocation(room: string, text: string) {
  const phrase = (s: string) => ' ' + s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  return phrase(room).length > 2 && phrase(text).includes(phrase(room));
}

// A comparison or fit question can justify a lookup. Only a decision supports pricing.
export function purchaseLookup(item: Pick<PendingProduct, 'evidence'>) {
  return !!item.evidence && !quotedToOrder(item) && !conditionalPurchase.test(item.evidence) &&
    !/\?|\b(?:either|or|compare|comparing|alternatives?|undecided|deciding between|hold|rejected|current)\b/i.test(item.evidence);
}

// A catalog title can locate stock even when wording is incomplete. Only
// an independent purchase instruction for that entire title can price it.
// Preserve punctuation such as + and - and reject extra model qualifiers.
export function titleOrder(item: Pick<PendingProduct, 'evidence' | 'query'>) {
  if (!item.evidence || !purchaseLookup(item)) return;
  const text = normalizePart(item.evidence);
  const title = normalizePart(item.query);
  if (!title.includes(' ') || !/[a-z]/.test(title)) return;
  const [before, after, ...rest] = text.split(title);
  if (after == null || rest.length || !/\s$/.test(before) || !/^(?:\s|[.!]?$)/.test(after)) return;
  const prefix = before.replace(/^[\w '-]{1,32}:\s*/, '');
  const location = /^(?:in|for|at|to) (?:the )?(.+)$/;
  // The destination can come before the instruction or after the product.
  const end = after.replace(/[.!]$/, '').trim();
  const leading = /^(?:in|for|at|to) [^,]+?(?= (?:please )?(?:order|supply|provide|add|buy|include|install|quote) )/.exec(prefix);
  const parts = leading ? [leading[0],prefix.slice(leading[0].length+1)] : prefix.split(/,\s*/);
  if (parts.length > 2 || (parts.length === 2 && end)) return;
  const room = location.exec(parts.length === 2 ? parts[0] : end)?.[1];
  if (!room || /\b(?:and|plus|except|each|with|per)\b|[,&/]/.test(room)) return;
  const order = spokenMeasures(parts.at(-1)!).trim();
  const match = /^(?:please )?(?:order|supply|provide|add|buy|include|install|quote)(?: (an?|the|\d+))?(?: new)?$/.exec(order);
  if (!match) return;
  const quantity = /^\d+$/.test(match[1]) ? Number(match[1]) : 1;
  if (quantity > 0 && quantity <= 999) return { room, quantity, explicit: !!match[1] && match[1] !== 'the' };
}

export function titleCount(item: Pick<PendingProduct, 'room' | 'evidence' | 'query'>) {
  const order = titleOrder(item);
  return order && order.room === normalizePart(item.room) ? order.quantity : undefined;
}

export function orderedTitle(item: PendingProduct) {
  return !!item.quantity && titleCount(item) === item.quantity;
}

// Partial-word matches can refer to a different model (X9 vs X90, V2 vs V2+).
export function mentionsTitle(item: Pick<PendingProduct, 'query' | 'evidence'>) {
  const title = normalizePart(item.query);
  const text = normalizePart(item.evidence);
  if (!title) return false;
  const [before, after, ...rest] = text.split(title);
  return after != null && !rest.length && (!before || /[\s:,]$/.test(before)) &&
    /^(?:$|\s|[.!?,](?:\s|$))/.test(after);
}

const finishes = new Set(['white', 'black', 'silver', 'grey', 'gray', 'brown', 'oak', 'walnut', 'graphite', 'red', 'blue', 'green']);

// Stock numbers can repeat across brands. Check the qualifiers the buyer
// actually said. Never infer a model from a prefix or a similar family name.
export function compatibleLookup(
  item: Pick<PendingProduct, 'query' | 'evidence'>,
  product: { manufacturer: string; sku: string; name?: string; model?: string; category?: string },
) {
  if (!item.evidence || !purchaseLookup(item)) return false;
  if (normalizePart(item.query) === normalizePart(product.name) &&
      normalizePart(item.evidence).includes(normalizePart(item.query)) && !mentionsTitle(item)) return false;
  const label = [product.manufacturer, product.sku, product.model, product.name, product.category].join(' ');
  const codes = (text: string) => (text.toLowerCase().match(/\b[a-z][a-z0-9+-]*\d[a-z0-9+-]*\b/g) ?? [])
    .map(fold).filter(t => t.length >= 4);
  const spoken = codes(item.evidence);
  const named = codes(item.query).filter(t => spoken.includes(t));
  if (!named.length && spoken.length === 1 && !/[,;]|\b(?:and|plus|for|with)\b/i.test(item.evidence))
    named.push(spoken[0]);
  const models = new Set([...codes(label), fold(product.sku), fold(product.model)]);
  if (named.some(t => !models.has(t))) return false;
  const said = new Set(words(item.evidence));
  const terms = new Set(words(label));
  // A finish may appear only in the distributor code. An explicit finish
  // in the title or model always beats an abbreviated SKU suffix.
  const offered = new Set(words([product.name, product.model].join(' ')).filter(t => finishes.has(t)));
  if (!offered.size) {
    if (/[-_](?:WH|WHT)$/i.test(product.sku)) offered.add('white');
    if (/[-_](?:BK|BLK)$/i.test(product.sku)) offered.add('black');
  }
  for (const t of offered) terms.add(t);
  // The lookup can omit a finish from a simple spoken order. Do not
  // accidentally accept the opposing color as a focused correction.
  const colors = [...said].filter(t => finishes.has(t));
  if (colors.length === 1 && offered.size && !offered.has(colors[0]) &&
      !/[,;]|\b(?:and|plus|with|next to|beside|above|below)\b/i.test(item.evidence)) return false;
  return words(item.query).every(t => !said.has(t) || terms.has(t) || terms.has(t + 's'));
}

const allowanceTerms = new Set(['av','installation','install','miscellaneous','small','parts','materials','consumables','and','allowance']);

// This only reconciles an outstanding lookup with *already verified* equipment.
// A search by itself is never a reason to add a device, infer a count or price it.
export function fulfillsRequest(item: PendingProduct, line: DraftLine) {
  // S29/S30 covers a single installation allowance for the whole job.
  // It cannot satisfy a request for an individual accessory or a second fee.
  if (!item.room && item.quantity === 1 && item.evidence && purchaseLookup(item) &&
      line.sku === 'Parts & Materials' && line.quantity === 1 && !line.clientSupplied && line.priceCents > 0 &&
      /\b(?:whole|entire|once|single)\b/i.test(item.evidence) &&
      /\b(?:small|miscellaneous|installation) (?:installation )?parts\b/i.test(item.evidence) &&
      /\bparts\b/i.test(item.query) && /\ballowance\b/i.test(item.query) &&
      !/\b(?:second|additional|separate|extra|optional|by others|own|existing|supplied|waive|skip|without|cancel|omit|no|not)\b/i.test(item.evidence) &&
      item.query.toLowerCase().trim().split(/[\s&]+/).every(t => allowanceTerms.has(t))) return true;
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
  const priced = new Set(current.plan.lines.filter(l => !l.clientSupplied && l.priceCents > 0).map(l => l.key));
  const resolved = new Set<string>();
  for (const e of current.evidence) {
    if (!e.lookup) continue;
    if (priced.has(e.lineKey)) resolved.add(e.lookup);
    delete e.lookup;
  }
  for (const item of [...(previous ?? []), ...(current.plan.pendingProducts ?? [])]) {
    const key = requestKey(item);
    if ((previous?.includes(item) && !item.productId && !item.sourceUrl && resolved.has(key)) ||
        current.plan.lines.some((line) => fulfillsRequest(item, line))) continue;
    const old = open.get(key);
    if (!old || (!old.evidence && item.evidence)) open.set(key, item);
  }
  const pending = [...open.values()];
  current.plan.pendingProducts = pending.length ? pending : undefined;
  current.searches = [...new Set(pending.filter(p => !quotedToOrder(p)).map((p) => p.query))];
  if (pending.length) current.plan.finished = false;
}
