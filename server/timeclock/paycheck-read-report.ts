import { z } from "zod";
import { and, eq, gte, lte, inArray } from "drizzle-orm";
import { db } from "./db";
import { appSettings, users, timeEntries, paychecks, type TimeEntry, type Paycheck } from "@shared/schema/timeclock";
import { payrollDateRange, getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { computePaycheckWorkMinutes, paycheckContextRange } from "@shared/timeclock/weekly-hours";
import { reportFields } from "./payroll-read-reports";
import { paycheckMetadataKey, parsePaycheckMetadata, type PaycheckCalculationMetadata } from "@shared/timeclock/paycheck-override";

export const paycheckReadFields = {
  userId: z.string().min(1),
  periodStart: reportFields.start,
  periodEnd: reportFields.end,
};
const schema = z.object(paycheckReadFields);
export type PaycheckReadInput = z.infer<typeof schema>;
export type PaycheckReadData = {
  employee: { id: string; displayName: string | null; employmentType: string; driveTimeAllowance: number | null };
  entries: TimeEntry[];
  paychecks: Pick<Paycheck, "id" | "periodStart" | "periodEnd" | "totalMinutes" | "overtimeMinutes" | "ptoMinutes">[];
  metadata?: Record<string, PaycheckCalculationMetadata>;
};

/** SELECT-only, consistent snapshot. Never call payroll write/preview services or audit wrappers. */
export async function loadPaycheckReadData(raw: PaycheckReadInput): Promise<PaycheckReadData> {
  const input = schema.parse(raw);
  const { start, end } = payrollDateRange(input.periodStart, input.periodEnd);
  const context = paycheckContextRange(start, end);
  return db.transaction(async tx => {
    const [employee] = await tx.select({
      id: users.id, displayName: users.displayName, employmentType: users.employmentType,
      driveTimeAllowance: users.driveTimeAllowance,
    }).from(users).where(eq(users.id, input.userId));
    if (!employee) throw new Error("Employee not found");
    if (employee.employmentType !== "employee") throw new Error("Subcontractors are excluded from employee payroll");
    const entries = await tx.select().from(timeEntries).where(and(eq(timeEntries.userId, input.userId),
      gte(timeEntries.clockInTime, context.start), lte(timeEntries.clockInTime, context.end)));
    const saved = await tx.select({
      id: paychecks.id, periodStart: paychecks.periodStart, periodEnd: paychecks.periodEnd,
      totalMinutes: paychecks.totalMinutes, overtimeMinutes: paychecks.overtimeMinutes, ptoMinutes: paychecks.ptoMinutes,
    }).from(paychecks).where(eq(paychecks.userId, input.userId));
    const metadataRows = saved.length ? await tx.select().from(appSettings)
      .where(inArray(appSettings.key, saved.map(p => paycheckMetadataKey(p.id)))) : [];
    const metadata: Record<string, PaycheckCalculationMetadata> = {};
    for (const p of saved) {
      const row = metadataRows.find(m => m.key === paycheckMetadataKey(p.id));
      if (row) metadata[p.id] = parsePaycheckMetadata(row.value);
    }
    return { employee, entries, paychecks: saved, metadata };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export function paycheckOvertime(raw: PaycheckReadInput, data: PaycheckReadData) {
  const input = schema.parse(raw);
  const { start, end } = payrollDateRange(input.periodStart, input.periodEnd);
  if (data.employee.id !== input.userId || data.employee.employmentType !== "employee")
    throw new Error("Employee not found or excluded from payroll");
  const allowance = data.employee.driveTimeAllowance ?? 45;
  // Exactly like paycheck generation: select by clock-in, include the full closed entry,
  // attribute overnight entries to their start day, and clamp invalid durations to zero.
  const entries = data.entries.filter(e => e.userId === input.userId &&
    new Date(e.clockInTime) >= start && new Date(e.clockInTime) <= end);
  const { weeks, ...totals } = computePaycheckWorkMinutes(data.entries.filter(e => e.userId === input.userId),
    allowance, input.periodStart, input.periodEnd);
  const existingPaychecks = data.paychecks.filter(p =>
    getPayrollDateKey(p.periodStart) === input.periodStart && getPayrollDateKey(p.periodEnd) === input.periodEnd,
  ).map(p => ({
    id: p.id, regularMinutes: p.totalMinutes, overtimeMinutes: p.overtimeMinutes, ptoMinutes: p.ptoMinutes,
    manualOvertimeMinutes: data.metadata?.[p.id]?.manualOvertimeMinutes ?? null,
    overrideStatus: data.metadata?.[p.id] ? (data.metadata[p.id].manualOvertimeMinutes !== null ? "manual" : "calculated") : "legacy_unknown",
    calculatedAtCreation: data.metadata?.[p.id] ? {
      regularMinutes: data.metadata[p.id].calculatedRegularMinutes,
      overtimeMinutes: data.metadata[p.id].calculatedOvertimeMinutes,
    } : null,
    effectiveSavedOvertimeMinutes: p.overtimeMinutes,
    matchesComputed: p.totalMinutes === totals.regularMinutes && p.overtimeMinutes === totals.overtimeMinutes,
    regularMinutesDifference: totals.regularMinutes - p.totalMinutes,
    overtimeMinutesDifference: totals.overtimeMinutes - p.overtimeMinutes,
    exactTimestampBounds: new Date(p.periodStart).getTime() === start.getTime() && new Date(p.periodEnd).getTime() === end.getTime(),
  }));
  return {
    ...input, userName: data.employee.displayName, timeZone: "America/New_York",
    workweek: "Sunday–Saturday", driveTimeAllowance: allowance, weeks, totals, existingPaychecks,
    excludedOpenEntryIds: entries.filter(e => !e.clockOutTime).map(e => e.id),
    calculationBasis: "Fresh paycheck generation from current entries and current driveTimeAllowance, not a saved paycheck override.",
    overtimePolicy: "First 2,400 billable worked minutes per Sunday–Saturday week are regular; remaining minutes are overtime at 1.5x. Full boundary weeks determine the chronological split; only in-period clock-in days contribute to period totals. Manual period-level overrides win, including zero; no weekly allocation is invented for overrides.",
    notes: [
      "Regular minutes are worked billable minutes (paycheck totalMinutes); paid leave is separate.",
      "Commute exclusions are per day/per commute; overnight entries belong to their clock-in day, as in paycheck generation.",
      "Saved figures may differ because of manual overrides, changed entries/allowance, or legacy timestamp boundaries. Differences are reported, never overwritten.",
      "Legacy paychecks have no override provenance; legacy_unknown is not an inferred manual override. Saved amounts remain authoritative and unchanged.",
    ],
  };
}
