import { sql } from "drizzle-orm";
import { easternDateTime, easternParts } from "@shared/timeclock/payroll-period";

export type LunchSpan = { from: number; through: number | null; unpaid: number | null; onBreak: boolean };

// Requires the employee's punches in clock-in order for this Eastern payroll
// day, including stops that have no project. Never infer an unpaid break time
// from its duration. A known lunch must fit once, with no overlap or gap.
export function lunchCovered(start: number, end: number, spans: readonly LunchSpan[]) {
  let covered = start;
  for (const { from, through, unpaid, onBreak } of spans) {
    if (from >= end || (through != null && through <= start)) continue;
    if (through == null || onBreak || (unpaid ?? 0) < 0) return false;
    const left = Math.max(from, start), right = Math.min(through, end);
    if (right <= left || left !== covered || right - left > through - from - (unpaid ?? 0) * 60_000) return false;
    covered = right;
  }
  return covered === end;
}

export function lunchNeedsReview(date: string, start: string | null, minutes: number, spans: readonly LunchSpan[] | null) {
  if (minutes === 0) return false;
  if (!start || !spans?.length) return true;
  const at = easternDateTime(date, start);
  const { hour, minute } = easternParts(at);
  return hour !== Number(start.slice(0, 2)) || minute !== Number(start.slice(3)) ||
    !lunchCovered(+at, +at + minutes * 60_000, spans);
}

// Correlate to paid_lunches l inside the caller's read. Only positive answers
// need a coverage check. No worker IDs, notes or locations leave this query.
// Native Timeclock timestamps store UTC without a timestamptz offset.
export const lunchSpans = sql`case when l.minutes > 0 then (
  select jsonb_agg(jsonb_build_object(
    'from', (extract(epoch from x.clock_in_time)*1000)::bigint,
    'through', (extract(epoch from x.clock_out_time)*1000)::bigint,
    'unpaid', x.break_minutes, 'onBreak', x.break_start_time is not null
  ) order by x.clock_in_time)
  from timeclock.time_entries x
  where x.user_id=l.worker_id
    and x.clock_in_time >= (l.work_date::timestamp at time zone 'America/New_York') at time zone 'UTC'
    and x.clock_in_time < ((l.work_date+1)::timestamp at time zone 'America/New_York') at time zone 'UTC'
) end`;
