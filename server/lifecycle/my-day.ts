// Schedule and daily attendance drive the field view. A worker's outstanding
// actions remain visible when the visit itself drops off tomorrow's calendar.
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import { runsJobs } from '@shared/lifecycle';
import type { Principal } from '../access/permissions';
import { jobIntakesFor } from '../intake/sites';
import { scheduleDirections } from './site-directions';
import { dailyReports, reportDays } from '@shared/schema';
import type { Db } from '../db';
import { getJobSummary } from '../spine/summary';
import { daySummary, fieldSections, reportPeople } from './report-day';
import { dictationEnabled } from './report-dictation';
import { reportSchedule } from './report-schedule';
import { listReportIssues } from './report-issues';
import { listLogins, loginLabel } from './logins';
import { computeReadiness } from './readiness';
import { localDate } from './store';

type Row = Record<string, unknown>;

export async function myDay(db: Db, who: Principal, date = localDate(), includeLoginLabels = true) {
  const everyone = runsJobs(who);
  const [rows, people, assignments] = await Promise.all([
    reportSchedule(db, date, true), reportPeople(db), db.select().from(reportDays).where(eq(reportDays.reportDate, date)),
  ]);
  const today = rows.filter(r => everyone || !r.crew.length || r.crew.includes(who.userId));
  const sites = await jobIntakesFor(db, today.map(r => r.id));
  const byJob = new Map(sites.map(s => [s.jobId, s]));
  const directions = await scheduleDirections(db, who, sites);
  const jobs = [];
  for (const r of today) {
    const id = r.id;
    const site = byJob.get(id);
    if (!site) continue;
    const [s, readiness, logins, current, [previous]] = await Promise.all([
      getJobSummary(db, id, site), computeReadiness(db, id), includeLoginLabels ? listLogins(db, id) : [],
      daySummary(db, id, who, date, people, assignments.find(d => d.jobId === id)),
      db.select({ date: dailyReports.reportDate, author: dailyReports.authorName, sections: dailyReports.sections })
        .from(dailyReports).where(and(eq(dailyReports.jobId, id), lt(dailyReports.reportDate, date)))
        .orderBy(desc(dailyReports.reportDate), desc(dailyReports.updatedAt)).limit(1),
    ]);
    if (!s) continue;
    const { report: _filed, notes: _notes, ...report } = current;
    jobs.push({
      id, name: s.name, customerName: s.customer?.name ?? null, customerPhone: s.customer?.phone ?? null, ...directions.get(id)!,
      assignedToMe: r.crew.includes(who.userId), installStart: r.installStart, installEnd: r.installEnd,
      bookedAt: r.bookedAt ? new Date(r.bookedAt).toISOString() : null,
      readiness: { lines: readiness.lines, totals: readiness.totals, pullList: readiness.pullList, sundries: readiness.sundries },
      logins: logins.map(loginLabel),
      reportSubmitted: report.filed, report, previous: previous ? { ...previous, sections: fieldSections(previous.sections) } : null,
    });
  }
  jobs.sort((a, b) => Number(b.assignedToMe) - Number(a.assignedToMe) || a.name.localeCompare(b.name));

  const issues = await listReportIssues(db, who, { jobs: jobs.map(j => j.id) });
  const upcoming = ((await db.execute(sql`select p.id, p.name, l.install_start, c.display_name as customer_name from core.job_lifecycle l join core.projects p on p.id = l.job_id
    left join core.customers c on c.id = p.customer_id
    where ${who.userId}::uuid = any(l.crew_user_ids) and l.install_start > ${date}::date order by l.install_start limit 10`)).rows as Row[])
    .map((u) => ({ id: String(u.id), name: String(u.name), customerName: (u.customer_name as string | null) ?? null, installStart: String(u.install_start) }));
  return { date, jobs, upcoming, issues, dictationEnabled: dictationEnabled() };
}
