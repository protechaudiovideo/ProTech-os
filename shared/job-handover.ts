import { z } from 'zod';
import { fieldPrivate } from './field-visits';

const day = z.iso.date();
const text = z.string().trim().min(3).max(1000).refine(
  value => !fieldPrivate.test(value) && !/\b(?:pin|token|cost)\s*[:=]/i.test(value),
  'Leave out links, prices, costs and credentials. Keep this note safe for the field team.',
);
const punch = z.strictObject({
  kind: z.literal('punch'), itemId: z.string().uuid().optional(),
  action: text, ownerId: z.string().uuid(), dueDate: day, blocking: z.boolean(),
});
const debrief = z.strictObject({ kind: z.literal('debrief'), summary: text });
const proof = { on: day, summary: text };
const identity = { revision: z.number().int().min(0), operationId: z.string().uuid() };

// Agents may coordinate work. Proof of what a person demonstrated, signed off
// or fixed must come from that person, just like physical installation.
export const coordinationSchema = z.strictObject({
  ...identity, event: z.discriminatedUnion('kind', [punch, debrief]),
});
export const handoverSchema = z.strictObject({
  ...identity,
  event: z.discriminatedUnion('kind', [
    punch, debrief,
    z.strictObject({ kind: z.literal('training'), ...proof }),
    z.strictObject({ kind: z.literal('programming'), ...proof }),
    z.strictObject({ kind: z.literal('support'), on: day, owner: text }),
    z.strictObject({ kind: z.literal('handover'), on: day, demonstration: text, usable: z.literal(true) }),
    z.strictObject({ kind: z.literal('resolve'), itemId: z.string().uuid(), ...proof }),
    z.strictObject({ kind: z.literal('punch_complete'), on: day }),
    z.strictObject({ kind: z.literal('reopen'), reason: text, ownerId: z.string().uuid(), dueDate: day }),
  ]),
});
export type HandoverInput = z.infer<typeof handoverSchema>;
export type HandoverEvent = HandoverInput['event'];
export type PunchItem = {
  id: string; action: string; ownerId: string; owner: string; dueDate: string; blocking: boolean;
  resolvedOn: string | null; resolution: string | null; resolvedBy: string | null;
};
export type HandoverView = {
  jobId: string; revision: number; today: string;
  trainedOn: string | null; trainingSummary: string | null;
  programmedOn: string | null; programmingSummary: string | null;
  handoverOn: string | null; acceptedBy: string | null; demonstration: string | null;
  supportOwner: string | null; supportOn: string | null;
  debrief: string | null; punchCompleteOn: string | null;
  firstInstallOn: string | null; commissioned: boolean | null;
  blockers: string[];
  punch: PunchItem[];
  people: { id: string; name: string }[];
  history: { revision: number; event: HandoverEvent['kind']; who: string; at: string; bot: boolean }[];
  access: { manager: boolean; submit: boolean; transfer: boolean; service: boolean; userId: string; owner?: true };
  replay?: boolean; siteHold?: string | null;
};
