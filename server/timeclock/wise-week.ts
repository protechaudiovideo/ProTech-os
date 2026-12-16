import { and, eq, gt, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { clockInRequests, clockOutRequests, paychecks, ptoRequests, timeEntries, users } from "@shared/schema/timeclock";
import { getPayrollDateKey, getPayrollWeekRange, payrollDateRange } from "@shared/timeclock/payroll-period";
import { db } from "./db";
import { buildNewPaycheckCalculation, PayrollError } from "./payroll-calculation";

function weeklyRange(start: string) {
  try {
    const week = getPayrollWeekRange(payrollDateRange(start, start).start);
    if (week.weekKey === start) return { from: week.start, through: new Date(+week.end - 1) };
  } catch { /* Use the same validation message for invalid calendar dates. */ }
  throw new PayrollError("Select a Sunday in YYYY-MM-DD format.", 400);
}

/** Gross weekly review only. No saved check, recipient, quote or payment is created. */
export async function wiseWeek(workerId: string, start: string) {
  if (typeof workerId !== "string" || !workerId.trim()) throw new PayrollError("Choose an employee.", 400);
  const { from, through } = weeklyRange(start);
  const end = getPayrollDateKey(through);
  return db.transaction(async tx => {
    const now = Date.now();
    const closed = now > +through;
    const [employee] = await tx.select({
      id: users.id, displayName: users.displayName, firstName: users.firstName, lastName: users.lastName,
      username: users.username, employmentType: users.employmentType, isActive: users.isActive,
      driveTimeAllowance: users.driveTimeAllowance, hourlyRate: users.hourlyRate,
    }).from(users).where(eq(users.id, workerId));
    if (!employee || employee.id !== workerId) throw new PayrollError("Employee not found.", 404);
    if (employee.employmentType !== "employee" || !employee.isActive)
      throw new PayrollError("Weekly review requires an active employee.", 400);
    const name = employee.displayName || [employee.firstName, employee.lastName].filter(Boolean).join(" ") || employee.username;
    const issues = new Set<string>();

    // Carry-in entries can overlap this week, but pay belongs to the Eastern clock-in date.
    const entries = await tx.select().from(timeEntries).where(and(
      eq(timeEntries.userId, workerId), lte(timeEntries.clockInTime, through),
      or(gte(timeEntries.clockInTime, from), gt(timeEntries.clockOutTime, from), isNull(timeEntries.clockOutTime)),
    ));
    const history = entries.filter(e => e.userId === workerId && e.clockInTime <= through &&
      (e.clockInTime >= from || !e.clockOutTime || e.clockOutTime > from)).sort((a,b) => +a.clockInTime - +b.clockInTime);
    let latest = -Infinity;
    for (const shift of history) {
      const finish = shift.clockOutTime?.getTime() ?? now;
      const duration = Math.round((finish - +shift.clockInTime) / 60_000);
      if (!shift.clockOutTime) issues.add("Open shift");
      if (+shift.clockInTime < latest) issues.add("Overlapping shifts");
      latest = Math.max(latest, finish);
      if (duration <= 0 || (shift.breakMinutes ?? 0) < 0 || (shift.breakMinutes ?? 0) > duration ||
          (shift.breakStartTime && (shift.clockOutTime || shift.breakStartTime < shift.clockInTime || +shift.breakStartTime > finish)))
        issues.add("Invalid shift or break");
      if (duration > 960) issues.add("Shift over 16 hours");
    }
    const ids = history.map(e => e.id);
    const pendingIn = await tx.select({ id: clockInRequests.id }).from(clockInRequests).where(and(
      eq(clockInRequests.userId, workerId), eq(clockInRequests.status, "pending"),
      or(inArray(clockInRequests.timeEntryId, ids), and(gte(clockInRequests.requestedClockInTime, from),
        lte(clockInRequests.requestedClockInTime, through)))));
    const pendingOut = await tx.select({ id: clockOutRequests.id }).from(clockOutRequests).where(and(
      eq(clockOutRequests.userId, workerId), eq(clockOutRequests.status, "pending"), inArray(clockOutRequests.timeEntryId, ids)));
    if (pendingIn.length || pendingOut.length) issues.add("Pending time change");
    const leave = await tx.select({ status: ptoRequests.status, minutes: ptoRequests.minutes }).from(ptoRequests).where(and(
      eq(ptoRequests.userId, workerId), gte(ptoRequests.date, start), lte(ptoRequests.date, end)));
    if (leave.some(r => r.status === "pending")) issues.add("Pending leave request");
    const ptoMinutes = leave.reduce((total, r) => total + (r.status === "approved" ? r.minutes : 0), 0);

    const checks = await tx.select({
      periodStart: paychecks.periodStart, periodEnd: paychecks.periodEnd, hourlyRate: paychecks.hourlyRate,
      totalMinutes: paychecks.totalMinutes, overtimeMinutes: paychecks.overtimeMinutes, ptoMinutes: paychecks.ptoMinutes,
      totalPay: paychecks.totalPay, wiseTransferId: paychecks.wiseTransferId, wiseStatus: paychecks.wiseStatus,
    }).from(paychecks).where(and(eq(paychecks.userId, workerId), lte(paychecks.periodStart, through), gte(paychecks.periodEnd, from)));
    const exact = checks.length === 1 && +checks[0].periodStart === +from &&
      +checks[0].periodEnd === +through ? checks[0] : null;
    if (checks.length && !exact) issues.add("Another paycheck covers part or all of this week");
    if (checks.some(c => c.wiseTransferId || c.wiseStatus)) issues.add("A Wise transfer is already recorded or pending");
    const rate = exact ? exact.hourlyRate : employee.hourlyRate;
    if (!rate || !Number.isFinite(rate) || rate <= 0) issues.add("Verify the hourly rate");
    const totals = buildNewPaycheckCalculation(history, employee.driveTimeAllowance ?? 45, from, through, rate ?? 0, ptoMinutes);
    if (exact && (exact.totalMinutes !== totals.totalMinutes || exact.overtimeMinutes !== totals.overtimeMinutes ||
        exact.ptoMinutes !== ptoMinutes || exact.totalPay !== totals.totalPay))
      issues.add("Saved weekly paycheck differs from the calculated hours or pay");
    if (!totals.totalMinutes && !totals.overtimeMinutes && !ptoMinutes) issues.add("No payable time this week");
    const gross = exact ? exact.totalPay : totals.totalPay;
    const totalPay = closed && !issues.size && Number.isFinite(gross) && gross > 0 ? gross : null;
    return { workerId, name, start, end, closed, regularMinutes: totals.totalMinutes,
      overtimeMinutes: totals.overtimeMinutes, ptoMinutes, totalPay, issues: [...issues] };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
