import { isBulkWire } from './bulk-wire';
import { extraCrewHundredths } from './crew-plan';
import { LIMITS, RESERVED_MILESTONE_IDS } from './constants';
import { applyBps, extendCents, hoursToHundredths, laborHundredths, mulDivRound } from './money';
import { canonicalMilestoneId, type Milestone, type QuoteContent, type QuoteLine, type ScheduledMilestone } from './schemas';

/**
 * The single deterministic pricing engine shared by UI, REST, MCP, proposal
 * documents and payments. All amounts are integer cents; hours are integer
 * hundredths. See docs/PRICING.md for the rules this implements.
 */

export type PricingInput = Pick<
  QuoteContent,
  'crewPlan' | 'lines' | 'discountBps' | 'taxBps' | 'laborTaxBps' | 'laborRateCents' | 'laborCostCents' | 'adjustments'
>;

export interface LineTotals {
  id: string;
  included: boolean;
  /** round(quantity × unit price) for equipment/allowance; labor sales for standalone labor lines. */
  extendedCents: number;
  extendedCostCents: number;
  /** Attached install labor (equipment/allowance) or labor quantity (standalone) in hundredths of an hour. */
  laborHundredths: number;
  /** Informational per-line attached labor sell amount (totals are computed per rate group, not by summing these). */
  laborCents: number;
}

export interface QuoteTotals {
  lines: Record<string, LineTotals>;
  includedLineCount: number;
  equipmentCents: number;
  allowanceCents: number;
  attachedLaborCents: number;
  standaloneLaborCents: number;
  laborCents: number;
  laborHundredths: number;
  hours: number;
  costCents: number;
  attachedLaborCostCents: number;
  subtotalCents: number;
  discountCents: number;
  adjustmentCents: number;
  netCents: number;
  taxableEquipmentCents: number;
  taxableLaborCents: number;
  taxableAdjustmentCents: number;
  equipmentTaxBaseCents: number;
  equipmentTaxCents: number;
  laborTaxBaseCents: number;
  laborTaxCents: number;
  taxCents: number;
  totalCents: number;
  profitCents: number;
  marginPercent: number;
}

/** Included lines = all non-optional lines plus optional lines explicitly selected. */
export function isLineIncluded(line: Pick<QuoteLine, 'optional' | 'selected'>): boolean {
  return !line.optional || line.selected === true;
}

function addToGroup(map: Map<number, number>, rate: number, hundredths: number) {
  map.set(rate, (map.get(rate) ?? 0) + hundredths);
}

function sumGroups(map: Map<number, number>): number {
  let total = 0;
  for (const [rate, hundredths] of map) total += mulDivRound(hundredths, rate, 100);
  return total;
}

export function calculateQuote(input: PricingInput): QuoteTotals {
  const lineTotals: Record<string, LineTotals> = {};
  const sellGroups = new Map<number, number>();
  const costGroups = new Map<number, number>();
  const taxableSellGroups = new Map<number, number>();

  let includedLineCount = 0;
  let equipment = 0;
  let allowance = 0;
  let standaloneLabor = 0;
  let lineCost = 0;
  let hundredthsTotal = 0;
  let taxableEquipment = 0;
  let taxableStandaloneLabor = 0;

  for (const line of input.lines) {
    const included = isLineIncluded(line);
    const lt: LineTotals = { id: line.id, included, extendedCents: 0, extendedCostCents: 0, laborHundredths: 0, laborCents: 0 };
    if (line.kind === 'labor') {
      lt.extendedCents = extendCents(line.quantity, line.priceCents);
      lt.extendedCostCents = extendCents(line.quantity, line.costCents);
      lt.laborHundredths = hoursToHundredths(line.quantity);
      lt.laborCents = lt.extendedCents;
      if (included) {
        includedLineCount++;
        standaloneLabor += lt.extendedCents;
        lineCost += lt.extendedCostCents;
        hundredthsTotal += lt.laborHundredths;
        if (line.taxable) taxableStandaloneLabor += lt.extendedCents;
      }
    } else {
      const sellRate = line.laborRateCents ?? input.laborRateCents;
      const costRate = line.laborCostCents ?? input.laborCostCents;
      lt.extendedCents = extendCents(line.quantity, line.priceCents);
      lt.extendedCostCents = extendCents(line.quantity, line.costCents);
      lt.laborHundredths = line.laborBasis === 'total'
        ? hoursToHundredths(line.laborHours)
        : laborHundredths(line.quantity, line.laborHours);
      lt.laborCents = mulDivRound(lt.laborHundredths, sellRate, 100);
      if (included) {
        includedLineCount++;
        equipment += lt.extendedCents;
        if (line.kind === 'allowance') allowance += lt.extendedCents;
        lineCost += lt.extendedCostCents;
        hundredthsTotal += lt.laborHundredths;
        addToGroup(sellGroups, sellRate, lt.laborHundredths);
        addToGroup(costGroups, costRate, lt.laborHundredths);
        if (line.taxable) {
          taxableEquipment += lt.extendedCents;
          addToGroup(taxableSellGroups, sellRate, lt.laborHundredths);
        }
      }
    }
    lineTotals[line.id] = lt;
  }

  // Price only additional installation work. Calendar reserve never contributes
  // to cost, margins, adjustments, taxes, project fees or payment milestones.
  const extra = extraCrewHundredths(input.crewPlan);
  if (extra) {
    hundredthsTotal += extra;
    addToGroup(sellGroups, input.laborRateCents, extra);
    addToGroup(costGroups, input.laborCostCents, extra);
    addToGroup(taxableSellGroups, input.laborRateCents, extra);
  }
  const attachedLabor = sumGroups(sellGroups);
  const attachedLaborCost = sumGroups(costGroups);
  const taxableAttachedLabor = sumGroups(taxableSellGroups);

  const labor = attachedLabor + standaloneLabor;
  const cost = lineCost + attachedLaborCost;
  const subtotal = equipment + labor;
  const discount = applyBps(subtotal, input.discountBps);
  let adjustmentTotal = 0;
  let taxableAdjustments = 0;
  for (const adj of input.adjustments) {
    adjustmentTotal += adj.amountCents;
    if (adj.taxable) taxableAdjustments += adj.amountCents;
  }
  const net = subtotal - discount + adjustmentTotal;

  const taxableLabor = taxableAttachedLabor + taxableStandaloneLabor;
  const keepBps = 10_000 - input.discountBps;
  const equipmentTaxBase = Math.max(0, mulDivRound(taxableEquipment, keepBps, 10_000) + taxableAdjustments);
  const equipmentTax = applyBps(equipmentTaxBase, input.taxBps);
  const laborTaxBase = mulDivRound(taxableLabor, keepBps, 10_000);
  const laborTax = applyBps(laborTaxBase, input.laborTaxBps);
  const tax = equipmentTax + laborTax;
  const total = net + tax;
  const profit = net - cost;
  const marginPercent = net === 0 ? 0 : (profit / net) * 100;

  return {
    lines: lineTotals,
    includedLineCount,
    equipmentCents: equipment,
    allowanceCents: allowance,
    attachedLaborCents: attachedLabor,
    standaloneLaborCents: standaloneLabor,
    laborCents: labor,
    laborHundredths: hundredthsTotal,
    hours: hundredthsTotal / 100,
    costCents: cost,
    attachedLaborCostCents: attachedLaborCost,
    subtotalCents: subtotal,
    discountCents: discount,
    adjustmentCents: adjustmentTotal,
    netCents: net,
    taxableEquipmentCents: taxableEquipment,
    taxableLaborCents: taxableLabor,
    taxableAdjustmentCents: taxableAdjustments,
    equipmentTaxBaseCents: equipmentTaxBase,
    equipmentTaxCents: equipmentTax,
    laborTaxBaseCents: laborTaxBase,
    laborTaxCents: laborTax,
    taxCents: tax,
    totalCents: total,
    profitCents: profit,
    marginPercent: Number.isFinite(marginPercent) ? marginPercent : 0,
  };
}

// ---------------------------------------------------------------------------
// Payment schedule
// ---------------------------------------------------------------------------

export interface ScheduleIssue {
  path: string;
  message: string;
}

export function validatePaymentSchedule(schedule: Milestone[]): ScheduleIssue[] {
  const issues: ScheduleIssue[] = [];
  if (schedule.length === 0) issues.push({ path: 'paymentSchedule', message: 'Add at least one payment milestone.' });
  if (schedule.length > LIMITS.milestones) issues.push({ path: 'paymentSchedule', message: `At most ${LIMITS.milestones} milestones.` });
  const seen = new Set<string>();
  let sum = 0;
  schedule.forEach((m, i) => {
    const canonical = canonicalMilestoneId(m.id);
    if ((RESERVED_MILESTONE_IDS as readonly string[]).includes(canonical)) {
      issues.push({ path: `paymentSchedule.${i}.id`, message: `"${m.id}" is reserved for the TEST payment example.` });
    }
    if (seen.has(canonical)) {
      issues.push({ path: `paymentSchedule.${i}.id`, message: `Milestone "${m.id}" duplicates another milestone (install and installation are the same milestone).` });
    }
    seen.add(canonical);
    if (!Number.isInteger(m.basisPoints) || m.basisPoints <= 0) issues.push({ path: `paymentSchedule.${i}.basisPoints`, message: 'Each milestone needs a positive percentage.' });
    sum += m.basisPoints;
  });
  if (schedule.length > 0 && sum !== 10_000) {
    issues.push({ path: 'paymentSchedule', message: `Milestones total ${(sum / 100).toFixed(2)}%; they must total exactly 100%.` });
  }
  return issues;
}

/**
 * Allocate a fixed contract total across milestones. Every milestone except the last gets
 * min(remaining, round(total × bps / 10,000)); the last gets the exact remainder.
 */
export function allocatePayments(totalCents: number, schedule: Milestone[]): ScheduledMilestone[] {
  const issues = validatePaymentSchedule(schedule);
  if (issues.length) throw new RangeError(issues[0].message);
  if (!Number.isSafeInteger(totalCents) || totalCents < 0) throw new RangeError('Total must be a nonnegative integer number of cents');
  let remaining = totalCents;
  return schedule.map((m, i) => {
    let amount: number;
    if (i === schedule.length - 1) amount = remaining;
    else amount = Math.min(remaining, applyBps(totalCents, m.basisPoints));
    remaining -= amount;
    return { ...m, amountCents: amount };
  });
}

// ---------------------------------------------------------------------------
// Whole-content validation (cross-field rules the schema cannot express)
// ---------------------------------------------------------------------------

export interface ContentIssue {
  path: string;
  message: string;
}

export function validateQuoteContent(content: QuoteContent): { issues: ContentIssue[]; totals: QuoteTotals | null } {
  const issues: ContentIssue[] = [];
  const lineIds = new Set<string>();
  content.lines.forEach((l, i) => {
    if (lineIds.has(l.id)) issues.push({ path: `lines.${i}.id`, message: `Duplicate line ID "${l.id}".` });
    if (l.laborBasis === 'total' && (l.kind !== 'equipment' || !isBulkWire(l)))
      issues.push({ path: `lines.${i}.laborBasis`, message: 'Total cable hours apply only to bulk wire.' });
    lineIds.add(l.id);
  });
  const adjIds = new Set<string>();
  content.adjustments.forEach((a, i) => {
    if (adjIds.has(a.id)) issues.push({ path: `adjustments.${i}.id`, message: `Duplicate adjustment ID "${a.id}".` });
    adjIds.add(a.id);
  });
  const planIds = new Set<string>();
  content.supportPlans.forEach((p, i) => {
    if (planIds.has(p.id)) issues.push({ path: `supportPlans.${i}.id`, message: `Duplicate support plan ID "${p.id}".` });
    planIds.add(p.id);
  });
  // Exclusive option groups: at most one included line per nonempty group.
  const groupCounts = new Map<string, string[]>();
  for (const l of content.lines) {
    const g = l.optionGroup.trim();
    if (g && isLineIncluded(l)) groupCounts.set(g, [...(groupCounts.get(g) ?? []), l.name]);
  }
  for (const [g, names] of groupCounts) {
    if (names.length > 1) issues.push({ path: 'lines', message: `Option group "${g}" can include only one line; currently included: ${names.join(', ')}.` });
  }
  for (const s of validatePaymentSchedule(content.paymentSchedule)) issues.push(s);

  let totals: QuoteTotals | null = null;
  try {
    totals = calculateQuote(content);
    if (totals.netCents < 0) issues.push({ path: 'adjustments', message: 'Credits and discounts cannot make the net amount negative.' });
    if (totals.totalCents < 0) issues.push({ path: 'adjustments', message: 'The total cannot be negative.' });
    if (totals.totalCents > LIMITS.contractCentsMax) issues.push({ path: 'lines', message: 'The total exceeds the $100 million limit.' });
    if (totals.costCents > LIMITS.contractCentsMax) issues.push({ path: 'lines', message: 'Internal cost exceeds the $100 million limit.' });
    if (totals.subtotalCents > LIMITS.contractCentsMax) issues.push({ path: 'lines', message: 'The subtotal exceeds the $100 million limit.' });
  } catch (e) {
    issues.push({ path: 'lines', message: e instanceof Error ? e.message : 'Totals could not be calculated.' });
  }
  return { issues, totals };
}

export function supportPlanMonthlyTotal(content: Pick<QuoteContent, 'supportPlans'>): number {
  return content.supportPlans.filter((p) => p.selected).reduce((s, p) => s + p.monthlyCents, 0);
}
