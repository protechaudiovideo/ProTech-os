import { beforeEach, expect, it } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { customers, projects as jobs, properties, userPermissionOverrides } from "@shared/schema";
import { users as workers, timeEntries } from "@shared/schema/timeclock";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { syncProjectDirectory } from "../../server/timeclock/project-directory";
import { app, createUser, db, loggedIn, resetDb } from "./helpers";

beforeEach(resetDb);

it("changes the foreground marker only for the worker whose plan changed, with no new notification", async () => {
  const admin = await loggedIn((await createUser({ email: "scheduler@example.com", role: "admin" })).email);
  const techAccount = await createUser({ email: "crew@example.com", role: "technician" });
  const tech = await loggedIn(techAccount.email);
  const other = await loggedIn((await createUser({ email: "other@example.com", role: "technician" })).email);
  const workerId = (await tech.get("/api/timeclock/auth/me").expect(200)).body.id;
  await other.get("/api/timeclock/auth/me").expect(200);
  const feed = async (caller: typeof tech) => (await caller.get("/api/notifications").expect(200)).body;
  const endpoint = "/api/timeclock/time-entries/active";
  const shift = (caller: typeof tech) => caller.get(endpoint).expect(200).expect("Cache-Control", "private, no-store");
  const header = "x-crew-signal";
  const start = await feed(tech);
  const unchanged = await feed(other);
  expect(start.crewSignal).toMatch(/^[a-f0-9]{64}$/);
  expect(start.crewSignal).not.toEqual(unchanged.crewSignal);
  const initial = await shift(tech);
  expect(initial.body).toBeNull();
  expect(initial.headers[header]).toBe(start.crewSignal);
  const token = (await admin.post("/api/admin/tokens").send({
    name: "Worker", userId: techAccount.id, scopes: ["timeclock:read"],
  }).expect(201)).body.token;
  const agent = await request(app).get(endpoint).set("Authorization", "Bearer " + token).expect(200);
  expect(agent.headers).not.toHaveProperty(header);
  const [customer] = await db.insert(customers).values({ displayName: "Taylor" }).returning();
  const [site] = await db.insert(properties).values({ customerId: customer.id, address1: "12 Oak St" }).returning();
  const [job] = await db.insert(jobs).values({
    customerId: customer.id, propertyId: site.id, name: "Audio", dtoolsStage: "Deposit Paid",
  }).returning();
  await syncProjectDirectory();
  const visit = { workerId, projectId: job.id, date: getPayrollDateKey(new Date()), arrival: "09:00",
    action: "schedule", stopKey: "first", expectedRevision: 0, preview: false };
  const update = (values: object) => admin.post("/api/timeclock/dispatch").send({ ...visit, ...values }).expect(200);
  await update({ preview: true });
  expect(await feed(tech)).toEqual(start);
  expect((await shift(tech)).headers[header]).toBe(start.crewSignal);
  await db.insert(timeEntries).values({ userId: workerId, clockInTime: new Date(), locationType: "warehouse" });
  const before = await shift(tech);
  expect(before.body).toMatchObject({ userId: workerId, locationType: "warehouse" });
  await update({});
  const next = await feed(tech);
  expect(next.crewSignal).not.toEqual(start.crewSignal);
  expect(next).toEqual({ ...start, crewSignal: expect.stringMatching(/^[a-f0-9]{64}$/) });
  const after = await shift(tech);
  expect(after.headers[header]).toBe(next.crewSignal);
  expect(after.body).toEqual(before.body);
  await update({});
  expect(await feed(tech)).toEqual(next);
  await update({ action: "cancel", expectedRevision: 1 });
  const cancelled = await feed(tech);
  expect(cancelled.crewSignal).not.toEqual(next.crewSignal);
  expect(cancelled.crewSignal).not.toEqual(start.crewSignal);
  expect((await shift(tech)).headers[header]).toBe(cancelled.crewSignal);
  expect((await shift(other)).headers[header]).toBe(unchanged.crewSignal);
  expect(await feed(other)).toEqual(unchanged);
  await db.update(workers).set({ isActive: false }).where(eq(workers.id, workerId));
  expect(await feed(tech)).not.toHaveProperty("crewSignal");
  expect((await tech.get(endpoint).expect(401)).headers).not.toHaveProperty(header);
  await db.update(workers).set({ isActive: true }).where(eq(workers.id, workerId));
  await db.insert(userPermissionOverrides).values({ userId: techAccount.id, module: "timeclock", level: "none" });
  expect(await feed(tech)).not.toHaveProperty("crewSignal");
  expect((await tech.get(endpoint).expect(403)).headers).not.toHaveProperty(header);
});
