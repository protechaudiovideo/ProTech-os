import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterEach, expect, it, vi } from "vitest";
import { auditLog, customers, projects, properties } from "@shared/schema";
import { clockInRequests, paychecks, timeEntries, users } from "@shared/schema/timeclock";
import { computeDriveExclusionsForUser } from "@shared/timeclock/drive-time";
import { easternDateTime } from "@shared/timeclock/payroll-period";
import { projectDirectory, syncProjectDirectory } from "../../server/timeclock/project-directory";
import { app, createUser, db, loggedIn, resetDb } from "./helpers";

const path = "/api/timeclock/time-entries/";
const confirm = path + "confirm-drive";
const date = "2025-02-06";
const at = (time: string) => easternDateTime(date, time);
const iso = (time: string) => at(time).toISOString();
const paidLunch = { date, start: "12:50", minutes: 20, expectedVersion: 0 };
const punches = () => db.select().from(timeEntries).orderBy(timeEntries.clockInTime);

afterEach(() => { vi.useRealTimers(); });

async function setup() {
  await resetDb();
  const tech = await createUser({ email: "worker@example.com", role: "technician" });
  const worker = await loggedIn(tech.email);
  const [person] = await db.insert(users).values({
    coreUserId: tech.id, firstName: "Test", lastName: "Tech", username: "test",
  }).returning();
  const [client] = await db.insert(customers).values({ displayName: "Test customer" }).returning();
  const [site] = await db.insert(properties).values({
    customerId: client.id, address1: "12 Oak Street", city: "Bryn Mawr", state: "PA", postalCode: "19010",
  }).returning();
  const [job] = await db.insert(projects).values({
    customerId: client.id, propertyId: site.id, name: "Audio", number: "P-71", dtoolsStage: "Deposit Paid",
  }).returning();
  await syncProjectDirectory();
  const projectId = (await projectDirectory(false)).find(p => p.selectable && p.coreProjectId === job.id)!.id;
  const start = { locationType: "drive", gpsSessionId: randomUUID() };
  const begin = async (input: object = start) => {
    vi.useFakeTimers({ toFake: ["Date"], now: at("08:00") });
    const { body } = await worker.post(path + "clock-in").send(input).expect(201);
    expect(body).toMatchObject({ ...input, clockInTime: iso("08:00"), clockOutTime: null });
    vi.setSystemTime(at("18:00"));
    return {
      currentEntryId: body.id as string, clockInTime: iso("08:00"), gpsSessionId: start.gpsSessionId, paidLunch,
      segments: [
        { start: iso("08:00"), locationType: "drive", automatic: false },
        { start: iso("08:50"), locationType: "warehouse", place: "nextfab", automatic: true },
        { start: iso("09:05"), locationType: "drive", automatic: true },
        { start: iso("09:15"), locationType: "on-site", projectId, automatic: true },
        { start: iso("11:00"), locationType: "drive", automatic: true },
        { start: iso("11:15"), locationType: "warehouse", place: "home-depot", automatic: true },
        { start: iso("11:40"), locationType: "drive", automatic: true },
        { start: iso("12:00"), locationType: "service-call", projectId, automatic: false },
        { start: iso("17:30"), locationType: "drive", automatic: true },
      ],
    };
  };
  const lunches = async () => (await worker.get("/api/timeclock/paid-lunch").query({ from: date, through: date }).expect(200)).body;
  return { worker, tech, userId: person.id, start, begin, job, projectId, lunches };
}

it("turns one employee-confirmed Drive into contiguous official entries once, preserving paid lunch and both commutes", async () => {
  const { worker, start, begin, userId, tech, projectId, lunches } = await setup();
  const initial = await worker.get(path + "active").expect(200);
  expect(initial.headers["x-timeclock-drive"]).toBe("1");
  expect(initial.body).toBeNull();
  const day = await begin();
  const { currentEntryId, gpsSessionId, clockInTime } = day;
  expect((await worker.get(path + "active").expect(200)).body).toMatchObject({ id: currentEntryId, gpsSessionId, clockInTime });
  expect(await punches()).toMatchObject([{ id: currentEntryId, clockOutTime: null }]);
  const results = await Promise.all([1, 2].map(() => worker.post(confirm).send(day)));
  for (const result of results) {
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ currentEntryId, clockOutTime: iso("18:00"), entryCount: day.segments.length });
  }
  await worker.post(confirm).send({ ...day, paidLunch: { ...paidLunch, minutes: 25 } }).expect(409);
  await worker.post(path + "clock-in").send(start).expect(409);
  expect((await worker.get(path + "active").expect(200)).body).toBeNull();
  const entries = await punches();
  expect(entries[0].id).toBe(currentEntryId);
  expect(entries).toMatchObject(day.segments.map((stop, i) => ({
    userId, locationType: stop.locationType, projectId: stop.projectId ?? null, breakMinutes: 0, latitude: null, longitude: null,
    clockInTime: new Date(stop.start), clockOutTime: new Date(day.segments[i + 1]?.start ?? iso("18:00")),
  })));
  expect(entries[1].notes).toContain("NextFab");
  expect(entries[5].notes).toContain("Home Depot");
  expect(entries.filter(e => e.projectId === projectId).map(e => e.address)).toEqual([
    expect.stringContaining("12 Oak Street"), expect.stringContaining("12 Oak Street"),
  ]);
  expect(computeDriveExclusionsForUser(entries, 45)).toEqual(new Map([[entries[0].id, 45], [entries[8].id, 30]]));
  expect(await lunches()).toMatchObject([{ workerId: userId, date, minutes: 20, version: 1 }]);
  const events = await db.select().from(auditLog).where(eq(auditLog.actorUserId, tech.id));
  for (const action of ["time_entry.drive_started", "time_entry.drive_confirmed", "paid_lunch.recorded"]) {
    expect(events.filter(e => e.action === action)).toHaveLength(1);
  }
  expect(await db.select().from(paychecks)).toEqual([]);

  // A lost receipt from the earlier review must not consume a newer punch.
  vi.setSystemTime(at("18:10"));
  const subsequent = await worker.post(path + "clock-in").send({ locationType: "warehouse" }).expect(201);
  await worker.post(confirm).send(day).expect(200);
  expect((await worker.get(path + "active").expect(200)).body).toMatchObject({ id: subsequent.body.id });
  expect(await punches()).toHaveLength(entries.length + 1);
});

it("rejects private data, unexpected work, fabricated times, stale IDs and inactive projects without closing the shift", async () => {
  const { worker, begin, start, job, lunches } = await setup();
  await worker.post(path + "clock-in").send({ ...start, latitude: 40, longitude: -75 }).expect(400);
  await worker.post(path + "clock-in").send({ ...start, locationType: "warehouse" }).expect(400);
  const day = await begin();
  const before = await punches();
  const [drive, warehouse, , jobStop] = day.segments;
  for (const body of [
    { latitude: 40 }, { workerId: "different" }, { gpsSessionId: undefined }, { clockOutTime: iso("16:00") },
    { segments: [] }, { segments: [warehouse, drive] }, { segments: [drive, warehouse, warehouse] },
    { segments: [drive, jobStop, warehouse] }, { segments: [drive, { ...warehouse, start: iso("19:00") }] },
    { segments: [drive, { ...warehouse, start: new Date(+at("08:00") + 1_000).toISOString() }] },
    { segments: [drive, { ...warehouse, start: new Date(+at("18:00") - 29_000).toISOString() }] },
    { segments: [drive, { ...warehouse, label: "home" }] }, { segments: [drive, { ...warehouse, place: "home" }] },
    { segments: [drive, { ...warehouse, place: undefined }] },
    { segments: [drive, { ...jobStop, projectId: undefined }] }, { segments: [drive, { ...jobStop, latitude: 40 }] },
    { paidLunch: undefined }, { paidLunch: { ...paidLunch, date: "2025-02-05" } },
    { paidLunch: { ...paidLunch, start: "17:55" } },
  ]) await worker.post(confirm).send({ ...day, ...body }).expect(400);
  for (const stale of [{ currentEntryId: randomUUID() }, { gpsSessionId: randomUUID() }, {
    clockInTime: iso("07:59"), segments: [{ ...drive, start: iso("07:59") }, warehouse],
  }]) await worker.post(confirm).send({ ...day, ...stale }).expect(409);
  vi.setSystemTime(new Date(+at("08:00") + 17 * 3_600_000));
  await worker.post(confirm).send({ ...day, segments: [drive] }).expect(400);
  vi.setSystemTime(new Date(+at("08:00") + 19 * 3_600_000));
  await worker.post(confirm).send(day).expect(409);
  vi.setSystemTime(at("18:00"));
  await db.update(projects).set({ completedAt: at("17:59") }).where(eq(projects.id, job.id));
  await worker.post(confirm).send(day).expect(400);
  expect(await punches()).toEqual(before);
  expect(await lunches()).toEqual([]);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, "time_entry.drive_confirmed"))).toEqual([]);
});

it("never lets an unrelated session, token, remote-only manager or archived worker finalize the employee’s day", async () => {
  const { worker, begin, start, tech, userId } = await setup();
  const owner = await createUser({ email: "owner@example.com", role: "admin" });
  const admin = await loggedIn(owner.email);
  const token = "Bearer " + (await admin.post("/api/admin/tokens").send({
    name: "Work report", userId: tech.id, scopes: ["timeclock:read", "timeclock:write"],
  }).expect(201)).body.token;
  await request(app).post(path + "clock-in").set("Authorization", token).send(start).expect(403);
  expect((await request(app).get(path + "active").set("Authorization", token).expect(200)).headers["x-timeclock-drive"]).toBeUndefined();
  const day = await begin();
  const before = await punches();
  await admin.post(confirm).send(day).expect(409);
  const agentRead = await request(app).get(path + "active").set("Authorization", token).expect(200);
  expect(agentRead.body).not.toHaveProperty("gpsSessionId");
  await request(app).post(confirm).set("Authorization", token).send(day).expect(403);
  await db.update(users).set({ role: "manager" }).where(eq(users.id, userId));
  expect((await worker.get(path + "active").expect(200)).headers["x-timeclock-drive"]).toBeUndefined();
  await worker.post(confirm).send(day).expect(403);
  await db.update(users).set({ role: "technician", isActive: false }).where(eq(users.id, userId));
  await worker.post(confirm).send(day).expect(403);
  expect(await punches()).toEqual(before);
});

it("preserves overlapping entries, break records, and previously approved payroll", async () => {
  const { worker, begin, userId, tech } = await setup();
  const day = await begin();
  const [other] = await db.insert(timeEntries).values({
    userId, locationType: "warehouse", clockInTime: at("12:00"), clockOutTime: at("12:10"),
  }).returning();
  const overlapping = await punches();
  await worker.post(confirm).send(day).expect(409);
  expect(await punches()).toEqual(overlapping);
  await db.delete(timeEntries).where(eq(timeEntries.id, other.id));
  const [pending] = await db.insert(clockInRequests).values({
    userId, locationType: "warehouse", requestedClockInTime: at("12:00"), requestedClockOutTime: at("12:10"),
  }).returning();
  await worker.post(confirm).send(day).expect(409);
  expect(await db.select().from(clockInRequests)).toEqual([pending]);
  await db.update(clockInRequests).set({ status: "rejected" }).where(eq(clockInRequests.id, pending.id));
  for (const change of [{ breakStartTime: at("17:40") }, { breakStartTime: null, breakMinutes: 20 }]) {
    await db.update(timeEntries).set(change).where(eq(timeEntries.id, day.currentEntryId));
    const before = await punches();
    await worker.post(confirm).send(day).expect(409);
    expect(await punches()).toEqual(before);
  }
  await db.update(timeEntries).set({ breakMinutes: 0 }).where(eq(timeEntries.id, day.currentEntryId));
  const before = await punches();
  await db.execute(sql`insert into timeclock.pay_runs (user_id, start_day, end_day, snapshot, approved_by, approved_at)
    values (${userId}, ${date}, ${date}, '{}'::jsonb, ${tech.id}, now())`);
  await worker.post(confirm).send(day).expect(409);
  expect(await punches()).toEqual(before);
});

it("does not convert an ordinary web Drive into an iPhone GPS day", async () => {
  const { worker, begin } = await setup();
  const day = await begin({ locationType: "drive" });
  expect((await worker.get(path + "active").expect(200)).body).not.toHaveProperty("gpsSessionId");
  const before = await punches();
  await worker.post(confirm).send(day).expect(409);
  expect(await punches()).toEqual(before);
});

it("does not overwrite a switch made on another device while the review was open", async () => {
  const { worker, begin, projectId, lunches } = await setup();
  const day = await begin();
  const switched = await worker.post(path + "switch").send({
    currentEntryId: day.currentEntryId, locationType: "on-site", projectId,
  }).expect(200);
  const before = await punches();
  await worker.post(confirm).send(day).expect(409);
  expect((await worker.get(path + "active").expect(200)).body).toMatchObject({ id: switched.body.entry.id, projectId });
  expect(await punches()).toEqual(before);
  expect(await lunches()).toEqual([]);
});

it("preserves an existing lunch answer from earlier in the day and rejects a stale correction atomically", async () => {
  const { worker, begin, userId, lunches } = await setup();
  await db.insert(timeEntries).values({
    userId, locationType: "warehouse", clockInTime: at("06:00"), clockOutTime: at("07:55"),
  });
  const day = await begin();
  await worker.put("/api/timeclock/paid-lunch").send({ ...paidLunch, start: "07:00" }).expect(200);
  const original = await lunches();
  const before = await punches();
  await worker.post(confirm).send(day).expect(409);
  expect(await punches()).toEqual(before);
  await worker.post(confirm).send({ ...day, paidLunch: undefined }).expect(200);
  expect(await lunches()).toEqual(original);
});

it("shows only the open Drive to the worker tool, then the confirmed stops exactly once in worker and admin reports", async () => {
  const { worker, userId, tech, begin, lunches } = await setup();
  const owner = await createUser({ email: "owner@example.com", role: "admin" });
  const admin = await loggedIn(owner.email);
  const mint = async (id: string) => "Bearer " + (await admin.post("/api/admin/tokens").send({
    name: "Reports", userId: id, scopes: ["timeclock:read"],
  }).expect(201)).body.token;
  const techToken = await mint(tech.id), adminToken = await mint(owner.id);
  const read = (token: string, name: string, args: object = {}) =>
    request(app).post("/api/agent/tools/timeclock_" + name).set("Authorization", token).send(args).expect(200);
  const day = await begin();
  const active = await read(techToken, "my_shift");
  expect(active.body.result.activeShift).toMatchObject({ id: day.currentEntryId, locationType: "drive" });
  await worker.post(confirm).send({ ...day, paidLunch: { ...paidLunch, minutes: 0, start: null } }).expect(200);
  expect(await lunches()).toMatchObject([{ date, workerId: userId, start: null, minutes: 0 }]);
  expect((await read(techToken, "my_shift")).body.result.activeShift).toBeNull();
  const own = await read(techToken, "my_time_entries", { weekStart: date });
  const report = await read(adminToken, "list_time_entries", { start: iso("07:00"), end: iso("19:00"), userId });
  expect(own.body.result.total).toBe(day.segments.length);
  expect(report.body.result).toHaveLength(day.segments.length);
  expect(report.text).toContain("Home Depot");
  expect(report.text).toContain("NextFab");
  for (const result of [active, own, report]) {
    expect(result.text).not.toContain(day.gpsSessionId);
    expect(result.text).not.toMatch(/latitude|longitude|gpsSessionId/);
  }
});
