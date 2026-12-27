import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { eq, sql } from "drizzle-orm";
import { customers, notifications, projects as jobs, properties, users, auditLog } from "@shared/schema";
import { projects, users as workers, paychecks, timeEntries, mcpAuditEvents } from "@shared/schema/timeclock";
import { addEasternDays, getPayrollDateKey } from "@shared/timeclock/payroll-period";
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
  const event = { ...manual, source: "sms", changedBy: "mike", issuedAt: issued(10), sourceRef: "event-001" };
  return { owner, employee, admin, tech, mint, token, event, manual };
}

describe("Timeclock internal dispatch", () => {
  it("supports MCP discovery, minimal lookups and dry runs without copying message contents", async () => {
    const { token, event, mint, employee } = await fixture();
    expect((await rpc(token, "tools/list")).result.tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining([
      "timeclock_dispatch_options", "timeclock_list_dispatch", "timeclock_update_dispatch",
    ]));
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
      sourceRef: "event-002", issuedAt: issued(8) };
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
      source: "email", sourceRef: "email-22", issuedAt: issued(2) };
    await post(token, { ...change, issuedAt: event.issuedAt }).expect(409);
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
    const race = await Promise.all([post(token, next), post(token, { ...next, stopKey: "stop-3" })]);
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
