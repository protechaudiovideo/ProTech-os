import { beforeEach, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { customers, projects as jobs, properties, userPermissionOverrides } from "@shared/schema";
import { users as workers } from "@shared/schema/timeclock";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { syncProjectDirectory } from "../../server/timeclock/project-directory";
import { createUser, db, loggedIn, resetDb } from "./helpers";

beforeEach(resetDb);

it("changes the foreground marker only for the worker whose plan changed, with no new notification", async () => {
  const admin = await loggedIn((await createUser({ email: "scheduler@example.com", role: "admin" })).email);
  const techAccount = await createUser({ email: "crew@example.com", role: "technician" });
  const tech = await loggedIn(techAccount.email);
  const other = await loggedIn((await createUser({ email: "other@example.com", role: "technician" })).email);
  const workerId = (await tech.get("/api/timeclock/auth/me").expect(200)).body.id;
  await other.get("/api/timeclock/auth/me").expect(200);
  const feed = async (caller: typeof tech) => (await caller.get("/api/notifications").expect(200)).body;
  const start = await feed(tech);
  const unchanged = await feed(other);
  expect(start.crewSignal).toMatch(/^[a-f0-9]{64}$/);
  expect(start.crewSignal).not.toEqual(unchanged.crewSignal);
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
  await update({});
  const next = await feed(tech);
  expect(next.crewSignal).not.toEqual(start.crewSignal);
  expect(next).toEqual({ ...start, crewSignal: expect.stringMatching(/^[a-f0-9]{64}$/) });
  await update({});
  expect(await feed(tech)).toEqual(next);
  await update({ action: "cancel", expectedRevision: 1 });
  const cancelled = await feed(tech);
  expect(cancelled.crewSignal).not.toEqual(next.crewSignal);
  expect(cancelled.crewSignal).not.toEqual(start.crewSignal);
  expect(await feed(other)).toEqual(unchanged);
  await db.update(workers).set({ isActive: false }).where(eq(workers.id, workerId));
  expect(await feed(tech)).not.toHaveProperty("crewSignal");
  await db.update(workers).set({ isActive: true }).where(eq(workers.id, workerId));
  await db.insert(userPermissionOverrides).values({ userId: techAccount.id, module: "timeclock", level: "none" });
  expect(await feed(tech)).not.toHaveProperty("crewSignal");
});
