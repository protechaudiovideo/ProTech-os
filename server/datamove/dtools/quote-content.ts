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
export type ImportedQuoteStatus = 'presented' | 'accepted' | 'declined';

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
    const total = terms.reduce((s, t) => s + (t.isPercent ? 0 : t.amount ?? 0), 0);
    if (terms.some((t) => t.isPercent) || total <= 0) {
      notes.push('D-Tools payment terms mix percentages and amounts; the standard schedule is shown instead.');
      return fallback();
    }
    bps = terms.map((t) => Math.round(((t.amount ?? 0) / total) * 10_000));
  }
  const sum = bps.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 10_000) > 100 || terms.length > LIMITS.milestones) {
    notes.push('D-Tools payment terms do not add up to 100%; the standard schedule is shown instead.');
    return fallback();
  }
  bps[bps.length - 1]! += 10_000 - sum;
  return terms.map((t, i) => ({ id: `dt${i + 1}`, label: clip(t.paymentTerm, LIMITS.name) || `Payment ${i + 1}`, basisPoints: Math.max(1, bps[i]!), due: clip(t.dueDate ? `Due ${t.dueDate.slice(0, 10)}` : '', 300) }));
}

/** Builds the read-only proposal content for one D-Tools quote. */
export function buildImportedQuote(q: DtQuote, opts: { opportunityName: string; laborTimePerHour?: number }): BuiltQuote {
  const notes: string[] = [];
  const detected = detectLaborUnit(q, opts.laborTimePerHour ?? 3600);
  const perHour = detected.perHour;
  const locations = new Map(q.locations.map((l) => [l.id, clip(l.fullName || l.name, LIMITS.group)]));
  const systems = new Map(q.systems.map((s) => [s.id, clip(s.name, LIMITS.group)]));
  const phases = new Map(q.phases.map((s) => [s.id, clip(s.name, LIMITS.group)]));
  const laborTypes = new Map(q.laborTypes.map((t) => [t.id, t]));
  const lines: ImportedLine[] = [];
  const noProductLines: BuiltQuote['noProductLines'] = [];
  const skippedLines: BuiltQuote['skippedLines'] = [];
  let lineDiscounts = 0;
  for (const i of q.items) {
    const name = clip(i.name || i.shortName || [i.brand, i.model].filter(Boolean).join(' ') || i.partNumber || 'Line from D-Tools', LIMITS.name);
    const qty = i.quantity ?? 0;
    if (!(qty > 0)) {
      skippedLines.push({ name, reason: 'quantity 0' });
      continue;
    }
    const type = (i.type ?? '').toLowerCase();
    const kind: QuoteLine['kind'] = type === 'labor' ? 'labor' : type.includes('allowance') || (i.allowanceType ?? '').trim() !== '' && (i.allowanceType ?? '').toLowerCase() !== 'none' ? 'allowance' : 'equipment';
    const time = itemLaborTime(i);
    const laborPrice = itemLaborPrice(i);
    const hours = kind === 'labor' ? 0 : Math.round((time / perHour) * 100) / 100;
    const laborType = laborTypes.get(i.laborTypeId ?? i.laborItems[0]?.laborTypeId ?? null);
    const raw: Record<string, unknown> = {
      id: `ln_dt${String(i.id).replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, LIMITS.idMax),
      productId: null,
      name,
      sku: clip(i.partNumber || i.model, LIMITS.sku),
      quantity: clamp(Math.round(qty * 100) / 100, LIMITS.quantityMin, LIMITS.quantityMax),
      costCents: clamp(cents(i.unitCost), 0, LIMITS.unitCentsMax),
      priceCents: clamp(cents(i.unitPrice ?? i.msrp), 0, LIMITS.unitCentsMax),
      laborHours: clamp(hours, 0, LIMITS.hoursMax),
      location: locations.get(i.locationId ?? null) || clip(i.location, LIMITS.group),
      system: systems.get(i.systemId ?? null) || clip(i.system, LIMITS.group),
      phase: phases.get(i.phaseId ?? null) || clip(i.phase, LIMITS.group),
      category: clip(i.category, LIMITS.group),
      taxable: i.isTaxable !== false,
      kind,
      description: plain(i.description || i.shortDescription, LIMITS.description),
      optional: !!i.isOptional || (i.alternateSetId != null && !i.isRecommended),
      selected: i.isOptional || i.alternateSetId != null ? !!(i.isOptionalRecommended || i.isRecommended) : true,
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
    if (kind === 'labor' && !raw.priceCents && laborType?.hourlyPrice) raw.priceCents = clamp(cents(laborType.hourlyPrice), 0, LIMITS.unitCentsMax);
    const parsed = quoteLineSchema.safeParse(raw);
    if (!parsed.success) {
      skippedLines.push({ name, reason: parsed.error.issues[0]?.message ?? 'not readable' });
      continue;
    }
    lines.push({ ...parsed.data, dtoolsCatalogId: i.catalogId || null });
    if (kind === 'equipment' && !i.catalogId) noProductLines.push({ name, quantity: parsed.data.quantity });
    if ((i.discount ?? 0) > 0) lineDiscounts += cents(i.discount);
  }
  const adjustments: Adjustment[] = [];
  if (lineDiscounts > 0) adjustments.push({ id: 'adj_dt_discounts', label: 'Discounts (from D-Tools)', amountCents: -Math.min(lineDiscounts, LIMITS.adjustmentAbsMax), taxable: false });
  q.adjustments.forEach((a, n) => {
    if (a.amount == null || !Number.isFinite(a.amount) || a.amount === 0) {
      if (a.isPercent && a.percent) notes.push(`Adjustment "${a.name ?? ''}" (${a.percent}%) had no amount; it is not included.`);
      return;
    }
    if (adjustments.length >= LIMITS.adjustments) return;
    adjustments.push({ id: `adj_dt${n + 1}`, label: clip(a.name, LIMITS.name) || 'Adjustment', amountCents: clamp(cents(a.amount), -LIMITS.adjustmentAbsMax, LIMITS.adjustmentAbsMax), taxable: !!a.isTaxable });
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
  if (dtoolsTotalCents != null) {
    const close = (x: number) => Math.abs(x - dtoolsTotalCents) <= Math.max(500, Math.round(dtoolsTotalCents * 0.01));
    if (!close(totals.totalCents) && !close(totals.netCents)) notes.push(`D-Tools total ${money(dtoolsTotalCents)}, rebuilt here ${money(totals.totalCents)}.`);
  }
  if (lines.length > LIMITS.quoteLines) notes.push(`${lines.length} lines: a ProTech OS proposal holds up to ${LIMITS.quoteLines}, so Revise needs the list shortened.`);
  return { content, totals, status, dtoolsTotalCents, noProductLines, skippedLines, laborTimePerHour: perHour, laborEvidence: detected.evidence, notes };
}
