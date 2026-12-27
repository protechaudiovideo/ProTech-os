import { and, eq, gt, gte, inArray, isNull, lte, notExists, or, sql } from "drizzle-orm";
import { notifications } from "@shared/schema";
import { clockInRequests, clockOutRequests, ptoRequests, timeEntries, users, type User } from "@shared/schema/timeclock";
import type { DispatchStop } from "@shared/timeclock/dispatch";
import { easternDateTime, easternParts, payrollDateRange } from "@shared/timeclock/payroll-period";
import { loadPrincipal } from "../access/permissions";
import { notify } from "../platform/notifications";
import { db } from "./db";
import { projectDirectory } from "./project-directory";

const minute = 60_000;
const arrivalWindow = 10 * minute;
const longDay = 10 * 60 * minute;

type Stop = Pick<DispatchStop, "workerId" | "projectId" | "arrival">;

// Match the worker's visible plan. Old revisions must never revive a moved or cancelled stop.
async function dueArrivals(ids: string[], date: string, now: Date) {
  const due = new Set<string>();
  if (!ids.length) return due;
  const { rows } = await db.execute<Stop>(sql`
    select worker_id as "workerId", project_id as "projectId", arrival
    from timeclock.dispatch_revisions
    where current_revision and status = 'scheduled' and arrival_date = ${date}
      and ${inArray(sql`worker_id`, ids)}
    order by arrival, stop_key`);
  const inWindow = (stop: Stop) => {
    const elapsed = +now - +easternDateTime(date, stop.arrival);
    return elapsed >= 0 && elapsed < arrivalWindow;
  };
  if (!rows.some(inWindow)) return due;
  const projects = new Set((await projectDirectory(false)).map(p => p.id));
  const seen = new Set<string>();
  for (const stop of rows) {
    if (seen.has(stop.workerId) || !projects.has(stop.projectId)) continue;
    seen.add(stop.workerId);
    if (inWindow(stop)) due.add(stop.workerId);
  }
  return due;
}

// Only active, unmuted workers on an enabled weekday reach here. The former
// follow-up switch now opts a worker into at most one private prompt each way.
export async function sendRoutineReminders(workers: User[], now: Date, earliestOut: string) {
  const optedIn = workers.filter(w => w.coreUserId && w.followUpReminders && w.notifyReminders !== false);
  if (!optedIn.length) return [];
  const date = easternParts(now).dateKey;
  const { start, end } = payrollDateRange(date, date);
  const outWindow = +now >= +easternDateTime(date, earliestOut);
  const pending = ["pending", "processing"];
  // Preserve the pre-rollout keys and skip workers already notified before loading the directory.
  // The unique per-recipient index also protects against simultaneous cron ticks.
  const inKey = `timeclock:daily-clock-in:${date}`;
  const outKey = `timeclock:daily-clock-out:${date}`;
  const shifts = await db.select({
    workerId: users.id, entryId: timeEntries.id, start: timeEntries.clockInTime, end: timeEntries.clockOutTime,
    breakStart: timeEntries.breakStartTime, breaks: timeEntries.breakMinutes,
    requestedEnd: sql<boolean>`exists (select 1 from ${clockOutRequests}
      where ${clockOutRequests.timeEntryId} = ${timeEntries.id} and ${inArray(clockOutRequests.status, pending)})`,
  }).from(users).leftJoin(timeEntries, and(
    eq(timeEntries.userId, users.id), lte(timeEntries.clockInTime, now),
    or(isNull(timeEntries.clockOutTime), gt(timeEntries.clockOutTime, start)),
  )).where(and(
    inArray(users.id, optedIn.map(w => w.id)),
    notExists(db.select().from(notifications).where(and(eq(notifications.userId, users.coreUserId),
      eq(notifications.dedupeKey, sql`case when ${timeEntries.id} is null then ${inKey} else ${outKey} end`)))),
    notExists(db.select().from(ptoRequests).where(and(eq(ptoRequests.userId, users.id),
      eq(ptoRequests.date, date), eq(ptoRequests.status, "approved")))),
    notExists(db.select().from(clockInRequests).where(and(eq(clockInRequests.userId, users.id),
      inArray(clockInRequests.status, pending), gte(clockInRequests.requestedClockInTime, start),
      lte(clockInRequests.requestedClockInTime, end)))),
  )).orderBy(timeEntries.clockInTime);

  const arrivals = await dueArrivals(shifts.filter(s => !s.entryId).map(s => s.workerId), date, now);
  const log: string[] = [];
  for (const worker of optedIn) {
    const userId = worker.coreUserId!;
    const incoming = arrivals.has(worker.id);
    if (!incoming) {
      if (!outWindow) continue;
      const day = shifts.filter(s => s.workerId === worker.id);
      const last = day.at(-1);
      if (!last?.start || last.end || last.requestedEnd || last.breakStart) continue;
      // Accumulate actual intervals across switches. Never count a gap, an
      // overnight carryover or overlapping records as a long working day.
      let previous = +start;
      let worked = 0;
      for (const shift of day) {
        const finish = +(shift.end ?? now);
        const rest = (shift.breaks ?? 0) * minute;
        if (!shift.start || +shift.start < previous || shift.breakStart || rest < 0 || finish - +shift.start < rest) {
          worked = 0;
          break;
        }
        worked += finish - +shift.start - rest;
        previous = finish;
      }
      if (worked < longDay) continue;
    }
    const snooze = incoming ? worker.clockInReminderSnoozedUntil : worker.clockOutReminderSnoozedUntil;
    if (snooze && snooze > now) continue;
    const direction = incoming ? "in" : "out";
    const principal = await loadPrincipal(db, userId);
    if (principal?.access.timeclock !== "edit" && principal?.access.timeclock !== "manage") continue;
    const inserted = await notify(db, {
      module: "timeclock", userIds: [userId], url: "/timeclock", kind: `daily-clock-${direction}-reminder`,
      dedupeKey: incoming ? inKey : outKey,
      title: incoming ? "Your first stop is scheduled for now" : "You’re still clocked in",
      body: incoming ? "If you’ve started work, remember to clock in." : "If you’re done for the day, remember to clock out.",
    });
    if (inserted) log.push(`clock-${direction} reminder`);
  }
  return log;
}
