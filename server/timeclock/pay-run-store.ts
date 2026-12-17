import { z } from "zod";
import { bigserial, jsonb, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { timeclockSchema, users } from "@shared/schema/timeclock";
import type { PayProfile, PayRun } from "@shared/timeclock/pay-run";
import type { db } from "./db";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const cents = z.number().int().min(-10000000000).max(10000000000);
export const receiptSchema = z
  .object({
    id: z.string().min(1).max(180),
    provider: z.enum(["quickbooks", "wise"]),
    reference: z
      .string()
      .trim()
      .min(2)
      .max(120)
      .regex(/^[^\x00-\x1f]+$/),
    status: z.enum(["submitted", "paid", "failed", "adjustment"]),
    payDate: z.string().date(),
    grossCents: cents,
    netCents: cents,
    deductionsCents: cents,
    note: z.string().trim().max(500).optional(),
  })
  .strict();
export type Receipt = z.infer<typeof receiptSchema>;

export const profiles = timeclockSchema.table("pay_profiles", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: varchar("user_id")
    .notNull()
    .references(() => users.id),
  effective: text("effective").notNull(),
  terms: jsonb("terms").$type<PayProfile>().notNull(),
  actor: text("actor").notNull(),
  revision: bigserial("revision", { mode: "number" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
export const runs = timeclockSchema.table("pay_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: varchar("user_id")
    .notNull()
    .references(() => users.id),
  start: text("start_day").notNull(),
  end: text("end_day").notNull(),
  snapshot: jsonb("snapshot").$type<PayRun>().notNull(),
  approvedBy: text("approved_by"),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
});
export const evidence = timeclockSchema.table("pay_evidence", {
  id: uuid("id").defaultRandom().primaryKey(),
  recordId: text("record_id").notNull(),
  provider: text("provider").notNull(),
  reference: text("reference").notNull(),
  status: text("status").notNull(),
  details: jsonb("details").$type<Receipt>().notNull(),
  actor: text("actor").notNull(),
  revision: bigserial("revision", { mode: "number" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
export type RunRecord = typeof runs.$inferSelect;
