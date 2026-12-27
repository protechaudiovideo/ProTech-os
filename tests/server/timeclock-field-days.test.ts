import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import request from "supertest";
import { expect, it } from "vitest";
import { auditLog, users as accounts } from "@shared/schema";
import { users, mcpAuditEvents, projects, timeEntries, paychecks } from "@shared/schema/timeclock";
import { fieldDaySubmission } from "@shared/timeclock/field-days";
import { app, createUser, db, loggedIn, resetDb } from "./helpers";

const url = "/api/timeclock/field-days";
const inbox = "/api/timeclock/admin/field-days";
const start = "2025-02-02T20:00:00Z";
const stop = "2025-02-02T21:00:00Z";
const end = "2025-02-03T01:00:00Z";
const submission = {
  id: randomUUID(), start, end, lunchStart: "2025-02-02T23:15:00Z", lunchMinutes: 20,
  interruption: false, confirmed: true,
  segments: [
    { activity: "drive", label: "", start, automatic: false },
    { activity: "job", label: "West site", start: stop, automatic: true, project: "Pilot project" },
  ],
};
const review = inbox + "/" + submission.id + "/review";

it("accepts only a completed, ordered, explicitly confirmed timeline with a valid paid lunch answer", () => {
  for (const override of [
    { confirmed: false }, { workerId: "somebody-else" }, { end: start }, { start: "bad" },
    { end: "2099-12-02T23:30:00Z" }, { lunchMinutes: 0 }, { lunchStart: undefined },
    { lunchStart: end }, { lunchMinutes: 200 }, { lunchMinutes: -1 }, { lunchMinutes: 2.5 },
    { segments: [] }, { segments: submission.segments.slice(1) }, { segments: [...submission.segments].reverse() },
    { segments: [...submission.segments, { ...submission.segments[1], start: end }] },
    { segments: [{ ...submission.segments[0], label: "39.97602, -75.12772" }] },
    { segments: [{ ...submission.segments[0], gps: [39, -75] }] },
  ]) expect(fieldDaySubmission.safeParse({ ...submission, ...override }).success).toBe(false);
  expect(fieldDaySubmission.safeParse({ ...submission, lunchMinutes: 0, lunchStart: undefined }).success).toBe(true);
});

it("stages a self-submitted pilot shift exactly once and reviews it without touching actual time or pay", async () => {
  await resetDb();
  const tech = await createUser({ email: "worker@example.com", role: "technician" });
  const owner = await createUser({ email: "admin@example.com", role: "admin" });
  const worker = await loggedIn(tech.email), admin = await loggedIn(owner.email);
  const [person] = await db.insert(users).values({
    coreUserId: tech.id, firstName: "Test", lastName: "Tech", username: "test", role: "admin",
  }).returning();
  await worker.get(inbox).expect(403);
  await worker.post(url).send({ ...submission, workerId: owner.id }).expect(400);
  await worker.post(url).send({ ...submission, latitude: 40 }).expect(400);
  await worker.post(url).send({ ...submission, confirmed: false }).expect(400);
  const retries = await Promise.all([0, 1].map(() => worker.post(url).send(submission).expect(200)));
  expect(retries.map(r => r.body.replayed).sort()).toEqual([false, true]);
  await worker.post(url).send({ ...submission, lunchMinutes: 15 }).expect(409);
  await admin.post(url).send(submission).expect(409);
  await worker.post(review).send({ status: "reviewed" }).expect(403);
  await admin.post(review).send({ status: "approved" }).expect(400);
  await admin.post(review).send({ status: "flagged", lunchMinutes: 0 }).expect(400);
  await admin.post(inbox + "/" + randomUUID() + "/review").send({ status: "flagged" }).expect(404);
  await admin.get(inbox + "?date=bad").expect(400);
  await admin.get(inbox + "?date=0000-01-01").expect(400);
  await admin.get(inbox + "?offset=-1").expect(400);
  expect((await admin.get(inbox + "?offset=1").expect(200)).body.days).toEqual([]);
  expect((await admin.get(inbox + "?date=2025-02-03").expect(200)).body.days).toEqual([]);
  const read = async () => (await admin.get(inbox + "?date=2025-02-02").expect(200)).body.days;
  expect(await read()).toEqual([expect.objectContaining({
    id: submission.id, workerId: person.id, workerName: "Test Tech", status: "pending", lunchMinutes: 20,
    comparison: expect.objectContaining({ result: "missing", minutes: 300, entryCount: 0, recordedMinutes: 0, open: false,
      official: [], jobCheck: "unverified", payCheck: "not_assessed" }),
  })]);
  expect(await db.select().from(timeEntries)).toHaveLength(0);

  // Another worker with the exact shift cannot supply this worker’s official time.
  await db.insert(timeEntries).values({
    userId: "different", clockInTime: new Date(start), clockOutTime: new Date(end), locationType: "on-site",
  });
  expect((await read())[0].comparison).toMatchObject({ result: "missing", official: [] });

  const [project] = await db.insert(projects).values({ name: "Different job", address: "private" }).returning();
  const [first, last] = await db.insert(timeEntries).values([
    { userId: person.id, clockInTime: new Date(start), clockOutTime: new Date(stop), locationType: "drive", address: "private" },
    { userId: person.id, clockInTime: new Date(stop), locationType: "on-site", projectId: project.id, latitude: 40, notes: "private" },
    { userId: "another-worker", clockInTime: new Date(start), locationType: "remote" },
  ]).returning();
  expect((await read())[0].comparison).toMatchObject({ result: "conflict", open: true, recordedMinutes: 60 });
  await db.update(timeEntries).set({ clockOutTime: new Date(end), breakMinutes: 20 }).where(eq(timeEntries.id, last.id));
  expect((await read())[0].comparison).toMatchObject({ result: "conflict", open: false, recordedMinutes: 280 });
  expect((await read())[0].comparison.official[1].unpaidMinutes).toBe(20);
  await db.update(timeEntries).set({ breakMinutes: 0, locationType: "service-call" }).where(eq(timeEntries.id, last.id));
  expect((await read())[0].comparison).toMatchObject({
    result: "conflict", timesAligned: true, activitiesAligned: false, jobCheck: "unverified", payCheck: "not_assessed",
  });
  await db.update(timeEntries).set({ locationType: "on-site" }).where(eq(timeEntries.id, last.id));
  const actual = () => db.select().from(timeEntries).orderBy(timeEntries.id);
  const before = await actual();
  // Paid phone lunch stays in the elapsed total. No job identity can be inferred from phone labels.
  const comparison = (await read())[0].comparison;
  expect(comparison).toMatchObject({
    result: "time_only", timesAligned: true, activitiesAligned: true, jobCheck: "unverified", payCheck: "not_assessed",
    minutes: 300, entryCount: 2, recordedMinutes: 300, open: false,
  });
  expect(comparison.official).toHaveLength(2);
  expect(comparison.official[1]).toMatchObject({ activity: "on-site", project: "Different job", unpaidMinutes: 0 });
  expect(JSON.stringify(comparison)).not.toMatch(/private|latitude|longitude|address|notes|hourlyRate/);
  for (const status of ["flagged", "reviewed", "reviewed"]) await admin.post(review).send({ status }).expect(200);
  await worker.post(url).send({ ...submission, id: submission.id.toUpperCase() }).expect(200, { id: submission.id, replayed: true });
  expect((await read())[0]).toMatchObject({ status: "reviewed", comparison: { jobCheck: "unverified", payCheck: "not_assessed" } });
  expect(await actual()).toEqual(before);
  expect(await db.select().from(paychecks)).toHaveLength(0);
  const audit = await db.select().from(auditLog).where(eq(auditLog.entityId, submission.id)).orderBy(auditLog.at);
  expect(audit.map(row => [row.action, row.actorUserId])).toEqual([
    ["field_day.submitted", tech.id], ["field_day.flagged", owner.id], ["field_day.reviewed", owner.id],
  ]);
  expect(JSON.stringify(audit)).not.toMatch(/Pilot project|West site|private/);

  // Equal totals alone cannot conceal a gap and offsetting overlap.
  await db.update(timeEntries).set({ clockInTime: new Date(Date.parse(start) + 60000),
    clockOutTime: new Date(Date.parse(stop) + 60000) }).where(eq(timeEntries.id, first.id));
  expect((await read())[0].comparison).toMatchObject({ result: "conflict", recordedMinutes: 300 });
  // Continuous clock time with a phone interruption still requires review.
  await db.update(timeEntries).set({ clockInTime: new Date(start), clockOutTime: new Date(stop) }).where(eq(timeEntries.id, first.id));
  const disrupted = { ...submission, id: randomUUID(), interruption: true };
  await worker.post(url).send(disrupted).expect(200);
  expect((await read()).find((d: {id: string}) => d.id === disrupted.id).comparison).toMatchObject({
    result: "conflict", timesAligned: true, activitiesAligned: true, jobCheck: "unverified",
  });
  await db.update(accounts).set({ isActive: false }).where(eq(accounts.id, tech.id));
  expect(await read()).toEqual([]);
  await admin.post(review).send({ status: "flagged" }).expect(404);
});

it("compares current paid lunch answers by worker and Eastern work date without changing the review or time result", async () => {
  await resetDb();
  const tech = await createUser({ email: "worker@example.com", role: "technician" });
  const owner = await createUser({ email: "admin@example.com", role: "admin" });
  const worker = await loggedIn(tech.email), admin = await loggedIn(owner.email);
  await worker.post(url).send(submission).expect(200);
  await admin.post(review).send({ status: "reviewed" }).expect(200);
  const [person] = await db.select().from(users).where(eq(users.coreUserId, tech.id));
  const [manager] = await db.select().from(users).where(eq(users.coreUserId, owner.id));
  await db.insert(timeEntries).values([
    { userId: manager.id, clockInTime: new Date(start), clockOutTime: new Date(end), locationType: "on-site" },
    { userId: person.id, clockInTime: new Date("2025-02-01T20:00:00Z"), clockOutTime: new Date("2025-02-01T23:55:00Z"), locationType: "drive" },
    { userId: person.id, clockInTime: new Date(start), clockOutTime: new Date(stop), locationType: "drive" },
    { userId: person.id, clockInTime: new Date(stop), clockOutTime: new Date(end), locationType: "on-site" },
  ]);
  const lunch = "/api/timeclock/paid-lunch";
  const answer = { date: "2025-02-02", start: "18:15", minutes: 20, expectedVersion: 0 };
  await admin.put(lunch).send(answer).expect(200);
  await worker.put(lunch).send({ ...answer, date: "2025-02-01" }).expect(200);
  const read = async (id = submission.id) => (await admin.get(inbox).expect(200)).body.days
    .find((day: { id: string }) => day.id === id);
  const unchanged = { result: "time_only", minutes: 300, recordedMinutes: 300, payCheck: "not_assessed" };
  expect((await read()).comparison).toMatchObject({ ...unchanged, officialLunch: null, lunchDiffers: null });
  for (const [expectedVersion, [start, minutes, lunchDiffers]] of ([
    [null, 0, true], ["18:15", 20, false], ["18:16", 20, true], ["18:15", 25, true],
  ] as const).entries()) {
    await worker.put(lunch).send({ ...answer, start, minutes, expectedVersion }).expect(200);
    expect(await read()).toMatchObject({ status: "reviewed", lunchMinutes: 20, comparison: {
      ...unchanged, officialLunch: { start, minutes }, lunchDiffers,
    } });
  }
  for (const extra of [
    { lunchStart: null, lunchMinutes: 0 },
    { end: "2025-02-03T07:00:00Z", lunchStart: "2025-02-03T06:00:00Z" },
  ]) {
    const id = randomUUID();
    await worker.post(url).send({ ...submission, ...extra, id }).expect(200);
    expect((await read(id)).comparison.lunchDiffers).toBeNull();
  }
  await db.update(timeEntries).set({ clockOutTime: new Date("2025-02-02T23:10:00Z") })
    .where(and(eq(timeEntries.userId, person.id), eq(timeEntries.clockInTime, new Date(stop))));
  const changed = await read();
  expect(changed.comparison).toMatchObject({ lunchNeedsReview: true,
    officialLunch: { start: "18:15", minutes: 25 }, result: "conflict", payCheck: "not_assessed" });
  expect(changed.status).toBe("reviewed");
});

it("offers only a read to Timeclock administrators through MCP, suppresses archived workers and rejects token writes", async () => {
  await resetDb();
  const owner = await createUser({ email: "owner@example.com", role: "admin" });
  const tech = await createUser({ email: "tech@example.com", role: "technician" });
  const admin = await loggedIn(owner.email), worker = await loggedIn(tech.email);
  await worker.post(url).send(submission).expect(200);
  const mint = async (userId: string) => "Bearer " + (await admin.post("/api/admin/tokens").send({
    name: "Pilot", userId, scopes: ["timeclock:read", "timeclock:write"],
  }).expect(201)).body.token;
  const token = await mint(owner.id), denied = await mint(tech.id);
  const name = "timeclock_list_field_days";
  const tools = async (auth: string) => (await request(app).get("/api/agent/tools").set("Authorization", auth).expect(200)).body;
  expect(await tools(token)).toContainEqual(expect.objectContaining({ name }));
  expect(await tools(denied)).not.toContainEqual(expect.objectContaining({ name }));
  const call = (auth: string, args = {}) => request(app).post("/api/agent/tools/" + name).set("Authorization", auth).send(args);
  await call(denied).expect(403);
  await call(token, { status: "reviewed" }).expect(400);
  await request(app).post(url).set("Authorization", token).send(submission).expect(403);
  await request(app).post(review).set("Authorization", token).send({ status: "reviewed" }).expect(403);
  const result = await call(token).expect(200);
  expect(result.body.result.days[0]).toMatchObject({ id: submission.id, status: "pending",
    comparison: { result: "missing", official: [], officialLunch: null, lunchDiffers: null, jobCheck: "unverified", payCheck: "not_assessed" } });
  expect(result.text).not.toMatch(/latitude|longitude|address|notes|hourlyRate|password/);
  const audit = await db.select().from(mcpAuditEvents).where(eq(mcpAuditEvents.toolName, "list_field_days"));
  expect(audit).toHaveLength(1);
  expect(audit[0].afterData).toBeNull();
  await db.update(users).set({ isActive: false }).where(eq(users.coreUserId, tech.id));
  expect((await call(token).expect(200)).body.result.days).toEqual([]);
  await worker.post(url).send(submission).expect(403);
});
