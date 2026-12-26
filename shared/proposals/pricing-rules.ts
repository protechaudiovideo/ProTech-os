import { triggerFromText, type MilestoneTrigger } from '../money';
import { servicePlansForTotal, standardPlanRules, isMonitoring } from './service-plans';
// ProTech pricing rules for proposals (plan 5.9, D-36, D-40). One pure function applies the business rules
// (Admin → Business rules: labor rates, payment terms, proposal pricing) to a proposal's content, and one checks
// it. The server applies them (POST /api/proposals/os/quotes/:id/apply-rules); the editor shows the check.
// Applying twice gives the same result: rule-made lines are rebuilt, and UniFi markup always starts with unit cost.
import { DEFAULT_BUSINESS_RULES, type BusinessRules } from '../business-rules';
import { CLIENT_SUPPLIED } from './catalogPricing';
import { wireStock, wiringWork } from './crew-plan';
import { calculateQuote, isLineIncluded, type QuoteTotals } from './calc';
import type { ConstructionType, CrewKey, PaymentTermsKey } from './constants';
import { addDays, compareDateOnly } from './dates';
import { mulDivRound } from './money';
import type { Adjustment, Milestone, Product, QuoteContent, QuoteLine, SupportPlan } from './schemas';

export type PricingRules = Pick<BusinessRules, 'laborRates' | 'paymentTerms' | 'proposalPricing'>;

// New ProTech proposals use the three-person crew. Existing versions retain their selected crew.
export const NEW_PROPOSAL_CREW = 'with_alman';

export const termsForConstruction = (type: ConstructionType): 'newConstruction' | 'standard' => type === 'new_construction' ? 'newConstruction' : 'standard';

/** Draft suggestion only. Room count, project price, wiring and a whole-home scope cannot identify a new build. */
export function constructionFromScope(scope: string): ConstructionType | null {
  const build = /\b(?:new[ -](?:construction|build)|building (?:a |our |the )?(?:new )?(?:home|house)|home under construction)\b/i.test(scope);
  const existing = /\b(?:existing (?:house|home|building)|retrofit|remodel(?:ing)?|renovation)\b/i.test(scope);
  if (build && (existing || /\b(?:not|isn['’]t|wasn['’]t|if|unless|unlike|no)\b[^.?!\n]{0,40}\bnew[ -](?:construction|build)\b/i.test(scope))) return null;
  return build ? 'new_construction' : existing ? 'existing' : null;
}

export const CREW_LABELS: Record<Exclude<CrewKey, ''>, string> = {
  standard: 'Mike and Jules',
  with_alman: 'With Alman',
};

/** D-40: $250/hr when it's Mike and Jules, $295/hr when Alman is on the project. */
export function crewRate(rules: PricingRules, crew: Exclude<CrewKey, ''>): { cents: number; label: string } {
  return crew === 'with_alman'
    ? { cents: rules.laborRates.withAlmanCents, label: `Project labor (${rules.laborRates.withAlmanLabel})` }
    : { cents: rules.laborRates.standardCents, label: `Project labor (${rules.laborRates.standardLabel})` };
}

/** A milestone's id from its business-rules label: deposit, equipment, progress, completion. */
export function milestoneKey(label: string, index: number): string {
  const k = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  return k && k !== 'demo' ? k.slice(0, 40) : `milestone_${index + 1}`;
}

/** When a milestone is due, as an event the invoicing tracker can schedule. */
export type MilestoneDueEvent = Exclude<MilestoneTrigger, 'mid_project' | 'date'> | 'progress' | 'other';
export function milestoneDueEvent(m: Pick<Milestone, 'id' | 'label' | 'due'>): MilestoneDueEvent {
  const trigger = triggerFromText(m.due, m.label);
  return trigger === 'mid_project' ? 'progress' : trigger === 'date' ? 'other' : trigger;
}

/** Schedules for new drafts. The historical wholeHome key is kept for existing versions only. */
export function scheduleFromTerms(rules: PricingRules, key: Exclude<PaymentTermsKey, ''>): Milestone[] {
  const terms = rules.paymentTerms[key];
  const out = terms.milestones.map((m, i) => ({ id: milestoneKey(m.label, i), label: m.label, basisPoints: Math.round(m.percent * 100), due: m.due }));
  // Percentages are validated to total 100 in the rules; make the basis points exact for the pricing engine.
  const drift = 10_000 - out.reduce((t, m) => t + m.basisPoints, 0);
  if (drift && out.length) out[out.length - 1]!.basisPoints += drift;
  return out;
}

export function isUnifiLine(line: Pick<QuoteLine, 'kind' | 'manufacturer' | 'name' | 'sku' | 'model'>, brands: string[]): boolean {
  if (line.kind !== 'equipment') return false;
  // Integration drivers often name the supported platform. Trust a known maker first.
  const hay = (line.manufacturer.trim() || line.name).toLowerCase();
  return brands.some((b) => b.trim() && new RegExp(`\\b${b.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(hay));
}

/** Missing cost is unpriced. Never use MSRP or a previous selling price as the cost basis. */
export function unifiPrice(costCents: number | null | undefined, markupPercent: number, markupBps?: number): number | null {
  // D-Tools also uses a one-cent placeholder on unpriced UniFi hardware.
  if (costCents == null || costCents <= 1) return null;
  return costCents + mulDivRound(costCents, markupBps ?? Math.round(markupPercent * 100), 10_000);
}

export function productLinePrice(
  product: Pick<Product, 'manufacturer' | 'sku' | 'model' | 'name' | 'costCents' | 'priceCents'> & { supplier?: string },
  rules = DEFAULT_BUSINESS_RULES.proposalPricing,
): number | null {
  if (product.supplier === CLIENT_SUPPLIED && product.costCents === 0 && product.priceCents === 0) return 0;
  if (!isUnifiLine({ ...product, kind: 'equipment' }, rules.unifiBrands)) return product.priceCents;
  return unifiPrice(product.costCents, rules.unifiMarkupPercent);
}

const pctOf = (cents: number, percent: number) => (cents > 0 ? mulDivRound(cents, Math.round(percent * 100), 10_000) : 0);

export function isExtraPartsLine(line: Pick<QuoteLine, 'name' | 'ruleKey'> & {sku?: string}, label: string): boolean {
  if (line.ruleKey === 'extra_parts' || (line.sku?.trim().toLowerCase() === 'parts & materials' && /^(?:installation )?parts (?:and|&) materials$/i.test(line.name.trim()))) return true;
  const n = line.name.toLowerCase();
  return n === label.toLowerCase() || /\bextra parts\b/.test(n);
}

/** One recommended plan by job size (never a "neverDefault" tier such as Signature). */
export function recommendedTier(rules: PricingRules, totalCents: number): number {
  const tiers = rules.proposalPricing.servicePlans;
  const i = tiers.findIndex((t) => !t.neverDefault && (t.recommendUpToCents === 0 || totalCents <= t.recommendUpToCents));
  if (i >= 0) return i;
  const last = tiers.map((t, n) => ({ t, n })).filter((x) => !x.t.neverDefault).pop();
  return last?.n ?? 0;
}

export function annualCents(rules: PricingRules, monthlyCents: number): number {
  return monthlyCents * 12 - pctOf(monthlyCents * 12, rules.proposalPricing.annualDiscountPercent);
}

const RULE_LINES = new Set(['pm', 'mobilization', 'invisible_labor']);

export interface ApplyOptions {
  crew?: CrewKey;
  paymentTermsKey?: PaymentTermsKey;
  newId: (prefix: string) => string;
}

export interface ApplyResult {
  content: QuoteContent;
  /** Plain-language list of what changed. */
  changes: string[];
}

/** Applies the ProTech pricing rules to a proposal's content (a new object; the input is not changed). */
export function applyPricingRules(input: QuoteContent, rules: PricingRules, opts: ApplyOptions): ApplyResult {
  const c: QuoteContent = structuredClone(input);
  const pp = rules.proposalPricing;
  const changes: string[] = [];

  // 1. Crew → labor rate (D-40).
  const crew = opts.crew ?? c.crew ?? '';
  c.crew = crew;
  if (crew) {
    const rate = crewRate(rules, crew);
    if (c.laborRateCents !== rate.cents) changes.push(`Labor rate set to $${(rate.cents / 100).toFixed(2)}/hr (${CREW_LABELS[crew]}).`);
    c.laborRateCents = rate.cents;
    c.laborRateName = rate.label.slice(0, 120);
    for (const l of c.lines) if (l.kind === 'labor' && (l.ruleKey === '' || l.ruleKey === 'invisible_labor') && !l.laborType) l.priceCents = rate.cents;
  }

  // 2. Apply the configured UniFi markup unless the user set a per-line percentage.
  let unifi = 0, overrides = 0;
  for (const l of c.lines) {
    if (l.clientSupplied || l.priceOverride || !isUnifiLine(l, pp.unifiBrands)) continue;
    const price = unifiPrice(l.costCents, pp.unifiMarkupPercent, l.markupBps);
    if (price === null) continue;
    if (l.priceCents !== price) {
      if (l.markupBps == null) unifi++;
      else overrides++;
    }
    l.priceCents = price;
    l.ruleKey = 'unifi_markup';
  }
  if (unifi) changes.push(`${unifi} UniFi line${unifi === 1 ? '' : 's'} priced at cost + ${pp.unifiMarkupPercent}%.`);
  if (overrides) changes.push(`${overrides} UniFi line${overrides === 1 ? '' : 's'} repriced using custom markup.`);

  // 3. Rule-made lines are rebuilt below.
  const before = c.lines.length;
  c.lines = c.lines.filter((l) => !RULE_LINES.has(l.ruleKey));

  // 4. At most one "Extra parts & materials" line: merge any others into the first.
  const extras = c.lines.filter((l) => isExtraPartsLine(l, pp.extraPartsLabel) && isLineIncluded(l));
  if (extras.length > 1) {
    const sum = extras.reduce((t, l) => t + Math.round(l.quantity * l.priceCents), 0);
    const cost = extras.reduce((t, l) => t + Math.round(l.quantity * l.costCents), 0);
    const keep = extras[0]!;
    Object.assign(keep, { name: pp.extraPartsLabel, quantity: 1, priceCents: sum, costCents: cost, ruleKey: 'extra_parts' as const });
    const drop = new Set(extras.slice(1).map((l) => l.id));
    c.lines = c.lines.filter((l) => !drop.has(l.id));
    changes.push(`${extras.length} extra-parts lines merged into one "${pp.extraPartsLabel}" line.`);
  } else if (extras.length === 1) extras[0]!.ruleKey = 'extra_parts';

  // 5. A discount only as a line: a percentage discount becomes a "Discount" line of the same amount.
  if (c.discountBps > 0) {
    const t = calculateQuote(c);
    c.discountBps = 0;
    if (t.discountCents > 0) {
      const adj: Adjustment = { id: opts.newId('adj'), label: pp.discountLineLabel, amountCents: -t.discountCents, taxable: false };
      c.adjustments = [...c.adjustments, adj];
      changes.push(`The percentage discount became a "${pp.discountLineLabel}" line of $${(t.discountCents / 100).toFixed(2)}.`);
    }
  }

  // 6. Invisible labor (off at 0%): extra install hours on their own labor line.
  if (pp.invisibleLaborPercent > 0) {
    const t = calculateQuote(c);
    const hundredths = pctOf(t.laborHundredths, pp.invisibleLaborPercent);
    if (hundredths > 0) {
      c.lines.push(ruleLine(opts, { ruleKey: 'invisible_labor', kind: 'labor', name: pp.invisibleLaborLabel, quantity: hundredths / 100, priceCents: c.laborRateCents, costCents: c.laborCostCents }));
    }
  }

  // 7. PM (on equipment + labor) and mobilization with trash removal (on labor).
  const base = calculateQuote(c);
  const pm = pctOf(base.equipmentCents + base.laborCents, pp.pmPercent);
  const mob = pctOf(base.laborCents, pp.mobilizationPercent);
  if (pm > 0) c.lines.push(ruleLine(opts, { ruleKey: 'pm', kind: 'allowance', name: pp.pmLabel, feePercent: pp.pmPercent, quantity: 1, priceCents: pm, costCents: 0 }));
  if (mob > 0) c.lines.push(ruleLine(opts, { ruleKey: 'mobilization', kind: 'allowance', name: pp.mobilizationLabel, feePercent: pp.mobilizationPercent, quantity: 1, priceCents: mob, costCents: 0 }));
  if (pm > 0 || mob > 0) changes.push(`${pp.pmLabel} ${pp.pmPercent}% and ${pp.mobilizationLabel} ${pp.mobilizationPercent}% included in project fees.`);
  else if (before !== c.lines.length) changes.push('Rule lines removed (nothing to charge).');

  // 8. Payment schedule from the business rules.
  const terms = opts.paymentTermsKey ?? c.paymentTermsKey ?? '';
  c.paymentTermsKey = terms;
  if (terms) {
    c.paymentSchedule = scheduleFromTerms(rules, terms);
    changes.push(`Payment schedule: ${rules.paymentTerms[terms].name}.`);
  }

  // 9. One recommended service plan (by job size), higher tiers as options.
  const total = calculateQuote(c).totalCents;
  c.supportPlans = planLines(c.supportPlans, rules, total, opts, changes);

  return { content: c, changes };
}

function ruleLine(opts: ApplyOptions, l: Pick<QuoteLine, 'feePercent' | 'ruleKey' | 'kind' | 'name' | 'quantity' | 'priceCents' | 'costCents'>): QuoteLine {
  return {
    id: opts.newId('ln'), productId: null, sku: '', laborHours: 0, location: '', system: 'Project services', phase: '', category: 'Services',
    taxable: false, description: '', optional: false, selected: true, optionGroup: '', laborType: '', laborRateCents: null, laborCostCents: null,
    imageUrl: '', manufacturer: '', model: '', msrpCents: null, ...l,
  };
}

function planLines(existing: SupportPlan[], rules: PricingRules, totalCents: number, opts: ApplyOptions, changes: string[]): SupportPlan[] {
  const tiers = rules.proposalPricing.servicePlans;
  const rec = tiers[recommendedTier(rules, totalCents)]!;
  const support = existing.filter(p=>!isMonitoring(p));
  const monitoring = existing.filter(isMonitoring);
  if (existing.some(p=>p.clientChoice || p.manual || p.policy)) return existing;
  const standard = tiers.length === standardPlanRules.length && tiers.every((p,i) => {
    const s=standardPlanRules[i]!;
    return p.name===s.name && p.monthlyCents===s.monthlyCents && p.neverDefault===s.neverDefault && p.recommendUpToCents===s.recommendUpToCents;
  }) && rules.proposalPricing.annualDiscountPercent===10;
  if (standard && (!support.length || support.every(p=>p.catalog))) {
    const plans=servicePlansForTotal(totalCents);
    if (plans[0]?.name!==support[0]?.name) changes.push('Recommended service plan: '+plans[0]!.name+'.');
    return [...plans,...monitoring];
  }
  if (support.length) {
    existing = support;
    // D-03: plans from the library stay; exactly one is marked recommended.
    const byName = existing.findIndex((p) => p.name.trim().toLowerCase() === rec.name.trim().toLowerCase());
    const selected = existing.filter((p) => p.selected);
    const pick = byName >= 0 ? byName : selected.length === 1 ? existing.indexOf(selected[0]!) : existing.reduce((best, p, i) => (p.monthlyCents < existing[best]!.monthlyCents ? i : best), 0);
    const out = existing.map((p, i) => ({ ...p, selected: i === pick }));
    if (out.filter((p) => p.selected).length !== selected.length || !existing[pick]!.selected) changes.push(`Recommended service plan: ${out[pick]!.name}.`);
    return [...out,...monitoring];
  }
  const start = tiers.indexOf(rec);
  const offered = tiers.slice(start);
  changes.push(`Service plans added: ${rec.name} (recommended)${offered.length > 1 ? `, with ${offered.slice(1).map((t) => t.name).join(', ')} as options` : ''}.`);
  return [...offered.map((t, i) => ({
    id: opts.newId('sp'),
    name: t.name,
    description: i === 0 ? 'Recommended for this system.' : '',
    monthlyCents: t.monthlyCents,
    annualCents: annualCents(rules, t.monthlyCents),
    selected: i === 0,
    terms: '',
  })), ...monitoring];
}

export const PENDING_EQUIPMENT_MESSAGE = 'Match or remove pending equipment in the proposal editor before presenting or sending.';

export interface RuleIssue {
  key: 'crew' | 'labor_rate' | 'discount' | 'validity' | 'service_plan' | 'extra_parts' | 'pm' | 'mobilization' | 'unifi' | 'unifi_cost' | 'payment_terms' | 'pending_equipment' | 'wiring_coverage';
  message: string;
  /** Blocking issues stop sharing the proposal with the client. */
  blocking: boolean;
}

/** What does not follow the rules yet. */
export function checkPricingRules(c: QuoteContent, rules: PricingRules, ctx: { today: string; expiresOn: string; totals?: QuoteTotals | null }): RuleIssue[] {
  const pp = rules.proposalPricing;
  const out: RuleIssue[] = [];
  if (c.pendingProducts?.length) out.push({ key: 'pending_equipment', message: PENDING_EQUIPMENT_MESSAGE, blocking: true });
  if (c.lines.some(l => wireStock(l) && isLineIncluded(l) && l.laborHours > 0) &&
      c.lines.some(l => wiringWork(l) && isLineIncluded(l) && l.quantity > 0)) {
    out.push({ key: 'wiring_coverage', message: 'Cable hours appear on both the stock and a wiring task. Check that they cover different work.', blocking: false });
  }
  const crew = c.crew ?? '';
  if (!crew) out.push({ key: 'crew', message: 'Choose the crew (Mike and Jules, or with Alman) to set the labor rate.', blocking: false });
  else if (c.laborRateCents !== crewRate(rules, crew).cents) out.push({ key: 'labor_rate', message: `The labor rate is not the ${CREW_LABELS[crew]} rate ($${(crewRate(rules, crew).cents / 100).toFixed(2)}/hr).`, blocking: false });
  if (c.discountBps > 0) out.push({ key: 'discount', message: `Discounts go in as a "${pp.discountLineLabel}" line, not a percentage.`, blocking: true });
  const minDate = addDays(ctx.today, pp.minValidityDays);
  if (!ctx.expiresOn || compareDateOnly(ctx.expiresOn, minDate) < 0) out.push({ key: 'validity', message: `Proposals are valid for at least ${pp.minValidityDays} days: set “Valid through” to ${minDate} or later.`, blocking: true });
  if (c.supportPlans.some(p=>p.policy && (p.policy.noticeDays!=null)!==!!p.policy.cancellation)) {
    out.push({key:'service_plan',message:'Provide both the approved cancellation policy and notice period, or leave both blank.',blocking:true});
  }
  const selected = c.supportPlans.filter((p) => !isMonitoring(p) && p.selected).length;
  if (selected !== 1 && !c.supportPlans.some(p=>p.clientChoice)) out.push({ key: 'service_plan', message: selected === 0 ? 'Mark one service plan as recommended.' : 'Only one service plan can be the recommended one.', blocking: true });
  const extras = c.lines.filter((l) => isLineIncluded(l) && isExtraPartsLine(l, pp.extraPartsLabel)).length;
  if (extras > 1) out.push({ key: 'extra_parts', message: `Only one "${pp.extraPartsLabel}" line is allowed (${extras} found).`, blocking: true });
  const hasWork = c.lines.some((l) => isLineIncluded(l) && !RULE_LINES.has(l.ruleKey));
  if (hasWork && pp.pmPercent > 0 && !c.lines.some((l) => l.ruleKey === 'pm')) out.push({ key: 'pm', message: `${pp.pmLabel} (${pp.pmPercent}%) is not on the proposal yet.`, blocking: false });
  if (hasWork && pp.mobilizationPercent > 0 && !c.lines.some((l) => l.ruleKey === 'mobilization')) out.push({ key: 'mobilization', message: `${pp.mobilizationLabel} (${pp.mobilizationPercent}%) is not on the proposal yet.`, blocking: false });
  let missingCost = 0, mismatched = 0;
  for (const l of c.lines) {
    if (l.clientSupplied || l.priceOverride || !isUnifiLine(l, pp.unifiBrands)) continue;
    const price = unifiPrice(l.costCents, pp.unifiMarkupPercent, l.markupBps);
    if (price === null) missingCost++;
    else if (price !== l.priceCents) mismatched++;
  }
  if (missingCost) out.push({ key: 'unifi_cost', message: `${missingCost} UniFi line${missingCost === 1 ? ' has' : 's have'} no unit cost. Current prices will stay unchanged.`, blocking: false });
  if (mismatched) out.push({ key: 'unifi', message: `${mismatched} UniFi line${mismatched === 1 ? ' needs' : 's need'} repricing at cost plus markup (${pp.unifiMarkupPercent}% unless customized).`, blocking: false });
  if (rules.paymentTerms.neverFullUpfront && c.paymentSchedule.length === 1 && milestoneDueEvent(c.paymentSchedule[0]!) === 'acceptance') {
    out.push({ key: 'payment_terms', message: 'Projects are never 100% upfront: use the standard (50/40/10) or new construction (30/30/30/10) schedule.', blocking: false });
  }
  return out;
}

/** The earliest "valid through" date the rules allow. */
export function minimumExpiry(rules: PricingRules, today: string): string {
  return addDays(today, rules.proposalPricing.minValidityDays);
}

/**
 * Client portal (CLP-021): after the client ticks optional items on or off, the lines the pricing rules made
 * (invisible labor, PM, mobilization) are re-priced the same way applyPricingRules prices them, in place (same ids).
 * Nothing is added or removed: a proposal the rules were never applied to keeps no rule lines.
 */
export function needsRuleReprice(content: QuoteContent, before: QuoteTotals, after: QuoteTotals) {
  return (before.equipmentCents !== after.equipmentCents || before.laborCents !== after.laborCents ||
    before.laborHundredths !== after.laborHundredths) && content.lines.some(l => RULE_LINES.has(l.ruleKey));
}

export function repriceRuleLines(input: QuoteContent, rules: PricingRules): QuoteContent {
  const c: QuoteContent = structuredClone(input);
  const pp = rules.proposalPricing;
  const ruleLine = (key: string) => c.lines.find((l) => l.ruleKey === key);
  const without = (keys: string[]) => ({ ...c, lines: c.lines.filter((l) => !keys.includes(l.ruleKey)) });
  const invisible = ruleLine('invisible_labor');
  if (invisible) {
    const hundredths = pctOf(calculateQuote(without(['pm', 'mobilization', 'invisible_labor'])).laborHundredths, pp.invisibleLaborPercent);
    invisible.quantity = Math.max(hundredths, 1) / 100;
  }
  const base = calculateQuote(without(['pm', 'mobilization']));
  const pm = ruleLine('pm');
  if (pm?.feePercent !== undefined) pm.feePercent = pp.pmPercent;
  if (pm) pm.priceCents = pctOf(base.equipmentCents + base.laborCents, pp.pmPercent);
  const mob = ruleLine('mobilization');
  if (mob?.feePercent !== undefined) mob.feePercent = pp.mobilizationPercent;
  if (mob) mob.priceCents = pctOf(base.laborCents, pp.mobilizationPercent);
  return c;
}
