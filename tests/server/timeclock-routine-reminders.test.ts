import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { customers, notifications, projects as jobs, properties } from "@shared/schema";
import { clockInRequests, clockOutRequests, ptoRequests, timeEntries, users } from "@shared/schema/timeclock";
import { easternDateTime } from "@shared/timeclock/payroll-period";
import { setCompanySettings } from "../../server/timeclock/company-settings";
import { runReminderTick } from "../../server/timeclock/jobs";
import { syncProjectDirectory } from "../../server/timeclock/project-directory";
import { createUser, db, resetDb } from "./helpers";

beforeEach(resetDb);
const date = "2026-07-13"; // Monday in EDT
const at = (time: string) => easternDateTime(date, time);
const tick = (time: string) => runReminderTick(at(time));
const notices = () => db.select({ userId: notifications.userId, kind: notifications.kind }).from(notifications);

async function fixture(role = "technician") {
  const person = await createUser({ email: "crew@example.com", role });
  await createUser({ email: "admin@example.com", role: "admin" });
  const [worker] = await db.insert(users).values({
    username: "crew", firstName: "Test", lastName: "Crew", role, coreUserId: person.id, followUpReminders: true,
  }).returning();
  const [client] = await db.insert(customers).values({ displayName: "Client" }).returning();
  const [site] = await db.insert(properties).values({ customerId: client.id, address1: "12 Oak St" }).returning();
  const [job] = await db.insert(jobs).values({
    customerId: client.id, propertyId: site.id, name: "Audio", dtoolsStage: "Deposit Paid",
  }).returning();
  await syncProjectDirectory();
  await setCompanySettings({ notifyReminders: true, notifyDriveAlerts: false, clockOutReminderTime: "19:00" });
  const stop = (key: string, arrival: string, status = "scheduled", current = true, revision = 1) =>
    db.execute(sql`insert into timeclock.dispatch_revisions
      (stop_id, worker_id, stop_key, project_id, arrival_date, arrival, status, revision, current_revision,
       source, changed_by, issued_at, actor_user_id, event_digest, payload_digest)
      values (gen_random_uuid(), ${worker.id}, ${key}, ${job.id}, ${date}, ${arrival}, ${status},
        ${revision}, ${current}, 'manual', 'admin', now(), ${person.id}, ${key + revision}, 'digest')`);
  const change = (fields: Partial<typeof users.$inferInsert>) => db.update(users).set(fields).where(eq(users.id, worker.id));
  const entry = { userId: worker.id, locationType: "warehouse" };
  return { worker, person, stop, change, entry };
}

describe("private Timeclock reminders", () => {
  it("uses only the first current scheduled stop in Eastern time, once, including project managers", async () => {
    const { person, stop } = await fixture("project_manager");
    await stop("a", "07:00", "scheduled", false);
    await stop("a", "08:20", "scheduled", true, 2);
    await stop("b", "07:30", "cancelled");
    await stop("c", "10:30");
    for (const time of ["07:00", "07:30", "08:19"]) expect(await tick(time)).toEqual([]);
    expect(await runReminderTick(new Date("2026-07-13T12:20:30Z"))).toEqual(["clock-in reminder"]);
    for (const time of ["08:21", "08:25", "09:00", "10:30"]) expect(await tick(time)).toEqual([]);
    expect(await notices()).toEqual([{ userId: person.id, kind: "daily-clock-in-reminder" }]);
  });

  it("deduplicates racing ticks separately for arrival and the long working day", async () => {
    const { stop, entry, person } = await fixture();
    await stop("first", "08:00");
    await Promise.all([tick("08:00"), tick("08:00")]);
    await db.insert(timeEntries).values({ ...entry, clockInTime: at("08:01") });
    await Promise.all([tick("19:00"), tick("19:00")]);
    const rows = await notices();
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(expect.arrayContaining([
      { userId: person.id, kind: "daily-clock-in-reminder" },
      { userId: person.id, kind: "daily-clock-out-reminder" },
    ]));
  });

  it("never falls back to a later stop, legacy time or an unconfirmed day", async () => {
    const { stop } = await fixture();
    await tick("09:00");
    await stop("first", "09:10");
    await stop("later", "10:00");
    await tick("09:20");
    await tick("10:00");
    expect(await notices()).toEqual([]);
  });

  it("respects company and worker opt-ins, snooze, mute, approved leave and a completed early shift", async () => {
    const { stop, change, worker, entry } = await fixture();
    await stop("morning", "08:00");
    await setCompanySettings({ notifyReminders: false });
    await tick("08:00");
    await setCompanySettings({ notifyReminders: true });
    await change({ followUpReminders: false });
    await tick("08:01");
    await change({ followUpReminders: true, notifyReminders: false });
    await tick("08:02");
    await change({ notifyReminders: true, clockInReminderSnoozedUntil: at("08:04") });
    await tick("08:03");
    await change({ remindersMutedUntil: at("08:05") });
    await tick("08:04");
    await db.insert(ptoRequests).values({ userId: worker.id, date, minutes: 480, leaveType: "sick", status: "approved" });
    await tick("08:05");
    await db.delete(ptoRequests);
    await db.insert(clockInRequests).values({ ...entry, requestedClockInTime: at("07:00") });
    await tick("08:06");
    await db.delete(clockInRequests);
    await db.insert(timeEntries).values({ ...entry, clockInTime: at("07:00"), clockOutTime: at("07:30") });
    await tick("08:07");
    expect(await notices()).toEqual([]);
  });

  it("waits for the configured evening threshold AND ten hours excluding breaks and gaps, then never repeats", async () => {
    const { entry, person, change } = await fixture();
    await db.insert(timeEntries).values([
      { ...entry, clockInTime: at("08:00"), clockOutTime: at("12:00"), breakMinutes: 30 },
      { ...entry, clockInTime: at("13:00") },
    ]);
    await tick("19:00");
    await tick("19:29");
    await setCompanySettings({ notifyReminders: false });
    await tick("19:30");
    await setCompanySettings({ notifyReminders: true, clockOutReminderTime: "19:45" });
    await tick("19:44");
    await change({ clockOutReminderSnoozedUntil: at("20:00") });
    await tick("19:45");
    expect(await notices()).toEqual([]);
    expect(await tick("20:00")).toEqual(["clock-out reminder"]);
    await tick("20:05");
    await tick("21:00");
    expect(await notices()).toEqual([{ userId: person.id, kind: "daily-clock-out-reminder" }]);
  });

  it("skips a running break, a pending end correction, approved leave and a closed day", async () => {
    const { entry, worker } = await fixture();
    const [open] = await db.insert(timeEntries).values({
      ...entry, clockInTime: at("07:00"), breakStartTime: at("18:59"),
    }).returning();
    await tick("19:00");
    await db.update(timeEntries).set({ breakStartTime: null, breakMinutes: 10 });
    await db.insert(clockOutRequests).values({ userId: worker.id, timeEntryId: open.id, requestedClockOutTime: at("18:30") });
    await tick("19:10");
    await db.delete(clockOutRequests);
    await db.insert(ptoRequests).values({ userId: worker.id, date, minutes: 480, status: "approved" });
    await tick("19:15");
    await db.delete(ptoRequests);
    await db.update(timeEntries).set({ clockOutTime: at("19:20") });
    await tick("20:00");
    expect(await notices()).toEqual([]);
  });
});
