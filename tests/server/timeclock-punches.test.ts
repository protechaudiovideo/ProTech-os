import { eq, sql } from "drizzle-orm";
import { notifications } from "@shared/schema";
import { createHmac } from "node:crypto";
import request from "supertest";
import { expect, it } from "vitest";
import { appSettings, clockInRequests, timeEntries, users, mcpAuditEvents } from "@shared/schema/timeclock";
import { app, createUser, db, loggedIn, resetDb } from "./helpers";
import { endOfEasternDay } from "@shared/timeclock/payroll-period";
import { reminderActionToken, signingSecret } from "../../server/timeclock/signing";
import { runReminderTick } from "../../server/timeclock/jobs";

const path = "/api/timeclock/time-entries/";
const now = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);

async function setup() {
  await resetDb();
  const tech = await createUser({ email: "worker@example.com", role: "technician" });
  const worker = await loggedIn(tech.email);
  const [person] = await db.insert(users).values({
    coreUserId: tech.id, firstName: "Test", lastName: "Tech", username: "test",
  }).returning();
  const userId = person.id;
  const rows = () => db.select().from(timeEntries).where(eq(timeEntries.userId, userId)).orderBy(timeEntries.clockInTime);
  return { worker, userId, rows };
}

// Wait for a real second transaction to reach the contested write. This keeps
// the test independent of which database query or event-loop turn wins.
async function waitForWriter(tx: typeof db) {
  await expect.poll(async () => (await tx.execute(sql`
    select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
    limit 1`)).rowCount, { timeout: 5000 }).toBe(1);
}

it("creates only one open punch when two phones clock in together", async () => {
  const { worker, rows } = await setup();
  const calls = await Promise.all([1, 2, 3, 4].map(() =>
    worker.post(path + "clock-in").send({ locationType: "drive" })));
  expect(calls.map(c => c.status).sort()).toEqual([201, 400, 400, 400]);
  expect(calls.filter(c => c.status === 400).every(c => c.body.message === "Already clocked in")).toBe(true);
  expect(await rows()).toMatchObject([{ id: calls.find(c => c.status === 201)!.body.id, clockOutTime: null }]);
});

it("binds break actions to a worker’s current entry and the observed break, preserving older clients", async () => {
  const { worker, userId, rows } = await setup();
  const [first] = await db.insert(timeEntries).values({ userId, locationType: "drive", clockInTime: now(60) }).returning();
  const stale = { currentEntryId: first.id };
  const switched = await worker.post(path + "switch").send({ ...stale, locationType: "warehouse" }).expect(200);
  const active = { currentEntryId: switched.body.entry.id };
  await worker.post(path + "start-break").send(stale).expect(409);
  await worker.post(path + "start-break").send({ currentEntryId: null }).expect(400);
  expect((await rows())[1].breakStartTime).toBeNull();
  const started = await worker.post(path + "start-break").send(active).expect(200);
  const observed = { ...active, expectedBreakStartTime: started.body.breakStartTime };
  await worker.post(path + "end-break").send(stale).expect(409);
  await worker.post(path + "end-break").send({ ...active, expectedBreakStartTime: "bad" }).expect(400);
  await worker.post(path + "end-break").send(observed).expect(200);
  await worker.post(path + "start-break").expect(200);
  const before = await rows();
  await worker.post(path + "end-break").send(observed).expect(409);
  expect(await rows()).toEqual(before);
  await worker.post(path + "end-break").expect(200);
  await worker.post(path + "clock-out").send(active).expect(200);
  await worker.post(path + "start-break").send(active).expect(409);
  await worker.post(path + "start-break").expect(400);
});

it("never adds a break to a punch closed by a concurrent correction", async () => {
  const { worker, userId, rows } = await setup();
  const [first] = await db.insert(timeEntries).values({ userId, locationType: "drive", clockInTime: now(60) }).returning();
  const closed = now(10);
  let start!: Promise<number>;
  await db.transaction(async tx => {
    await tx.update(timeEntries).set({ clockOutTime: closed }).where(eq(timeEntries.id, first.id));
    start = worker.post(path + "start-break").send({ currentEntryId: first.id }).then(res => res.status);
    await waitForWriter(tx);
  });
  expect(await start).toBe(409);
  expect(await rows()).toMatchObject([{ id: first.id, clockOutTime: closed, breakMinutes: 0, breakStartTime: null }]);
});

it("counts a break once and lets only one switch or clock-out consume the current punch", async () => {
  const { worker, userId, rows } = await setup();
  const [first] = await db.insert(timeEntries).values({
    userId, locationType: "drive", clockInTime: now(60), breakMinutes: 3, breakStartTime: now(9),
  }).returning();
  const active = { currentEntryId: first.id };
  const breaks = await Promise.all([1, 2].map(() =>
    worker.post(path + "end-break").send({ ...active, expectedBreakStartTime: first.breakStartTime!.toISOString() })));
  expect(breaks.map(b => b.status).sort()).toEqual([200, 409]);
  const [change, finish] = await Promise.all([
    worker.post(path + "switch").send({ ...active, locationType: "warehouse" }),
    worker.post(path + "clock-out").send(active),
  ]);
  expect([change.status, finish.status].sort()).toEqual([200, 409]);
  const entries = await rows();
  expect(entries[0]).toMatchObject({ id: first.id, breakMinutes: 12, breakStartTime: null });
  expect(entries[0].clockOutTime).toBeInstanceOf(Date);
  expect(entries).toHaveLength(change.status === 200 ? 2 : 1);
  if (change.status === 200) {
    expect(entries[1]).toMatchObject({ locationType: "warehouse", clockInTime: entries[0].clockOutTime, clockOutTime: null });
  }
});

it("keeps a requested late clock-in pending when it would create a second open shift", async () => {
  const { worker, rows } = await setup();
  const admin = await loggedIn((await createUser({ email: "admin@example.com", role: "admin" })).email);
  const pending = await worker.post("/api/timeclock/clock-in-requests").send({
    requestedClockInTime: now(40).toISOString(), locationType: "remote",
  }).expect(201);
  await worker.post(path + "clock-in").send({ locationType: "drive" }).expect(201);
  const before = await rows();
  await admin.post("/api/timeclock/admin/clock-in-requests/" + pending.body.id + "/approve").expect(409);
  expect(await rows()).toEqual(before);
  expect(await db.select().from(clockInRequests)).toMatchObject([{ id: pending.body.id, status: "pending" }]);
});

it("does not choose or rewrite a time entry when history already contains competing open punches", async () => {
  const { worker, rows, userId } = await setup();
  await db.insert(timeEntries).values([
    { userId, locationType: "drive", clockInTime: now(90) },
    { userId, locationType: "warehouse", clockInTime: now(35) },
  ]);
  const before = await rows();
  const active = { currentEntryId: before[0].id };
  await worker.post(path + "start-break").send(active).expect(409);
  await worker.post(path + "clock-out").send(active).expect(409);
  await worker.post(path + "switch").send({ ...active, locationType: "remote" }).expect(409);
  expect(await rows()).toEqual(before);
});

it("holds an admin reopen while a worker is already clocked in, even on a different activity", async () => {
  const { worker, userId, rows } = await setup();
  const admin = await loggedIn((await createUser({ email: "admin@example.com", role: "admin" })).email);
  const [entry] = await db.insert(timeEntries).values({
    userId, locationType: "drive", clockInTime: now(120), clockOutTime: now(60),
  }).returning();
  const edit = "/api/timeclock/admin/time-entries/" + entry.id;
  await worker.post(path + "clock-in").send({ locationType: "warehouse" }).expect(201);
  const before = await rows();
  await admin.put(edit).send({ clockOutTime: null }).expect(409);
  expect(await rows()).toEqual(before);
  await worker.post(path + "clock-out").send({ currentEntryId: before[1].id }).expect(200);
  await admin.put(edit).send({ notes: "Retain correction" }).expect(200);
  expect((await rows())[0].notes).toBe("Retain correction");
});

it("protects a shift corrected while a report was open, including a stale deletion", async () => {
  const { userId, rows } = await setup();
  const admin = await loggedIn((await createUser({ email: "admin@example.com", role: "admin" })).email);
  const [entry] = await db.insert(timeEntries).values({
    userId, locationType: "warehouse", clockInTime: now(120), clockOutTime: now(60),
  }).returning();
  const list = "/api/timeclock/admin/time-entries";
  const edit = list + "/" + entry.id;
  const original = (await admin.get(list).expect(200)).body[0].reportVersion;
  expect(original).toMatch(/^[0-9a-f]{64}$/);
  await admin.put(edit).send({ reportVersion: original, notes: "Adjustment by manager" }).expect(200);
  const before = await rows();
  const latest = (await admin.get(list).expect(200)).body[0].reportVersion;
  expect(latest).not.toEqual(original);
  await admin.put(edit).send({ reportVersion: original, clockOutTime: null }).expect(409);
  await admin.delete(path + entry.id).send({ reportVersion: original }).expect(409);
  await admin.delete(path + entry.id).send({ reportVersion: null }).expect(409);
  expect(await rows()).toEqual(before);
  await admin.delete(path + entry.id).send({ reportVersion: latest }).expect(200);
  expect(await rows()).toEqual([]);
});

it("issues a single drive button tied to the entry, including when the test runs at the weekend", async () => {
  const { userId } = await setup();
  const tick = new Date("2026-12-09T19:30:00Z");
  const [entry] = await db.insert(timeEntries).values({
    userId, locationType: "drive", clockInTime: new Date("2026-12-09T15:30:00Z"),
  }).returning();
  await runReminderTick(tick);
  await runReminderTick(tick);
  const notices = await db.select().from(notifications).where(eq(notifications.kind, "drive-time-alert"));
  expect(notices).toHaveLength(1);
  const button = new URL(notices[0].url!, "https://example.test").searchParams;
  expect(button.get("userId")).toBe(userId);
  expect(button.get("clockOut")).toBe(await reminderActionToken("drive-clock-out", userId, tick, entry.id));
});

it("only allows the current drive reminder to close its own shift, once, before expiry", async () => {
  const { worker, rows, userId } = await setup();
  const [first] = await db.insert(timeEntries).values({ userId, locationType: "drive", clockInTime: now(240) }).returning();
  const use = (token: string) => worker.post("/api/timeclock/reminder-actions/drive-clock-out").send({ userId, token });
  const today = new Date();
  const firstLink = await reminderActionToken("drive-clock-out", userId, today, first.id);
  // A previously issued day-only link has no safe way to identify the drive.
  const expires = endOfEasternDay(today).getTime();
  const old = createHmac("sha256", await signingSecret()).update(`drive-clock-out:${userId}:${expires}`).digest("base64url");
  await use(`${expires}.${old}`).expect(403);
  await use(await reminderActionToken("drive-clock-out", userId, now(48 * 60), first.id)).expect(403);
  expect(await rows()).toEqual([first]);
  const switchTo = (currentEntryId: string, locationType: string) =>
    worker.post(path + "switch").send({ currentEntryId, locationType }).expect(200);
  const stop = (await switchTo(first.id, "warehouse")).body.entry;
  await use(firstLink).expect(409);
  const next = (await switchTo(stop.id, "drive")).body.entry;
  const nextLink = await reminderActionToken("drive-clock-out", userId, today, next.id);
  const before = await rows();
  await use(firstLink).expect(409);
  await use(firstLink.split(".").slice(0, 2).join(".") + "." + nextLink.split(".")[2]).expect(403);
  expect(await rows()).toEqual(before);
  const responses = await Promise.all([use(nextLink), use(nextLink)]);
  expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
  expect((await rows()).every(r => r.clockOutTime)).toBe(true);
  const audits = (await db.select().from(appSettings)).filter(r => r.key.startsWith("time-change-audit:"));
  expect(audits).toHaveLength(1);
  expect(JSON.parse(audits[0].value).event).toMatchObject({ timeEntryId: next.id, source: "drive_time_alert_clock_out" });
});

it("checks a tool correction snapshot again under the write lock and records the refusal", async () => {
  const { userId, rows } = await setup();
  const admin = await loggedIn((await createUser({ email: "owner@example.com", role: "admin" })).email);
  const bot = await createUser({ email: "helper@example.com", role: "admin" });
  const token = (await admin.post("/api/admin/tokens").send({
    name: "Private test", userId: bot.id, scopes: ["timeclock:write"],
  }).expect(201)).body.token;
  const call = (name: string, body: object) => request(app).post("/api/agent/tools/timeclock_" + name)
    .set("Authorization", "Bearer " + token).send(body);
  const [first] = await db.insert(timeEntries).values({ userId, locationType: "drive", clockInTime: now(60) }).returning();
  const { expectedSnapshot } = (await call("get_time_entry_snapshot", { id: first.id }).expect(200)).body.result;
  let update!: Promise<number>;
  await db.transaction(async tx => {
    await tx.update(timeEntries).set({ notes: "Corrected" }).where(eq(timeEntries.id, first.id));
    update = call("update_time_entry", {
      id: first.id, expectedSnapshot, notes: "Outdated", reason: "Check note", idempotencyKey: "concurrent-1",
    }).then(res => res.status);
    await waitForWriter(tx);
  });
  expect(await update).toBe(409);
  expect(await rows()).toMatchObject([{ id: first.id, notes: "Corrected" }]);
  const log = await db.select().from(mcpAuditEvents).where(eq(mcpAuditEvents.toolName, "update_time_entry"));
  expect(log).toMatchObject([{ outcome: "error" }]);
  expect((await db.select().from(appSettings)).some(record => record.key.startsWith("time-change-audit:"))).toBe(false);
});
