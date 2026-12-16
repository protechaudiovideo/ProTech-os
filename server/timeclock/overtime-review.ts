import { and, eq, gt, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { clockInRequests, clockOutRequests, paychecks, ptoRequests, timeEntries, users } from "@shared/schema/timeclock";
import { getAnchoredPayrollPeriod, getPayrollDateKey, payrollDateRange } from "@shared/timeclock/payroll-period";
import { computeOvertimeBreakdown } from "@shared/timeclock/weekly-hours";
import { db } from "./db";
import { PayrollError } from "./payroll-calculation";

function reviewPeriod(start: string) {
  try {
    if (typeof start === "string") {
      const period = getAnchoredPayrollPeriod(payrollDateRange(start, start).start);
      if (getPayrollDateKey(period.start) === start) return period;
    }
  } catch { /* Reject malformed dates with the same message as off-cycle dates. */ }
  throw new PayrollError("Choose a biweekly payroll start date (YYYY-MM-DD).", 400);
}

/** Read one anchored two-week period. Neither hourly rates nor pay amounts are needed. */
export async function loadOvertimeReview(start: string) {
  const period = reviewPeriod(start);
  const end = getPayrollDateKey(period.end);
  return db.transaction(async tx => {
    const now = Date.now();
    const people = await tx.select({
      id: users.id, displayName: users.displayName, firstName: users.firstName, lastName: users.lastName,
      username: users.username, driveTimeAllowance: users.driveTimeAllowance, employmentType: users.employmentType,
    }).from(users).where(eq(users.employmentType, "employee"));
    const employees = people.filter(p => p.employmentType === "employee");
    const ids = employees.map(p => p.id);
    // Include carry-in shifts to detect overlap, but pay the full shift on its Eastern clock-in date.
    const entries = await tx.select({
      id: timeEntries.id, userId: timeEntries.userId, clockInTime: timeEntries.clockInTime,
      clockOutTime: timeEntries.clockOutTime, locationType: timeEntries.locationType,
      breakMinutes: timeEntries.breakMinutes, breakStartTime: timeEntries.breakStartTime,
    }).from(timeEntries).where(and(inArray(timeEntries.userId, ids), lte(timeEntries.clockInTime, period.end),
      or(gte(timeEntries.clockInTime, period.start), gt(timeEntries.clockOutTime, period.start), isNull(timeEntries.clockOutTime))));
    const shifts = entries.filter(e => e.clockInTime >= period.start && e.clockInTime <= period.end);
    const shiftIds = shifts.map(e => e.id);
    // A proposed clock-in change can move an entry into or out of this period.
    const pendingIns = await tx.select({ userId: clockInRequests.userId }).from(clockInRequests).where(and(
      eq(clockInRequests.status, "pending"), inArray(clockInRequests.userId, ids),
      or(inArray(clockInRequests.timeEntryId, shiftIds), and(gte(clockInRequests.requestedClockInTime, period.start),
        lte(clockInRequests.requestedClockInTime, period.end)))));
    const pendingOuts = await tx.select({ userId: clockOutRequests.userId }).from(clockOutRequests).where(and(
      eq(clockOutRequests.status, "pending"), inArray(clockOutRequests.timeEntryId, shiftIds)));
    const pendingLeave = await tx.select({ userId: ptoRequests.userId }).from(ptoRequests).where(and(
      eq(ptoRequests.status, "pending"), inArray(ptoRequests.userId, ids), gte(ptoRequests.date, start), lte(ptoRequests.date, end)));
    const checks = await tx.select({
      userId: paychecks.userId, periodStart: paychecks.periodStart, periodEnd: paychecks.periodEnd,
      totalMinutes: paychecks.totalMinutes, overtimeMinutes: paychecks.overtimeMinutes,
    }).from(paychecks).where(and(inArray(paychecks.userId, ids), lte(paychecks.periodStart, period.end),
      gte(paychecks.periodEnd, period.start)));

    const rows = employees.flatMap(person => {
      const id = person.id;
      const issues = new Set<string>();
      const history = entries.filter(e => e.userId === id).sort((a, b) => +a.clockInTime - +b.clockInTime);
      let latestEnd = -Infinity;
      for (const e of history) {
        const finish = e.clockOutTime?.getTime() ?? now;
        const minutes = Math.round((finish - +e.clockInTime) / 60_000);
        if (!e.clockOutTime) issues.add("Open shift");
        if (+e.clockInTime < latestEnd) issues.add("Overlapping shifts");
        latestEnd = Math.max(latestEnd, finish);
        if (minutes <= 0 || (e.breakMinutes ?? 0) < 0 || (e.breakMinutes ?? 0) > minutes ||
            (e.breakStartTime && (e.clockOutTime || e.breakStartTime < e.clockInTime || +e.breakStartTime > finish)))
          issues.add("Invalid shift or break");
        if (minutes > 960) issues.add("Shift over 16 hours");
      }
      if (pendingIns.some(r => r.userId === id) || pendingOuts.some(r => r.userId === id))
        issues.add("Pending time change");
      if (pendingLeave.some(r => r.userId === id)) issues.add("Pending leave request");
      const worked = shifts.filter(e => e.userId === id);
      const breakdown = computeOvertimeBreakdown(worked, () => person.driveTimeAllowance ?? 45);
      const daily = new Map<string, number>();
      let regularMinutes = 0, overtimeMinutes = 0;
      for (const part of breakdown.values()) {
        regularMinutes += part.regularMinutes;
        overtimeMinutes += part.overtimeMinutes;
        if (part.overtimeMinutes > 0) daily.set(part.day, (daily.get(part.day) ?? 0) + part.overtimeMinutes);
      }
      const saved = checks.filter(c => c.userId === id);
      if (saved.length > 1 || saved.some(c => getPayrollDateKey(c.periodStart) !== start || getPayrollDateKey(c.periodEnd) !== end))
        issues.add("Overlapping paycheck period");
      else if (saved.some(c => c.totalMinutes !== regularMinutes || c.overtimeMinutes !== overtimeMinutes))
        issues.add("Saved paycheck hours differ from time entries");
      if (!worked.length && !saved.length && !issues.size) return [];
      const name = person.displayName || [person.firstName, person.lastName].filter(Boolean).join(" ") || person.username;
      const days = Array.from(daily, ([date, overtimeMinutes]) => ({ date, overtimeMinutes }));
      return [{ id, name, regularMinutes, overtimeMinutes, days, issues: [...issues].sort() }];
    });
    rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return { start, end, closed: now > +period.end, employees: rows };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
