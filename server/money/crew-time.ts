// Gross on-site presence, separate from payroll hours and billed hours. Clock times
// are UTC in timestamp-without-time-zone columns. Never group by display name.
import { sql, type SQL } from 'drizzle-orm';
import { getPayrollDateKey, payrollDateRange } from '@shared/timeclock/payroll-period';
import type { Db } from '../db';

type Source = 'clock' | 'manual' | 'admin_edit' | 'unknown';
interface Shift {
  linked: number; archived: number;
  place: string | null; worker: number | null;
  start: number; end: number | null; minutes: number | null; activeBreak: boolean;
  source: Source; outside: boolean; auditEdited: boolean;
  conflicts: [number, number][] | null;
}
type Edge = { time: number; person: number; change: 1 | -1; clock: boolean };
const hour = 3_600_000;
// Bound slicing to the calendar supported by the shared payroll helpers.
const firstMidnight = +payrollDateRange('2000-01-01', '2000-01-01').start;
const lastMidnight = +payrollDateRange('2100-12-30', '2100-12-30').end + 1;
const asHours = (ms: number) => Math.round(ms / 36_000) / 100;
const empty = () => ({ one: 0, two: 0, threePlus: 0, person: 0 });
type Duration = ReturnType<typeof empty>;

// Job history uses PostgreSQL range_agg of [start,end). Here the concurrent
// participant count and clock-only subset also have to survive the union.
// Reference counts keep a duplicated entry from adding a second person or
// ending the first one's coverage while another entry is still open.
function elapsed(edges: Edge[], total: Duration) {
  const time = empty();
  const present = new Map<number, number>();
  let last = 0;
  for (const edge of edges) {
    const span = edge.time - last;
    const count = present.size;
    if (count) {
      time[count === 1 ? 'one' : count === 2 ? 'two' : 'threePlus'] += span;
      time.person += span * count;
    }
    const n = (present.get(edge.person) ?? 0) + edge.change;
    if (n) present.set(edge.person, n);
    else present.delete(edge.person);
    last = edge.time;
  }
  total.one += time.one;
  total.two += time.two;
  total.threePlus += time.threePlus;
  total.person += time.person;
  return summary(time);
}

function summary(t: Duration) {
  return {
    hours: asHours(t.one + t.two + t.threePlus), one: asHours(t.one),
    two: asHours(t.two), threePlus: asHours(t.threePlus), personHours: asHours(t.person),
  };
}

// The outer entry e is an on-site shift. An alias of this same job is
// already merged by elapsed(). Other work, including an unlinked drive, is
// evidence of conflicting attendance. Never guess which clock was correct.
// Historical estimates may see only entries closed before their cutoff.
export function overlappingWork(job: SQL, cutoff?: string) {
  return sql`
    select greatest(e.clock_in_time, x.clock_in_time) as started,
      least(e.clock_out_time, x.clock_out_time) as ended
    from timeclock.time_entries x
    left join timeclock.projects xp on xp.id=x.project_id
    where e.location_type='on-site' and x.user_id=e.user_id and x.id<>e.id
      and (x.location_type<>'on-site' or xp.core_project_id is distinct from ${job})
      and x.clock_in_time<e.clock_out_time and x.clock_out_time>e.clock_in_time
      and x.break_start_time is null and coalesce(x.break_minutes,0)>=0
      and x.clock_out_time>=x.clock_in_time+interval '30 seconds'
      and x.clock_out_time<=x.clock_in_time+interval '24 hours'
      and x.clock_out_time>x.clock_in_time+coalesce(x.break_minutes,0)*interval '1 minute'
      ${cutoff ? sql`and x.clock_out_time<(${cutoff}::timestamptz at time zone 'UTC')` : sql``}`;
}

function measure(shifts: Shift[]) {
  const onSite = {
    valid: 0, open: 0, invalid: 0, outsideDates: 0, over16Hours: 0, completedBreakMinutes: 0,
    missingBreakMinutes: 0, auditEditedEntries: 0, sources: { clock: 0, manual: 0, admin_edit: 0, unknown: 0 },
  };
  const excludedLocations = { serviceCalls: 0, consultations: 0, other: 0 };
  const days = new Map<string, Edge[]>();
  const outsideDates = new Set<string>();
  const conflicts: Edge[] = [];
  let affected = 0;
  let gross = 0;
  for (const s of shifts) {
    if (!s.place) continue;
    if (s.place !== 'on-site') {
      excludedLocations[s.place === 'service-call' ? 'serviceCalls' : s.place === 'consultation' ? 'consultations' : 'other']++;
      continue;
    }
    if (s.end == null) { onSite.open++; continue; }
    const duration = s.end - s.start;
    const minutes = s.minutes ?? 0;
    // A closed shift with a running break or without positive working time
    // is not usable. Quarantine implausible dates before generating day slices.
    if (s.worker == null || !Number.isFinite(duration) || duration > 24 * hour ||
        s.activeBreak || minutes < 0 || Math.round(duration / 60_000) <= 0 || duration <= minutes * 60_000 ||
        s.start < firstMidnight || s.end > lastMidnight) {
      onSite.invalid++;
      continue;
    }
    onSite.valid++;
    onSite.sources[s.source]++;
    if (s.auditEdited) onSite.auditEditedEntries++;
    if (s.conflicts?.length) {
      affected++;
      for (const [start, end] of s.conflicts) {
        conflicts.push({ time: start, person: s.worker, change: 1, clock: false },
          { time: end, person: s.worker, change: -1, clock: false });
      }
    }
    if (s.outside) onSite.outsideDates++;
    if (duration > 16 * hour) onSite.over16Hours++;
    if (s.minutes == null) onSite.missingBreakMinutes++;
    onSite.completedBreakMinutes += minutes;
    gross += duration;

    // An Eastern day may span 23 or 25 real hours. Split at local midnight.
    const clock = s.source === 'clock';
    for (let start = s.start; start < s.end;) {
      const day = getPayrollDateKey(new Date(start));
      if (s.outside) outsideDates.add(day);
      const end = Math.min(s.end, payrollDateRange(day, day).end.getTime() + 1);
      const edges = days.get(day) ?? [];
      edges.push({ time: start, person: s.worker, change: 1, clock }, { time: end, person: s.worker, change: -1, clock });
      days.set(day, edges);
      start = end;
    }
  }
  const all = empty(), device = empty();
  const daily = [...days.keys()].sort().map(date => {
    const events = days.get(date)!.sort((a, b) => a.time - b.time);
    const day = elapsed(events, all);
    const clock = events.filter(e => e.clock);
    return {
      date, ...day, clockOnlyHours: clock.length ? elapsed(clock, device).hours : null,
      ...(outsideDates.has(date) && { outsideDates: true }),
    };
  });
  return {
    timeZone: 'America/New_York', linkedProjects: shifts[0]?.linked ?? 0, archivedLinks: shifts[0]?.archived ?? 0,
    onSite, excludedLocations,
    coverage: onSite.valid ? summary(all) : null, clockOnly: onSite.sources.clock ? summary(device) : null,
    sameWorkerOverlapHours: asHours(gross - all.person), daily,
    conflicts: { entries: affected, personHours: elapsed(conflicts.sort((a, b) => a.time - b.time), empty()).personHours },
    limits: [
      'Only explicit job links. Unassigned shifts cannot be attributed. Check dates, phases and extra work before comparing.',
      'Gross hours include breaks without timestamps. Crew size is concurrent coverage. Totals round after merging.',
      'Conflicts count affected site entries and simultaneous work once per person. Check entries even if hours round to zero. Gross coverage stays unchanged.',
      'Audit edits may include clock entries. Clock only excludes manual and known admin-edited shifts. Edit history may be incomplete. Invalid includes shifts over 24 hours.',
    ],
  };
}

export async function jobCrewTime(db: Db, jobId: string) {
  // Mirror timeclock_get_time_entries_detailed source selection. Only the
  // latest update's role matters. Malformed legacy audit settings provide no
  // attribution. No profile, name, rate, entry ID or note leaves the database.
  const rows = await db.execute<Shift & Record<string, unknown>>(sql`
    with links as (
      select id, status from timeclock.projects where core_project_id=${jobId}
    ), counts as (
      select count(*)::int as linked, count(*) filter(where status='archived')::int as archived from links
    ), events as materialized (
      select case when pg_input_is_valid(value,'jsonb') then value::jsonb->'event' end as event
      from timeclock.app_settings where key like 'time-change-audit:%'
    ), edits as (
      select distinct on (event->>'timeEntryId') event->>'timeEntryId' as entry, event->'actor'->>'role' as role
      from events where event->>'action'='updated'
      order by event->>'timeEntryId', event->>'occurredAt' desc nulls last
    )
    select c.linked,c.archived,e.location_type as place,
      case when nullif(trim(e.user_id),'') is not null then dense_rank() over(order by e.user_id)::int end as worker,
      (extract(epoch from e.clock_in_time)*1000)::float8 as start,
      (extract(epoch from e.clock_out_time)*1000)::float8 as "end",
      e.break_minutes as minutes,e.break_start_time is not null as "activeBreak",
      a.entry is not null as "auditEdited",
      (select json_agg(json_build_array(extract(epoch from started)*1000, extract(epoch from ended)*1000))
       from (${overlappingWork(sql`j.id`)}) spans) as conflicts,
      case when a.role='admin' then 'admin_edit' when e.is_manual then 'manual'
           when e.is_manual is false then 'clock' else 'unknown' end as source,
      e.clock_in_time::date < (coalesce(j.dtools_created_at,j.created_at) at time zone 'UTC')::date
        or (j.completed_at is not null and e.clock_out_time::date > (j.completed_at at time zone 'UTC')::date) as outside
    from core.projects j cross join counts c left join links l on true
    left join timeclock.time_entries e on e.project_id=l.id left join edits a on a.entry=e.id
    where j.id=${jobId}`);
  return measure(rows.rows);
}
