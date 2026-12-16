// The proposals library (Ben's decisions D-01, D-02, D-03 and D-17): named labor rates, payment options and
// service plans that the team creates and edits, and that proposals pick from. A proposal copies what it
// picks, so later edits to the library never reprice an existing proposal.
import { z } from 'zod';
import { validatePaymentSchedule } from './calc';
import { LIMITS } from './constants';
import { centsSchema, idSchema, milestoneSchema, name, text } from './schemas';

export const LIBRARY_KINDS = ['labor_rate', 'payment_option', 'service_plan'] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

export const LIBRARY_KIND_LABELS: Record<LibraryKind, string> = {
  labor_rate: 'Labor rate',
  payment_option: 'Payment option',
  service_plan: 'Service plan',
};

/** At most this many items of each kind (retired ones included). */
export const LIBRARY_LIMIT = 100;

export const laborRateDataSchema = z.object({
  /** What the customer pays per hour. */
  rateCents: centsSchema,
  /** Internal cost per hour. */
  costCents: centsSchema.default(0),
});

export const paymentOptionDataSchema = z
  .object({
    milestones: z.array(milestoneSchema).min(1, 'Add at least one payment milestone').max(LIMITS.milestones),
  })
  .superRefine((v, ctx) => {
    for (const issue of validatePaymentSchedule(v.milestones)) ctx.addIssue({ code: 'custom', message: issue.message, path: ['milestones'] });
  });

export const servicePlanDataSchema = z.object({
  description: text(LIMITS.description).default(''),
  monthlyCents: centsSchema.default(0),
  annualCents: centsSchema.default(0),
  terms: text(LIMITS.supportTerms).default(''),
});

const common = { id: idSchema.optional(), name: name(), isDefault: z.boolean().default(false) };

/** What the library.save command takes. */
export const libraryItemInputSchema = z.discriminatedUnion('kind', [
  z.object({ ...common, kind: z.literal('labor_rate'), data: laborRateDataSchema }),
  z.object({ ...common, kind: z.literal('payment_option'), data: paymentOptionDataSchema }),
  z.object({ ...common, kind: z.literal('service_plan'), data: servicePlanDataSchema }),
]);
export type LibraryItemInput = z.input<typeof libraryItemInputSchema>;

interface ItemBase {
  id: string;
  name: string;
  /** Labor rates and payment options: the one new proposals start with. Service plans: added to new proposals. */
  isDefault: boolean;
  retiredAt: string | null;
  rev: number;
  createdAt: string;
  updatedAt: string;
}
export type LaborRateItem = ItemBase & { kind: 'labor_rate'; data: z.infer<typeof laborRateDataSchema> };
export type PaymentOptionItem = ItemBase & { kind: 'payment_option'; data: z.infer<typeof paymentOptionDataSchema> };
export type ServicePlanItem = ItemBase & { kind: 'service_plan'; data: z.infer<typeof servicePlanDataSchema> };
export type LibraryItem = LaborRateItem | PaymentOptionItem | ServicePlanItem;

export const activeItems = <K extends LibraryKind>(items: LibraryItem[], kind: K) =>
  items.filter((i): i is Extract<LibraryItem, { kind: K }> => i.kind === kind && !i.retiredAt);
