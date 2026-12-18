import { beforeEach, expect, it } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { paychecks, timeEntries, users, wiseRecipients, ptoRequests } from "@shared/schema/timeclock";
import type { PayDashboard, PayRun, WorkerPay } from "@shared/timeclock/pay-run";
import { resetTimeclockApp } from "../../server/timeclock";
import { payPeriod, shiftDate } from "../../server/timeclock/pay-run-calculation";
import { runs, evidence, profiles } from "../../server/timeclock/pay-run-store";
import { refreshPayRuns } from "../../server/timeclock/pay-runs";
import { app, createUser, db, loggedIn, resetDb } from "./helpers";

beforeEach(async () => {
  await resetDb();
  resetTimeclockApp();
});
const settings = "/api/timeclock/admin/pay-settings";
const path = "/api/timeclock/admin/pay-runs";
const approval = ({ version, userId, start }: PayRun) => ({ version, userId, start });
async function setup() {
  const owner = await createUser({ email: "owner@example.com", name: "Admin", role: "admin" });
  await createUser({ email: "worker@example.com", name: "Test Employee", role: "technician" });
  const admin = await loggedIn(owner.email);
  const tech = await loggedIn("worker@example.com");
  const roster = async () => (await admin.get(settings).expect(200)).body.employees as WorkerPay[];
  const employee = async () => (await roster()).find((w) => w.name === "Test Employee")!;
  const userId = (await employee()).userId;
  await db
    .insert(wiseRecipients)
    .values({ userId, name: "Test Employee", wiseRecipientId: 56, accountType: "test" });
  const worker = await employee();
  expect(worker.suggestion).toMatchObject({
    frequency: "biweekly",
    provider: "wise",
    basis: "salary",
    unit: "biweekly",
  });
  const view = async () => (await admin.get(path).expect(200)).body as PayDashboard;
  const { today } = await view();
  const effective = shiftDate(payPeriod("biweekly", "2026-11-09", today).start, -14);
  const profile = {
    ...worker.suggestion,
    effective,
    schedule: "full-time",
    classification: "1099",
    amountCents: 90000,
    overtimeRateCents: null,
  };
  const update = (version: string, terms = profile) =>
    admin.put(settings + "/" + userId).send({ version, profile: terms });
  const token = (
    await admin.post("/api/admin/tokens").send({ name: "payroll", userId: owner.id, scopes: ["timeclock:write"] })
  ).body.token;
  const call = (tool: string, body: object = {}) =>
    request(app)
      .post("/api/agent/tools/timeclock_" + tool)
      .set("Authorization", "Bearer " + token)
      .send(body);
  const handoffs = async () => (await call("list_payroll_handoffs").expect(200)).body.result.handoffs;
  const receipt = {
    provider: "wise",
    reference: "test-123",
    status: "paid",
    payDate: today,
    netCents: 90000,
    grossCents: 90000,
    deductionsCents: 0,
  };
  return { admin, tech, userId, view, worker, employee, profile, update, call, handoffs, receipt, roster };
}

it("prepares the first closed period without a predecessor, approves once and reconciles provider evidence without sending", async () => {
  const { admin, tech, userId, view, worker, employee, profile, update, call, handoffs, receipt } = await setup();
  await tech.get(settings).expect(403);
  await tech.get(path).expect(403);
  await tech
    .post(path + "/approve")
    .send({})
    .expect(403);
  await update(worker.version, { ...profile, amountCents: 0 }).expect(400);
  await update(worker.version).expect(200);
  await update(worker.version).expect(409);
  await db
    .insert(ptoRequests)
    .values({ userId, date: profile.effective, leaveType: "sick", status: "approved", minutes: 480 });
  expect(await refreshPayRuns()).toHaveLength(1);
  expect(await refreshPayRuns()).toEqual([]);
  expect(await db.select().from(runs)).toHaveLength(2);
  const { runs: previews } = await view();
  const ready = previews.find((r) => r.state === "ready")!;
  expect(ready).toMatchObject({ grossCents: 90000, sickMinutes: 480, leaveCents: 0, start: profile.effective });
  expect(await handoffs()).toHaveLength(0);
  await admin
    .post(path + "/approve")
    .send(approval(previews.find((r) => r.state === "open")!))
    .expect(409);
  const result = await Promise.all([1, 2].map(() => admin.post(path + "/approve").send(approval(ready))));
  expect(result.map((r) => r.status).sort()).toEqual([200, 409]);
  await update((await employee()).version).expect(409);
  const [row] = (await view()).ledger;
  expect(row).toMatchObject({ status: "approved", grossCents: 90000, handoff: ready.handoff });
  expect(await handoffs()).toEqual([expect.objectContaining({ id: row.id, handoff: ready.handoff })]);
  const body = { ...receipt, id: row.id, reason: "Provider confirmed", idempotencyKey: "receipt-001" };
  await call("record_payroll_receipt", body).expect(200);
  await call("record_payroll_receipt", body).expect(200);
  expect(await db.select().from(evidence)).toHaveLength(1);
  expect(await handoffs()).toEqual([]);
  await admin
    .post(path + "/receipt")
    .send({ ...receipt, id: row.id })
    .expect(409);
  await admin
    .post(path + "/receipt")
    .send({
      ...receipt,
      id: row.id,
      reference: "test-124",
      status: "adjustment",
      netCents: -100,
      grossCents: -100,
      note: "Provider reversal",
    })
    .expect(200);
  expect((await view()).ledger).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ status: "paid", grossCents: 90000 }),
      expect.objectContaining({ parentId: row.id, grossCents: -100 }),
    ]),
  );
  expect(await db.select().from(paychecks)).toHaveLength(0);
});

it("revalidates timesheets before and after approval and requires a reconciliation note", async () => {
  const { admin, view, userId, profile, worker, update, handoffs, receipt } = await setup();
  await update(worker.version).expect(200);
  const closed = async () => (await view()).runs.find((r) => r.start === profile.effective)!;
  const first = await closed();
  const [shift] = await db
    .insert(timeEntries)
    .values({
      userId,
      locationType: "warehouse",
      clockInTime: new Date(profile.effective + "T14:00Z"),
      clockOutTime: new Date(profile.effective + "T16:00Z"),
    })
    .returning();
  await admin
    .post(path + "/approve")
    .send(approval(first))
    .expect(409);
  await admin
    .post(path + "/approve")
    .send(approval(await closed()))
    .expect(200);
  await db.update(timeEntries).set({ breakMinutes: 10 }).where(eq(timeEntries.id, shift.id));
  const [row] = (await view()).ledger;
  expect(row.status).toBe("changed");
  expect(row.handoff).toBeUndefined();
  expect(await handoffs()).toEqual([]);
  await admin
    .post(path + "/receipt")
    .send({ ...receipt, id: row.id })
    .expect(400);
  await admin
    .post(path + "/receipt")
    .send({ ...receipt, id: row.id, note: "Verified unchanged salary" })
    .expect(200);
});

it("blocks overlapping checks and preserves archived paycheck and timesheet history", async () => {
  const { admin, userId, view, worker, update, profile, roster, receipt } = await setup();
  await update(worker.version).expect(200);
  const periodStart = new Date(profile.effective + "T14:00Z");
  const periodEnd = new Date(profile.effective + "T16:00Z");
  const [old] = await db
    .insert(paychecks)
    .values({
      userId,
      periodStart,
      periodEnd,
      totalMinutes: 120,
      totalPay: 80,
      hourlyRate: 40,
      createdBy: "original",
    })
    .returning();
  const [entry] = await db
    .insert(timeEntries)
    .values({ userId, locationType: "warehouse", clockInTime: periodStart, clockOutTime: periodEnd })
    .returning();
  const filtered: PayDashboard = (await admin.get(path + "?date=" + profile.effective).expect(200)).body;
  expect(filtered.runs.find((r) => r.start === profile.effective)?.state).toBe("blocked");
  expect(filtered.ledger[0].handoff).toBeUndefined();
  await admin.delete("/api/timeclock/admin/users/" + userId).expect(200);
  expect((await roster()).some((w) => w.userId === userId)).toBe(false);
  const after = await view();
  expect(after.runs.some((r) => r.userId === userId)).toBe(false);
  expect(after.ledger[0]).toMatchObject({ archived: true, legacy: true, id: old.id, status: "unverified" });
  await admin
    .post(path + "/receipt")
    .send({ ...receipt, id: old.id })
    .expect(409);
  expect(await db.select().from(paychecks)).toEqual([old]);
  expect(await db.select().from(timeEntries)).toEqual([entry]);
});

it("suggests salary schedules without creating profiles or paying by name", async () => {
  const { roster } = await setup();
  const old = process.env.TIMECLOCK_SALARY_HINTS;
  try {
    process.env.TIMECLOCK_SALARY_HINTS = JSON.stringify({ wise: ["Sample"], quickbooks: ["Second"] });
    await createUser({ email: "sample@example.com", role: "technician", name: "Sample Worker" });
    await createUser({ email: "second@example.com", role: "technician", name: "Second Worker" });
    const employees = await roster();
    expect(employees.find((w) => w.name === "Sample Worker")).toMatchObject({
      profiles: [],
      suggestion: { provider: "wise", frequency: "biweekly", basis: "salary" },
    });
    expect(employees.find((w) => w.name === "Second Worker")?.suggestion).toMatchObject({
      provider: "quickbooks",
      frequency: "biweekly",
      basis: "salary",
    });
    await createUser({ email: "sample2@example.com", role: "technician", name: "Sample Other" });
    expect((await roster()).find((w) => w.name === "Sample Worker")?.suggestion?.basis).toBeUndefined();
    expect(await refreshPayRuns()).toEqual([]);
  } finally {
    if (old === undefined) delete process.env.TIMECLOCK_SALARY_HINTS;
    else process.env.TIMECLOCK_SALARY_HINTS = old;
  }
});

it("hands off the exact QuickBooks overtime and suppresses a submitted record before settlement", async () => {
  const { admin, view, userId, worker, handoffs, receipt } = await setup();
  const today = (await view()).today;
  const start = shiftDate(payPeriod("biweekly", null, today).start, -14);
  const profile = {
    effective: start,
    provider: "quickbooks",
    classification: "w2",
    basis: "hourly",
    unit: "hour",
    schedule: "full-time",
    frequency: "biweekly",
    amountCents: 2000,
    overtimeRateCents: 9999, // A stale client cannot choose the rate.
  };
  await admin
    .put(settings + "/" + userId)
    .send({ version: worker.version, profile })
    .expect(200);
  await db.insert(timeEntries).values(
    [0, 1, 2, 3, 4].map((i) => ({
      userId,
      locationType: "warehouse",
      clockInTime: new Date(shiftDate(start, i) + "T13:00Z"),
      clockOutTime: new Date(shiftDate(start, i) + "T22:00Z"),
    })),
  );
  const ready = (await view()).runs.find((r) => r.start === start)!;
  expect(ready).toMatchObject({ regularMinutes: 2400, overtimeMinutes: 300, grossCents: 95000, profile: { overtimeRateCents: 3000 } });
  await admin
    .post(path + "/approve")
    .send(approval(ready))
    .expect(200);
  const [handoff] = await handoffs();
  expect(handoff.handoff).toContain("5.00 h once");
  const body = { ...receipt, id: handoff.id, provider: "quickbooks", grossCents: 95000, deductionsCents: 5000 };
  await admin
    .post(path + "/receipt")
    .send({ ...body, status: "submitted" })
    .expect(200);
  expect(await handoffs()).toEqual([]);
  await admin
    .post(path + "/receipt")
    .send({ ...body, reference: "different" })
    .expect(409);
  await admin
    .post(path + "/receipt")
    .send(body)
    .expect(200);
  expect((await view()).ledger).toMatchObject([{ status: "paid", grossCents: 95000, netCents: 90000 }]);
});

it("derives salary OT even when omitted, and recalculates legacy drafts without changing stored history", async () => {
  const { admin, userId, employee, worker, view, profile } = await setup();
  const terms = { ...profile, unit: "year", amountCents: 6240000, overtimeRateCents: undefined };
  await admin.put(settings + "/" + userId).send({ version: worker.version, profile: terms }).expect(200);
  const [saved] = await db.select().from(profiles).where(eq(profiles.userId, userId));
  expect(saved.terms.overtimeRateCents).toBe(4500);
  await db.update(profiles).set({ terms: { ...saved.terms, overtimeRateCents: 1234 } }).where(eq(profiles.id, saved.id));
  expect((await employee()).profiles[0].overtimeRateCents).toBe(4500);
  await db.insert(timeEntries).values([0, 1, 2, 3, 4].map(i => ({
    userId, locationType: "warehouse",
    clockInTime: new Date(shiftDate(profile.effective, i) + "T13:00Z"),
    clockOutTime: new Date(shiftDate(profile.effective, i) + "T22:00Z"),
  })));
  const ready = (await view()).runs.find(r => r.start === profile.effective)!;
  expect(ready).toMatchObject({ profile: { overtimeRateCents: 4500 }, baseCents: 240000,
    overtimeMinutes: 300, overtimeCents: 22500, grossCents: 262500 });
  expect(ready.handoff).toContain("Expected gross USD 2625.00");
  const [original] = await db.select().from(profiles).where(eq(profiles.id,saved.id));
  expect(original.terms.overtimeRateCents).toBe(1234);
});
