import { sql } from 'drizzle-orm';
import { taskLabels, type ReportIssueKind } from '@shared/daily-reports';
import { runsJobs } from '@shared/lifecycle';
import { TODAY_ROLES } from '@shared/today';
import { registerTodayProvider } from '../today/registry';

type Reminder = {
  id: string; jobId: string; jobName: string; date: string; owner: string;
  due: string; kind: ReportIssueKind | null; description: string;
};

// The day's installation list naturally expires at midnight. Carry the named
// lead and unfinished actions forward even without a new calendar booking.
registerTodayProvider({
  id: 'report-followups', roles: TODAY_ROLES, module: 'projects', level: 'edit', order: 26,
  async load({ db, principal, today }) {
    const manager = runsJobs(principal);
    const { rows } = await db.execute<Reminder>(sql`
      select i.id::text, i.job_id "jobId", p.name "jobName", r.report_date::text date, u.name owner,
        i.due_date::text due, i.kind, i.description
      from core.daily_report_issues i
      join core.daily_reports r on r.id=i.report_id
      join core.projects p on p.id=i.job_id
      join core.users u on u.id=i.owner_id
      where i.resolved_at is null and i.withdrawn_at is null and i.due_date <= ${today}::date
        and (${manager} or i.owner_id=${principal.userId})
      union all
      select concat(d.job_id,'-',d.report_date), d.job_id, p.name, d.report_date::text, coalesce(u.name, 'Lead needed'),
        d.report_date::text, null, case when u.id is null then 'Confirm who was on site' else 'File the lead report' end
      from core.daily_report_days d
      join core.projects p on p.id=d.job_id
      left join core.users u on u.id=d.lead_id and u.is_active
      where d.report_date <= ${today}::date
        and (case when ${manager} then d.report_date < ${today}::date else d.lead_id=${principal.userId} end)
        and not exists (select 1 from core.daily_reports r where r.job_id=d.job_id and r.report_date=d.report_date)
      union all
      -- No report write is needed to establish a missed visit. A plan,
      -- calendar hold, dispatch approval or briefing alone proves no work.
      select distinct concat(v.job_id,'-',v.visit_date), v.job_id, p.name, v.visit_date::text, 'Lead needed',
        v.visit_date::text, null, 'Confirm who was on site'
      from core.field_visits v join core.projects p on p.id=v.job_id
      where ${manager} and v.cancelled_at is null and v.visit_date < ${today}::date
        and exists (select from core.field_evidence e where e.visit_id=v.id and e.revision=v.revision
          and e.outcome='passed' and (e.check_id in ('work','walk','test','identity','length','room-photo','network','damage')
            or e.check_id like 'feature-%' or e.check_id like 'point-%'))
        and not exists (select from core.daily_report_days d where d.job_id=v.job_id and d.report_date=v.visit_date)
        and not exists (select from core.daily_reports r where r.job_id=v.job_id and r.report_date=v.visit_date)
      order by due, "jobName", id`);
    return {
      title: 'Report follow-ups', count: rows.length, tone: rows.length ? 'attention' : 'good',
      empty: 'No field follow-ups due today.',
      items: rows.map(row => ({
        id: row.id, title: row.jobName,
        subtitle: [manager && row.owner, row.kind && taskLabels[row.kind], row.description.slice(0, 180)].filter(Boolean).join(' · '),
        badge: row.due < today ? 'Overdue' : 'Today', tone: 'attention' as const,
        href: manager || !row.kind ? '/projects/' + row.jobId + '?tab=reports&reportDate=' + row.date : '/my-day',
      })),
    };
  },
});
