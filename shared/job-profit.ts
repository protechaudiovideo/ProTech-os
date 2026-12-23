import { z } from 'zod';

// Verified direct costs are recorded in cents. Blank means unknown everywhere.
export const DIRECT_COSTS = [
  ['equipmentCents', 'Equipment and materials'],
  ['laborCents', 'Direct labor'],
  ['freightCents', 'Inbound freight'],
  ['returnCostCents', 'Return shipping and fees'],
  ['repeatCostCents', 'Extra trip expenses'],
  ['otherCents', 'Other direct costs'],
  ['vendorCreditsCents', 'Vendor credits received'],
] as const;
export type DirectCost = (typeof DIRECT_COSTS)[number][0];
const cents = z.number().int().min(0).max(10_000_000_000).nullable();
const note = z.string().trim().max(1200);
export const profitInputSchema = z.strictObject({
  equipmentCents: cents, laborCents: cents, freightCents: cents,
  returnCostCents: cents, repeatCostCents: cents, otherCents: cents, vendorCreditsCents: cents,
  salesTaxCents: cents, repeatVisits: z.number().int().min(0).max(100_000).nullable(),
  // A legacy signed estimate may lack a readable ProTech proposal. Store reviewed
  // figures separately, without changing the quote or overriding a known value.
  estimateNetCents: cents, estimateEquipmentCents: cents, estimateLaborCents: cents,
  source: note, finding: note, lesson: note,
});
export type ProfitInputs = z.infer<typeof profitInputSchema>;
export const emptyProfitInputs: ProfitInputs = {
  equipmentCents: null, laborCents: null, freightCents: null, returnCostCents: null,
  repeatCostCents: null, otherCents: null, vendorCreditsCents: null, salesTaxCents: null,
  repeatVisits: null, estimateNetCents: null, estimateEquipmentCents: null, estimateLaborCents: null,
  source: '', finding: '', lesson: '',
};
export const reviewSchema = z.strictObject({
  revision: z.number().int().min(0), sourceRevision: z.string().regex(/^[a-f0-9]{64}$/),
  inputs: profitInputSchema, finalize: z.boolean(),
});
export type ReviewSubmission = z.infer<typeof reviewSchema>;

export interface EstimateEvidence {
  source: string | null; baseCents: number | null; netCents: number | null; taxCents: number | null;
  equipmentCents: number | null; laborCents: number | null; hours: number | null;
}
export interface BillingComparison {
  authorizedCents: number | null; signedChangesCents: number; signedCreditsCents: number;
  unsigned: number; unpriced: number; courtesy: number; unbilledChangesCents: number | null;
  invoicedCents: number; collectedCents: number; directCents: number; receivableCents: number;
  pendingCents: number; unbilledCents: number | null; excessCents: number | null;
  conflicts: string[];
}
export interface ProfitEvidence {
  estimate: EstimateEvidence;
  billing: BillingComparison;
  labor: { hours: number | null; openEntries: number; budgetHours: number | null; clockDays: number };
  materials: {
    unconfirmed: number | null; receivedOrders: number; openOrders: number; placedCostsCents: number | null;
    unknownCosts: number; returns: number; openReturns: number; receivedCreditsCents: number | null;
    missingCredits: number; unmatchedOrders: number; discrepancies: number;
    openWarehouseCredits: number; openReturnRequests: number; pendingReplacements: number; serviceCreditsToReview: number;
  };
  handoverOn: string | null; openPunch: number; punchCompleteOn: string | null;
  handoverRevision: number; fieldReviewRequired: boolean;
}
export interface ProfitView {
  jobId: string; revision: number; sourceRevision: string; inputs: ProfitInputs; evidence: ProfitEvidence;
  lastReviewedAt: string | null; stale: boolean; final: boolean;
  review: ReturnType<typeof profitComparison>;
  lessons: Array<{ lesson: string; reviewedAt: string }>;
}

const margin = (profit: number | null, revenue: number | null) =>
  profit == null || !revenue ? null : Math.round(10_000 * profit / revenue) / 100;

/** Use the same math for a private preview and the signed-in owner's final review.
 * Progress receivables never reduce revenue or add to the unbilled amount.
 * The accepted estimate budgets direct costs in equipment/allowances and labor.
 * Additional direct costs explain separate deductions from those two budgets.
 */
export function profitComparison(evidence: ProfitEvidence, input: ProfitInputs) {
  const { estimate: sold, billing, labor, materials } = evidence;
  const estimate = {
    netCents: sold.netCents ?? input.estimateNetCents,
    equipmentCents: sold.equipmentCents ?? input.estimateEquipmentCents,
    laborCents: sold.laborCents ?? input.estimateLaborCents,
  };
  const estimatedProfitCents = estimate.netCents == null || estimate.equipmentCents == null || estimate.laborCents == null
    ? null : estimate.netCents - estimate.equipmentCents - estimate.laborCents;
  const covered = billing.invoicedCents + billing.directCents;
  const netCents = input.salesTaxCents == null || input.salesTaxCents > covered ? null : covered - input.salesTaxCents;
  const missing = DIRECT_COSTS.filter(([key]) => input[key] == null).map(([, label]) => label);
  const costCents = missing.length ? null : DIRECT_COSTS.reduce((sum, [key]) =>
    sum + (key === 'vendorCreditsCents' ? -1 : 1) * input[key]!, 0);
  const actualProfitCents = netCents == null || costCents == null ? null : netCents - costCents;
  const deltaCents = actualProfitCents == null || estimatedProfitCents == null ? null : actualProfitCents - estimatedProfitCents;
  const hours = sold.hours ?? labor.budgetHours;
  const hoursDelta = labor.hours != null && hours != null ? Math.round((labor.hours - hours) * 100) / 100 : null;
  const drivers: Array<{ label: string; impactCents: number }> = [];
  if (netCents != null && estimate.netCents != null) drivers.push({ label: 'Net sales recorded', impactCents: netCents - estimate.netCents });
  for (const [key, label] of DIRECT_COSTS) {
    const actual = input[key];
    const budget = key === 'equipmentCents' || key === 'laborCents' ? estimate[key] : 0;
    if (actual != null && budget != null) drivers.push({
      label, impactCents: key === 'vendorCreditsCents' ? actual : budget - actual,
    });
  }
  const gaps: string[] = [...billing.conflicts];
  if (sold.baseCents != null && estimate.netCents != null && estimate.netCents > sold.baseCents)
    gaps.push('Check the estimate before tax against the signed base.');
  if (estimatedProfitCents == null) gaps.push('Complete the missing figures from the signed estimate.');
  if (missing.length) gaps.push('Verify direct costs, including any zero amounts.');
  if (netCents == null) gaps.push('Confirm the sales tax included in recorded sales.');
  if (costCents != null && costCents < 0) gaps.push('Credits exceed direct costs. Verify the allocations.');
  if (input.repeatVisits == null || (!input.repeatVisits && input.repeatCostCents)) gaps.push('Confirm the number of extra visits.');
  if (billing.authorizedCents == null) gaps.push('Verify the signed amount and customer for this job.');
  if (billing.excessCents) gaps.push('Reconcile invoices or direct receipts above the signed total.');
  if (billing.receivableCents || billing.pendingCents) gaps.push('Wait for open invoices and payments to settle.');
  if (billing.unbilledCents || billing.unbilledChangesCents) gaps.push('Reconcile the remaining signed work with invoices.');
  if (billing.unsigned) gaps.push('Resolve unsigned changes separately. They are excluded from sales.');
  if (labor.openEntries) gaps.push('Check the open time entries.');
  if (materials.unconfirmed) gaps.push('Review any missing equipment or unconfirmed installations.');
  if (materials.openWarehouseCredits) gaps.push('Check outstanding warehouse credits for returned or damaged units.');
  if (materials.openReturnRequests) gaps.push('Finish the return requests linked to these order lines.');
  if (materials.pendingReplacements || materials.serviceCreditsToReview)
    gaps.push('Verify replacement installation, retest and credit status with Service.');
  if (materials.openReturns || materials.missingCredits) gaps.push('Verify all open returns and credits.');
  if (materials.openOrders || materials.discrepancies || materials.unmatchedOrders) gaps.push('Reconcile outstanding orders or conflicting project links.');
  if (materials.receivedCreditsCents != null && input.vendorCreditsCents != null && materials.receivedCreditsCents > input.vendorCreditsCents)
    gaps.push('Check the received credits against the amount entered.');
  if (evidence.fieldReviewRequired) gaps.push('Review changed installation, training, room checks or handover proof.');
  if (!evidence.handoverOn || !evidence.punchCompleteOn || evidence.openPunch) gaps.push('Finish handover and record the last punch work.');
  if (input.source.trim().length < 3) gaps.push('Identify the records used to verify actual costs and sales tax.');
  if (drivers.some(row => row.impactCents !== 0) && input.finding.trim().length < 3) gaps.push('Explain the largest differences for the private review.');
  return {
    estimate, estimatedProfitCents, estimatedMargin: margin(estimatedProfitCents, estimate.netCents),
    netCents, costCents, actualProfitCents, actualMargin: margin(actualProfitCents, netCents),
    deltaCents, hoursDelta, missing,
    drivers: drivers.filter(d => d.impactCents).sort((a, b) => Math.abs(b.impactCents) - Math.abs(a.impactCents)),
    gaps: [...new Set(gaps)],
  };
}
