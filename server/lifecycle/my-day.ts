// The phone "My day" view (plan 5.6, LIF-090..093): for a technician or project manager, today's job(s) from the
// schedule (install window or a calendar "project" / "service call" booking today) and assignment (the job's
// crew): the address with a maps link, the readiness checklist, equipment with location and status (no
// prices), logins (labels; reveal one at a time), clock in/out and the daily report.
import { sql } from 'drizzle-orm';
import { runsJobs, type Who } from '@shared/lifecycle';
import type { Db } from '../db';
import { getJobSummary } from '../spine/summary';
import { myReport } from './daily-reports';
import { listLogins, loginLabel } from './logins';
import { computeReadiness } from './readiness';
import { localDate } from './store';

type Row = Record<string, unknown>;

export async function myDay(db: Db, who: Who & { userId: string }, date = localDate(), includeLoginLabels = true) {
  const everyone = runsJobs(who);
  const rows = (await db.execute(sql`select p.id, l.install_start, l.install_end, l.crew_user_ids,
      (select min(b.starts_at) from core.calendar_bookings b where b.project_id = p.id and b.event_type in ('project', 'service_call') and b.status <> 'cancelled'
        and (b.starts_at at time zone 'America/New_York')::date <= ${date}::date and (b.ends_at at time zone 'America/New_York')::date >= ${date}::date) as booked_at
    from core.projects p left join core.job_lifecycle l on l.job_id = p.id
    where (l.install_start is not null and l.install_start <= ${date}::date and coalesce(l.install_end, l.install_start) >= ${date}::date)
      or exists (select 1 from core.calendar_bookings b where b.project_id = p.id and b.event_type in ('project', 'service_call') and b.status <> 'cancelled'
        and (b.starts_at at time zone 'America/New_York')::date <= ${date}::date and (b.ends_at at time zone 'America/New_York')::date >= ${date}::date)`)).rows as Row[];
  const mine = (r: Row) => ((r.crew_user_ids as string[] | null) ?? []).includes(who.userId);
  const unassigned = (r: Row) => !((r.crew_user_ids as string[] | null) ?? []).length;
  const today = rows.filter((r) => everyone || mine(r) || unassigned(r));

  const jobs = [];
  for (const r of today) {
    const id = String(r.id);
    const [s, readiness, logins, report] = await Promise.all([getJobSummary(db, id), computeReadiness(db, id), includeLoginLabels ? listLogins(db, id) : [], myReport(db, id, who.userId, date)]);
    if (!s) continue;
    jobs.push({
      id, name: s.name, customerName: s.customer?.name ?? null, customerPhone: s.customer?.phone ?? null, address: s.address,
      mapsUrl: s.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.address)}` : null,
      assignedToMe: mine(r), installStart: r.install_start ? String(r.install_start) : null, installEnd: r.install_end ? String(r.install_end) : null,
      bookedAt: r.booked_at ? new Date(String(r.booked_at)).toISOString() : null,
      readiness: { lines: readiness.lines, totals: readiness.totals, pullList: readiness.pullList, sundries: readiness.sundries },
      logins: logins.map(loginLabel),
      reportSubmitted: !!report,
    });
  }
  jobs.sort((a, b) => Number(b.assignedToMe) - Number(a.assignedToMe) || a.name.localeCompare(b.name));

  // Coming up: the person's assigned jobs with a later install date.
  const upcoming = ((await db.execute(sql`select p.id, p.name, l.install_start, c.display_name as customer_name from core.job_lifecycle l join core.projects p on p.id = l.job_id
    left join core.customers c on c.id = p.customer_id
    where ${who.userId}::uuid = any(l.crew_user_ids) and l.install_start > ${date}::date order by l.install_start limit 10`)).rows as Row[])
    .map((u) => ({ id: String(u.id), name: String(u.name), customerName: (u.customer_name as string | null) ?? null, installStart: String(u.install_start) }));
  return { date, jobs, upcoming };
}
