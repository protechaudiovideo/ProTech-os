import { test } from "vitest";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "../../../server/timeclock/db";
import { users, timeEntries, projects, paychecks, appSettings } from "@shared/schema/timeclock";
import { createWorker, updateWorker } from "../../../server/timeclock/worker-management";
import { createUserForAdmin, updateUserForAdmin, createTimeEntry, setUserActive, listTimeEntries } from "../../../server/timeclock/admin-services";
import { canWorkerLogin, receivesWorkerReminders, isEmployee } from "@shared/timeclock/worker-policy";
import { createPayrollPaycheck, generateNextPaycheck, claimPaycheckTransfer } from "../../../server/timeclock/payroll";
import { setPtoAllowance, requestPto, getPto } from "../../../server/timeclock/pto";
import { storage } from "../../../server/timeclock/storage";

test("subcontractor lifecycle is tracking-only, never employee payroll/PTO/reminders", {
}, async () => {
  const ids: string[] = [];
  let projectId: string | undefined;
  let entryId: string | undefined;
  try {
    const employee = await createWorker({ username: `fixture-${randomUUID()}`, displayName: "Fixture Employee",
      role: "technician" }); // ProTech OS: no password (D-07)
    ids.push(employee.id);
    assert.equal(employee.employmentType, "employee");
    assert.equal(employee.loginEnabled, true);
    assert.equal(canWorkerLogin(employee), true);
    const worker = await createUserForAdmin({ employmentType: "subcontractor", displayName: "Fixture Tracking Worker",
      vendorCompany: "Fixture Vendor", hourlyRate: 75, endDate: "2026-12-31" });
    ids.push(worker.id);
    assert.equal(worker.role, null);
    assert.equal(worker.email, null);
    assert.equal(worker.loginEnabled, false);
    assert.equal("password" in worker, false);
    const stored = (await storage.getUser(worker.id))!;
    assert.equal(stored.password, null);
    assert.equal(stored.hourlyRate, 75);
    assert.equal(stored.driveTimeAllowance, 0);
    assert.equal(isEmployee(stored), false);
    assert.equal(canWorkerLogin(stored), false);
    assert.equal(receivesWorkerReminders(stored), false);
    assert.equal(canWorkerLogin({ ...employee, loginEnabled: false }), false);
    assert.equal(canWorkerLogin({ ...employee, isActive: false }), false);
    for (const patch of [{ loginEnabled: true }, { role: "technician" }, { initialPassword: "bad-password" },
      { employmentType: "employee" }, { hourlyRate: -1 }, { endDate: "2026-02-30" }]) {
      await assert.rejects(() => updateUserForAdmin(worker.id, patch));
    }
    await assert.rejects(() => createWorker({ employmentType: "subcontractor", displayName: "Blocked", role: "technician" }));
    const updated = await updateUserForAdmin(worker.id, { hourlyRate: 80, email: `${randomUUID()}@example.invalid`,
      vendorCompany: "Updated Fixture Vendor", endDate: null });
    assert.equal(updated.hourlyRate, 80);
    assert.equal(updated.endDate, null);
    assert.equal(updated.loginEnabled, false);
    const [project] = await db.insert(projects).values({ name: "Fixture subcontractor test" }).returning();
    projectId = project.id;
    // Insert fixture time without dispatching real Slack audit notifications.
    const [entry] = await db.insert(timeEntries).values({ userId: worker.id, locationType: "on-site", projectId,
      clockInTime: new Date("2026-10-01T13:00:00Z"), clockOutTime: new Date("2026-10-01T21:00:00Z"),
      breakMinutes: 30, isManual: true }).returning();
    entryId = entry.id;
    // Remove only this fixture audit outbox event; no Slack delivery in tests.
    await db.delete(appSettings).where(sql`${appSettings.key} LIKE 'time-change-audit:%' AND ${appSettings.value} LIKE ${`%${entryId}%`}`);
    const reported = await listTimeEntries(new Date("2026-10-01T00:00Z"), new Date("2026-10-02T00:00Z"), worker.id);
    assert.equal(reported.length, 1);
    assert.equal(reported[0].projectId, project.id);
    assert.equal(reported[0].user?.employmentType, "subcontractor");
    const paycheckData = { userId: worker.id, createdBy: employee.id, periodStart: new Date("2026-10-01T00:00Z"),
      periodEnd: new Date("2026-10-02T00:00Z"), hourlyRate: 80, totalMinutes: 450, totalPay: 600 };
    await assert.rejects(() => createPayrollPaycheck(paycheckData), /excluded/);
    assert.equal(await generateNextPaycheck(worker.id, employee.id), null);
    const [invalidCheck] = await db.insert(paychecks).values(paycheckData).returning();
    await assert.rejects(() => claimPaycheckTransfer(invalidCheck.id), /excluded/);
    await assert.rejects(() => setPtoAllowance({ userId: worker.id, year: 2026, hours: 40 }), /not eligible/);
    await assert.rejects(() => requestPto(stored, { date: "2026-10-01", hours: 8 }), /not eligible/);
    assert.equal((await getPto({ ...employee, role: "admin" }, 2026)).balances.some(b => b.userId === worker.id), false);
    await setUserActive(worker.id, false);
    assert.equal((await storage.getUser(worker.id))?.isActive, false);
    assert.equal((await storage.getTimeEntry(entry.id))?.projectId, project.id);
    assert.equal((await listTimeEntries(new Date("2026-10-01T00:00Z"), new Date("2026-10-02T00:00Z"), worker.id)).length, 1);
    await assert.rejects(() => createTimeEntry({ userId: worker.id, locationType: "warehouse",
      clockInTime: new Date("2026-10-03T13:00Z"), clockOutTime: new Date("2026-10-03T14:00Z") }), /archived/);
    await setUserActive(worker.id, true);
    assert.equal((await storage.getUser(worker.id))?.loginEnabled, false);
  } finally {
    if (entryId) await db.delete(appSettings).where(sql`${appSettings.key} LIKE 'time-change-audit:%' AND ${appSettings.value} LIKE ${`%${entryId}%`}`);
    if (ids.length) {
      await db.delete(timeEntries).where(inArray(timeEntries.userId, ids));
      await db.delete(paychecks).where(inArray(paychecks.userId, ids));
      await db.delete(users).where(inArray(users.id, ids));
    }
    if (projectId) await db.delete(projects).where(eq(projects.id, projectId));
  }
});
