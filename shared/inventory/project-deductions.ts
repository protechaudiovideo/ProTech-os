import { z } from "zod";

const optionalText = z.string().max(500).default("");
const nullableOptionalText = z.preprocess(value => value ?? "", z.string().max(500));
export const projectDeductionSchema = z.object({
  eventKind: z.enum(["deduct", "revert"]).default("deduct"),
  deductCycle: z.number().int().positive().max(2_147_483_647).default(1),
  eventId: optionalText,
  projectItemId: z.string().trim().min(1).max(500),
  projectId: nullableOptionalText,
  projectName: nullableOptionalText,
  itemName: nullableOptionalText,
  modelPartSku: nullableOptionalText,
  quantity: z.number().int().positive().max(2_147_483_647).optional(),
  fromStatus: z.string().trim().min(1).max(100),
  toStatus: z.string().trim().min(1).max(100),
  actorName: nullableOptionalText,
  occurredAt: z.preprocess(value => value ?? "", z.union([z.literal(""), z.string().datetime({ offset: true })])),
}).strict().superRefine((input, ctx) => {
  if (input.eventKind === "deduct" && input.quantity === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["quantity"], message: "Quantity is required for deduct events." });
  }
  if (input.eventKind === "revert" && !input.eventId.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["eventId"], message: "A unique eventId is required for revert events." });
  }
});

export type ProjectDeductionInput = z.infer<typeof projectDeductionSchema>;
export const deductionLinkSchema = z.object({
  projectItemId: z.string().trim().min(1).max(500),
  inventoryItemId: z.string().min(1).max(200),
}).strict();
export const deductionListSchema = z.object({
  result: z.enum(["applied", "needs_match", "needs_review", "ignored"]).optional(),
  projectId: z.string().max(500).optional(),
  projectName: z.string().max(500).optional(),
  project: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

export const deductionFlagListSchema = z.object({
  projectItemId: z.string().max(500).optional(),
  projectId: z.string().max(500).optional(),
  status: z.enum(["open", "resolved", "all"]).default("open"),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
