import { eq } from "drizzle-orm";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { auditLog } from "@shared/schema";
import { mcpAuditEvents, paychecks, timeEntries, users } from "@shared/schema/timeclock";
import { easternDateTime } from "@shared/timeclock/payroll-period";
import { computeOvertimeBreakdown } from "@shared/timeclock/weekly-hours";
import { loadPaycheckReadData, paycheckOvertime } from "../../server/timeclock/paycheck-read-report";
import { app, createUser, db, loggedIn, resetDb } from "./helpers";

const lunch = "/api/timeclock/paid-lunch";
const out = "/api/timeclock/time-entries/clock-out";
const date = "2025-02-06";
const range = { from: date, through: date };
const answer = { date, start: "12:50", minutes: 20, expectedVersion: 0 };
const at = (time: string) => easternDateTime(date, time);
const shifts = () => db.select().from(timeEntries).orderBy(timeEntries.clockInTime);

async function setup() {
  await resetDb();
  const tech = await createUser({ email: "worker@example.com", role: "technician" });
  const worker = await loggedIn(tech.email);
  const [person] = await db.insert(users).values({
    coreUserId: tech.id, firstName: "Test", lastName: "Tech", username: "test", driveTimeAllowance: 0,
  }).returning();
  const userId = person.id;
  const entry = (locationType: string, from: string, through: string | null, breakMinutes = 0) => ({
    userId, locationType, breakMinutes, clockInTime: at(from), clockOutTime: through && at(through) || null,
  });
  return { worker, userId, tech, entry };
}

it("keeps the 8–9 drive and 9–6 site at 600 paid minutes with corrections and overtime", async () => {
  const { worker, userId, tech, entry } = await setup();
  await db.insert(timeEntries).values([entry("drive", "08:00", "09:00"), entry("on-site", "09:00", "18:00")]);
  const before = await shifts();
  const input = { userId, periodStart: date, periodEnd: date };
  const totals = async () => paycheckOvertime(input, await loadPaycheckReadData(input)).totals;
  const original = await totals();
  expect(original).toMatchObject({ regularMinutes: 600, overtimeMinutes: 0 });
  expect((await worker.get(lunch).query(range).expect(200)).body).toEqual([]);
  await worker.put(lunch).send({ ...answer, start: "12:00" }).expect(200);
  expect(await totals()).toEqual(original);
  const corrected = { ...answer, start: "12:05", minutes: 17, expectedVersion: 1 };
  await Promise.all([1, 2].map(() => worker.put(lunch).send(corrected).expect(200)));
  await worker.put(lunch).send({ ...answer, minutes: 25, expectedVersion: 1 }).expect(409);
  expect((await worker.get(lunch).query(range).expect(200)).body).toEqual([
    { workerId: userId, date, start: "12:05", minutes: 17, version: 2 },
  ]);
  expect(await shifts()).toEqual(before);
  expect(await totals()).toEqual(original);
  const audit = await db.select().from(auditLog).where(eq(auditLog.entity, "paid_lunch")).orderBy(auditLog.at);
  expect(audit.map(row => [row.action, row.actorUserId])).toEqual([
    ["paid_lunch.recorded", tech.id], ["paid_lunch.corrected", tech.id],
  ]);
  expect(audit[1].before).toMatchObject({ minutes: 20 });
  expect(audit[1].after).toMatchObject({ minutes: 17 });
  await db.insert(timeEntries).values(["02", "03", "04", "05"].map(day => ({
    userId, locationType: "on-site", clockInTime: easternDateTime("2025-02-" + day, "08:00"),
    clockOutTime: easternDateTime("2025-02-" + day, "18:00"),
  })));
  expect(await totals()).toMatchObject({ regularMinutes: 0, overtimeMinutes: 600 });
  await worker.put(lunch).send({ ...answer, start: null, minutes: 0, expectedVersion: 2 }).expect(200);
  expect(await totals()).toMatchObject({ regularMinutes: 0, overtimeMinutes: 600 });
  expect(await db.select().from(paychecks)).toEqual([]);
});

it("closes only the intended activity, annotates across the 1 pm switch once, and keeps an unpaid break", async () => {
  const { worker, entry } = await setup();
  const [, active] = await db.insert(timeEntries).values([
    entry("on-site", "08:00", "13:00"),
    { ...entry("warehouse", "13:00", null, 5), breakStartTime: at("17:50") },
  ]).returning();
  const body = { currentEntryId: active.id, notes: "shift note", paidLunch: answer };
  await worker.post(out).send({ ...body, currentEntryId: "stale" }).expect(409);
  await worker.post(out).send({ ...body, paidLunch: { ...answer, date: "2025-02-05" } }).expect(400);
  await worker.post(out).send({ ...body, paidLunch: { ...answer, start: "17:40" } }).expect(400);
  expect((await shifts())[1].clockOutTime).toBeNull();
  vi.useFakeTimers({ toFake: ["Date"], now: at("18:00") });
  try {
    const result = await worker.post(out).send(body).expect(200);
    expect(result.body).toMatchObject({ notes: "shift note", breakMinutes: 15, breakStartTime: null, clockOutTime: at("18:00").toISOString() });
  } finally { vi.useRealTimers(); }
  await worker.post(out).send(body).expect(400);
  const before = await shifts();
  expect(before[0].clockOutTime).toEqual(before[1].clockInTime);
  await worker.put(lunch).send({ ...answer, minutes: 15, expectedVersion: 1 }).expect(200);
  expect((await worker.get(lunch).query(range).expect(200)).body).toEqual([
    expect.objectContaining({ date, start: "12:50", minutes: 15, version: 2 }),
  ]);
  expect(await shifts()).toEqual(before);
  const breakdown = [...computeOvertimeBreakdown(before, () => 0).values()];
  expect(breakdown.map(row => row.workedMinutes)).toEqual([300, 285]);
});

it("preserves two-minute stops, rejects gaps, ambiguous overlap and invalid answers, and allows later completion", async () => {
  const { worker, entry } = await setup();
  const rows = await db.insert(timeEntries).values([
    entry("on-site", "08:00", "12:50"), entry("drive", "12:50", "13:00"),
    entry("warehouse", "13:00", "13:02"), entry("drive", "13:02", "13:12"),
    entry("on-site", "13:12", "18:00"),
  ]).returning();
  const before = await shifts();
  for (const invalid of [
    { start: null }, { minutes: 0 }, { minutes: -1 }, { minutes: 1.5 }, { minutes: 1441 },
    { start: "05:30" }, { start: "17:50" }, { start: "26:00" }, { date: "2025-02-07" },
    { workerId: "someone" }, { breakMinutes: 20 }, { expectedVersion: -1 },
  ]) await worker.put(lunch).send({ ...answer, ...invalid }).expect(400);
  await worker.put(lunch).send(answer).expect(200);
  expect(await shifts()).toEqual(before);
  expect([...computeOvertimeBreakdown(before, () => 0).values()].map(row => row.workedMinutes)).toEqual([290, 10, 2, 10, 288]);
  for (const boundary of ["12:59", "13:01"]) {
    await db.update(timeEntries).set({ clockInTime: at(boundary) }).where(eq(timeEntries.id, rows[2].id));
    await worker.put(lunch).send({ ...answer, expectedVersion: 1, minutes: 15 }).expect(400);
    const stale = (await worker.get(lunch).query(range).expect(200)).body[0];
    expect(stale).toMatchObject({ version: 1, lunchNeedsReview: true, minutes: answer.minutes });
    expect(stale).not.toHaveProperty("spans");
  }
  await db.update(timeEntries).set({ clockInTime: at("13:00") }).where(eq(timeEntries.id, rows[2].id));
  expect((await worker.get(lunch).query(range).expect(200)).body[0]).not.toHaveProperty("lunchNeedsReview");
  const [active] = await db.insert(timeEntries).values({ ...entry("warehouse", "16:00", null), clockInTime: new Date(Date.now() - 60000) }).returning();
  await worker.post(out).send({ currentEntryId: active.id }).expect(200);
  expect((await worker.get(lunch).query(range).expect(200)).body[0].version).toBe(1);
});

it("limits writes to the employee, exposes an audited manage-only MCP read, and omits archived workers", async () => {
  const { worker, userId, tech, entry } = await setup();
  const owner = await createUser({ email: "owner@example.com", role: "admin" });
  const admin = await loggedIn(owner.email);
  await db.insert(timeEntries).values({ ...entry("on-site", "08:00", "18:00"), notes: "private" });
  await worker.put(lunch).send({ ...answer, minutes: 25 }).expect(200);
  await worker.get(lunch).query({ ...range, team: "1" }).expect(403);
  await worker.get(lunch).query({ ...range, workerId: userId }).expect(400);
  await admin.put(lunch).send({ ...answer, workerId: userId }).expect(400);
  expect((await admin.get(lunch).query(range).expect(200)).body).toEqual([]);
  const team = (await admin.get(lunch).query({ ...range, team: "1" }).expect(200)).body;
  expect(team).toEqual([{ workerId: userId, date, start: "12:50", minutes: 25, version: 1 }]);
  const mint = async (id: string) => "Bearer " + (await admin.post("/api/admin/tokens").send({
    name: "Lunch", userId: id, scopes: ["timeclock:read", "timeclock:write"],
  }).expect(201)).body.token;
  const token = await mint(owner.id), denied = await mint(tech.id);
  const name = "timeclock_list_paid_lunches";
  const tools = async (auth: string) => (await request(app).get("/api/agent/tools").set("Authorization", auth).expect(200)).body;
  expect(await tools(token)).toContainEqual(expect.objectContaining({ name }));
  expect(await tools(denied)).not.toContainEqual(expect.objectContaining({ name }));
  const call = (auth: string, args: object = range) => request(app).post("/api/agent/tools/" + name).set("Authorization", auth).send(args);
  await call(denied).expect(403);
  await call(token, { ...range, minutes: 1 }).expect(400);
  await call(token, { ...range, through: "2026-05-01" }).expect(400);
  await request(app).put(lunch).set("Authorization", token).send(answer).expect(403);
  await request(app).post(out).set("Authorization", denied).send({ currentEntryId: "id", paidLunch: answer }).expect(403);
  expect((await call(token, { ...range, workerId: userId }).expect(200)).body.result).toEqual(team);
  const events = await db.select().from(mcpAuditEvents).where(eq(mcpAuditEvents.toolName, "list_paid_lunches"));
  expect(events.some(e => e.outcome === "success")).toBe(true);
  expect(events.every(e => e.afterData == null)).toBe(true);
  await db.update(users).set({ isActive: false }).where(eq(users.id, userId));
  expect((await call(token).expect(200)).body.result).toEqual([]);
  await worker.put(lunch).send(answer).expect(403);
});
