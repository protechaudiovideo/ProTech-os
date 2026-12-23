import { z } from 'zod';

// Shared with the field. Keep this to the part, finish or fit and a short
// reference to the source. Never quote an email, supplier cost or client details.
const publicText = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .refine(
      (v) =>
        !/[\p{C}@$€£¥<>]|https?:|www\.|(?:\d[ .()-]*){10,}|\b(?:pass(?:word|code)|pin|alarm code|access code|secret|token|pwd|key code|api[ _-]?key|margin|profit|wholesale|payroll|wage|salary|cost|price|paid|credit card|card number|cvv|dollars?|USD)\b/iu.test(
          v,
        ),
      'Use a short product description or reference without contact, payment or login details.',
    );
const value = publicText(80);
const base = {
  eventId: z.string().uuid(),
  projectId: z.string().trim().min(1).max(200),
  itemId: z.string().trim().min(1).max(200),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  proof: publicText(180),
};
const close = { ...base, checkId: z.string().uuid() };
export const flagProduct = z.strictObject({
  ...base,
  action: z.literal('flag'),
  kind: z.enum(['finish', 'model', 'fit']),
  expected: value.optional(),
  observed: value.optional(),
  dueOn: z.iso.date().refine((d) => !d.startsWith('0000-'), 'Choose a valid follow-up date.'),
});
export const productAction = z.discriminatedUnion('action', [
  flagProduct,
  z.strictObject({ ...close, action: z.literal('verify'), confirmed: value }),
  z.strictObject({ ...close, action: z.literal('dismiss') }),
]);
export type ProductAction = z.infer<typeof productAction>;
export type ProductKind = z.infer<typeof flagProduct>['kind'];
export const productCheckHold = 'Check the approved model, fit or finish in Receiving and staging.';
export interface ProductCheck {
  id: string;
  kind: ProductKind;
  expected: string | null;
  observed: string | null;
  proof: string | null;
  dueOn: string;
  openedAt: string;
  scopeChanged: boolean;
  resolution: 'verify' | 'dismiss' | null;
  confirmed: string | null;
  evidence: string | null;
  resolvedAt: string | null;
}
