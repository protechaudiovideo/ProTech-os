import { runs, evidence } from "./pay-run-store";
import { and, eq, gte, lte, sql, desc, inArray, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { paychecks, ptoAllowances, ptoRequests, users, type User } from "@shared/schema/timeclock";
import { earliestPtoDate, LEAVE_DAY_HOURS, LEAVE_DAY_MINUTES } from "@shared/timeclock/leave";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { PayrollError, assertUnsent } from "./payroll-calculation";
import { isEmployee } from "@shared/timeclock/worker-policy";

type Reader = Pick<typeof db, "select">;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export const ptoYearSchema = z.coerce.number().int().min(2000).max(2100);
export const leaveTypeSchema = z.enum(["pto", "sick"]);
export const allowanceSchema = z.object({
  userId: z.string().min(1),
  year: ptoYearSchema,
  hours: z.number().min(0).max(8784).multipleOf(LEAVE_DAY_HOURS, "Set the allowance in whole days."),
  leaveType: leaveTypeSchema.optional(),
  alsoSetNextYear: z.boolean().optional(),
});
const leaveDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  try { return getPayrollDateKey(value) === value; } catch { return false; }
}, "Enter a valid date");
const dayFields = {
  hours: z.literal(LEAVE_DAY_HOURS, "Leave is paid in full eight-hour days only."),
  notes: z.string().trim().max(1000).optional(),
};
export const requestPtoSchema = z.strictObject({ ...dayFields, date: leaveDate, leaveType: z.literal("pto").optional() });
const employeeLeaveSchema = z.union([
  z.strictObject({ ...dayFields, date: leaveDate, leaveType: leaveTypeSchema }),
  z.strictObject({ ...dayFields, dates: z.array(leaveDate).min(1).max(366), leaveType: z.literal("pto") }),
]);
export const recordLeaveSchema = requestPtoSchema.extend({
  userId: z.string().min(1),
  leaveType: leaveTypeSchema,
  sourceEventId: z.string().trim().min(1).max(500).optional(),
});
export const reviewPtoSchema = z.object({
  status: z.enum(["approved", "rejected", "cancelled"]),
  reviewNote: z.string().trim().max(1000).optional(),
});

// Shared with payroll creation, recalculation, edits and transfer claims.
async function lockActiveEmployee(tx: Transaction, userId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`payroll:${userId}`}, 0))`);
  // The worker can be archived between authentication and this write. Hold the
  // row through commit so an archive cannot slip past the eligibility check.
  const [person] = await tx.select({ isActive: users.isActive, employmentType: users.employmentType })
    .from(users).where(eq(users.id, userId)).for("share");
  if (!person) throw new PayrollError("Employee not found", 404);
  if (!isEmployee(person)) throw new PayrollError("Subcontractors are not eligible for PTO", 400);
  if (!person.isActive) throw new PayrollError("Worker is archived. Reactivate before changing leave or allowances.");
}

export async function approvedPtoMinutes(reader: Reader, userId: string, start: Date, end: Date) {
  const rows = await reader.select({ minutes: ptoRequests.minutes }).from(ptoRequests).where(and(
    eq(ptoRequests.userId, userId), eq(ptoRequests.status, "approved"),
    gte(ptoRequests.date, getPayrollDateKey(start)), lte(ptoRequests.date, getPayrollDateKey(end)),
  ));
  return rows.reduce((sum, row) => sum + row.minutes, 0);
}

async function balance(reader: Reader, userId: string, year: number, leaveType = "pto") {
  const [allowance] = await reader.select().from(ptoAllowances).where(and(
    eq(ptoAllowances.userId, userId), eq(ptoAllowances.year, year), eq(ptoAllowances.leaveType, leaveType),
  ));
  const rows = await reader.select().from(ptoRequests).where(and(
    eq(ptoRequests.userId, userId), eq(ptoRequests.leaveType, leaveType), gte(ptoRequests.date, `${year}-01-01`), lte(ptoRequests.date, `${year}-12-31`),
  ));
  return summarizeLeave(userId, allowance?.minutes ?? 0, rows);
}

function summarizeLeave(userId: string, allowedMinutes: number, rows: { status: string; minutes: number }[]) {
  const approvedMinutes = rows.filter(r => r.status === "approved").reduce((sum, r) => sum + r.minutes, 0);
  const pendingMinutes = rows.filter(r => r.status === "pending").reduce((sum, r) => sum + r.minutes, 0);
  return { userId, allowedMinutes, approvedMinutes, pendingMinutes, remainingMinutes: allowedMinutes - approvedMinutes - pendingMinutes };
}

export async function getPto(actor: Pick<User, "id" | "role">, year: number) {
  const people = await db.select({ id: users.id, displayName: users.displayName, username: users.username }).from(users)
    .where(and(eq(users.employmentType, "employee"), actor.role === "admin" ? undefined : eq(users.id, actor.id)));
  // Use the same rows for the totals and history. Loading both years in Settings
  // should cost a fixed number of queries regardless of team size.
  const allowances = await db.select().from(ptoAllowances).where(and(
    actor.role === "admin" ? undefined : eq(ptoAllowances.userId, actor.id), eq(ptoAllowances.year, year),
  ));
  const requests = await db.select().from(ptoRequests).where(and(
    actor.role === "admin" ? undefined : eq(ptoRequests.userId, actor.id),
    gte(ptoRequests.date, `${year}-01-01`), lte(ptoRequests.date, `${year}-12-31`),
  )).orderBy(desc(ptoRequests.date), desc(ptoRequests.createdAt));
  const balancesFor = (leaveType: "pto" | "sick") => people.map(person => {
    const matches = (row: { userId: string; leaveType: string }) => row.userId === person.id && row.leaveType === leaveType;
    return {
      ...summarizeLeave(person.id, allowances.find(matches)?.minutes ?? 0, requests.filter(matches)),
      displayName: person.displayName || person.username,
    };
  });
  return { year, balances: balancesFor("pto"), sickBalances: balancesFor("sick"), requests };
}

export async function setPtoAllowance(data: z.infer<typeof allowanceSchema>) {
  const leaveType = data.leaveType ?? "pto";
  return db.transaction(async tx => {
    await lockActiveEmployee(tx, data.userId);
    const years = [data.year];
    if (data.alsoSetNextYear) years.push(ptoYearSchema.parse(data.year + 1));
    const minutes = data.hours * 60;
    for (const year of years) {
      const current = await balance(tx, data.userId, year, leaveType);
      if (minutes < current.approvedMinutes + current.pendingMinutes) {
        throw new PayrollError(`The ${year} allowance cannot be less than approved and pending leave.`);
      }
    }
    const [saved] = await tx.insert(ptoAllowances).values(years.map(year => ({ userId: data.userId, year, minutes, leaveType })))
      .onConflictDoUpdate({ target: [ptoAllowances.userId, ptoAllowances.year, ptoAllowances.leaveType], set: { minutes } }).returning();
    return saved;
  });
}

async function coveringPaychecks(tx: Transaction, userId: string, dates: string[]) {
  const rows = await tx.select().from(paychecks).where(eq(paychecks.userId, userId));
  const approved = await tx.select({start:runs.start,end:runs.end}).from(runs)
    .where(and(eq(runs.userId,userId),isNotNull(runs.approvedAt)));
  if (approved.some(check => dates.some(d=>check.start<=d && check.end>=d)))
    throw new PayrollError("An approved paycheck covers these dates. Reconcile payroll first.");
  const covered = rows.filter(row => {
    const start = getPayrollDateKey(row.periodStart);
    const end = getPayrollDateKey(row.periodEnd);
    return dates.some(date => start <= date && date <= end);
  });
  if (covered.length && (await tx.select({id:evidence.id}).from(evidence)
      .where(inArray(evidence.recordId,covered.map(c=>c.id))).limit(1)).length)
    throw new PayrollError("A recorded payment covers these dates.");
  return covered;
}

// Reserve all selected days together. A conflict on any date leaves the entire request untouched.
async function reservePto(actor: User, dates: string[], notes?: string) {
  if (!isEmployee(actor)) throw new PayrollError("Subcontractors are not eligible for PTO", 403);
  if (new Set(dates).size !== dates.length) throw new PayrollError("Select each PTO date only once.", 400);
  const firstDay = earliestPtoDate(getPayrollDateKey(new Date()));
  if (dates.some(date => date < firstDay)) throw new PayrollError(`PTO requires at least 14 days' notice. Choose ${firstDay} or later.`, 400);
  return db.transaction(async tx => {
    await lockActiveEmployee(tx, actor.id);
    const existing = await tx.select().from(ptoRequests).where(and(eq(ptoRequests.userId, actor.id), inArray(ptoRequests.date, dates)));
    if (existing.some(row => row.status === "pending" || row.status === "approved")) {
      throw new PayrollError("One or more dates already have pending or approved leave.");
    }
    const byYear = new Map<number, number>();
    for (const date of dates) {
      const year = Number(date.slice(0, 4));
      byYear.set(year, (byYear.get(year) ?? 0) + LEAVE_DAY_MINUTES);
    }
    for (const [year, minutes] of byYear) {
      const current = await balance(tx, actor.id, year);
      if (minutes > current.remainingMinutes) throw new PayrollError(`Not enough available PTO in ${year}. Ask an admin to check your allowance.`);
    }
    const checks = await coveringPaychecks(tx, actor.id, dates);
    for (const check of checks) assertUnsent(check);
    return tx.insert(ptoRequests).values(dates.map(date => ({
      userId: actor.id, date, minutes: LEAVE_DAY_MINUTES, notes: notes || null, leaveType: "pto",
    }))).returning();
  });
}

export async function requestPto(actor: User, data: z.infer<typeof requestPtoSchema>) {
  const [created] = await reservePto(actor, [data.date], data.notes);
  return created;
}

export async function submitEmployeeLeave(actor: User, input: unknown) {
  if (actor.role !== "technician" || actor.employmentType !== "employee" || !actor.loginEnabled || !actor.isActive) {
    throw new PayrollError("Only employee technicians can request leave", 403);
  }
  const data = employeeLeaveSchema.parse(input);
  if ("dates" in data) return reservePto(actor, data.dates, data.notes);
  if (data.leaveType === "sick") {
    if (data.date !== getPayrollDateKey(new Date())) throw new PayrollError("You can only report a sick day for today.", 400);
    return recordLeave({ ...data, userId: actor.id }, null);
  }
  return requestPto(actor, { ...data, leaveType: "pto" });
}

// Historical approvals still count as saved and can be reversed at their original amount.
function assertApprovable(leaveType: string, date: string, minutes: number) {
  if (minutes !== LEAVE_DAY_MINUTES) {
    throw new PayrollError("Only full eight-hour days can be approved. Reject this request and record a full day if needed.");
  }
  if (leaveType === "sick" && date > getPayrollDateKey(new Date())) {
    throw new PayrollError("Sick days cannot be scheduled in advance.", 400);
  }
}

export async function reviewPto(actor: Pick<User, "id" | "role">, id: string, data: z.infer<typeof reviewPtoSchema>) {
  if (actor.role !== "admin") throw new PayrollError("Only admins can edit leave", 403);
  return db.transaction(async tx => {
    const [initial] = await tx.select().from(ptoRequests).where(eq(ptoRequests.id, id));
    if (!initial) throw new PayrollError("PTO request not found", 404);
    await lockActiveEmployee(tx, initial.userId);
    const [current] = await tx.select().from(ptoRequests).where(eq(ptoRequests.id, id)).for("update");
    const reversing = current.status === "approved" && data.status === "cancelled";
    if (current.status !== "pending" && !reversing) throw new PayrollError("Only pending leave or approved leave being cancelled can be changed");
    if (data.status === "approved") assertApprovable(current.leaveType, current.date, current.minutes);
    if (data.status === "approved" || reversing) {
      const available = await balance(tx, current.userId, Number(current.date.slice(0, 4)), current.leaveType);
      if (available.remainingMinutes < 0) throw new PayrollError("Yearly PTO allowance exceeded");
      const checks = await coveringPaychecks(tx, current.userId, [current.date]);
      if (checks.length > 1) throw new PayrollError("Overlapping paychecks must be corrected before approving PTO");
      for (const check of checks) {
        assertUnsent(check);
        const ptoMinutes = (check.ptoMinutes ?? 0) + (reversing ? -current.minutes : current.minutes);
        if (ptoMinutes < 0) throw new PayrollError("Paycheck leave total is inconsistent; reconcile payroll first");
        await tx.update(paychecks).set({
          ptoMinutes,
          totalPay: Math.round(((check.totalMinutes + ptoMinutes) / 60 * check.hourlyRate
            + check.overtimeMinutes / 60 * check.hourlyRate * 1.5) * 100) / 100,
        }).where(eq(paychecks.id, check.id));
      }
    }
    const [saved] = await tx.update(ptoRequests).set({
      status: data.status, reviewNote: data.reviewNote || null, reviewedBy: actor.id || null, reviewedAt: new Date(),
    }).where(eq(ptoRequests.id, id)).returning();
    return saved;
  });
}

// Admin entries, MCP imports and same-day sick check-ins use one payroll transaction.
// Only a human admin review supplies a reviewer ID.
export async function recordLeave(data: z.infer<typeof recordLeaveSchema>, reviewedBy: string | null) {
  return db.transaction(async tx => {
    await lockActiveEmployee(tx, data.userId);
    const minutes = LEAVE_DAY_MINUTES;
    const existing = await tx.select().from(ptoRequests).where(and(eq(ptoRequests.userId, data.userId), eq(ptoRequests.date, data.date)));
    const sourced = data.sourceEventId && existing.find(row => row.sourceEventId === data.sourceEventId);
    if (sourced) {
      if (sourced.minutes !== minutes || sourced.leaveType !== data.leaveType || sourced.status !== "approved")
        throw new PayrollError("This calendar event was already recorded with different details or cancelled. Review the existing leave; do not create another entry.");
      return sourced;
    }
    assertApprovable(data.leaveType, data.date, minutes);
    if (existing.some(row => row.status === "pending" || row.status === "approved"))
      throw new PayrollError("Pending or approved leave already exists for this employee and date. Review it before recording another entry.");
    const available = await balance(tx, data.userId, Number(data.date.slice(0, 4)), data.leaveType);
    if (minutes > available.remainingMinutes) throw new PayrollError("Not enough remaining leave. An admin must adjust the annual allowance first.");
    const checks = await coveringPaychecks(tx, data.userId, [data.date]);
    if (checks.length > 1) throw new PayrollError("Overlapping paychecks must be corrected before recording leave");
    for (const check of checks) {
      assertUnsent(check);
      const ptoMinutes = (check.ptoMinutes ?? 0) + minutes;
      await tx.update(paychecks).set({
        ptoMinutes,
        totalPay: Math.round(((check.totalMinutes + ptoMinutes) / 60 * check.hourlyRate
          + check.overtimeMinutes / 60 * check.hourlyRate * 1.5) * 100) / 100,
      }).where(eq(paychecks.id, check.id));
    }
    const [saved] = await tx.insert(ptoRequests).values({
      userId: data.userId, date: data.date, leaveType: data.leaveType, minutes,
      sourceEventId: data.sourceEventId ?? null, notes: data.notes || null,
      status: "approved", reviewedBy, reviewedAt: new Date(),
    }).returning();
    return saved;
  });
}
