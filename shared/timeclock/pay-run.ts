// All money is USD in integer cents. Dates are inclusive Eastern calendar dates.
import { z } from "zod";

export const payProfileSchema = z
  .object({
    effective: z.string().date(), // first day of a complete pay period; anchors the schedule
    classification: z.enum(["w2", "1099"]),
    schedule: z.enum(["full-time", "part-time"]),
    basis: z.enum(["hourly", "salary"]),
    amountCents: z.number().int().positive().max(1000000000),
    unit: z.enum(["hour", "week", "biweekly", "month", "year"]),
    frequency: z.enum(["weekly", "biweekly", "monthly"]),
    provider: z.enum(["quickbooks", "wise"]), // Grok handles both
    overtimeRateCents: z.number().int().positive().max(1_500_000_000).nullable(), // derived, null = ineligible
  })
  .strict();
export type PayProfile = z.infer<typeof payProfileSchema>;

export const salaryUnitsPerYear = { week: 52, biweekly: 26, month: 12, year: 1 };
const annualHours = 40 * 52;

// Keep the salary fraction intact. Only round a rate for display, or an earnings
// line after applying the 1.5 multiplier and all eligible minutes.
function rateBasis(amountCents: number, unit: PayProfile["unit"]) {
  return unit === "hour"
    ? { amount: amountCents, hours: 1 }
    : { amount: amountCents * salaryUnitsPerYear[unit], hours: annualHours };
}

export function overtimePayCents(amountCents: number, unit: PayProfile["unit"], minutes: number) {
  const { amount, hours } = rateBasis(amountCents, unit);
  return Math.round((amount * 3 * minutes) / (hours * 2 * 60));
}

export function payRates(amountCents: number, unit: PayProfile["unit"]) {
  const { amount, hours } = rateBasis(amountCents, unit);
  return {
    hourlyRateCents: Math.round(amount / hours),
    overtimeRateCents: overtimePayCents(amountCents, unit, 60),
  };
}

export type WorkerPay = {
  userId: string;
  name: string;
  hourlyRate: number | null; // legacy $/hour
  profiles: PayProfile[]; // newest first
  version: string;
  suggestion?: Partial<PayProfile>;
};
export type PaySettings = { today: string; employees: WorkerPay[] };
export type PayPeriod = { start: string; end: string };
export type PayMinutes = {
  regularMinutes: number;
  overtimeMinutes: number;
  ptoMinutes: number;
  sickMinutes: number;
  excludedDriveMinutes: number;
};
export type PayCalculation = PayMinutes & {
  weeks: (PayMinutes & PayPeriod)[];
  baseCents: number;
  overtimeCents: number;
  leaveCents: number;
  grossCents: number;
  issues: string[];
  sourceHash: string;
};
export type PayRun = PayPeriod &
  PayCalculation & {
    userId: string;
    name: string;
    profile: PayProfile | null;
    version: string;
    state: "open" | "blocked" | "ready" | "approved" | "changed" | "recorded";
    handoff: string; // plain text preview, never an instruction to send twice
    id?: string; // immutable record if approved
  };
export type LedgerEntry = PayPeriod & {
  id: string;
  userId: string;
  name: string;
  archived: boolean;
  provider: "quickbooks" | "wise" | "unknown";
  status: "approved" | "changed" | "paid" | "unverified" | "adjustment" | "submitted" | "failed";
  grossCents: number;
  netCents: number | null;
  deductionsCents: number | null;
  regularMinutes: number;
  overtimeMinutes: number;
  ptoMinutes: number;
  sickMinutes: number | null;
  payDate: string | null;
  reference: string | null;
  note: string | null;
  approvedAt: string | null;
  legacy: boolean;
  parentId?: string;
  handoff?: string;
};
export type PayDashboard = { today: string; runs: PayRun[]; ledger: LedgerEntry[] };
// GET /api/admin/pay-settings => PaySettings
// PUT /api/admin/pay-settings/:userId  {profile:PayProfile,version:string}
// GET /api/admin/pay-runs => PayDashboard (current and last closed periods plus unresolved drafts)
// POST /api/admin/pay-runs/approve {userId,start,version}
// POST /api/admin/pay-runs/receipt {id, provider:"quickbooks"|"wise", status:"paid"|"submitted"|"failed"|"adjustment", reference, payDate, grossCents, netCents, deductionsCents, note?}
// All writes return {ok:true}. Receipt is provider evidence only. Amounts nonnegative except adjustment.
// Settings and dashboard query keys must invalidate each other on save. No mutations send payments.
