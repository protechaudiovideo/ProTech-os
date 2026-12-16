import { and, eq, gte, lte, sql } from "drizzle-orm";
import { db } from "./db";
import { readRouting, weeklyRoute, assertWeeklyDates } from "./payroll-routing";
import { approvedPtoMinutes } from "./pto";
import { isEmployee } from "@shared/timeclock/worker-policy";
import { appSettings, paychecks, timeEntries, users, type InsertPaycheck, type Paycheck } from "@shared/schema/timeclock";
import { paycheckContextRange } from "@shared/timeclock/weekly-hours";
import { getNextPayrollPeriod } from "@shared/timeclock/payroll-period";
import { paycheckMetadataKey, parsePaycheckMetadata, type PaycheckCalculationMetadata } from "@shared/timeclock/paycheck-override";
import { PayrollError, assertNoOverlap, assertRecalculable, assertUnsent, buildRecalculationPreview, buildNewPaycheckCalculation, assertPayrollSnapshot, withLockedPaycheck } from "./payroll-calculation";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function saveCalculationMetadata(tx: Transaction, id: string, value: PaycheckCalculationMetadata) {
  await tx.insert(appSettings).values({ key: paycheckMetadataKey(id), value: JSON.stringify(value) })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: JSON.stringify(value) } });
}

// All payroll writes serialize by employee across processes, including transfer claims.
async function lockEmployee(tx: Transaction, userId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`payroll:${userId}`}, 0))`);
}

async function withPaycheck<T>(id: string, action: (tx: Transaction, paycheck: Paycheck) => Promise<T>): Promise<T> {
  return db.transaction(async tx => {
    return withLockedPaycheck({
      readPaycheck: async key => (await tx.select().from(paychecks).where(eq(paychecks.id, key)))[0],
      lockEmployee: userId => lockEmployee(tx, userId),
      lockPaycheck: async key => (await tx.select().from(paychecks).where(eq(paychecks.id, key)).for("update"))[0],
    }, id, async current => {
      const [person] = await tx.select().from(users).where(eq(users.id, current.userId));
      if (!person || !isEmployee(person)) throw new PayrollError("Subcontractors are excluded from employee payroll", 400);
      return action(tx, current);
    });
  });
}

async function previewInTransaction(tx: Transaction, paycheck: Paycheck) {
  const [metadata] = await tx.select().from(appSettings).where(eq(appSettings.key, paycheckMetadataKey(paycheck.id)));
  if (metadata) throw new PayrollError("Weekly-overtime paychecks cannot use legacy recalculation. Use the read-only calculation preview.");
  const { start, end } = assertRecalculable(paycheck);
  const rows = await tx.select().from(paychecks).where(eq(paychecks.userId, paycheck.userId));
  assertNoOverlap(rows, start, end, paycheck.id);
  // Lock the source relation as well as rows: row locks alone miss concurrent inserts
  // into the period. This short transaction never makes external network requests.
  await tx.execute(sql`LOCK TABLE timeclock.time_entries IN SHARE MODE`);
  const [employee] = await tx.select().from(users).where(eq(users.id, paycheck.userId)).for("share");
  if (!employee) throw new PayrollError("Employee not found", 404);
  const entries = await tx.select().from(timeEntries).where(and(
    eq(timeEntries.userId, paycheck.userId), gte(timeEntries.clockInTime, start), lte(timeEntries.clockInTime, end),
  )).for("share");
  const ptoMinutes = await approvedPtoMinutes(tx, paycheck.userId, start, end);
  return buildRecalculationPreview(paycheck, entries, employee.driveTimeAllowance ?? 45, new Date(), ptoMinutes);
}

export function previewPaycheck(id: string) {
  return withPaycheck(id, (tx, paycheck) => previewInTransaction(tx, paycheck));
}

export function recalculatePaycheck(id: string, expectedSnapshot: unknown) {
  if (typeof expectedSnapshot !== "string" || !/^[a-f0-9]{64}$/.test(expectedSnapshot)) {
    throw new PayrollError("A valid expectedSnapshot is required", 400);
  }
  return withPaycheck(id, async (tx, paycheck) => {
    const preview = await previewInTransaction(tx, paycheck);
    assertPayrollSnapshot(preview.expectedSnapshot, expectedSnapshot);
    const [updated] = await tx.update(paychecks).set({
      periodStart: new Date(preview.periodStart), periodEnd: new Date(preview.periodEnd),
      totalMinutes: preview.totalMinutes, ptoMinutes: preview.ptoMinutes, overtimeMinutes: 0, totalPay: preview.totalPay,
    }).where(eq(paychecks.id, id)).returning();
    return updated;
  });
}

export function createPayrollPaycheck(data: InsertPaycheck) {
  return db.transaction(async tx => {
    await lockEmployee(tx, data.userId);
    const rows = await tx.select().from(paychecks).where(eq(paychecks.userId, data.userId));
    if (weeklyRoute(await readRouting(tx), data.userId, data.periodEnd))
      assertWeeklyDates(data.periodStart, data.periodEnd);
    assertNoOverlap(rows, data.periodStart, data.periodEnd);
    await tx.execute(sql`LOCK TABLE timeclock.time_entries IN SHARE MODE`);
    const [employee] = await tx.select().from(users).where(eq(users.id, data.userId)).for("share");
    if (!employee) throw new PayrollError("Employee not found", 404);
    if (!isEmployee(employee)) throw new PayrollError("Subcontractors are excluded from employee payroll", 400);
    const context = paycheckContextRange(data.periodStart, data.periodEnd);
    const entries = await tx.select().from(timeEntries).where(and(eq(timeEntries.userId, data.userId),
      gte(timeEntries.clockInTime, context.start), lte(timeEntries.clockInTime, context.end))).for("share");
    const ptoMinutes = await approvedPtoMinutes(tx, data.userId, data.periodStart, data.periodEnd);
    const { calculatedOvertimeMinutes, ...amounts } = buildNewPaycheckCalculation(entries, employee.driveTimeAllowance ?? 45,
      data.periodStart, data.periodEnd, data.hourlyRate, ptoMinutes, data.overtimeMinutes ?? null);
    const [created] = await tx.insert(paychecks).values({
      ...data, ...amounts,
    }).returning();
    await saveCalculationMetadata(tx, created.id, { policy: "weekly-40", calculatedRegularMinutes: amounts.totalMinutes,
      calculatedOvertimeMinutes, manualOvertimeMinutes: data.overtimeMinutes ?? null });
    return created;
  });
}

export function generateNextPaycheck(userId: string, createdBy: string) {
  return db.transaction(async tx => {
    await lockEmployee(tx, userId);
    await tx.execute(sql`LOCK TABLE timeclock.time_entries IN SHARE MODE`);
    const [employee] = await tx.select().from(users).where(eq(users.id, userId)).for("share");
    if (!employee || !isEmployee(employee) || !employee.isActive || !["technician", "manager"].includes(employee.role ?? "") || !employee.hourlyRate) return null;
    const rows = await tx.select().from(paychecks).where(eq(paychecks.userId, userId));
    if (!rows.length) return null;
    const latest = rows.reduce((a, b) => a.periodEnd > b.periodEnd ? a : b);
    const { start, end } = getNextPayrollPeriod(latest.periodEnd);
    if (end >= new Date() || weeklyRoute(await readRouting(tx), userId, end)) return null;
    assertNoOverlap(rows, start, end);
    const context = paycheckContextRange(start, end);
    const entries = await tx.select().from(timeEntries).where(and(eq(timeEntries.userId, userId),
      gte(timeEntries.clockInTime, context.start), lte(timeEntries.clockInTime, context.end))).for("share");
    const ptoMinutes = await approvedPtoMinutes(tx, userId, start, end);
    const { calculatedOvertimeMinutes, ...amounts } = buildNewPaycheckCalculation(entries, employee.driveTimeAllowance ?? 45,
      start, end, employee.hourlyRate, ptoMinutes);
    const [created] = await tx.insert(paychecks).values({
      userId, createdBy, periodStart: start, periodEnd: end, hourlyRate: employee.hourlyRate,
      ...amounts,
      autoGenerated: true, notes: "Auto-generated paycheck",
    }).returning();
    await saveCalculationMetadata(tx, created.id, { policy: "weekly-40", calculatedRegularMinutes: amounts.totalMinutes,
      calculatedOvertimeMinutes, manualOvertimeMinutes: null });
    return created;
  });
}

export function editPayrollPaycheck(id: string, data: Partial<Paycheck>) {
  return withPaycheck(id, async (tx, current) => {
    assertUnsent(current);
    const minutes = data.totalMinutes ?? current.totalMinutes;
    const overtime = data.overtimeMinutes ?? current.overtimeMinutes;
    const rate = data.hourlyRate ?? current.hourlyRate;
    const [updated] = await tx.update(paychecks).set({
      ...data, ptoMinutes: current.ptoMinutes,
      totalPay: Math.round(((minutes + (current.ptoMinutes ?? 0)) / 60 * rate + overtime / 60 * rate * 1.5) * 100) / 100,
    }).where(eq(paychecks.id, id)).returning();
    if (data.overtimeMinutes !== undefined) {
      const [saved] = await tx.select().from(appSettings).where(eq(appSettings.key, paycheckMetadataKey(id)));
      const metadata = saved ? parsePaycheckMetadata(saved.value) : {
        policy: "weekly-40" as const, calculatedRegularMinutes: null, calculatedOvertimeMinutes: null, manualOvertimeMinutes: null,
      };
      await saveCalculationMetadata(tx, id, { ...metadata, manualOvertimeMinutes: data.overtimeMinutes });
    }
    return updated;
  });
}

export function deletePayrollPaycheck(id: string) {
  return withPaycheck(id, async (tx, current) => {
    assertUnsent(current);
    await tx.delete(paychecks).where(eq(paychecks.id, id));
    return true;
  });
}

/** Persist before contacting Wise. Ambiguous failures deliberately remain claimed; never auto-retry a payment. */
export function claimPaycheckTransfer(id: string) {
  return withPaycheck(id, async (tx, current) => {
    assertUnsent(current);
    if (!Number.isFinite(current.totalPay) || current.totalPay <= 0) throw new PayrollError("Invalid payment amount", 400);
    const [claimed] = await tx.update(paychecks).set({ wiseStatus: "dispatch_pending" })
      .where(eq(paychecks.id, id)).returning();
    return claimed;
  });
}