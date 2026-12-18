import { createHash } from "node:crypto";
import { and, gt, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { clockInRequests, clockOutRequests, ptoRequests, timeEntries, type User } from "@shared/schema/timeclock";
import { overtimePayCents, salaryUnitsPerYear, type PayCalculation, type PayMinutes, type PayPeriod, type PayProfile } from "@shared/timeclock/pay-run";
import { getAnchoredPayrollPeriod, getPayrollDateKey, getPayrollWeekRange, payrollDateRange } from "@shared/timeclock/payroll-period";
import { computePaycheckWorkMinutes, paycheckContextRange } from "@shared/timeclock/weekly-hours";
import type { db } from "./db";
import { PayrollError } from "./payroll-calculation";

type Worker = Pick<User, "id" | "driveTimeAllowance">;
type Reader = Pick<typeof db, "select">;

function calendarDate(day: string) {
  try {
    if (getPayrollDateKey(day) === day) return new Date(day + "T00:00:00Z");
  } catch { /* Present a payroll validation error below. */ }
  throw new PayrollError("Enter a valid calendar date (YYYY-MM-DD).", 400);
}

export function shiftDate(day: string, offset: number) {
  const date = calendarDate(day);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

/** Inclusive Eastern dates. Count calendar days, never elapsed hours across DST. */
export function payPeriod(frequency: PayProfile["frequency"], anchor: string | null, day: string): PayPeriod {
  const date = calendarDate(day);
  if (frequency === "monthly") {
    const start = day.slice(0, 8) + "01";
    date.setUTCMonth(date.getUTCMonth() + 1, 0);
    return { start, end: date.toISOString().slice(0, 10) };
  }
  if (frequency === "weekly") {
    const start = getPayrollWeekRange(payrollDateRange(day, day).start).weekKey;
    return { start, end: shiftDate(start, 6) };
  }
  // A configured biweekly schedule can start on any weekday. Unconfigured
  // workers use the existing QuickBooks calendar for the time preview.
  if (!anchor) {
    const range = getAnchoredPayrollPeriod(payrollDateRange(day, day).start);
    return { start: getPayrollDateKey(range.start), end: getPayrollDateKey(range.end) };
  }
  const elapsed = (+date - +calendarDate(anchor)) / 86_400_000;
  const start = shiftDate(anchor, Math.floor(elapsed / 14) * 14);
  return { start, end: shiftDate(start, 13) };
}

const runsPerYear = { weekly: 52, biweekly: 26, monthly: 12 };

/** Round each earnings line once in cents. Salary already covers paid time off. */
function earnings(profile: PayProfile | null, totals: PayMinutes) {
  let baseCents = 0, leaveCents = 0, overtimeCents = 0;
  if (profile) {
    const { amountCents, basis, unit, frequency, overtimeRateCents } = profile;
    if (basis === "hourly" && unit === "hour") {
      baseCents = Math.round(amountCents * totals.regularMinutes / 60);
      leaveCents = Math.round(amountCents * (totals.ptoMinutes + totals.sickMinutes) / 60);
    } else if (basis === "salary" && unit !== "hour") {
      baseCents = Math.round(amountCents * salaryUnitsPerYear[unit] / runsPerYear[frequency]);
    } else {
      throw new PayrollError("Check the pay amount and unit for this employee.", 400);
    }
    if (overtimeRateCents !== null) overtimeCents = overtimePayCents(amountCents, unit, totals.overtimeMinutes);
  }
  return { baseCents, leaveCents, overtimeCents, grossCents: baseCents + leaveCents + overtimeCents };
}

function byWorker<T extends {userId: string}>(rows: T[]) {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const existing = grouped.get(row.userId);
    if (existing) existing.push(row);
    else grouped.set(row.userId, [row]);
  }
  return (id: string) => grouped.get(id) ?? [];
}

// Read four tables once through the caller's transaction, including both OT
// boundary weeks. A batch may include separated runs from different years.
async function readSources(tx: Reader, ids: string[], first: string, last: string) {
  const from = payrollDateRange(first, first).start;
  const through = payrollDateRange(last, last).end;
  const context = paycheckContextRange(from, through);
  // Include the next day for overlaps with overnight shifts ending outside a week.
  const next = shiftDate(last, 1);
  const end = new Date(Math.max(+context.end, +payrollDateRange(next, next).end));
  const entries = await tx.select({
    id: timeEntries.id, userId: timeEntries.userId, locationType: timeEntries.locationType,
    clockInTime: timeEntries.clockInTime, clockOutTime: timeEntries.clockOutTime,
    breakMinutes: timeEntries.breakMinutes, breakStartTime: timeEntries.breakStartTime,
    projectId: timeEntries.projectId, isManual: timeEntries.isManual,
  }).from(timeEntries).where(and(
    inArray(timeEntries.userId, ids), lte(timeEntries.clockInTime, end),
    or(gte(timeEntries.clockInTime, context.start), gt(timeEntries.clockOutTime, context.start), isNull(timeEntries.clockOutTime)),
  )).orderBy(timeEntries.clockInTime, timeEntries.id);
  const pendingIn = await tx.select({
    id: clockInRequests.id, userId: clockInRequests.userId, entryId: clockInRequests.timeEntryId,
    proposed: clockInRequests.requestedClockInTime,
  }).from(clockInRequests).where(and(
    inArray(clockInRequests.userId, ids), inArray(clockInRequests.status, ["pending", "processing"]),
  )).orderBy(clockInRequests.id);
  const pendingOut = await tx.select({
    id: clockOutRequests.id, userId: clockOutRequests.userId, entryId: clockOutRequests.timeEntryId,
    proposed: clockOutRequests.requestedClockOutTime,
  }).from(clockOutRequests).where(and(
    inArray(clockOutRequests.userId, ids), inArray(clockOutRequests.status, ["pending", "processing"]),
  )).orderBy(clockOutRequests.id);
  const leave = await tx.select({
    id: ptoRequests.id, userId: ptoRequests.userId, date: ptoRequests.date, leaveType: ptoRequests.leaveType,
    minutes: ptoRequests.minutes, status: ptoRequests.status,
  }).from(ptoRequests).where(and(
    inArray(ptoRequests.userId, ids), inArray(ptoRequests.status, ["pending", "approved"]),
    gte(ptoRequests.date, first), lte(ptoRequests.date, last),
  )).orderBy(ptoRequests.date, ptoRequests.id);
  return { entries: byWorker(entries), pendingIn: byWorker(pendingIn), pendingOut: byWorker(pendingOut), leave: byWorker(leave) };
}

type Sources = Awaited<ReturnType<typeof readSources>>;

function calculate(worker: Worker, period: PayPeriod, profile: PayProfile | null, sources: Sources): PayCalculation {
  const range = payrollDateRange(period.start, period.end);
  const context = paycheckContextRange(range.start, range.end);
  const through = range.end;
  // Earlier shifts in the first week affect OT. Later shifts cannot change a run
  // unless they overlap its last overnight shift.
  const last = shiftDate(period.end, 1);
  const overlapThrough = payrollDateRange(last, last).end;
  const entries = sources.entries(worker.id).filter(e => e.clockInTime <= overlapThrough &&
    (e.clockInTime >= context.start || !e.clockOutTime || e.clockOutTime > context.start));
  const relevant = entries.filter(e => e.clockInTime <= through);
  const ids = new Set(relevant.map(e => e.id));
  const pendingIn = sources.pendingIn(worker.id).filter(row =>
    (row.entryId && ids.has(row.entryId)) || (row.proposed >= context.start && row.proposed <= through));
  const pendingOut = sources.pendingOut(worker.id).filter(row => ids.has(row.entryId));
  const leave = sources.leave(worker.id).filter(row => row.date >= period.start && row.date <= period.end);
  const issues = new Set<string>();
  if (!profile) issues.add("Set up pay");
  if (pendingIn.length || pendingOut.length) issues.add("Pending time change");
  const allowance = worker.driveTimeAllowance ?? 45;
  if (!Number.isInteger(allowance) || allowance < 0) issues.add("Invalid drive allowance");
  const payable: typeof entries = [];
  let latestEnd = -Infinity;
  for (const e of entries) {
    if (+e.clockInTime < latestEnd) issues.add("Overlapping shifts");
    if (e.clockInTime > through) break;
    const finish = e.clockOutTime?.getTime() ?? Infinity;
    latestEnd = Math.max(latestEnd, finish);
    if (!e.clockOutTime) {
      issues.add("Open shift");
      continue;
    }
    const duration = Math.round((finish - +e.clockInTime) / 60_000);
    const rest = e.breakMinutes ?? 0;
    if (!Number.isSafeInteger(duration) || duration <= 0 || rest < 0 || rest > duration || e.breakStartTime) {
      issues.add("Invalid shift or break");
      continue;
    }
    if (duration > 960) issues.add("Shift over 16 hours");
    payable.push(e);
  }

  const worked = computePaycheckWorkMinutes(payable, allowance, period.start, period.end);
  const weeks = worked.weeks.map(w => {
    // Ineligible workers retain every worked minute at their ordinary rate.
    const ordinary = profile?.overtimeRateCents === null ? w.overtimeMinutes : 0;
    return {
      start: w.includedStart, end: w.includedEnd,
      regularMinutes: w.regularMinutes + ordinary, overtimeMinutes: w.overtimeMinutes - ordinary,
      excludedDriveMinutes: w.excludedDriveMinutes, ptoMinutes: 0, sickMinutes: 0,
    };
  });
  const approvedDates = new Set<string>();
  for (const row of leave) {
    if (row.status === "pending") {
      issues.add("Pending leave request");
      continue;
    }
    if (approvedDates.has(row.date)) issues.add("Multiple leave entries on one day");
    approvedDates.add(row.date);
    const week = weeks.find(w => row.date >= w.start && row.date <= w.end);
    if (!week || row.minutes <= 0 || row.minutes > 1440 || (row.leaveType !== "pto" && row.leaveType !== "sick")) {
      issues.add("Invalid leave entry");
      continue;
    }
    if (row.leaveType === "pto") week.ptoMinutes += row.minutes;
    else week.sickMinutes += row.minutes;
  }
  const totals: PayMinutes = { regularMinutes: 0, overtimeMinutes: 0, ptoMinutes: 0, sickMinutes: 0, excludedDriveMinutes: 0 };
  for (const week of weeks) {
    totals.regularMinutes += week.regularMinutes;
    totals.overtimeMinutes += week.overtimeMinutes;
    totals.excludedDriveMinutes += week.excludedDriveMinutes;
    totals.ptoMinutes += week.ptoMinutes;
    totals.sickMinutes += week.sickMinutes;
  }
  const amounts = earnings(profile, totals);
  if (profile && !amounts.grossCents) issues.add("No payable time");
  const sourceHash = createHash("sha256").update(JSON.stringify({
    workerId: worker.id, allowance, start: period.start, end: period.end,
    profile: profile && Object.entries(profile).sort(([a], [b]) => a.localeCompare(b)),
    entries: relevant, pendingIn, pendingOut, leave,
    issues: [...issues],
  })).digest("hex");
  return { ...totals, ...amounts, weeks, issues: [...issues], sourceHash };
}

type RunInput = { employee: Worker; period: PayPeriod; profile: PayProfile | null };

export async function preparePayRuns(tx: Reader, items: readonly RunInput[]): Promise<PayCalculation[]> {
  if (!items.length) return [];
  const ids = new Set<string>();
  let { start, end } = items[0].period;
  for (const { employee, period } of items) {
    ids.add(employee.id);
    if (period.start < start) start = period.start;
    if (period.end > end) end = period.end;
  }
  const sources = await readSources(tx, [...ids], start, end);
  return items.map(({ employee, period, profile }) => calculate(employee, period, profile, sources));
}

export async function calculatePayRun(
  tx: Reader, employee: Worker, period: PayPeriod, profile: PayProfile | null,
): Promise<PayCalculation> {
  const [result] = await preparePayRuns(tx, [{ employee, period, profile }]);
  return result;
}
