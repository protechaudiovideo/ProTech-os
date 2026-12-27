import { sql } from "drizzle-orm";
import type { ManualDispatch } from "@shared/timeclock/dispatch";
import { easternDateTime, easternParts, payrollDateRange } from "@shared/timeclock/payroll-period";
import { releasedCrewJobs } from "../lifecycle/visits";
import type { Db } from "../db";
import { badRequest, conflict } from "../lib/http";

type Slot = Pick<ManualDispatch, "arrival" | "end" | "travelMinutes" | "projectId">;
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

export function verifyTimes({ date, arrival, end, action, cancellationReason }: ManualDispatch) {
  if (action !== "cancel" && cancellationReason) throw badRequest("Only cancellations can have a cancellation reason.");
  for (const time of [arrival, end]) {
    if (!time) continue;
    const local = easternParts(easternDateTime(date, time));
    if (local.dateKey !== date || local.hour * 60 + local.minute !== minutes(time)) {
      throw badRequest("This time does not exist on the selected Eastern date.");
    }
  }
  if (end && end <= arrival) throw badRequest("Choose an end after arrival on the same Eastern day.");
}

function transfer(before: Slot, after: Slot, date: string) {
  const gap = minutes(after.arrival) - minutes(before.end ?? before.arrival);
  if (gap < 0 || before.arrival === after.arrival) {
    const when = before.end ? `${before.arrival}–${before.end}` : before.arrival;
    throw conflict(`Another stop for this worker overlaps on ${date} at ${when} ET. Check the latest plan.`);
  }
  if (before.projectId === after.projectId) return;
  const available = before.end ? `${gap} minutes` : `at most ${gap} minutes`;
  if (after.travelMinutes != null && gap < after.travelMinutes) {
    throw conflict(`On ${date}, ${available} are available before ${after.arrival} ET. Travel requires ${after.travelMinutes} minutes.`);
  }
  // A short gap is a review trigger, never an estimate of how long a drive takes.
  if (after.travelMinutes == null && gap <= 5) {
    throw conflict(`Only ${available} separate two sites on ${date}. Confirm travel time before scheduling ${after.arrival} ET.`);
  }
}

type DayStop = Slot & { key: string; job: string | null };

// Review both ends of a move. The following stop's estimate belongs to a
// specific origin. Never silently reuse it after a different site is inserted.
async function checkDay(db: Db, date: string, input: ManualDispatch, coreJob: string, account: string | null) {
  const { workerId, stopKey } = input;
  const old = (await db.execute<DayStop>(sql`
    select d.stop_key as key, d.arrival, d.planned_end as "end", d.travel_minutes as "travelMinutes",
      d.project_id as "projectId", p.core_project_id as job
    from timeclock.dispatch_revisions d left join timeclock.projects p on p.id = d.project_id
    where d.worker_id = ${workerId} and d.current_revision and d.status = 'scheduled'
      and d.arrival_date = ${date} order by d.arrival`)).rows;
  const proposed = old.filter(s => s.key !== stopKey);
  const adding = input.action === "schedule" && date === input.date;
  if (adding) {
    proposed.push({ ...input, key: stopKey, job: coreJob });
    proposed.sort((a, b) => a.arrival.localeCompare(b.arrival));
  }
  const previousByKey = new Map(old.map((stop, i) => [stop.key, old[i - 1]]));
  for (const [index, stop] of proposed.entries()) {
    const before = proposed[index - 1];
    const previous = previousByKey.get(stop.key);
    if (stop.key !== stopKey && before?.key !== stopKey && previous?.key !== stopKey) continue;
    if (stop.key !== stopKey && stop.travelMinutes != null && before?.projectId !== previous?.projectId) {
      throw conflict(`The route to ${stop.arrival} ET on ${date} changes. Review and clear its old travel estimate before changing this stop.`);
    }
    if (before) transfer(before, stop, date);
  }
  if (!account) return;
  const removed = old.find(s => s.key === stopKey);
  for (const job of await releasedCrewJobs(db, account, date)) {
    if (proposed.some(s => s.job === job)) continue;
    if (removed?.job === job) {
      throw conflict(`This change would remove the last stop for a PM release on ${date}. Review the released visit first.`);
    }
    if (adding) {
      throw conflict(`This worker has a PM release for a different job on ${date}. Confirm that visit before changing the ${input.arrival} ET destination.`);
    }
  }
}

export async function checkDispatchConflicts(db: Db, input: ManualDispatch, coreJob: string, account: string | null, oldDate?: string) {
  const { date, arrival } = input;
  if (oldDate && oldDate !== date) await checkDay(db, oldDate, input, coreJob, account);
  await checkDay(db, date, input, coreJob, account);
  if (input.action === "cancel") return;

  // Only consider confirmed appointment windows for this job. A customer request,
  // held draft, or an unrelated worker's day is not a crew assignment.
  const range = payrollDateRange(date, date);
  const windows = (await db.execute<{ start: string; finish: string }>(sql`
    select starts_at as start, ends_at as finish from core.calendar_bookings
    where project_id = ${coreJob} and status = 'synced' and event_type in ('project','service_call')
      and starts_at <= ${range.end} and ends_at > ${range.start}`)).rows;
  const when = +easternDateTime(date, arrival);
  if (windows.length && !windows.some(w => +new Date(w.start) <= when && +new Date(w.finish) > when)) {
    throw conflict(`The ${date} arrival at ${arrival} ET is outside the confirmed customer appointment. Verify both times first.`);
  }
}
