import { z } from "zod";

const date = z.iso.date().refine(v => v >= "2000-01-01" && v <= "2100-12-31");
const id = z.string().min(1).max(128);
const reference = z.string().regex(/^[A-Za-z0-9_.:-]+$/);

export const dispatchQuery = z.strictObject({
  from: date.optional(), to: date.optional(), workerId: id.optional(), mine: z.boolean().optional(),
});

export const manualDispatch = z.strictObject({
  workerId: id,
  stopKey: reference.min(1).max(96).describe("Opaque stable visit key per worker. Reuse across corrections, dates, projects and channels."),
  projectId: id.describe("Active Timeclock project ID"),
  date,
  arrival: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("Eastern site arrival HH:mm, never departure"),
  action: z.enum(["schedule", "cancel"]),
  expectedRevision: z.number().int().min(0).max(2147483646).describe("0 for new visit, otherwise revision from list_dispatch"),
  preview: z.boolean().describe("Validate without changing the plan when true"),
});

export const dispatchUpdate = manualDispatch.extend({
  source: z.enum(["sms", "call", "slack", "email"]),
  changedBy: z.enum(["ben", "mike"]).describe("Original verified author or speaker only"),
  sourceRef: reference.min(8).max(160).describe("Opaque event + edit version ID. No private content or contact details."),
  issuedAt: z.iso.datetime({ offset: true }).describe("Original event/edit timestamp with offset, never ingestion time"),
});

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
  changedBy: DispatchUpdate["changedBy"] | "admin";
  issuedAt: string;
  revision: number;
}
export interface DispatchPlan { today: string; stops: DispatchStop[] }
