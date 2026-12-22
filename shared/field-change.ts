import { z } from 'zod';

export const FIELD_RATE_CENTS = 25_000;
export const fieldChangeSchema = z.object({
  requestId: z.string().uuid(),
  kind: z.enum(['addition', 'missed', 'correction', 'courtesy', 'extension']),
  description: z.string().trim().min(1).max(1500),
  items: z.array(z.object({
    productId: z.string().uuid(), quantity: z.number().int().min(1).max(999),
    unitPriceCents: z.number().int().min(1).max(100_000_000),
  }).strict()).max(50),
  minutes: z.number().int().min(0).max(60000),
  separateTrip: z.boolean(),
  schedule: z.string().trim().max(500),
  discountCents: z.number().int().min(0).max(100_000_000),
  reason: z.string().trim().max(500),
  parentId: z.string().uuid().optional(),
}).strict();

export type FieldChangeInput = z.infer<typeof fieldChangeSchema>;

// Round once across the visit. A second trip carries a minimum even for an equipment-only request.
export function fieldPrice(input: Pick<FieldChangeInput, 'items'|'minutes'|'separateTrip'|'kind'|'discountCents'>) {
  const free = input.kind === 'courtesy';
  const minimum = input.separateTrip ? 60 : input.minutes > 0 ? 30 : 0;
  const billableMinutes = free ? 0 : Math.max(minimum, 30 * Math.round(input.minutes / 30));
  const laborCents = billableMinutes * FIELD_RATE_CENTS / 60;
  const equipmentCents = input.items.reduce((sum, i) => sum + i.quantity * i.unitPriceCents, 0);
  return { billableMinutes, laborCents, equipmentCents, totalCents: free ? 0 : laborCents + equipmentCents - input.discountCents };
}
