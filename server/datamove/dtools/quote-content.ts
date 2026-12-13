// A D-Tools quote as a Proposals proposal (DTM-020..023), pure. Lines keep their room (location), system, phase,
// price, cost, labor (hours and the labor price per unit), optional/alternate state and the D-Tools catalog id
// (`dtoolsCatalogId`, used by "Revise" to find the product in the ProTech OS catalog). Discounts and adjustments
// become adjustment lines, taxes the tax rates, payment terms the milestones, service plans the support plans.
// The rebuilt total is compared with D-Tools' own; a difference is reported for Ben, never hidden.
import { calculateQuote, type QuoteTotals } from '@shared/proposals/calc';
import { LIMITS, QUOTE_DEFAULTS } from '@shared/proposals/constants';
import { quoteContentSchema, quoteLineSchema, type Adjustment, type Milestone, type QuoteContent, type QuoteLine, type SupportPlan } from '@shared/proposals/schemas';
import { isSafeImageUrl } from '@shared/proposals/schemas';
import { formatDToolsScope } from '@shared/projects/dtools-scope-format';
import type { DtLineItem, DtQuote } from './shapes';

export type ImportedLine = QuoteLine & { dtoolsCatalogId?: string | null };
export type ImportedQuoteStatus = 'open' | 'presented' | 'accepted' | 'declined';

export interface BuiltQuote {
  content: QuoteContent & { lines: ImportedLine[] };
  totals: QuoteTotals;
  status: ImportedQuoteStatus;
  /** D-Tools' price for the quote, in cents (null when it sent none). */
  dtoolsTotalCents: number | null;
  /** Equipment lines that are not catalog products in D-Tools (custom lines). */
  noProductLines: Array<{ name: string; quantity: number }>;
  /** Lines left out, with why (e.g. quantity 0). */
  skippedLines: Array<{ name: string; reason: string }>;
  /** How D-Tools' labor times were read: 3600 (seconds) or 60 (minutes), and from what evidence. */
  laborTimePerHour: number;
  laborEvidence: string;
  notes: string[];
  /** The reading that matched D-Tools' total (null when none did, or D-Tools sent no total). */
  reading: string | null;
}

const cents = (n: number | null | undefined) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) : 0);
const clip = (s: string | null | undefined, max: number) => (s ?? '').trim().slice(0, max);
const plain = (html: string | null | undefined, max: number) => clip(formatDToolsScope(html ?? null) ?? '', max);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const money = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** D-Tools quote state → a read-only Proposals status. */
export function importedQuoteStatus(q: Pick<DtQuote, 'state' | 'systemState' | 'acceptedDate'>): ImportedQuoteStatus {
  const s = `${q.state ?? ''} ${q.systemState ?? ''}`.toLowerCase();
  if (/declin|reject|lost|cancel|void/.test(s)) return 'declined';
  if (q.acceptedDate || /accept|won|approved|signed/.test(s)) return 'accepted';
  // D-Tools: state "Sent" / system "Presented" went to the client; "Draft" and "In Progress" (system "Open") never did.
  if (/sent|present/.test(s)) return 'presented';
  if (/draft|in progress|open/.test(s)) return 'open';
  return 'presented';
}

function itemLaborTime(i: DtLineItem): number {
  if (typeof i.unitLaborTime === 'number' && i.unitLaborTime > 0) return i.unitLaborTime;
  return i.laborItems.reduce((t, l) => t + (l.time ?? 0), 0);
}
function itemLaborPrice(i: DtLineItem): number {
  if (typeof i.unitLaborPrice === 'number' && i.unitLaborPrice > 0) return i.unitLaborPrice;
  return i.laborItems.reduce((t, l) => t + (l.price ?? 0), 0);
}

/**
 * Seconds or minutes? D-Tools' document does not say for item labor times. Each quote tells us: its labor types
 * carry `totalTimeInSeconds` and an hourly price, so the unit that makes the items add up to them wins.
 */
export function detectLaborUnit(q: DtQuote, fallback = 3600): { perHour: number; evidence: string } {
  const items = q.items.filter((i) => itemLaborTime(i) > 0 && (i.quantity ?? 0) > 0);
  if (!items.length) return { perHour: fallback, evidence: 'no labor on this quote' };
  const types = q.laborTypes as Array<{ id?: number | null; hourlyPrice?: number | null; totalTimeInSeconds?: unknown }>;
  const sumTime = items.reduce((t, i) => t + itemLaborTime(i) * (i.quantity ?? 0), 0);
  const totalSeconds = types.reduce((t, l) => t + (typeof l.totalTimeInSeconds === 'number' ? l.totalTimeInSeconds : 0), 0);
  if (totalSeconds > 0) {
    const ratio = totalSeconds / sumTime;
    if (Math.abs(ratio - 1) < 0.05) return { perHour: 3600, evidence: 'item times add up to the labor types\' seconds' };
    if (Math.abs(ratio - 60) < 3) return { perHour: 60, evidence: 'item times × 60 add up to the labor types\' seconds' };
  }
  // Price evidence: price per unit ÷ hourly price = hours per unit.
  const byId = new Map(types.map((t) => [t.id, t.hourlyPrice ?? 0]));
  for (const i of items) {
    const hourly = byId.get(i.laborTypeId ?? i.laborItems[0]?.laborTypeId) ?? 0;
    const price = itemLaborPrice(i);
    if (hourly > 0 && price > 0) {
      const hours = price / hourly;
      const time = itemLaborTime(i);
      const asSeconds = Math.abs(time / 3600 - hours);
      const asMinutes = Math.abs(time / 60 - hours);
      return asMinutes < asSeconds ? { perHour: 60, evidence: 'labor price ÷ hourly price matches minutes' } : { perHour: 3600, evidence: 'labor price ÷ hourly price matches seconds' };
    }
  }
  return { perHour: fallback, evidence: `no evidence on this quote; read as ${fallback === 60 ? 'minutes' : 'seconds'}` };
}

function rateBps(rate: number | null | undefined): number {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return 0;
  return clamp(Math.round(rate <= 1 ? rate * 10_000 : rate * 100), 0, LIMITS.taxBpsMax);
}

function scheduleFrom(q: DtQuote, notes: string[]): Milestone[] {
  const terms = q.paymentTerms.filter((t) => (t.isPercent ? (t.percent ?? 0) > 0 : (t.amount ?? 0) > 0));
  const fallback = () => QUOTE_DEFAULTS.paymentSchedule.map((m) => ({ ...m }));
  if (!terms.length) return fallback();
  let bps: number[];
  if (terms.every((t) => t.isPercent)) {
    // 50 means 50%; a list adding up to about 1 is fractions (0.5).
    const factor = terms.reduce((s, t) => s + (t.percent ?? 0), 0) <= 1.01 ? 10_000 : 100;
    bps = terms.map((t) => Math.round((t.percent ?? 0) * factor));
  }
  else {
    const amounts = terms.reduce((s, t) => s + (t.isPercent ? 0 : t.amount ?? 0), 0);
    if (terms.some((t) => t.isPercent)) {
      // Mixed: percentages as given, amounts as their share of the quote's price.
      const price = q.price ?? 0;
      const pctFactor = terms.filter((t) => t.isPercent).reduce((s, t) => s + (t.percent ?? 0), 0) <= 1.01 ? 10_000 : 100;
      if (price <= 0) {
        notes.push('D-Tools payment terms mix percentages and amounts; the standard schedule is shown instead.');
        return fallback();
      }
      bps = terms.map((t) => (t.isPercent ? Math.round((t.percent ?? 0) * pctFactor) : Math.round(((t.amount ?? 0) / price) * 10_000)));
    } else {
      if (amounts <= 0) return fallback();
      bps = terms.map((t) => Math.round(((t.amount ?? 0) / amounts) * 10_000));
    }
  }
  const sum = bps.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 10_000) > 100 || terms.length > LIMITS.milestones) {
    notes.push('D-Tools payment terms do not add up to 100%; the standard schedule is shown instead.');
    return fallback();
  }
  bps[bps.length - 1]! += 10_000 - sum;
  return terms.map((t, i) => ({ id: `dt${i + 1}`, label: clip(t.paymentTerm, LIMITS.name) || `Payment ${i + 1}`, basisPoints: Math.max(1, bps[i]!), due: clip(t.dueDate ? `Due ${t.dueDate.slice(0, 10)}` : '', 300) }));
}

/**
 * How a quote's numbers are read. D-Tools' document leaves a few things open, so each quote is rebuilt under the
 * readings below and the one that lands on D-Tools' own total is kept (the same idea as the labor-time unit):
 * - `options`: "selected" counts recommended optional items and alternates; "excluded" leaves every optional item
 *   out of the total, as a D-Tools price that lists options separately does.
 * - `itemLabor`: "kept" adds each item's labor; "ignoredWhenSet" drops it on quotes marked isIgnoreItemLaborItems
 *   (labor then comes only from the labor lines).
 * - `discount`: how a line's `discount` number is read: dollars for the whole line, dollars per unit, or percent.
 * Always: non-billable and client-supplied items carry their labor but no price, labor lines are their hours ×
 * their own hourly rate, a line's
 * discountId points at the quote's discount list, and items inside a package that ignores its items' labor carry none.
 */
/** Bumped when the rebuild changes, so the next import reads every quote built by an older version again. */
export const QUOTE_BUILDER_VERSION = 8;

export interface QuoteReading {
  options: 'selected' | 'excluded';
  itemLabor: 'kept' | 'ignoredWhenSet';
  discount: 'line' | 'perUnit' | 'percent';
}

export const QUOTE_READINGS: QuoteReading[] = (['ignoredWhenSet', 'kept'] as const).flatMap((itemLabor) =>
  (['selected', 'excluded'] as const).flatMap((options) =>
    (['line', 'percent', 'perUnit'] as const).map((discount) => ({ options, itemLabor, discount }))));

export function describeReading(r: QuoteReading): string {
  return [
    r.options === 'excluded' ? 'optional items left out of the total' : 'recommended options counted',
    r.itemLabor === 'ignoredWhenSet' ? 'item labor skipped where the quote ignores it' : 'item labor counted',
    r.discount === 'percent' ? 'line discounts read as percent' : r.discount === 'perUnit' ? 'line discounts read as dollars per unit' : 'line discounts read as dollars per line',
  ].join('; ');
}

interface BuiltLines {
  lines: ImportedLine[];
  noProductLines: BuiltQuote['noProductLines'];
  skippedLines: BuiltQuote['skippedLines'];
  lineDiscounts: number;
  /** The part of lineDiscounts on taxable lines: D-Tools taxes the discounted price. */
  taxableLineDiscounts: number;
  /** Lines with a negative price (credits, trade-ins): kept at $0 on the line and credited as adjustments. */
  credits: Array<{ name: string; cents: number; taxable: boolean }>;
}

function buildLines(q: DtQuote, perHour: number, reading: QuoteReading): BuiltLines {
  const locations = new Map(q.locations.map((l) => [l.id, clip(l.fullName || l.name, LIMITS.group)]));
  const systems = new Map(q.systems.map((s) => [s.id, clip(s.name, LIMITS.group)]));
  const phases = new Map(q.phases.map((s) => [s.id, clip(s.name, LIMITS.group)]));
  const laborTypes = new Map(q.laborTypes.map((t) => [t.id, t]));
  const discounts = new Map(q.discounts.map((d) => [d.id, d]));
  const packagesIgnoringLabor = new Set(q.items.filter((i) => i.isIgnorePackageItemLaborItems).map((i) => (typeof i.id === 'number' ? i.id : Number(i.id))));
  const lines: ImportedLine[] = [];
  const noProductLines: BuiltQuote['noProductLines'] = [];
  const skippedLines: BuiltQuote['skippedLines'] = [];
  let lineDiscounts = 0;
  let taxableLineDiscounts = 0;
  const credits: BuiltLines['credits'] = [];
  for (const i of q.items) {
    const name = clip(i.name || i.shortName || [i.brand, i.model].filter(Boolean).join(' ') || i.partNumber || 'Line from D-Tools', LIMITS.name);
    const qty = i.quantity ?? 0;
    if (!(qty > 0)) {
      skippedLines.push({ name, reason: 'quantity 0' });
      continue;
    }
    const type = (i.type ?? '').toLowerCase();
    const kind: QuoteLine['kind'] = type === 'labor' ? 'labor' : type.includes('allowance') || (i.allowanceType ?? '').trim() !== '' && (i.allowanceType ?? '').toLowerCase() !== 'none' ? 'allowance' : 'equipment';
    const billable = i.isBillable !== false;
    const ignoreLabor = kind !== 'labor' && (
      (reading.itemLabor === 'ignoredWhenSet' && !!q.isIgnoreItemLaborItems)
      || (i.packageId != null && packagesIgnoringLabor.has(i.packageId))
    );
    // Non-billable and client-supplied items still carry their labor: D-Tools charges installing them.
    const time = !ignoreLabor ? itemLaborTime(i) : 0;
    const laborPrice = itemLaborPrice(i);
    const hours = kind === 'labor' ? 0 : Math.round((time / perHour) * 100) / 100;
    const laborType = laborTypes.get(i.laborTypeId ?? i.laborItems[0]?.laborTypeId ?? null);
    const rawUnit = !billable || i.isClientSupplied ? 0 : cents(i.unitPrice ?? i.msrp);
    const unitPrice = Math.max(0, rawUnit);
    const isOption = !!i.isOptional || i.alternateSetId != null;
    const raw: Record<string, unknown> = {
      id: `ln_dt${String(i.id).replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, LIMITS.idMax),
      productId: null,
      name,
      sku: clip(i.partNumber || i.model, LIMITS.sku),
      quantity: clamp(Math.round(qty * 100) / 100, LIMITS.quantityMin, LIMITS.quantityMax),
      costCents: clamp(cents(i.unitCost), 0, LIMITS.unitCentsMax),
      priceCents: clamp(unitPrice, 0, LIMITS.unitCentsMax),
      laborHours: clamp(hours, 0, LIMITS.hoursMax),
      location: locations.get(i.locationId ?? null) || clip(i.location, LIMITS.group),
      system: systems.get(i.systemId ?? null) || clip(i.system, LIMITS.group),
      phase: phases.get(i.phaseId ?? null) || clip(i.phase, LIMITS.group),
      category: clip(i.category, LIMITS.group),
      taxable: i.isTaxable !== false,
      kind,
      description: plain(i.description || i.shortDescription, LIMITS.description),
      optional: !!i.isOptional || (i.alternateSetId != null && !i.isRecommended),
      selected: isOption ? reading.options === 'selected' && !!(i.isOptionalRecommended || i.isRecommended) : true,
      optionGroup: '',
      laborType: clip(laborType?.name, LIMITS.group),
      laborRateCents: hours > 0 ? clamp(Math.round((laborPrice * 100) / hours), 0, LIMITS.unitCentsMax) : null,
      laborCostCents: hours > 0 && laborType?.hourlyCost ? clamp(cents(laborType.hourlyCost), 0, LIMITS.unitCentsMax) : null,
      imageUrl: i.imageUrl && isSafeImageUrl(i.imageUrl) ? i.imageUrl : '',
      manufacturer: clip(i.brand, LIMITS.name),
      model: clip(i.model, LIMITS.sku),
      ruleKey: '',
      msrpCents: i.msrp != null ? clamp(cents(i.msrp), 0, LIMITS.unitCentsMax) : null,
    };
    // An excluded option stays on the proposal as an unselected option, so it is still visible.
    if (isOption && reading.options === 'excluded') raw.optional = true;
    if (kind === 'labor') {
      // A D-Tools labor line carries its time and price per unit ("8 hours, $1,200"): here it is hours × hourly rate.
      const unitTime = typeof i.unitLaborTime === 'number' && i.unitLaborTime > 0 ? i.unitLaborTime : 0;
      const unitLabor = typeof i.unitLaborPrice === 'number' && i.unitLaborPrice > 0 ? i.unitLaborPrice : 0;
      if (unitTime > 0) {
        const lineHours = Math.round(((qty * unitTime) / perHour) * 100) / 100;
        raw.quantity = clamp(lineHours, LIMITS.quantityMin, LIMITS.quantityMax);
        const rate = unitLabor > 0 ? unitLabor / (unitTime / perHour) : (laborType?.hourlyPrice ?? 0);
        raw.priceCents = billable ? clamp(Math.round(rate * 100), 0, LIMITS.unitCentsMax) : 0;
      } else if (!raw.priceCents && billable) {
        raw.priceCents = clamp(unitLabor > 0 ? cents(unitLabor) : cents(laborType?.hourlyPrice ?? 0), 0, LIMITS.unitCentsMax);
      }
      if (laborType?.hourlyCost) raw.costCents = clamp(cents(laborType.hourlyCost), 0, LIMITS.unitCentsMax);
    }
    const parsed = quoteLineSchema.safeParse(raw);
    if (!parsed.success) {
      skippedLines.push({ name, reason: parsed.error.issues[0]?.message ?? 'not readable' });
      continue;
    }
    lines.push({ ...parsed.data, dtoolsCatalogId: i.catalogId || null });
    if (rawUnit < 0 && (!parsed.data.optional || parsed.data.selected === true)) credits.push({ name, cents: Math.round(rawUnit * qty), taxable: parsed.data.taxable });
    if (kind === 'equipment' && !i.catalogId) noProductLines.push({ name, quantity: parsed.data.quantity });
    const counted = !parsed.data.optional || parsed.data.selected === true;
    if (counted && billable) {
      const extended = Math.round(parsed.data.quantity * parsed.data.priceCents);
      const d = i.discount ?? 0;
      let off = 0;
      if (d > 0) {
        off = reading.discount === 'percent' ? Math.round((extended * Math.min(d, 100)) / 100) : reading.discount === 'perUnit' ? cents(d * qty) : cents(d);
      } else if (i.discountId != null) {
        const ref = discounts.get(i.discountId);
        if (ref?.isPercent && (ref.percent ?? 0) > 0) off = Math.round((extended * Math.min(ref.percent ?? 0, 100)) / 100);
        else if (!ref?.isPercent && (ref?.amount ?? 0) > 0) off = reading.discount === 'perUnit' ? cents((ref?.amount ?? 0) * qty) : cents(ref?.amount);
      }
      off = Math.min(off, extended);
      lineDiscounts += off;
      if (parsed.data.taxable) taxableLineDiscounts += off;
    }
  }
  return { lines, noProductLines, skippedLines, lineDiscounts, taxableLineDiscounts, credits };
}

/**
 * On a quote whose credits outweigh its taxable items, D-Tools also credits the tax; a ProTech OS proposal never
 * shows negative tax. This is the total D-Tools shows, for the comparison only.
 */
function creditTaxTotal(b: BuiltQuote): number {
  const t = b.totals;
  const base = t.taxableEquipmentCents + t.taxableAdjustmentCents;
  if (base >= 0) return t.totalCents;
  return t.netCents + Math.round((base * b.content.taxBps) / 10_000) + t.laborTaxCents;
}

/** Builds the read-only proposal content for one D-Tools quote. */
export function buildImportedQuote(q: DtQuote, opts: { opportunityName: string; laborTimePerHour?: number; reading?: QuoteReading }): BuiltQuote {
  const detected = detectLaborUnit(q, opts.laborTimePerHour ?? 3600);
  const perHour = detected.perHour;
  if (opts.reading) return buildWith(q, opts, perHour, detected.evidence, opts.reading);
  const dtoolsTotalCents = q.price != null ? cents(q.price) : null;
  const close = (x: number) => dtoolsTotalCents != null && Math.abs(x - dtoolsTotalCents) <= Math.max(500, Math.round(dtoolsTotalCents * 0.01));
  let first: { built: BuiltQuote; reading: QuoteReading } | null = null;
  let best: { built: BuiltQuote; reading: QuoteReading; off: number } | null = null;
  for (const reading of QUOTE_READINGS) {
    const built = buildWith(q, opts, perHour, detected.evidence, reading);
    first ??= { built, reading };
    if (dtoolsTotalCents == null) return built;
    // The reading closest to D-Tools' own total wins (D-Tools' totals match to the cent when the reading is right).
    const off = Math.min(Math.abs(built.totals.totalCents - dtoolsTotalCents), Math.abs(built.totals.netCents - dtoolsTotalCents), Math.abs(creditTaxTotal(built) - dtoolsTotalCents));
    if (!best || off < best.off) best = { built, reading, off };
  }
  if (best && (close(best.built.totals.totalCents) || close(best.built.totals.netCents) || close(creditTaxTotal(best.built)))) {
    best.built.reading = describeReading(best.reading);
    return best.built;
  }
  const { built } = first!;
  const t = built.totals;
  built.notes.unshift(`D-Tools total ${money(dtoolsTotalCents!)}, rebuilt here ${money(t.totalCents)} (equipment ${money(t.equipmentCents)}, labor ${money(t.laborCents)} for ${t.hours} h, adjustments ${money(t.adjustmentCents)}, tax ${money(t.totalCents - t.netCents)}).`);
  return built;
}

function buildWith(q: DtQuote, opts: { opportunityName: string }, perHour: number, laborEvidence: string, reading: QuoteReading): BuiltQuote {
  const notes: string[] = [];
  const { lines, noProductLines, skippedLines, lineDiscounts, taxableLineDiscounts, credits } = buildLines(q, perHour, reading);
  const adjustments: Adjustment[] = [];
  credits.slice(0, 5).forEach((c, n) => adjustments.push({ id: `adj_dt_credit${n + 1}`, label: clip(`Credit: ${c.name}`, LIMITS.name), amountCents: clamp(c.cents, -LIMITS.adjustmentAbsMax, 0), taxable: c.taxable }));
  if (credits.length > 5) notes.push(`${credits.length} credit lines; the first 5 are shown as credits.`);
  // Discounts on taxable lines lower the taxed amount, as in D-Tools; the rest are a plain deduction.
  if (taxableLineDiscounts > 0) adjustments.push({ id: 'adj_dt_discounts', label: 'Discounts (from D-Tools)', amountCents: -Math.min(taxableLineDiscounts, LIMITS.adjustmentAbsMax), taxable: true });
  if (lineDiscounts - taxableLineDiscounts > 0) adjustments.push({ id: 'adj_dt_discounts_nt', label: 'Discounts on untaxed lines (from D-Tools)', amountCents: -Math.min(lineDiscounts - taxableLineDiscounts, LIMITS.adjustmentAbsMax), taxable: false });
  // A percent adjustment carries no amount: D-Tools works it out from what it applies to ("Product and Labor",
  // "Product", "Labor"), after line discounts. Its percent is a fraction like its tax rates (0.02 is 2%).
  const firstRate = q.laborTypes.find((t) => (t.hourlyPrice ?? 0) > 0);
  const pre = calculateQuote({
    lines, adjustments: [], discountBps: 0, taxBps: 0, laborTaxBps: 0,
    laborRateCents: firstRate ? cents(firstRate.hourlyPrice) : QUOTE_DEFAULTS.laborRateCents, laborCostCents: QUOTE_DEFAULTS.laborCostCents,
  });
  q.adjustments.forEach((a, n) => {
    let amount: number | null = a.amount != null && Number.isFinite(a.amount) && a.amount !== 0 ? cents(a.amount) : null;
    if (amount == null && a.isPercent && a.percent) {
      const to = (a.applyTo ?? '').toLowerCase();
      const product = /product|equipment|item/.test(to);
      const labor = /labor/.test(to);
      const creditTotal = credits.reduce((t, c) => t + c.cents, 0);
      const base = (product && !labor ? pre.equipmentCents : labor && !product ? pre.laborCents : pre.subtotalCents) + (product || !labor ? creditTotal : 0);
      const fraction = Math.abs(a.percent) <= 1 ? a.percent : a.percent / 100;
      amount = Math.round(base * fraction) - (product || !labor ? Math.round(lineDiscounts * fraction) : 0);
    }
    if (amount == null || amount === 0 || adjustments.length >= LIMITS.adjustments) return;
    const pct = a.isPercent && a.percent ? ` (${Math.round((Math.abs(a.percent) <= 1 ? a.percent * 100 : a.percent) * 100) / 100}%)` : '';
    adjustments.push({ id: `adj_dt${n + 1}`, label: clip(`${clip(a.name, LIMITS.name) || 'Adjustment'}${pct}`, LIMITS.name), amountCents: clamp(amount, -LIMITS.adjustmentAbsMax, LIMITS.adjustmentAbsMax), taxable: !!a.isTaxable });
  });
  const tax = (taxId: number | null | undefined) => rateBps(q.taxes.find((t) => t.id === taxId)?.rate);
  const supportPlans: SupportPlan[] = q.servicePlans.slice(0, LIMITS.supportPlans).flatMap((s, n) => {
    const name = clip(s.name, LIMITS.name);
    if (!name) return [];
    return [{ id: `sp_dt${n + 1}`, name, description: plain(s.description, LIMITS.description), monthlyCents: clamp(cents(s.pricePerMonth ?? s.fixedPrice), 0, LIMITS.unitCentsMax), annualCents: 0, selected: !!s.isClientSelected || (!!s.isRecommended && !s.isDeclined), terms: clip(s.termsAndConditionsText, LIMITS.supportTerms) }];
  });
  const firstLabor = q.laborTypes.find((t) => (t.hourlyPrice ?? 0) > 0);
  const status = importedQuoteStatus(q);
  const base = quoteContentSchema.parse({
    title: clip(q.name, LIMITS.name) || clip(opts.opportunityName, LIMITS.name) || 'Proposal from D-Tools',
    lines: [],
    discountBps: 0,
    taxBps: q.isExemptFromTax ? 0 : tax(q.taxSettings?.taxId),
    laborTaxBps: q.isExemptFromTax ? 0 : tax(q.taxSettings?.laborTaxId),
    laborRateCents: firstLabor ? clamp(cents(firstLabor.hourlyPrice), 0, LIMITS.unitCentsMax) : QUOTE_DEFAULTS.laborRateCents,
    laborCostCents: firstLabor?.hourlyCost ? clamp(cents(firstLabor.hourlyCost), 0, LIMITS.unitCentsMax) : QUOTE_DEFAULTS.laborCostCents,
    summary: clip(`Imported from D-Tools: quote ${q.number ?? ''}${q.version != null ? ` version ${q.version}` : ''}${q.state ? ` (${q.state})` : ''}. Kept as read-only history; use Revise to make a new ProTech OS version.`, LIMITS.summary),
    scope: plain(q.scopeOfWork, LIMITS.longText),
    serviceTerms: plain(q.serviceContractDescription, LIMITS.serviceTerms),
    adjustments,
    paymentSchedule: scheduleFrom(q, notes),
    supportPlans,
  });
  const content = { ...base, lines };
  const totals = calculateQuote(content);
  const dtoolsTotalCents = q.price != null ? cents(q.price) : null;
  if (lines.length > LIMITS.quoteLines) notes.push(`${lines.length} lines: a ProTech OS proposal holds up to ${LIMITS.quoteLines}, so Revise needs the list shortened.`);
  return { content, totals, status, dtoolsTotalCents, noProductLines, skippedLines, laborTimePerHour: perHour, laborEvidence, notes, reading: null };
}
