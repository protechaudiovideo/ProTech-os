import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { fieldCrewForDay } from './visit-schedule';

type Scheduled = {
  id: string; name: string; customerName: string | null; installStart: string | null; installEnd: string | null;
  bookedAt: Date | null; crew: string[]; attendees: string[] | null; leadName: string | null;
  noteCount: number; filed: boolean;
};

/** My Day and missing-report counts share the same installation calendar,
 * including room visits. Service calls alone remain optional for reporting. */
export async function reportSchedule(db: Db, date: string, includeService = false) {
  const visits = new Map((await fieldCrewForDay(db, date)).map(v => [v.jobId, v.crewUserIds]));
  const visitIds = sql`array[${sql.join([...visits.keys()].map(id => sql`${id}`), sql`,`)}]::uuid[]`;
  const result = await db.execute<Scheduled>(sql`
    select p.id, p.name, c.display_name "customerName", l.install_start::text "installStart", l.install_end::text "installEnd",
      booked.starts_at "bookedAt", coalesce(l.crew_user_ids, '{}') crew, d.attendee_ids attendees, u.name "leadName",
      ((select count(*) from core.daily_report_notes n where n.job_id=p.id and n.report_date=${date}::date)
        + (select count(*) from core.engineering_field e where e.job_id=p.id and e.report_date=${date}::date
          and e.user_id is distinct from d.lead_id))::int "noteCount",
      exists(select 1 from core.daily_reports r where r.job_id=p.id and r.report_date=${date}::date) filed
    from core.projects p
    left join core.customers c on c.id=p.customer_id
    left join core.job_lifecycle l on l.job_id=p.id
    left join core.daily_report_days d on d.job_id=p.id and d.report_date=${date}::date
    left join core.users u on u.id=d.lead_id and u.is_active
    left join lateral (
      select min(b.starts_at) as starts_at from core.calendar_bookings b
      where b.project_id=p.id and (b.event_type='project' or (${includeService} and b.event_type='service_call'))
        and b.status <> 'cancelled' and (b.starts_at at time zone 'America/New_York')::date <= ${date}::date
        and ((b.ends_at - interval '1 microsecond') at time zone 'America/New_York')::date >= ${date}::date
    ) booked on true
    where p.id = any(${visitIds}) or d.job_id is not null or booked.starts_at is not null or
      (l.install_start <= ${date}::date and coalesce(l.install_end,l.install_start) >= ${date}::date)
    order by p.name, p.id`);
  return result.rows.map(r => ({
    ...r, crew: r.attendees?.length ? r.attendees : visits.get(r.id) ?? r.crew,
  }));
}
