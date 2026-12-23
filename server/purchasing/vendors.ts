// Vendor routing, PO naming, ship-to and payment notes (plan 5.4 steps 2–3, PUR-010..PUR-016). The rules come
// from the business rules (getBusinessRules: vendorRouting, poNaming, shipTo, cardSplit, orderTiming); this file
// only knows how to apply them to an equipment line, plus a small table of what each vendor is (terms or card,
// email domains for the vendor inbox). Nothing here calls a vendor.
import { siteShipToLabel, type BusinessRules } from '@shared/business-rules';
import type { PurchaseRequest, ShipToAddress } from '@shared/schema';
import { sha256 } from '../lib/crypto';

/** Bind an edit to the visible request snapshot without returning cost or notes. */
export function requestVersion(r: PurchaseRequest) {
  return sha256(JSON.stringify([r.id, r.projectId, r.projectItemId, r.coreProjectId, r.orderId, r.status,
    r.source, r.purpose, r.itemName, r.brand, r.partNumber, r.quantity, r.neededBy, r.vendor, r.updatedAt]));
}

export interface VendorDef {
  name: string;
  /** Words that name this vendor in a routing step, a line's vendor field or an email. */
  aliases: string[];
  /** On account terms (never a card). */
  terms: boolean;
  paymentNote: string;
  emailDomains: string[];
}

/** What ProTech's vendors are (Notion buy-out rules and vendor SOPs). Routing order lives in the business rules. */
export const VENDORS: VendorDef[] = [
  { name: 'Snap One Partner Store', aliases: ['snap one partner store', 'partner store', 'snaponepartnerstore'], terms: true, paymentNote: 'Net 30 terms, never a card. A new sales order each time.', emailDomains: ['snaponepartnerstore.com', 'snapone.com'] },
  { name: 'SnapAV.com', aliases: ['snapav.com', 'snapav', 'snap av', 'adi'], terms: true, paymentNote: 'Net 30 terms ($10,000 limit).', emailDomains: ['snapav.com', 'adiglobal.com', 'adiglobaldistribution.us'] },
  { name: 'Tri-State', aliases: ['tri-state', 'tristate', 'tri state'], terms: false, paymentNote: 'Card.', emailDomains: ['tristatelvs.com', 'tri-statelvs.com', 'tslvs.com'] },
  { name: 'B&H', aliases: ['b&h', 'bhphoto', 'b and h', 'bandh'], terms: false, paymentNote: 'Card.', emailDomains: ['bhphotovideo.com', 'bandh.com'] },
  { name: 'UniFi Store', aliases: ['unifi store', 'ui.com', 'ubiquiti store'], terms: false, paymentNote: 'Card (prepaid).', emailDomains: ['ui.com', 'ubnt.com'] },
  { name: 'Best Buy', aliases: ['best buy', 'bestbuy'], terms: false, paymentNote: 'Card.', emailDomains: ['bestbuy.com'] },
  { name: 'Aurora', aliases: ['aurora'], terms: false, paymentNote: 'As agreed with Aurora.', emailDomains: ['auroramultimedia.com'] },
  { name: 'Amazon Business', aliases: ['amazon business', 'amazon'], terms: false, paymentNote: 'Amazon Business card.', emailDomains: ['amazon.com'] },
  { name: 'Origin Acoustics', aliases: ['origin acoustics', 'origin'], terms: true, paymentNote: 'Net 30 terms.', emailDomains: ['originacoustics.com', 'originacoustics.net'] },
  { name: 'Home Depot', aliases: ['home depot', 'homedepot'], terms: false, paymentNote: 'Card (Pro Xtra). Pickup by Mike.', emailDomains: ['homedepot.com'] },
];

/** Brands sold through Snap One / ADI: the "Snap One / ADI items" route matches them. */
export const SNAP_ONE_BRANDS = ['snap one', 'snapone', 'snapav', 'snap av', 'adi', 'control4', 'control 4', 'araknis', 'wattbox', 'episode', 'binary', 'luma', 'triad', 'strong', 'ovrc', 'pakedge', 'sunbrite'];

const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasWord = (text: string, word: string) => word.length > 0 && new RegExp(`(^|[^a-z0-9])${escapeRe(word)}($|[^a-z0-9])`).test(text);

export function vendorDef(name: string | null | undefined): VendorDef | null {
  const n = norm(name);
  if (!n) return null;
  return VENDORS.find((v) => norm(v.name) === n) ?? VENDORS.find((v) => v.aliases.some((a) => hasWord(n, a))) ?? null;
}

/** "Tri-State (in stock only)" → { vendor: "Tri-State", note: "in stock only" }; a known alias gives the vendor's name. */
export function parseStep(step: string): { vendor: string; note: string | null; inventoryOnly: boolean } {
  const m = /^(.*?)\s*\((.*)\)\s*$/.exec(step.trim());
  const label = (m ? m[1]! : step).trim();
  const note = m ? m[2]!.trim() : null;
  const inventoryOnly = /^(from )?inventory( only)?$/i.test(label) || /inventory only/i.test(step);
  return { vendor: vendorDef(label)?.name ?? label, note, inventoryOnly };
}

/** Keywords a route's "items" text matches: "Snap One / ADI items" → snap one, adi (+ Snap One brands); "Leon speakers" → leon speakers, leon. */
export function routeKeywords(items: string): string[] {
  const parts = norm(items).replace(/\bitems?\b/g, ' ').split(/\/|,|&|\bor\b|\band\b/).map((p) => p.trim()).filter(Boolean);
  const out = new Set<string>();
  for (const p of parts) {
    out.add(p);
    if (p.endsWith('s') && p.length > 3) out.add(p.slice(0, -1));
    const words = p.split(' ');
    if (words.length >= 2) out.add(words.slice(0, -1).join(' '));
    if (p === 'snap one' || p === 'adi' || p === 'snapav') SNAP_ONE_BRANDS.forEach((b) => out.add(b));
    if (p === 'tvs' || p === 'tv') ['tv', 'tvs', 'television', 'televisions'].forEach((b) => out.add(b));
  }
  return [...out];
}

export interface RoutableLine { brand?: string | null; category?: string | null; itemName?: string | null; vendor?: string | null; system?: string | null; partNumber?: string | null }

export interface RouteResult {
  /** The first vendor to try; null when the line comes from inventory only or nothing matched. */
  vendor: string | null;
  fallbacks: string[];
  note: string | null;
  routeItems: string | null;
  inventoryOnly: boolean;
}

export const stockOnlyHold = 'This item comes from inventory only. Check the physical stock before assigning it to a room.';

/** A named custom item may be approved deliberately. A blank model on a linked
 * equipment request cannot establish an exact match for automatic checkout. */
export function requiresModelReview(line: { projectItemId: string | null; partNumber: string | null; isSundry: boolean }) {
  return !!line.projectItemId && !line.isSundry && !line.partNumber?.trim();
}

/** Inventory-only restrictions survive a manual vendor choice. Preserve the
 * configured order for ordinary vendor preferences and fallback lists. */
export function routeLine(line: RoutableLine, rules: Pick<BusinessRules, 'vendorRouting'>): RouteResult {
  const text = norm([line.brand, line.category, line.itemName, line.vendor, line.system].filter(Boolean).join(' | '));
  let preferred: RouteResult | undefined;
  for (const route of rules.vendorRouting.routes) {
    if (!routeKeywords(route.items).some((k) => hasWord(text, k))) continue;
    const steps = route.steps.map(parseStep);
    const first = steps[0]!;
    const notes = [first.note, route.note || null].filter(Boolean).join(' ');
    if (first.inventoryOnly) return { vendor: null, fallbacks: [], note: notes || 'Pulled from inventory; never purchased.', routeItems: route.items, inventoryOnly: true };
    preferred ??= {
      vendor: first.vendor,
      fallbacks: steps.slice(1).filter((s) => !s.inventoryOnly).map((s) => (s.note ? `${s.vendor} (${s.note})` : s.vendor)),
      note: notes || null,
      routeItems: route.items,
      inventoryOnly: false,
    };
  }
  if (preferred) return preferred;
  const own = vendorDef(line.vendor);
  if (own) return { vendor: own.name, fallbacks: [], note: null, routeItems: null, inventoryOnly: false };
  const raw = (line.vendor ?? '').trim();
  return { vendor: raw || null, fallbacks: [], note: null, routeItems: null, inventoryOnly: false };
}

/** PO name (plan 5.4 step 3): residential → the client's name; commercial → the company; no job → "Business Expenses". */
export function poNameFor(rules: Pick<BusinessRules, 'poNaming'>, customer: { kind?: string | null; displayName?: string | null; companyName?: string | null } | null, fallbackClient?: string | null): string {
  if (customer) {
    if (customer.kind === 'commercial') return (customer.companyName || customer.displayName || rules.poNaming.businessExpensesLabel).trim();
    return (customer.displayName || rules.poNaming.businessExpensesLabel).trim();
  }
  if (fallbackClient?.trim()) return fallbackClient.trim();
  return rules.poNaming.businessExpensesLabel;
}

export interface ShipTo { kind: 'primary' | 'site'; label: string; address: ShipToAddress | null }

export function shipToFor(rules: Pick<BusinessRules, 'shipTo'>, kind: 'primary' | 'site', site: { firstName?: string | null; address?: ShipToAddress | null } | null): ShipTo {
  if (kind === 'site' && rules.shipTo.siteOptionEnabled) {
    return { kind: 'site', label: siteShipToLabel(rules, site?.firstName ?? null), address: site?.address ?? null };
  }
  const p = rules.shipTo.primary;
  return { kind: 'primary', label: p.name, address: { name: p.name, line1: p.line1, line2: p.line2 || undefined, city: p.city, state: p.state, postalCode: p.postalCode } };
}

/** Payment method note (terms vs card, and the full card charge at the threshold). */
export function paymentNoteFor(rules: Pick<BusinessRules, 'cardSplit'>, vendor: string, totalCents: number | null): string {
  const def = vendorDef(vendor);
  if (def?.terms) return def.paymentNote;
  const base = def?.paymentNote ?? 'Card.';
  if (totalCents != null && totalCents >= rules.cardSplit.thresholdCents) {
    return 'Use the designated rewards card for the whole vendor charge including tax and shipping. Never split across cards.';
  }
  return base + ' Include tax and shipping in the final check. Use the designated rewards card at or above $' +
    (rules.cardSplit.thresholdCents / 100).toLocaleString('en-US') + '. Keep the order together.';
}
/** Vendor of an email by its sender or subject. */
export function vendorForEmail(from: string | null | undefined, subject: string | null | undefined, body = ''): VendorDef | null {
  const f = norm(from);
  const domain = /@([a-z0-9.-]+)/.exec(f)?.[1] ?? '';
  const byDomain = VENDORS.find((v) => v.emailDomains.some((d) => domain === d || domain.endsWith(`.${d}`)));
  if (byDomain) return byDomain;
  const text = norm(`${subject ?? ''} ${body.slice(0, 2000)}`);
  // Forwarded mail comes from contact@: look for the vendor in the subject and the top of the body.
  for (const v of VENDORS) if (v.emailDomains.some((d) => text.includes(d))) return v;
  for (const v of VENDORS) if (v.aliases.filter((a) => a.length > 4).some((a) => hasWord(text, a))) return v;
  return null;
}
