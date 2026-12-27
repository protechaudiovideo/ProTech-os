import { z } from 'zod';

/** Change orders only. Actual staffing is recorded separately from the billable headcount. */
export const CHANGE_ORDER_TECH_RATE_CENTS = 12_500;
export const CHANGE_ORDER_TECH_CAP = 2;
export const changeOrderTechnicians = z.number().int().min(1).max(20);
export const billedTechnicians = (technicians: number) => Math.min(technicians, CHANGE_ORDER_TECH_CAP);
export const changeOrderHourlyCents = (technicians: number, perTechnician = CHANGE_ORDER_TECH_RATE_CENTS) =>
  billedTechnicians(technicians) * perTechnician;

export const CHANGE_EXCEPTIONS = {
  standard: 'Standard scope',
  major: 'Major scope change',
  dispute: 'Disputed scope',
  margin: 'Unusual margin impact',
} as const;
export const changeReviewSchema = z.object({
  requestedBy: z.string().trim().min(1).max(120),
  ourMistake: z.boolean(),
  exception: z.enum(['standard', 'major', 'dispute', 'margin']),
}).strict();
export type ChangeReview = z.infer<typeof changeReviewSchema>;

export const fieldChangeSchema = z.object({
  requestId: z.string().uuid(),
  review: changeReviewSchema,
  sourceItemId: z.string().uuid().optional(),
  sourceDescription: z.string().trim().min(1).max(500).optional(),
  revisionOf: z.string().uuid().optional(),
  kind: z.enum(['addition', 'missed', 'correction', 'courtesy', 'extension']),
  description: z.string().trim().min(1).max(1500),
  items: z.array(z.object({
    productId: z.string().uuid(), quantity: z.number().int().min(1).max(999),
    unitPriceCents: z.number().int().min(1).max(100_000_000),
  }).strict()).max(50),
  // Legacy retries and equipment-only additions may have no headcount.
  technicians: changeOrderTechnicians.optional(),
  minutes: z.number().int().min(0).max(60000),
  separateTrip: z.boolean(),
  schedule: z.string().trim().max(500),
  discountCents: z.number().int().min(0).max(100_000_000),
  reason: z.string().trim().max(500),
  parentId: z.string().uuid().optional(),
}).strict();

export type FieldChangeInput = z.infer<typeof fieldChangeSchema>;

export function needsOwnerReview(input: FieldChangeInput, source?: ChangeReview | null) {
  return input.discountCents > 0 || !['addition', 'extension'].includes(input.kind)
    || input.review?.ourMistake || input.review?.exception !== 'standard'
    || !!(source && (source.ourMistake || source.exception !== 'standard'));
}

// Round once across the visit. A second trip carries a minimum even for an equipment-only request.
export function fieldPrice(input: Pick<FieldChangeInput, 'items'|'minutes'|'technicians'|'separateTrip'|'kind'|'discountCents'>) {
  const free = input.kind === 'courtesy';
  const minimum = input.separateTrip ? 60 : input.minutes > 0 ? 30 : 0;
  const billableMinutes = free ? 0 : Math.max(minimum, 30 * Math.round(input.minutes / 30));
  const laborCents = billableMinutes
    ? billableMinutes * changeOrderHourlyCents(changeOrderTechnicians.parse(input.technicians)) / 60
    : 0;
  const equipmentCents = input.items.reduce((sum, i) => sum + i.quantity * i.unitPriceCents, 0);
  return { billableMinutes, laborCents, equipmentCents, totalCents: free ? 0 : laborCents + equipmentCents - input.discountCents };
}
