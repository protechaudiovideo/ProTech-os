import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { eq, sql } from "drizzle-orm";
import { customers, notifications, projects as jobs, properties, users, auditLog, calendarBookings, userPermissionOverrides, sessions } from "@shared/schema";
import { projects, users as workers, paychecks, timeEntries, mcpAuditEvents } from "@shared/schema/timeclock";
import { addEasternDays, easternDateTime, getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { syncProjectDirectory } from "../../server/timeclock/project-directory";
import { app, createUser, db, loggedIn, resetDb } from "./helpers";

beforeEach(resetDb);
const endpoint = "/api/timeclock/dispatch";
const tool = "/api/agent/tools/timeclock_";
const post = (token: string, body: object, name = "update_dispatch") =>
  request(app).post(tool + name).set("Authorization", "Bearer " + token).send(body);
const rpc = async (token: string, method: string, params = {}) => (await request(app).post("/mcp")
  .set("Authorization", "Bearer " + token).set("Accept", "application/json, text/event-stream")
  .send({ jsonrpc: "2.0", id: 1, method, params }).expect(200)).body;
const issued = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

async function fixture() {
  const owner = await createUser({ email: "admin@example.com", role: "admin" });
  const employee = await createUser({ email: "crew@example.com", role: "technician" });
  const admin = await loggedIn(owner.email);
  const tech = await loggedIn(employee.email);
  const workerId = (await tech.get("/api/timeclock/auth/me").expect(200)).body.id;
  const mint = async (id: string, scopes: string[]) =>
    (await admin.post("/api/admin/tokens").send({ name: "Planner", userId: id, scopes })).body.token as string;
  const token = await mint(owner.id, ["timeclock:read", "timeclock:write"]);
  const [client] = await db.insert(customers).values({ displayName: "Taylor" }).returning();
  const [site] = await db.insert(properties).values({ customerId: client.id, address1: "12 Oak St" }).returning();
  const [job] = await db.insert(jobs).values({
    customerId: client.id, propertyId: site.id, name: "Audio", dtoolsStage: "Deposit Paid",
  }).returning();
  await syncProjectDirectory();
  const date = getPayrollDateKey(new Date());
  const manual = { workerId, projectId: job.id, date, arrival: "09:00", action: "schedule",
    stopKey: "stop-1", expectedRevision: 0, preview: false };
  const originalAt = issued(10);
  const event = { ...manual, source: "sms", changedBy: "mike", issuedAt: originalAt, sourceRef: "event-001",
    sourceVersion: 1, originalAt, origin: "original_human", instruction: "confirmed_crew", timeKind: "unqualified" };
  return { owner, employee, admin, tech, mint, token, event, manual };
}

describe("Timeclock internal dispatch", () => {
  it("supports MCP discovery, minimal lookups and dry runs without copying message contents", async () => {
    const { token, event, mint, employee } = await fixture();
    const tools = (await rpc(token, "tools/list")).result.tools;
    expect(tools).toContainEqual(expect.objectContaining({
      name: "timeclock_list_dispatch",
      description: expect.stringMatching(/Neither timestamp proves delivery.*Agents cannot acknowledge.*Do not poll/),
    }));
    expect(tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining([
      "timeclock_dispatch_options", "timeclock_list_dispatch", "timeclock_update_dispatch",
    ]));
    expect(tools).toContainEqual(expect.objectContaining({
      name: "timeclock_list_projects", description: expect.stringContaining("For directions"),
    }));
    const directory = (await rpc(token, "tools/call", { name: "timeclock_list_projects", arguments: {} })).result;
    expect(JSON.parse(directory.content[0].text)).toContainEqual(expect.objectContaining({
      id: event.projectId, address: "12 Oak St", selectable: true, status: "active",
    }));
    const options = (await rpc(token, "tools/call", { name: "timeclock_dispatch_options", arguments: {} })).result;
    const data = JSON.parse(options.content[0].text);
    expect(data.workers).toContainEqual({ workerId: event.workerId, workerName: expect.any(String) });
    expect(data.projects).toEqual([{ projectId: event.projectId, projectName: "Taylor", jobName: "Audio" }]);
    await post(await mint(employee.id, ["timeclock:read"]), {}, "dispatch_options").expect(403);
    const preview = (await rpc(token, "tools/call", { name: "timeclock_update_dispatch", arguments: { ...event, preview: true } })).result;
    expect(JSON.parse(preview.content[0].text)).toMatchObject({ preview: true, stop: { revision: 1 } });
    expect((await post(token, {}, "list_dispatch").expect(200)).body.result.stops).toEqual([]);
  });

  it("limits a dedicated dispatch token to exactly the three scheduling tools and its owner’s permissions", async () => {
    const { mint, owner, employee, admin, event } = await fixture();
    const scope = ["dispatch:write"];
    const token = await mint(owner.id, scope);
    const names = async (t: string) => (await rpc(t, "tools/list")).result.tools.map((v: { name: string }) => v.name).sort();
    expect(await names(token)).toEqual(["timeclock_dispatch_options", "timeclock_list_dispatch", "timeclock_update_dispatch"]);
    const call = (name: string, args: object = {}) => rpc(token, "tools/call", { name, arguments: args });
    const updated = await call("timeclock_update_dispatch", event);
    expect(JSON.parse(updated.result.content[0].text).stop).toMatchObject({ workerId: event.workerId });
    const plan = await call("timeclock_list_dispatch");
    expect(JSON.parse(plan.result.content[0].text).stops).toHaveLength(1);
    const denied = await call("timeclock_list_users");
    expect(denied.error || denied.result.isError).toBeTruthy();
    await request(app).get(endpoint).set("Authorization", "Bearer " + token).expect(403);
    await post(token, event).expect(403);
    await admin.post("/api/admin/tokens").send({ name: "Too broad", userId: owner.id, scopes: [...scope, "timeclock:write"] }).expect(400);
    const restricted = await mint(employee.id, scope);
    expect(await names(restricted)).toEqual([]);
  });

  it("previews, moves and cancels one visit without changing attendance or sending alerts", async () => {
    const { admin, token, event } = await fixture();
    const preview = await post(token, { ...event, preview: true }).expect(200);
    expect(preview.body.result.preview).toBe(true);
    expect((await admin.get(endpoint).expect(200)).body.stops).toEqual([]);
    const initial = (await post(token, event).expect(200)).body.result.stop;
    expect(initial).toMatchObject({ date: event.date, arrival: "09:00", projectName: "Taylor", revision: 1 });
    const tomorrow = getPayrollDateKey(addEasternDays(new Date(), 1));
    const move = { ...event, source: "slack", date: tomorrow, arrival: "11:15", expectedRevision: 1,
      sourceRef: "event-002", sourceVersion: 2, issuedAt: issued(8) };
    expect((await post(token, move).expect(200)).body.result.stop).toMatchObject({ id: initial.id, revision: 2 });
    expect((await admin.get(endpoint).expect(200)).body.stops).toEqual([]);
    const cancel = { ...move, source: "call", changedBy: "ben", action: "cancel", expectedRevision: 2,
      sourceRef: "event-003", issuedAt: issued(5) };
    await post(token, { ...cancel, arrival: "09:00" }).expect(409);
    await post(token, cancel).expect(200);
    const retry = await post(token, event).expect(200);
    expect(retry.body.result).toMatchObject({ replayed: true, stop: { id: initial.id, status: "cancelled", revision: 3 } });
    await post(token, { ...event, arrival: "10:00" }).expect(409);
    await post(token, { ...move, expectedRevision: 3, sourceRef: "older-004" }).expect(409);
    await post(token, { ...move, issuedAt: issued(1), sourceRef: "newer-005" }).expect(409);
    const plan = (await post(token, { from: tomorrow }, "list_dispatch").expect(200)).body.result;
    expect(plan.stops).toEqual([expect.objectContaining({ date: tomorrow, status: "cancelled" })]);
    expect(JSON.stringify(plan)).not.toContain("event-00");
    for (const table of [timeEntries, notifications, paychecks]) expect(await db.select().from(table)).toEqual([]);
    const history = (await db.execute(sql`select * from timeclock.dispatch_revisions`)).rows;
    expect(history).toHaveLength(3);
    const audit = await db.select().from(auditLog).where(eq(auditLog.action, "dispatch.cancel"));
    expect(audit).toHaveLength(1);
    expect(JSON.stringify([history, audit, await db.select().from(mcpAuditEvents)])).not.toContain("event-00");
  });

  it("enforces authorization and keeps a worker's plan private on both transports", async () => {
    const { admin, tech, owner, employee, mint, token, manual, event } = await fixture();
    const read = await mint(owner.id, ["timeclock:read"]);
    const employeeToken = await mint(employee.id, ["timeclock:read", "timeclock:write"]);
    for (const value of [read, employeeToken, token]) {
      const result = await request(app).get("/api/agent/tools").set("Authorization", "Bearer " + value).expect(200);
      const names = result.body.map((t: { name: string }) => t.name);
      expect(names).toContain("timeclock_list_dispatch");
      expect(names.includes("timeclock_update_dispatch")).toBe(value === token);
    }
    await post(read, event).expect(403);
    await post(employeeToken, event).expect(403);
    await post(token, { ...event, changedBy: "client" }).expect(400);
    await post(token, { ...event, message: "Private text" }).expect(400);
    await post(token, { ...event, source: "manual" }).expect(400);
    await post(token, { ...event, issuedAt: "2026-10-15T09:00:00" }).expect(400);
    await request(app).post(endpoint).set("Authorization", "Bearer " + token).send(manual).expect(400);
    await tech.post(endpoint).send(manual).expect(403);
    await admin.post(endpoint).send(event).expect(400);
    await admin.post(endpoint).send(manual).expect(200);
    const own = (await admin.get("/api/timeclock/auth/me").expect(200)).body.id;
    await admin.post(endpoint).send({ ...manual, workerId: own }).expect(200);
    expect((await admin.get(endpoint).expect(200)).body.stops).toHaveLength(2);
    expect((await admin.get(endpoint + "?mine=true").expect(200)).body.stops).toEqual([
      expect.objectContaining({ workerId: own, changedBy: "admin", source: "manual" }),
    ]);
    expect((await tech.get(endpoint).expect(200)).body.stops).toHaveLength(1);
    await tech.get(endpoint + "?workerId=" + own).expect(403);
    await db.update(workers).set({ role: "project_manager" }).where(eq(workers.id, manual.workerId));
    await tech.get(endpoint + "?workerId=" + own).expect(403);
    await post(employeeToken, { workerId: own }, "list_dispatch").expect(403);
    expect((await post(employeeToken, {}, "list_dispatch").expect(200)).body.result.stops).toHaveLength(1);
  });

  it("moves a project manager's visit to another client on the same day without changing reminder consent", async () => {
    const { token, event, admin } = await fixture();
    await db.update(workers).set({ role: "project_manager" }).where(eq(workers.id, event.workerId));
    await post(token, { userId: event.workerId, followUpReminders: true, reason: "Employee opted in",
      idempotencyKey: "project-manager-test" }, "update_user").expect(200);
    const [client] = await db.insert(customers).values({ displayName: "Reese" }).returning();
    const [site] = await db.insert(properties).values({ customerId: client.id, address1: "97 Maple St" }).returning();
    const [job] = await db.insert(jobs).values({
      customerId: client.id, propertyId: site.id, name: "Lighting", dtoolsStage: "Deposit Paid",
    }).returning();
    await syncProjectDirectory();
    const initial = (await post(token, event).expect(200)).body.result.stop;
    const change = { ...event, projectId: job.id, arrival: "09:30", expectedRevision: 1, changedBy: "ben",
      source: "email", sourceRef: "email-22", sourceVersion: 2, issuedAt: issued(2) };
    await post(token, { ...change, issuedAt: event.issuedAt, sourceVersion: 1 }).expect(409);
    await post(token, { ...change, issuedAt: issued(-120) }).expect(400);
    await post(token, change).expect(200);
    const plan = (await admin.get(endpoint).expect(200)).body;
    expect(plan.stops).toEqual([expect.objectContaining({
      id: initial.id, projectName: "Reese", date: event.date, arrival: "09:30", revision: 2,
    })]);
    const [worker] = await db.select().from(workers).where(eq(workers.id, event.workerId));
    expect(worker.followUpReminders).toBe(true);
    expect(await db.select().from(notifications)).toEqual([]);
  });

  it("serializes duplicate events and concurrent arrivals, orders stops, and hides archived workers and projects", async () => {
    const { token, event, employee, admin } = await fixture();
    const responses = await Promise.all([post(token, event), post(token, event)]);
    expect(responses.map(r => r.body.result.replayed).sort()).toEqual([false, true]);
    const next = { ...event, stopKey: "stop-2", arrival: "07:45", source: "email" };
    const race = await Promise.all([post(token, next), post(token, { ...next, stopKey: "stop-3", sourceRef: "other-stop" })]);
    expect(race.map(r => r.status).sort()).toEqual([200, 409]);
    const read = async () => (await admin.get(endpoint).expect(200)).body.stops;
    expect((await read()).map((s: { arrival: string }) => s.arrival)).toEqual(["07:45", "09:00"]);
    await db.update(users).set({ isActive: false }).where(eq(users.id, employee.id));
    expect(await read()).toEqual([]);
    await post(token, event).expect(400);
    await db.update(users).set({ isActive: true }).where(eq(users.id, employee.id));
    await db.update(workers).set({ isActive: false }).where(eq(workers.id, event.workerId));
    expect(await read()).toEqual([]);
    await post(token, event).expect(400);
    await db.update(workers).set({ isActive: true }).where(eq(workers.id, event.workerId));
    await db.update(projects).set({ status: "archived" }).where(eq(projects.id, event.projectId));
    expect(await read()).toEqual([]);
    await post(token, event).expect(400);
  });
});

describe("Crew changes with source evidence", () => {
  it("allows an active core PM to correct only eligible crew from a signed-in preview, without granting payroll or staff access", async () => {
    const { admin, tech, manual, token, event, mint } = await fixture();
    const user = await createUser({ email: "pm@example.com", role: "project_manager" });
    const pm = await loggedIn(user.email);
    const self = await pm.get(endpoint + "?mine=true").expect(200);
    expect(self.body).toMatchObject({ canPlan: false, stops: [] });
    expect(await db.select().from(workers).where(eq(workers.coreUserId, user.id))).toHaveLength(0);
    await pm.post(endpoint).send(manual).expect(403);
    // A normal worker title must not require promotion to PM time-editing privileges.
    const [person] = await db.insert(workers).values({
      username: "pm", firstName: "Pat", lastName: "Manager", email: user.email, coreUserId: user.id, role: "technician",
    }).returning();
    const ownerId = (await admin.get("/api/timeclock/auth/me").expect(200)).body.id;
    const options = (await pm.get(endpoint + "/options").expect(200)).body;
    expect(options.workers.map((w: { workerId: string }) => w.workerId).sort()).toEqual([person.id, manual.workerId].sort());
    expect(JSON.stringify(options)).not.toMatch(/(email|hourlyRate|loginEnabled|password)/i);
    await tech.get(endpoint + "/options").expect(403);
    await admin.post(endpoint).send({ ...manual, workerId: ownerId }).expect(200);
    await post(token, event).expect(200);
    const plan = (await pm.get(endpoint + "?mine=false").expect(200)).body;
    expect(plan.canPlan).toBe(true);
    expect(plan.stops).toEqual([expect.objectContaining({ workerId: manual.workerId })]);
    const change = { ...manual, expectedRevision: 1, arrival: "09:45" };
    await pm.post(endpoint).send({ ...change, workerId: ownerId, preview: true }).expect(400);
    await pm.post(endpoint).send(event).expect(400);
    await pm.post(endpoint).send(change).expect(409);
    const { previewToken } = (await pm.post(endpoint).send({ ...change, preview: true }).expect(200)).body;
    expect(previewToken).toBeTruthy();
    await pm.post(endpoint).send({ ...change, arrival: "10:15", previewToken }).expect(409);
    expect((await tech.get(endpoint).expect(200)).body.stops[0].arrival).toBe("09:00");
    const result = await pm.post(endpoint).send({ ...change, previewToken }).expect(200);
    expect(result.body.stop).toMatchObject({ arrival: "09:45", revision: 2, changedBy: "project_manager" });
    expect((await pm.post(endpoint).send({ ...change, previewToken }).expect(200)).body.replayed).toBe(true);
    expect((await tech.get(endpoint).expect(200)).body.stops).toEqual([{ ...result.body.stop, canAcknowledge: true }]);
    await pm.put("/api/timeclock/admin/pay-settings/" + person.id).send({ hourlyRate: 999 }).expect(403);
    await pm.get("/api/timeclock/admin/users").expect(403);
    await pm.get("/api/timeclock/admin/time-entries").expect(403);
    await pm.patch("/api/timeclock/admin/users/" + person.id).send({ role: "admin" }).expect(403);
    await post(await mint(user.id, ["timeclock:write"]), event).expect(403);
    expect((await db.select().from(workers).where(eq(workers.id, person.id)))[0]).toEqual(person);
    expect(await db.select().from(timeEntries)).toEqual([]);
    expect(await db.select().from(notifications)).toEqual([]);
  });

  it("requires a firm original human crew instruction and orders edits separately for each worker", async () => {
    const { event, token, admin } = await fixture();
    for (const invalid of [
      { origin: "app" }, { origin: "bot" }, { origin: "quote" }, { instruction: "customer_request" },
      { instruction: "suggestion" }, { instruction: "deleted" }, { timeKind: "departure" }, { timeKind: "meeting" },
      { timeKind: "supplier" }, { originalAt: issued(1) }, { sourceVersion: 0 }, { sourceVersion: undefined },
    ]) await post(token, { ...event, ...invalid }).expect(400);
    const first = (await post(token, event).expect(200)).body.result.stop;
    const other = (await admin.get("/api/timeclock/auth/me").expect(200)).body.id;
    await post(token, { ...event, workerId: other }).expect(200);
    await post(token, { ...event, stopKey: "copied", arrival: "11:30" }).expect(409);
    const edit = { ...event, expectedRevision: 1, sourceVersion: 3, issuedAt: issued(4), arrival: "09:30" };
    await post(token, { ...edit, changedBy: "ben" }).expect(409);
    await post(token, { ...edit, originalAt: issued(9) }).expect(409);
    const revised = (await post(token, edit).expect(200)).body.result.stop;
    expect(revised).toMatchObject({ id: first.id, sourceVersion: 3, originalAt: event.originalAt, arrival: "09:30" });
    expect((await post(token, event).expect(200)).body.result).toMatchObject({ replayed: true, stop: revised });
    await post(token, { ...edit, sourceVersion: 2, expectedRevision: 2, issuedAt: issued(1) }).expect(409);
    const plan = (await post(token, {}, "list_dispatch").expect(200)).body.result;
    expect(plan.stops.map((s: { workerId: string }) => s.workerId)).toEqual([other, event.workerId]);
    const cancel = { ...edit, action: "cancel", cancellationReason: "reassigned",
      sourceVersion: 4, expectedRevision: 2, issuedAt: issued(2) };
    await post(token, cancel).expect(200);
    expect((await post(token, edit).expect(200)).body.result.stop)
      .toMatchObject({ cancellationReason: "reassigned", status: "cancelled", sourceVersion: 4 });
    expect(JSON.stringify(await db.execute(sql`select * from timeclock.dispatch_revisions`))).not.toContain(event.sourceRef);
  });

  it("acknowledges exact legacy receipts without permitting new unversioned edits", async () => {
    const { token, manual, owner } = await fixture();
    const legacy = { ...manual, source: "sms", changedBy: "mike", sourceRef: "event-001", issuedAt: issued(10) };
    const hash = (...args: unknown[]) => createHash("sha256").update(JSON.stringify(args)).digest("hex");
    const payload = hash(legacy.action, legacy.date, legacy.arrival, legacy.projectId, "mike", legacy.issuedAt);
    await db.execute(sql`insert into timeclock.dispatch_revisions
      (worker_id,stop_key,stop_id,project_id,arrival_date,arrival,revision,status,source,changed_by,issued_at,actor_user_id,event_digest,payload_digest)
      values (${legacy.workerId}, ${legacy.stopKey}, gen_random_uuid(), ${legacy.projectId}, ${legacy.date}, ${legacy.arrival},
        1,'scheduled','sms','mike',${legacy.issuedAt},${owner.id},${hash("sms",legacy.sourceRef)},${payload})`);
    expect((await post(token, legacy).expect(200)).body.result.replayed).toBe(true);
    await post(token, { ...legacy, sourceRef: "new-event", expectedRevision: 1, issuedAt: issued(2) }).expect(400);
    await post(token, { ...legacy, arrival: "10:00" }).expect(409);
    expect((await db.execute(sql`select * from timeclock.dispatch_revisions`)).rows).toHaveLength(1);
  });

  it("holds overlapping visits, missing transfer time and a conflicting synced appointment without altering it", async () => {
    const { admin, manual, event, token } = await fixture();
    const [client] = await db.insert(customers).values({ displayName: "Hayden" }).returning();
    const [site] = await db.insert(properties).values({ customerId: client.id, address1: "92 West St" }).returning();
    const [job] = await db.insert(jobs).values({ customerId: client.id, propertyId: site.id, name: "Install", dtoolsStage: "Deposit Paid" }).returning();
    await syncProjectDirectory();
    await post(token, { ...event, end: "10:00" }).expect(200);
    const next = { ...manual, projectId: job.id, stopKey: "second", arrival: "10:05" };
    await admin.post(endpoint).send({ ...next, arrival: "09:55" }).expect(409);
    expect((await admin.post(endpoint).send(next).expect(409)).body.message).toContain("travel time");
    await admin.post(endpoint).send({ ...next, travelMinutes: 15, preview: true }).expect(409);
    const [booking] = await db.insert(calendarBookings).values({
      projectId: job.id, customerId: client.id, eventType: "project", title: "Confirmed", description: "",
      startsAt: easternDateTime(next.date, "10:30"), endsAt: easternDateTime(next.date, "12:30"), status: "synced",
    }).returning();
    const confirmed = { ...next, travelMinutes: 15, arrival: "10:30" };
    expect((await admin.post(endpoint).send({ ...confirmed, arrival: "10:20" }).expect(409)).body.message).toContain("customer appointment");
    await admin.post(endpoint).send(confirmed).expect(200);
    await admin.post(endpoint).send({ ...manual, end: "10:20", expectedRevision: 1 }).expect(409);
    expect(await db.select().from(calendarBookings)).toEqual([booking]);
    expect(await db.select().from(notifications)).toEqual([]);
  });
});

it("holds a new edit to an old message once another source has replaced it", async () => {
  const { token, event } = await fixture();
  await post(token, event).expect(200);
  const edit = { ...event, sourceRef: "another-message", originalAt: issued(6), expectedRevision: 1, arrival: "11:30" };
  await post(token, { ...edit, issuedAt: edit.originalAt }).expect(200);
  await post(token, { ...event, sourceVersion: 2, expectedRevision: 2, arrival: "10:15", issuedAt: issued(1) }).expect(409);
  const latest = (await post(token, { workerId: event.workerId }, "list_dispatch").expect(200)).body.result;
  expect(latest.stops).toEqual([expect.objectContaining({ arrival: "11:30", revision: 2 })]);
});

async function secondSite(firstJobId: string) {
  const [first] = await db.select().from(jobs).where(eq(jobs.id, firstJobId));
  const [site] = await db.insert(properties).values({ customerId: first.customerId!, address1: "99 Laurel Street" }).returning();
  const [second] = await db.insert(jobs).values({ customerId: first.customerId, propertyId: site.id,
    name: "Audio", dtoolsStage: "Deposit Paid" }).returning();
  await syncProjectDirectory();
  return second.id;
}

it("uses the same compact property distinction on options, previews and the worker plan", async () => {
  const { token, manual, admin, tech } = await fixture();
  const second = await secondSite(manual.projectId);
  const names = async () => {
    const options = (await post(token, {}, "dispatch_options").expect(200)).body.result;
    expect(options.projects).toHaveLength(2);
    const labels = options.projects.map((p: { projectName: string }) => p.projectName);
    expect(new Set(labels).size).toBe(2);
    expect(JSON.stringify(options.projects)).not.toMatch(/Laurel|Oak St/);
    return labels.sort();
  };
  const fallback = await names();
  for (const label of fallback) expect(label).toMatch(/^Taylor · Job [0-9A-F]{6,}$/);
  expect(await names()).toEqual(fallback);
  await db.update(jobs).set({ number: "P-317" }).where(eq(jobs.id, manual.projectId));
  await db.update(jobs).set({ number: "P-412" }).where(eq(jobs.id, second));
  const labels = ["Taylor · P-317", "Taylor · P-412"];
  expect(await names()).toEqual(labels);
  const visits = [manual, { ...manual, projectId: second, stopKey: "other-site", arrival: "13:00" }];
  for (const [index, visit] of visits.entries()) {
    const preview = await admin.post(endpoint).send({ ...visit, preview: true }).expect(200);
    expect(preview.body.stop.projectName).toBe(labels[index]);
    expect((await admin.post(endpoint).send(visit).expect(200)).body.stop.projectName).toBe(labels[index]);
  }
  const workerNames = async () => (await tech.get(endpoint).expect(200)).body.stops
    .map((s: { projectName: string }) => s.projectName);
  expect(await workerNames()).toEqual(labels);
  await db.update(jobs).set({ number: "P-317" }).where(eq(jobs.id, second));
  expect(await names()).toEqual(fallback);
  expect((await workerNames()).sort()).toEqual(fallback);
});

it("requires explicit connector decisions on both known timing fields, including zero travel and preview", async () => {
  const { token, event, manual, admin } = await fixture();
  const original = { ...event, end: "10:00", travelMinutes: 0 };
  await post(token, original).expect(200);
  await admin.post(endpoint).send({ ...manual, stopKey: "second", arrival: "10:30" }).expect(200);
  const edit = { ...event, sourceVersion: 2, issuedAt: issued(7), arrival: "09:15", expectedRevision: 1 };
  for (const preview of [true, false]) {
    await post(token, { ...edit, preview }).expect(409);
    await post(token, { ...edit, preview, end: "10:00" }).expect(409);
    await post(token, { ...edit, preview, travelMinutes: 0 }).expect(409);
    await post(token, { ...edit, preview, end: "10:45", travelMinutes: 0 }).expect(409);
  }
  const confirmed = { ...edit, end: "10:10", travelMinutes: 0 };
  const saved = (await post(token, confirmed).expect(200)).body.result;
  expect(saved.stop).toMatchObject({ end: "10:10", travelMinutes: 0, revision: 2 });
  expect((await post(token, original).expect(200)).body.result).toMatchObject({ replayed: true, stop: saved.stop });
  const clear = { ...edit, end: null, travelMinutes: null, sourceVersion: 3, issuedAt: issued(5), expectedRevision: 2 };
  expect((await post(token, clear).expect(200)).body.result.stop)
    .toMatchObject({ end: null, travelMinutes: null, revision: 3 });
  const restored = { ...confirmed, sourceVersion: 4, issuedAt: issued(3), expectedRevision: 3 };
  await post(token, restored).expect(200);
  const cancel = { ...edit, action: "cancel", sourceVersion: 5, issuedAt: issued(2), expectedRevision: 4 };
  expect((await post(token, cancel).expect(200)).body.result.stop)
    .toMatchObject({ status: "cancelled", end: "10:10", travelMinutes: 0 });
  await post(token, { ...edit, sourceVersion: 6, issuedAt: issued(1), expectedRevision: 5 }).expect(409);
});

it("rechecks the route left behind by a moved or cancelled stop and rejects an estimate for the wrong origin", async () => {
  const { manual, admin, tech } = await fixture();
  const second = await secondSite(manual.projectId);
  const middle = { ...manual, stopKey: "middle", projectId: second, arrival: "10:30", end: "11:00" };
  const last = { ...manual, stopKey: "return", arrival: "12:00", travelMinutes: 35 };
  const send = (input: object) => admin.post(endpoint).send(input);
  await send({ ...manual, end: "10:00" }).expect(200);
  await send(middle).expect(200);
  await send(last).expect(200);
  const tomorrow = getPayrollDateKey(addEasternDays(new Date(), 1));
  for (const change of [{ date: tomorrow }, { arrival: "13:15", end: "14:00" },
    { action: "cancel" }, { projectId: manual.projectId }]) {
    for (const preview of [true, false]) {
      const held = await send({ ...middle, expectedRevision: 1, ...change, preview }).expect(409);
      expect(held.body.message).toContain("old travel estimate");
    }
  }
  expect((await tech.get(endpoint)).body.stops).toHaveLength(3);
  await send({ ...last, travelMinutes: null, expectedRevision: 1 }).expect(200);
  await send({ ...middle, expectedRevision: 1, action: "cancel" }).expect(200);
  expect((await tech.get(endpoint)).body.stops[1].status).toBe("cancelled");
});

describe("Read-only trial counts", () => {
  const name = "pilot_status";
  it("checks actual PM access, not the worker label, without creating an employee or granting anyone access", async () => {
    const { token, event, owner, employee, mint } = await fixture();
    const interval = { from: event.date, through: event.date };
    const read = async (workerId: string) => (await post(token, { ...interval, workerId }, name).expect(200)).body.result;
    const user = await createUser({ email: "planner@example.com", role: "project_manager" });
    const [pm] = await db.insert(workers).values({
      username: "planner", firstName: "Pat", lastName: "Lee", email: user.email, coreUserId: user.id, role: "technician",
    }).returning();
    const [unlinked] = await db.insert(workers).values({
      username: "staff", firstName: "Test", lastName: "A", email: "unlinked@example.com", role: "project_manager",
    }).returning();
    await db.update(workers).set({ role: "project_manager" }).where(eq(workers.id, event.workerId));
    const count = (await db.select().from(workers)).length;
    const result = await read(pm.id);
    expect(result.access).toEqual({ linked: true, canSubmitOwnDay: true, canPlanInApp: true, canPlanAsPM: true, assignableByPM: true });
    expect(result.field).toMatchObject({ dates: 0, workers: 0, workerDays: 0, allReportsReviewed: 0 });
    expect(JSON.stringify(result)).not.toMatch(/example|planner|Pat|Lee|timeEntries|rateCents|email|phoneNumber/i);
    expect((await read(unlinked.id)).access).toMatchObject({ linked: false, canPlanInApp: false, assignableByPM: false });
    expect((await read(event.workerId)).access).toMatchObject({ canPlanAsPM: false, canPlanInApp: false, assignableByPM: true });
    await db.insert(userPermissionOverrides).values({ userId: user.id, module: "timeclock", level: "view" });
    expect((await read(pm.id)).access).toMatchObject({ canPlanInApp: false, assignableByPM: false, canSubmitOwnDay: false });
    await db.update(users).set({ isActive: false }).where(eq(users.id, user.id));
    await post(token, { ...interval, workerId: pm.id }, name).expect(404);
    await db.update(workers).set({ isActive: false }).where(eq(workers.id, event.workerId));
    await post(token, { ...interval, workerId: event.workerId }, name).expect(404);
    expect((await post(token, interval, name).expect(200)).body.result.employees).toBe(1);
    await post(token, { from: "2026-01-01", through: "2026-02-01" }, name).expect(400);
    await post(token, { ...interval, submit: true }, name).expect(400);
    await post(await mint(owner.id, ["dispatch:write"]), interval, name).expect(403);
    await post(await mint(employee.id, ["timeclock:read"]), interval, name).expect(403);
    expect(await db.select().from(workers)).toHaveLength(count);
  });

  it("counts current acknowledgements and cancellations separately from unavailable visits and unreviewed iPhone days", async () => {
    const { admin, tech, token, manual, owner } = await fixture();
    const { workerId, date } = manual;
    const interval = { from: date, through: date, workerId };
    const read = async () => (await post(token, interval, name).expect(200)).body.result;
    const stop = (await admin.post(endpoint).send(manual).expect(200)).body.stop;
    const respond = (revision: number) => tech.post(endpoint + "/acknowledge").send({ id: stop.id, revision }).expect(200);
    expect((await read()).schedule).toMatchObject({ scheduled: 1, cancellations: 0, noResponseRecorded: 1 });
    await respond(1);
    expect((await read()).schedule).toMatchObject({ acknowledged: 1, noResponseRecorded: 0 });
    await admin.post(endpoint).send({ ...manual, action: "cancel", expectedRevision: 1 }).expect(200);
    expect((await read()).schedule).toMatchObject({ scheduled: 0, cancellations: 1, acknowledged: 0, noResponseRecorded: 1 });
    await respond(2);
    expect((await read()).schedule).toMatchObject({ cancellations: 1, acknowledged: 1 });
    await db.update(jobs).set({ dtoolsStage: "Lost" }).where(eq(jobs.id, manual.projectId));
    await db.execute(sql`
      insert into timeclock.field_days (id, worker_id, work_date, timeline, status, reviewed_at, reviewed_by)
        values (gen_random_uuid(), ${workerId}, ${date}, '{"interruption":true,"label":"sensitive"}', 'pending', null, null),
               (gen_random_uuid(), ${workerId}, ${date}, '{"interruption":false}', 'reviewed', now(), ${owner.id}),
               (gen_random_uuid(), ${workerId}, ${date}::date - 1, '{}', 'flagged', now(), ${owner.id})`);
    await db.execute(sql`insert into timeclock.paid_lunches (worker_id,work_date,minutes)
      values (${workerId}, ${date}, 0)`);
    const data = await read();
    expect(data).toMatchObject({
      schedule: { scheduled: 0, cancellations: 0, acknowledged: 0, noResponseRecorded: 0, unavailableSite: 1 },
      field: { dates: 1, workers: 1, workerDays: 1, reports: 2, multipleReports: 1, interrupted: 1,
        pending: 1, allReportsReviewed: 0, osLunchAnswered: 1, osLunchNeedsReview: 0, flagged: 0 },
      verifiesWorkedTime: false, confirmsPhoneDelivery: false, authorizesPayroll: false,
    });
    expect(JSON.stringify(data)).not.toMatch(/sensitive|Taylor|Oak St/i);
    await db.execute(sql`update timeclock.paid_lunches set start_time='12:45', minutes=20 where worker_id=${workerId}`);
    const stale = await read();
    expect(stale.field).toMatchObject({ workerDays: 1, reports: 2, osLunchAnswered: 1, osLunchNeedsReview: 1 });
    expect(JSON.stringify(stale)).not.toMatch(/spans|12:45/);
    expect(await db.select().from(timeEntries)).toHaveLength(0);
    expect(await db.select().from(paychecks)).toHaveLength(0);
  });
});

describe("Optional personal stop acknowledgements", () => {
  const acknowledge = endpoint + "/acknowledge";
  const audits = () => db.select().from(auditLog).where(eq(auditLog.action, "dispatch.acknowledged"));

  it("records a single explicit receipt per revision and never infers it from viewing a stop", async () => {
    const { tech, admin, employee, token, event } = await fixture();
    const created = (await post(token, event).expect(200)).body.result.stop;
    const key = { id: created.id, revision: 1 };
    const read = async (agent: typeof tech, query = "") => (await agent.get(endpoint + query).expect(200)).body.stops[0];
    expect(created.recordedAt).toMatch(/Z$/);
    expect(created.recordedAt).not.toBe(event.issuedAt);
    for (const query of ["?mine=true", "?mine=false"]) {
      expect(await read(tech, query)).toMatchObject({ ...key, recordedAt: created.recordedAt, canAcknowledge: true, acknowledgedAt: null });
    }
    expect(await read(admin)).toMatchObject({ ...key, canAcknowledge: false, acknowledgedAt: null });
    expect(await audits()).toEqual([]);
    const [first, second] = await Promise.all([tech.post(acknowledge).send(key), tech.post(acknowledge).send(key)]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(first.body).toEqual({ ...key, acknowledgedAt: expect.stringMatching(/Z$/) });
    expect(second.body).toEqual(first.body);
    expect((await tech.post(acknowledge).send(key).expect(200)).body).toEqual(first.body);
    const current = { ...first.body, recordedAt: created.recordedAt, canAcknowledge: false };
    expect(await read(tech)).toMatchObject(current);
    expect(await read(admin)).toMatchObject(current);
    const plan = (await post(token, {}, "list_dispatch").expect(200)).body.result;
    expect(plan.stops).toEqual([expect.objectContaining(current)]);
    expect(JSON.stringify(plan)).not.toContain(employee.email);
    expect((await post(token, event).expect(200)).body.result.stop).toMatchObject(first.body);
    const logs = await audits();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ actorKind: "user", actorUserId: employee.id, entityId: key.id, before: null });
    expect(logs[0].after).toEqual({ revision: 1 });
    for (const table of [calendarBookings, notifications, timeEntries, paychecks]) expect(await db.select().from(table)).toEqual([]);
  });

  it("requires a fresh response after changing the time, moving to tomorrow or cancelling", async () => {
    const { admin, tech, manual } = await fixture();
    const initial = (await admin.post(endpoint).send(manual).expect(200)).body.stop;
    const key = { id: initial.id, revision: 1 };
    const ack = (revision: number) => tech.post(acknowledge).send({ ...key, revision });
    const receipt = (await ack(1).expect(200)).body;
    const tomorrow = getPayrollDateKey(addEasternDays(new Date(), 1));
    const change = { ...manual, arrival: "10:00", expectedRevision: 1 };
    const preview = (await admin.post(endpoint).send({ ...change, preview: true }).expect(200)).body.stop;
    expect(preview.recordedAt).toBeUndefined();
    expect(preview.acknowledgedAt).toBeNull();
    await ack(2).expect(409);
    for (const edit of [change, { ...change, expectedRevision: 2, date: tomorrow },
      { ...change, expectedRevision: 3, date: tomorrow, action: "cancel" }]) {
      const { stop } = (await admin.post(endpoint).send(edit).expect(200)).body;
      const revision = edit.expectedRevision + 1;
      expect(stop).toMatchObject({ id: initial.id, revision, acknowledgedAt: null });
      await ack(revision - 1).expect(409);
      const plan = (await tech.get(endpoint + "?to=" + tomorrow).expect(200)).body;
      expect(plan.stops).toEqual([expect.objectContaining({
        id: key.id, revision, date: edit.date, arrival: edit.arrival, status: edit.action === "cancel" ? "cancelled" : "scheduled",
        acknowledgedAt: null, canAcknowledge: true,
      })]);
      await ack(revision).expect(200);
    }
    const revisions = (await db.execute<{ acknowledged: string; current: boolean }>(sql`
      select acknowledged_at as acknowledged, current_revision as current from timeclock.dispatch_revisions
      where stop_id = ${initial.id} order by revision`)).rows;
    expect(revisions.map(r => r.current)).toEqual([false, false, false, true]);
    expect(new Date(revisions[0].acknowledged).toISOString()).toBe(receipt.acknowledgedAt);
    expect(revisions.every(r => !!r.acknowledged)).toBe(true);
    expect(await audits()).toHaveLength(4);
  });

  it("never marks a replacement revision during a simultaneous acknowledgement and reschedule", async () => {
    const { tech, admin, manual } = await fixture();
    const { id, revision } = (await admin.post(endpoint).send(manual).expect(200)).body.stop;
    const [receipt, moved] = await Promise.all([
      tech.post(acknowledge).send({ id, revision }),
      admin.post(endpoint).send({ ...manual, expectedRevision: revision, arrival: "11:00" }),
    ]);
    expect(moved.status).toBe(200);
    expect([200, 409]).toContain(receipt.status);
    expect((await tech.get(endpoint).expect(200)).body.stops[0]).toMatchObject({
      id, revision: 2, arrival: "11:00", acknowledgedAt: null, canAcknowledge: true,
    });
    expect(await audits()).toHaveLength(receipt.status === 200 ? 1 : 0);
    await tech.post(acknowledge).send({ id, revision }).expect(409);
  });

  it("denies other workers, acting admins, agent tokens, extra fields and view-only sessions", async () => {
    const { admin, tech, manual, employee, mint, token } = await fixture();
    const { id, revision } = (await admin.post(endpoint).send(manual).expect(200)).body.stop;
    const key = { id, revision };
    for (const data of [{ ...key, workerId: manual.workerId }, { ...key, note: "private" }, { ...key, acknowledgedAt: issued(1) },
      { ...key, id: "not-a-uuid" }, { ...key, revision: 0 }, { ...key, revision: 1.2 }, { ...key, revision: "1" }]) {
      await tech.post(acknowledge).send(data).expect(400);
    }
    await request(app).post(acknowledge).send(key).expect(401);
    await admin.get("/api/timeclock/auth/me").expect(200);
    await admin.post(acknowledge).send(key).expect(404);
    const other = await createUser({ email: "other@example.com", role: "technician" });
    const colleague = await loggedIn(other.email);
    await colleague.get("/api/timeclock/auth/me").expect(200);
    expect((await colleague.get(endpoint).expect(200)).body.stops).toEqual([]);
    await colleague.post(acknowledge).send(key).expect(404);
    const linkedToken = await mint(employee.id, ["timeclock:write"]);
    for (const bearer of [token, linkedToken]) {
      await request(app).post(acknowledge).set("Authorization", "Bearer " + bearer).send(key).expect(403);
      const names = (await rpc(bearer, "tools/list")).result.tools.map((t: { name: string }) => t.name);
      expect(names).not.toContain("timeclock_acknowledge_dispatch");
    }
    const plan = (await post(linkedToken, {}, "list_dispatch").expect(200)).body.result;
    expect(plan.stops[0]).toMatchObject({ ...key, canAcknowledge: false, acknowledgedAt: null });
    await db.insert(userPermissionOverrides).values({ userId: employee.id, module: "timeclock", level: "view" });
    expect((await tech.get(endpoint).expect(200)).body.stops[0].canAcknowledge).toBe(false);
    await tech.post(acknowledge).send(key).expect(403);
    expect(await audits()).toEqual([]);
  });

  it("rechecks past dates, job eligibility, login revocation, account links and sign-out", async () => {
    const { manual, tech, admin, employee } = await fixture();
    const { id, revision } = (await admin.post(endpoint).send(manual).expect(200)).body.stop;
    const respond = () => tech.post(acknowledge).send({ id, revision });
    const yesterday = getPayrollDateKey(addEasternDays(new Date(), -1));
    await db.execute(sql`update timeclock.dispatch_revisions set arrival_date=${yesterday} where stop_id=${id}`);
    expect((await tech.get(endpoint + "?from=" + yesterday).expect(200)).body.stops[0].canAcknowledge).toBe(false);
    await respond().expect(409);
    await db.execute(sql`update timeclock.dispatch_revisions set arrival_date=${manual.date} where stop_id=${id}`);
    await db.update(jobs).set({ status: "archived" }).where(eq(jobs.id, manual.projectId));
    await respond().expect(409);
    await db.update(jobs).set({ status: "active" }).where(eq(jobs.id, manual.projectId));
    await db.update(properties).set({ isBilling: true });
    await respond().expect(409);
    await db.update(properties).set({ isBilling: false });
    const update = (values: Partial<typeof workers.$inferInsert>) =>
      db.update(workers).set(values).where(eq(workers.id, manual.workerId));
    await update({ loginEnabled: false });
    await respond().expect(403);
    await update({ loginEnabled: true, isActive: false });
    await respond().expect(403);
    await update({ isActive: true, coreUserId: null });
    await respond().expect(403);
    await update({ coreUserId: employee.id });
    await db.delete(sessions).where(eq(sessions.userId, employee.id));
    await respond().expect(401);
    expect(await audits()).toEqual([]);
    expect((await admin.get(endpoint)).body.stops[0].acknowledgedAt).toBeNull();
  });
});
