import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { clockInRequests, clockOutRequests, ptoRequests, timeEntries, users } from "@shared/schema/timeclock";
import { payRates, overtimePayCents, type PayProfile } from "@shared/timeclock/pay-run";
import { db } from "../../../server/timeclock/db";
import { calculatePayRun, payPeriod, preparePayRuns, shiftDate } from "../../../server/timeclock/pay-run-calculation";

const hourly: PayProfile = {
  basis: "hourly", unit: "hour", amountCents: 2000, overtimeRateCents: 3501, classification: "w2",
  frequency: "weekly", effective: "2026-11-01", schedule: "full-time", provider: "quickbooks",
};
const week = payPeriod("weekly", null, hourly.effective);

test("inclusive weekly, monthly and custom biweekly boundaries survive DST and calendar rollovers", () => {
  expect(week).toEqual({ start: "2026-11-01", end: "2026-11-07" });
  expect(payPeriod("weekly", null, "2026-03-14")).toEqual({ start: "2026-03-08", end: "2026-03-14" });
  expect(payPeriod("monthly", null, "2028-02-29")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
  expect(payPeriod("monthly", null, "2026-12-26")).toEqual({ start: "2026-12-01", end: "2026-12-31" });
  expect(payPeriod("biweekly", null, "2026-10-31")).toEqual({ start: "2026-10-25", end: "2026-11-07" });
  const anchor = "2026-11-02";
  expect(payPeriod("biweekly", anchor, "2026-11-01")).toEqual({ start: "2026-10-19", end: "2026-11-01" });
  expect(payPeriod("biweekly", anchor, "2026-11-15")).toEqual({ start: anchor, end: "2026-11-15" });
  expect(payPeriod("biweekly", anchor, "2026-11-16")).toEqual({ start: "2026-11-16", end: "2026-11-29" });
  expect(shiftDate("2027-01-01", -1)).toBe("2026-12-31");
  expect(() => payPeriod("monthly", null, "2026-02-29")).toThrow();
  expect(() => payPeriod("biweekly", "invalid", "2026-11-01")).toThrow();
});

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
function fixture(check: (tx: Tx, worker: { id: string; driveTimeAllowance: number }) => Promise<void>) {
  return db.transaction(async tx => {
    const id = randomUUID();
    await tx.insert(users).values({ id, username: id, firstName: "Pay", lastName: "Fixture", driveTimeAllowance: 30 });
    await check(tx, { id, driveTimeAllowance: 30 });
    await tx.delete(clockInRequests).where(eq(clockInRequests.userId, id));
    await tx.delete(clockOutRequests).where(eq(clockOutRequests.userId, id));
    await tx.delete(timeEntries).where(eq(timeEntries.userId, id));
    await tx.delete(ptoRequests).where(eq(ptoRequests.userId, id));
    await tx.delete(users).where(eq(users.id, id));
  });
}

function shift(userId: string, day: string, minutes: number, utcHour = 13) {
  const clockInTime = new Date(day + "T00:00:00Z");
  clockInTime.setUTCHours(utcHour);
  return { userId, clockInTime, clockOutTime: new Date(+clockInTime + minutes * 60_000), locationType: "warehouse" };
}

test("four tens, commute and break deductions, automatic time and a half and full leave days", () =>
  fixture(async (tx, worker) => {
    const userId = worker.id;
    await tx.insert(timeEntries).values([
      ...[1, 2, 3, 4].map(n => shift(userId, shiftDate(week.start, n), 600)),
      { ...shift(userId, "2026-11-06", 60, 12), locationType: "drive" },
      { ...shift(userId, "2026-11-06", 120), breakMinutes: 30 },
    ]);
    await tx.insert(ptoRequests).values([
      { userId, date: "2026-11-06", minutes: 480, status: "approved", leaveType: "sick" },
      { userId, date: "2026-11-07", minutes: 480, status: "approved", leaveType: "pto" },
      { userId, date: "2026-11-07", minutes: 480, status: "cancelled", leaveType: "pto" },
    ]);
    const result = await calculatePayRun(tx, worker, week, hourly);
    expect(result).toMatchObject({
      regularMinutes: 2400, overtimeMinutes: 120, excludedDriveMinutes: 30, sickMinutes: 480, ptoMinutes: 480,
      baseCents: 80000, overtimeCents: 6000, leaveCents: 32000, grossCents: 118000, issues: [],
    });
    expect(await calculatePayRun(tx, worker, week, { ...hourly, overtimeRateCents: null })).toMatchObject({
      regularMinutes: 2520, overtimeMinutes: 0, grossCents: 116000,
    });
    const salary: PayProfile = { ...hourly, basis: "salary", unit: "year", amountCents: 5200000 };
    expect(await calculatePayRun(tx, worker, week, salary)).toMatchObject({
      baseCents: 100000, leaveCents: 0, sickMinutes: 480, ptoMinutes: 480, overtimeCents: 7500, grossCents: 107500,
    });
    expect(await calculatePayRun(tx, worker, week, null)).toMatchObject({
      regularMinutes: 2400, overtimeMinutes: 120, grossCents: 0, issues: ["Set up pay"],
    });
  }));

test("a salary is paid once even without clock entries, with one rounding per period", () =>
  fixture(async (tx, worker) => {
    const salary: PayProfile = {
      ...hourly, basis: "salary", unit: "month", amountCents: 400000, frequency: "biweekly", overtimeRateCents: null,
    };
    const period = payPeriod(salary.frequency, salary.effective, salary.effective);
    expect(await calculatePayRun(tx, worker, period, salary)).toMatchObject({ grossCents: 184615, issues: [] });
    expect(await calculatePayRun(tx, worker, week, hourly)).toMatchObject({ grossCents: 0, issues: ["No payable time"] });
  }));

test("a month uses previous-week hours for OT, excludes their pay and ignores unrelated following shifts", () =>
  fixture(async (tx, worker) => {
    const userId = worker.id;
    const period = payPeriod("monthly", null, "2027-01-07");
    const profile: PayProfile = { ...hourly, frequency: "monthly", effective: period.start };
    await tx.insert(timeEntries).values([
      ...[28, 29, 30, 31].map(n => shift(userId, "2026-12-" + n, 600)),
      shift(userId, "2027-01-01", 480),
      shift(userId, "2027-01-03", 90),
      shift(userId, "2027-02-01", 60, 4), // Jan 31 at 23:00 Eastern
    ]);
    const run = await calculatePayRun(tx, worker, period, profile);
    expect(run).toMatchObject({ regularMinutes: 150, overtimeMinutes: 480, issues: [] });
    expect(run.weeks[0]).toMatchObject({ start: "2027-01-01", end: "2027-01-02", overtimeMinutes: 480 });
    expect(run.weeks.at(-1)).toMatchObject({ start: "2027-01-31", end: "2027-01-31", regularMinutes: 60 });
    await tx.insert(timeEntries).values({ ...shift(userId, "2027-02-01", 60), clockOutTime: null });
    expect(await calculatePayRun(tx, worker, period, profile)).toEqual(run);
  }));

test("open or overlapping shifts, pending edits to either boundary and pending leave block approval", () =>
  fixture(async (tx, worker) => {
    const userId = worker.id;
    const period = payPeriod("biweekly", "2026-11-02", "2026-11-03");
    const [prior, current] = await tx.insert(timeEntries).values([
      shift(userId, "2026-11-01", 600),
      shift(userId, "2026-11-02", 60),
      { ...shift(userId, "2026-11-02", 60, 12), clockOutTime: null },
    ]).returning();
    const run = () => calculatePayRun(tx, worker, period, { ...hourly, effective: period.start, frequency: "biweekly" });
    await tx.insert(clockInRequests).values({
      userId, locationType: "warehouse", requestedClockInTime: new Date("2026-10-01T12:00Z"), timeEntryId: prior.id,
    });
    expect((await run()).issues).toContain("Pending time change");
    await tx.delete(clockInRequests).where(eq(clockInRequests.userId, userId));
    await tx.insert(clockOutRequests).values({
      userId, timeEntryId: current.id, requestedClockOutTime: new Date("2026-11-02T15:00Z"), status: "processing",
    });
    await tx.insert(ptoRequests).values({ userId, date: "2026-11-15", minutes: 480, status: "pending" });
    expect(await run()).toMatchObject({
      regularMinutes: 60, ptoMinutes: 0, issues: expect.arrayContaining([
        "Pending time change", "Open shift", "Overlapping shifts", "Pending leave request",
      ]),
    });
  }));

test("a same-duration edit changes the approval hash even if the amounts are identical", () =>
  fixture(async (tx, worker) => {
    const [row] = await tx.insert(timeEntries).values(shift(worker.id, "2026-11-05", 480)).returning();
    const before = await calculatePayRun(tx, worker, week, hourly);
    expect((await calculatePayRun(tx, worker, week, hourly)).sourceHash).toBe(before.sourceHash);
    await tx.update(timeEntries).set(shift(worker.id, "2026-11-05", 480, 14)).where(eq(timeEntries.id, row.id));
    const after = await calculatePayRun(tx, worker, week, hourly);
    expect(after.grossCents).toBe(before.grossCents);
    expect(after.sourceHash).not.toBe(before.sourceHash);
    expect((await calculatePayRun(tx, worker, week, { ...hourly, provider: "wise" })).sourceHash).not.toBe(after.sourceHash);
  }));

test("batch reads preserve worker and date isolation, order and the single-run approval hashes", () =>
  fixture(async (tx, worker) => {
    const other = { id: randomUUID(), driveTimeAllowance: 0 };
    const later = payPeriod("monthly", null, "2028-01-01");
    const monthly: PayProfile = { ...hourly, frequency: "monthly", effective: later.start };
    await tx.insert(timeEntries).values([
      shift(worker.id, "2026-11-03", 480), shift(worker.id, "2028-01-04", 360), shift(other.id, "2026-11-03", 180),
    ]);
    await tx.insert(clockInRequests).values({
      userId: worker.id, locationType: "warehouse", requestedClockInTime: new Date("2028-01-04T12:00Z"),
    });
    await tx.insert(ptoRequests).values({ userId: worker.id, date: "2028-01-10", minutes: 480, status: "approved" });
    const items = [
      { employee: worker, period: later, profile: monthly },
      { employee: other, period: week, profile: hourly },
      { employee: worker, period: week, profile: hourly },
    ];
    expect(await preparePayRuns(tx, [])).toEqual([]);
    const results = await preparePayRuns(tx, items);
    expect(results).toMatchObject([
      { regularMinutes: 360, ptoMinutes: 480, issues: ["Pending time change"] },
      { regularMinutes: 180, ptoMinutes: 0, issues: [] },
      { regularMinutes: 480, ptoMinutes: 0, issues: [] },
    ]);
    for (const [i, item] of items.entries()) {
      expect(results[i]).toEqual(await calculatePayRun(tx, item.employee, item.period, item.profile));
    }
    await tx.delete(timeEntries).where(eq(timeEntries.userId, other.id));
  }));

test("invalid breaks, negative durations and overlapping overnight shifts cannot pass review", () =>
  fixture(async (tx, worker) => {
    await tx.insert(timeEntries).values([
      { ...shift(worker.id, "2026-11-03", 60), breakMinutes: 90 },
      shift(worker.id, "2026-11-04", -90),
      shift(worker.id, "2026-11-08", 120, 4), // Saturday 23:00 through Sunday 01:00 Eastern
      shift(worker.id, "2026-11-08", 60, 5),
    ]);
    const result = await calculatePayRun(tx, worker, week, hourly);
    expect(result.regularMinutes).toBe(120);
    expect(result.issues).toEqual(expect.arrayContaining(["Invalid shift or break", "Overlapping shifts"]));
  }));

test("salary units yield the same hourly equivalent and overtime independent of pay frequency", () => {
  for (const [unit, amount] of [
    ["hour", 3000], ["week", 120000], ["biweekly", 240000], ["month", 520000], ["year", 6240000],
  ] as const) {
    expect(payRates(amount, unit)).toEqual({ hourlyRateCents: 3000, overtimeRateCents: 4500 });
    expect(overtimePayCents(amount, unit, 90)).toBe(6750);
  }
  expect(payRates(2875, "hour").overtimeRateCents).toBe(4313);
  expect(overtimePayCents(2875, "hour", 120)).toBe(8625);
  expect(payRates(5000000, "year")).toEqual({ hourlyRateCents: 2404, overtimeRateCents: 3606 });
  expect(overtimePayCents(5000000, "year", 300)).toBe(18029);
});
