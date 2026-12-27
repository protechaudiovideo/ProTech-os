import { afterEach, expect, it, vi } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { appSettings, paychecks, ptoRequests, timeEntries, users } from "@shared/schema/timeclock";
import { payrollDateRange } from "@shared/timeclock/payroll-period";
import type { PayProfile } from "@shared/timeclock/pay-run";
import { resetEnvCache } from "../../server/env";
import { seal } from "../../server/lib/seal";
import { evidence, profiles, runs } from "../../server/timeclock/pay-run-store";
import { approvePayRun, payDashboard, recordReceipt } from "../../server/timeclock/pay-runs";
import { app, createUser, db, loggedIn, resetDb } from "./helpers";

const start = "2026-11-22", end = "2026-12-05";
const hourly: PayProfile = {
  effective: start, provider: "quickbooks", classification: "w2", schedule: "full-time",
  basis: "hourly", unit: "hour", frequency: "biweekly", amountCents: 2000, overtimeRateCents: 3000,
};
const salary: PayProfile = { ...hourly, basis: "salary", unit: "year", amountCents: 5200000, overtimeRateCents: 3750 };
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function setup(terms: PayProfile | null = hourly) {
  await resetDb();
  vi.stubEnv("DATA_ENCRYPTION_KEY", Buffer.alloc(32, 33).toString("base64"));
  resetEnvCache();
  const boss = await createUser({ role: "admin", email: "owner@example.test" });
  const admin = await loggedIn(boss.email);
  const [worker] = await db.insert(users).values({
    username: "worker", firstName: "Payroll", lastName: "Fixture", driveTimeAllowance: 30,
  }).returning();
  const workerId = worker.id;
  if (terms) await db.insert(profiles).values({ userId: workerId, effective: terms.effective, terms, actor: boss.id });
  const wise = terms?.provider === "wise";
  await db.insert(appSettings).values({
    key: "payroll-routing:v1:" + (process.env.VERCEL_ENV || "local"),
    value: seal({ routing: {
      firstPeriod: start, environment: "sandbox", realmId: "123", wiseWorkerId: wise ? workerId : "other",
      employees: [{ workerId: wise ? "other" : workerId, employeeId: "3", payrollItemId: "secret-code" }],
    } }),
  });
  const mint = async (userId: string, scope = "timeclock:read") => (await admin.post("/api/admin/tokens")
    .send({ name: "Fixture", userId, scopes: [scope] }).expect(201)).body.token as string;
  const ownerToken = await mint(boss.id);
  const call = (args: object = {}, token = ownerToken) => request(app).post("/api/agent/tools/timeclock_compare_payroll")
    .set("Authorization", "Bearer " + token).send({ workerId, start, end, ...args });
  const compare = async (args: object = {}) => (await call(args).expect(200)).body.result;
  const shift = (date: string, minutes: number) => {
    const clockInTime = new Date(date + "T13:00:00Z");
    return { userId: workerId, locationType: "warehouse", clockInTime, clockOutTime: new Date(+clockInTime + minutes * 60000) };
  };
  return { boss, workerId, ownerToken, call, compare, mint, shift };
}

it("limits discovery policy and reads to admins with Timeclock scope and one explicit period", async () => {
  const { call, boss, mint, workerId, ownerToken } = await setup(null);
  const pm = await createUser({ role: "project_manager", email: "pm@example.test" });
  const pmToken = await mint(pm.id);
  const discover = async (token: string) => (await request(app).get("/api/agent/tools")
    .set("Authorization", "Bearer " + token).expect(200)).body.find((tool: {name: string}) => tool.name === "timeclock_compare_payroll");
  expect(await discover(ownerToken)).toMatchObject({ access: "read" });
  expect(await discover(pmToken)).toBeUndefined();
  await call({}, pmToken).expect(403);
  await call({}, await mint(boss.id, "core:read")).expect(403);
  await call({ end: "2026-11-19" }).expect(400);
  await call({ end: "2027-01-03" }).expect(400);
  await call({ end: "2026-11-31" }).expect(400);
  await call({ pay: true }).expect(400);
  await call({ officialPaidMinutes: 1, officialOvertimeMinutes: 2 }).expect(400);
  const result = await call().expect(200);
  expect(result.body.result).toMatchObject({ provider: null, os: { earnings: null }, paymentAuthorized: false });
  expect(result.body.result.issues).toContain("Set up pay");
  expect(result.text).not.toMatch(/secret-code|handoff":|recipientId/);
  expect(await db.select().from(users)).toHaveLength(1);
  await db.update(users).set({ isActive: false }).where(eq(users.id, workerId));
  await call().expect(404);
});

it.each([hourly, salary])("separates two weekly calculations, 1.5x OT, drive and eight-hour paid leave for $basis", async terms => {
  const { compare, workerId, shift } = await setup(terms);
  await db.insert(timeEntries).values([
    ...[23, 24, 25, 26].map(n => shift("2026-11-" + n, 600)), shift("2026-11-27", 120),
    { ...shift("2026-11-30", 30), locationType: "drive" },
    { ...shift("2026-11-30", 270), clockInTime: new Date("2026-11-30T13:30:00Z") },
  ]);
  await db.insert(ptoRequests).values([
    { userId: workerId, date: "2026-12-01", minutes: 480, status: "approved", leaveType: "pto" },
    { userId: workerId, date: "2026-12-02", minutes: 480, status: "approved", leaveType: "sick" },
  ]);
  const result = await compare({ officialPaidMinutes: 3720, officialOvertimeMinutes: 120, routineDate: "2026-12-07" });
  expect(result).toMatchObject({
    mode: "comparison_only", paymentAuthorized: false, providerChecked: false, routine: { onCadence: true },
    incumbent: { source: "caller_supplied_unverified", paid: { osMinusSupplied: 0 }, overtime: { osMinusSupplied: 0 } },
    os: {
      regularMinutes: 2640, overtimeMinutes: 120, paidMinutes: 3720, excludedDriveMinutes: 30, ptoMinutes: 480, sickMinutes: 480,
      weeks: [{ overtimeMinutes: 120 }, { overtimeMinutes: 0 }],
      earnings: terms.basis === "hourly"
        ? { overtimeCents: 6000, leaveCents: 32000, grossCents: 126000 }
        : { overtimeCents: 7500, leaveCents: 0, grossCents: 207500 },
    },
  });
  expect(await db.select().from(runs)).toHaveLength(0);
  expect(await db.select().from(evidence)).toHaveLength(0);
  expect(await db.select().from(profiles)).toHaveLength(1);
});

it("distinguishes scheduled Wise Mondays from paid coverage without deriving a fixed transfer", async () => {
  const { compare } = await setup({ ...salary, provider: "wise", effective: "2026-11-23", overtimeRateCents: null });
  const period = { start: "2026-11-23", end: "2026-12-06" };
  const off = await compare({ ...period, routineDate: "2026-12-28" });
  expect(off).toMatchObject({ provider: "wise", routine: { onCadence: false }, paymentAuthorized: false, records: [] });
  expect(off.issues.join(" ")).toMatch(/fixed net/);
  expect(off.issues.join(" ")).not.toMatch(/provider mapping/);
  const next = await compare({ ...period, routineDate: "2027-01-04" });
  expect(next.routine).toMatchObject({ onCadence: true });
  const partial = await compare({ ...period, end: "2026-12-01" });
  expect(partial.os.earnings).toBeNull();
  expect(partial.issues.join(" ")).toMatch(/coverage/);
  expect(JSON.stringify(next)).not.toMatch(/netCents|transferAmount|secret-code|wiseWorkerId/);
});

it("retains submission and payment evidence after a late correction without repeating a handoff", async () => {
  const { workerId, compare, shift, boss } = await setup();
  await db.insert(timeEntries).values(shift("2026-11-24", 120));
  const draft = (await payDashboard(start)).runs.find(r => r.userId === workerId)!;
  await approvePayRun({ userId: workerId, start, version: draft.version }, boss.id);
  const [approved] = (await compare()).records;
  expect(approved).toMatchObject({ recordedStatus: "unverified", changedSinceApproval: false });
  const receipt = { id: approved.id, provider: "quickbooks", reference: "private-ref", grossCents: 4000,
    netCents: 3000, deductionsCents: 1000, payDate: "2026-12-07" };
  await recordReceipt({ ...receipt, status: "submitted" }, boss.id);
  expect((await compare()).records[0].recordedStatus).toBe("submitted");
  await recordReceipt({ ...receipt, status: "paid" }, boss.id);
  await db.insert(timeEntries).values(shift("2026-11-25", 90));
  const result = await compare({ officialPaidMinutes: 120, officialOvertimeMinutes: 0 });
  expect(result.records).toMatchObject([{ recordedStatus: "paid", changedSinceApproval: true }]);
  expect(result.incumbent.paid.osMinusSupplied).toBe(90);
  expect(result.providerChecked).toBe(false);
  expect(JSON.stringify(result)).not.toContain("private-ref");
  expect(await db.select().from(evidence)).toHaveLength(2);
  expect(await db.select().from(runs)).toHaveLength(1);
  await db.update(evidence).set({ reference: "mismatch" }).where(eq(evidence.status, "paid"));
  const inconsistent = await compare();
  expect(inconsistent.records[0].recordedStatus).toBe("unverified");
  expect(inconsistent.issues.join(" ")).toContain("conflicting payment evidence");
});

it("flags incomplete and overlapping records, prior exports, fractional and same-day leave", async () => {
  const { compare, workerId, shift } = await setup();
  const period = payrollDateRange(start, end);
  const check = { userId: workerId, totalMinutes: 60, hourlyRate: 20, totalPay: 20, createdBy: "fixture",
    periodStart: period.start, periodEnd: period.end };
  await db.insert(paychecks).values([check, { ...check, periodEnd: new Date("2026-12-01T15:00:00Z") }]);
  await db.insert(appSettings).values({ key: "overtime-export:" + start, value: "private" });
  await db.insert(timeEntries).values({ ...shift("2026-11-23", 60), clockOutTime: null });
  await db.insert(ptoRequests).values({ userId: workerId, date: "2026-11-23", minutes: 240, status: "approved", leaveType: "sick" });
  const result = await compare();
  const text = result.issues.join(" ");
  for (const warning of ["Open shift", "nonstandard leave", "same day", "duplicate", "coverage", "handoff already"])
    expect(text).toContain(warning);
  expect(result.records.map((r: { recordedStatus: string }) => r.recordedStatus)).toEqual(["unverified", "unverified"]);
  expect(result.incumbent).toMatchObject({ overtime: null, paid: null });
});
