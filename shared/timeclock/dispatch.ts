import { z } from "zod";

const date = z.iso.date().refine(v => v >= "2000-01-01" && v <= "2100-12-31");
const id = z.string().min(1).max(128);
const reference = z.string().regex(/^[A-Za-z0-9_.:-]+$/);

export const dispatchQuery = z.strictObject({
  from: date.optional(), to: date.optional(), workerId: id.optional(), mine: z.boolean().optional(),
});

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const reason = z.enum(["crew_cancelled", "rescheduled", "reassigned", "site_unavailable"]);
const planChange = z.strictObject({
  workerId: id,
  stopKey: reference.min(1).max(96).describe("Opaque stable visit key per worker. Reuse across corrections, dates, projects and channels."),
  projectId: id.describe("Active Timeclock project ID"),
  date,
  arrival: time.describe("Eastern site arrival HH:mm, never departure"),
  end: time.nullish().describe("Confirmed same-day end HH:mm Eastern, only if known"),
  travelMinutes: z.number().int().min(0).max(1440).nullish().describe("Known travel minutes from the preceding stop to this one, never guess"),
  cancellationReason: reason.optional(),
  action: z.enum(["schedule", "cancel"]),
  expectedRevision: z.number().int().min(0).max(2147483646).describe("0 for new visit, otherwise revision from list_dispatch"),
  preview: z.boolean().describe("Validate without changing the plan when true"),
});

export const manualDispatch = planChange.extend({ previewToken: z.string().max(128).optional() });

// Provenance fields are optional at the transport boundary only to acknowledge
// exact retries of previously saved legacy events. New writes require all five.
export const dispatchUpdate = planChange.extend({
  source: z.enum(["sms", "call", "slack", "email"]),
  changedBy: z.enum(["ben", "mike"]).describe("Original verified author or speaker only"),
  sourceRef: reference.min(8).max(160).describe("Stable opaque source message ID plus visit slot. Reuse across edits, never include text or contact details."),
  sourceVersion: z.number().int().min(1).max(2147483647).optional().describe("Required monotonic source revision, starting at 1"),
  originalAt: z.iso.datetime({ offset: true }).optional().describe("Required original creation time. Resolve relative dates in Eastern from this instant."),
  origin: z.literal("original_human").optional().describe("Required. Verify the human sender upstream and exclude bot/app relays and quotations."),
  instruction: z.literal("confirmed_crew").optional().describe("Required. Exclude customer requests, suggestions, deletions and reports of past work."),
  timeKind: z.enum(["arrival", "unqualified"]).optional().describe("Required. An unqualified time means site arrival."),
  issuedAt: z.iso.datetime({ offset: true }).describe("Original event/edit timestamp with offset, never ingestion time"),
});

export const dispatchAcknowledgement = z.strictObject({
  id: z.uuid(),
  revision: z.number().int().min(1).max(2147483647),
});
export type DispatchAcknowledgement = z.infer<typeof dispatchAcknowledgement>;
export type DispatchReceipt = DispatchAcknowledgement & { acknowledgedAt: string };

export type DispatchQuery = z.infer<typeof dispatchQuery>;
export type ManualDispatch = z.infer<typeof manualDispatch>;
export type DispatchUpdate = z.infer<typeof dispatchUpdate>;
export interface DispatchStop {
  id: string;
  workerId: string;
  workerName: string;
  stopKey: string;
  projectId: string;
  projectName: string;
  date: string;
  arrival: string;
  status: "scheduled" | "cancelled";
  source: DispatchUpdate["source"] | "manual";
  changedBy: DispatchUpdate["changedBy"] | "admin" | "project_manager";
  end?: string | null;
  travelMinutes?: number | null;
  cancellationReason?: z.infer<typeof reason> | null;
  originalAt?: string | null;
  sourceVersion?: number | null;
  issuedAt: string;
  revision: number;
  recordedAt?: string;
  acknowledgedAt?: string | null;
  canAcknowledge?: boolean;
}
export interface DispatchPlan { today: string; stops: DispatchStop[]; canPlan: boolean }
export interface DispatchOptions {
  workers: { workerId: string; workerName: string }[];
  projects: { projectId: string; projectName: string; jobName: string }[];
}
