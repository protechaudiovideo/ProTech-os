import { and, eq, gte, lte, sql, desc } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { paychecks, ptoAllowances, ptoRequests, users, type User } from "@shared/schema/timeclock";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { PayrollError, assertUnsent } from "./payroll-calculation";
import { isEmployee } from "@shared/timeclock/worker-policy";

type Reader = Pick<typeof db, "select">;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export const ptoYearSchema = z.coerce.number().int().min(2000).max(2100);
const hours = z.number().finite().min(0).max(8784).multipleOf(0.25);
export const leaveTypeSchema = z.enum(["pto", "sick"]);
export const allowanceSchema = z.object({ userId: z.string().min(1), year: ptoYearSchema, hours, leaveType: leaveTypeSchema.optional() });
export const requestPtoSchema = z.object({
  leaveType: leaveTypeSchema.optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
    try { return getPayrollDateKey(value) === value; } catch { return false; }
  }, "Enter a valid date"),
  hours: hours.min(0.25).max(24),
  notes: z.string().trim().max(1000).optional(),
});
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
async function lockEmployee(tx: Transaction, userId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`payroll:${userId}`}, 0))`);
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
  const approvedMinutes = rows.filter(r => r.status === "approved").reduce((sum, r) => sum + r.minutes, 0);
  const pendingMinutes = rows.filter(r => r.status === "pending").reduce((sum, r) => sum + r.minutes, 0);
  const allowedMinutes = allowance?.minutes ?? 0;
  return { userId, allowedMinutes, approvedMinutes, pendingMinutes, remainingMinutes: allowedMinutes - approvedMinutes - pendingMinutes };
}

export async function getPto(actor: Pick<User, "id" | "role">, year: number) {
  const people = await db.select({ id: users.id, displayName: users.displayName, username: users.username }).from(users)
    .where(and(eq(users.employmentType, "employee"), actor.role === "admin" ? undefined : eq(users.id, actor.id)));
  const balances = await Promise.all(people.map(async person => ({
    ...await balance(db, person.id, year), displayName: person.displayName || person.username,
  })));
  const sickBalances = await Promise.all(people.map(async person => ({
    ...await balance(db, person.id, year, "sick"), displayName: person.displayName || person.username,
  })));
  const requests = await db.select().from(ptoRequests).where(and(
    actor.role === "admin" ? undefined : eq(ptoRequests.userId, actor.id),
    gte(ptoRequests.date, `${year}-01-01`), lte(ptoRequests.date, `${year}-12-31`),
  )).orderBy(desc(ptoRequests.date), desc(ptoRequests.createdAt));
  return { year, balances, sickBalances, requests };
}

export async function setPtoAllowance(data: z.infer<typeof allowanceSchema>) {
  const leaveType = data.leaveType ?? "pto";
  return db.transaction(async tx => {
    await lockEmployee(tx, data.userId);
    const [person] = await tx.select().from(users).where(eq(users.id, data.userId));
    if (!person) throw new PayrollError("Employee not found", 404);
    if (!isEmployee(person)) throw new PayrollError("Subcontractors are not eligible for PTO", 400);
    const current = await balance(tx, data.userId, data.year, leaveType);
    const minutes = Math.round(data.hours * 60);
    if (minutes < current.approvedMinutes + current.pendingMinutes) {
      throw new PayrollError("Allowance cannot be less than approved and pending PTO. Reject pending requests first.");
    }
    const [saved] = await tx.insert(ptoAllowances).values({ userId: data.userId, year: data.year, minutes, leaveType })
      .onConflictDoUpdate({ target: [ptoAllowances.userId, ptoAllowances.year, ptoAllowances.leaveType], set: { minutes } }).returning();
    return saved;
  });
}

async function coveringPaychecks(tx: Transaction, userId: string, date: string) {
  const rows = await tx.select().from(paychecks).where(eq(paychecks.userId, userId));
  return rows.filter(row => getPayrollDateKey(row.periodStart) <= date && getPayrollDateKey(row.periodEnd) >= date);
}

export async function requestPto(actor: User, data: z.infer<typeof requestPtoSchema>) {
  if (!isEmployee(actor)) throw new PayrollError("Subcontractors are not eligible for PTO", 403);
  const label = data.leaveType === "sick" ? "sick leave" : "PTO";
  return db.transaction(async tx => {
    await lockEmployee(tx, actor.id);
    const current = await balance(tx, actor.id, Number(data.date.slice(0, 4)), data.leaveType ?? "pto");
    const minutes = Math.round(data.hours * 60);
    if (minutes > current.remainingMinutes) throw new PayrollError(`Not enough available ${label}. Ask an admin to check your yearly allowance.`);
    const existing = await tx.select().from(ptoRequests).where(and(eq(ptoRequests.userId, actor.id), eq(ptoRequests.date, data.date)));
    if (existing.some(row => row.status === "pending" || row.status === "approved")) {
      throw new PayrollError("You already have pending or approved leave for this date.");
    }
    const checks = await coveringPaychecks(tx, actor.id, data.date);
    for (const check of checks) assertUnsent(check);
    const [created] = await tx.insert(ptoRequests).values({
      userId: actor.id, date: data.date, minutes, notes: data.notes || null, leaveType: data.leaveType ?? "pto",
    }).returning();
    return created;
  });
}

export async function reviewPto(actor: Pick<User, "id" | "role">, id: string, data: z.infer<typeof reviewPtoSchema>) {
  if (actor.role !== "admin") throw new PayrollError("Only admins can edit leave", 403);
  return db.transaction(async tx => {
    const [initial] = await tx.select().from(ptoRequests).where(eq(ptoRequests.id, id));
    if (!initial) throw new PayrollError("PTO request not found", 404);
    await lockEmployee(tx, initial.userId);
    const [person] = await tx.select().from(users).where(eq(users.id, initial.userId));
    if (!person || !isEmployee(person)) throw new PayrollError("Subcontractors are not eligible for PTO", 400);
    const [current] = await tx.select().from(ptoRequests).where(eq(ptoRequests.id, id)).for("update");
    const reversing = current.status === "approved" && data.status === "cancelled";
    if (current.status !== "pending" && !reversing) throw new PayrollError("Only pending leave or approved leave being cancelled can be changed");
    if (data.status === "approved" || reversing) {
      const available = await balance(tx, current.userId, Number(current.date.slice(0, 4)), current.leaveType);
      if (available.remainingMinutes < 0) throw new PayrollError("Yearly PTO allowance exceeded");
      const checks = await coveringPaychecks(tx, current.userId, current.date);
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

// Trusted admin/MCP path: create approved leave and adjust unpaid payroll in ONE transaction.
// MCP identity is recorded by the MCP audit; it is not a fake users-table account.
export async function recordLeave(data: z.infer<typeof recordLeaveSchema>, reviewedBy: string | null) {
  return db.transaction(async tx => {
    await lockEmployee(tx, data.userId);
    const [person] = await tx.select().from(users).where(eq(users.id, data.userId));
    if (!person || !isEmployee(person) || !person.isActive) throw new PayrollError("An active employee is required");
    const minutes = Math.round(data.hours * 60);
    const existing = await tx.select().from(ptoRequests).where(and(eq(ptoRequests.userId, data.userId), eq(ptoRequests.date, data.date)));
    const sourced = data.sourceEventId && existing.find(row => row.sourceEventId === data.sourceEventId);
    if (sourced) {
      if (sourced.minutes !== minutes || sourced.leaveType !== data.leaveType || sourced.status !== "approved")
        throw new PayrollError("This calendar event was already recorded with different details or cancelled. Review the existing leave; do not create another entry.");
      return sourced;
    }
    if (existing.some(row => row.status === "pending" || row.status === "approved"))
      throw new PayrollError("Pending or approved leave already exists for this employee and date. Review it before recording another entry.");
    const available = await balance(tx, data.userId, Number(data.date.slice(0, 4)), data.leaveType);
    if (minutes > available.remainingMinutes) throw new PayrollError("Not enough remaining leave. An admin must adjust the annual allowance first.");
    const checks = await coveringPaychecks(tx, data.userId, data.date);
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
