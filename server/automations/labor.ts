// Labor hours warnings (AUT-040..AUT-042): when a job's clocked hours reach 80%, then 100%, of its budgeted hours
// (MNY-050: the budget typed in on the job's Labor tab, else the accepted proposal's labor hours), the admins and
// project managers are told once per step. The budget is part of the dedupe key, so changing it re-arms both steps.
// When both steps are passed at once, one notification says so (100%) and 80% is recorded as covered by it.
// Hours only: never pay rates or costs.
import { sql } from 'drizzle-orm';
import { LABOR_THRESHOLDS } from '@shared/automations';
import type { Db } from '../db';
import { notify } from '../platform/notifications';
import { jobLabor } from '../money/labor';
import { benAndManagers, isRuleOn, markRuleRun, runSafely } from './store';

const RULE = 'labor_hours' as const;
type Row = Record<string, unknown>;

export const laborKey = (jobId: string, threshold: number, budgetHours: number) => `${jobId}:${threshold}:${budgetHours}`;

/** Jobs that could have both a budget and clocked hours (linked Timeclock projects). */
async function candidateJobs(db: Db): Promise<Array<{ id: string; name: string }>> {
  const rows = (await db.execute(sql`select j.id, j.name from core.projects j
    where j.status not in ('archived', 'completed', 'cancelled') and j.completed_at is null
      and exists (select 1 from timeclock.projects p where p.core_project_id = j.id)
    order by j.name limit 500`)).rows as Row[];
  return rows.map((r) => ({ id: String(r.id), name: String(r.name) }));
}

export async function runLaborWarnings(db: Db, onlyJobId?: string): Promise<{ checked: number; fired: number }> {
  if (!(await isRuleOn(db, RULE))) return { checked: 0, fired: 0 };
  const jobs = (await candidateJobs(db)).filter((j) => !onlyJobId || j.id === onlyJobId);
  let fired = 0;
  let people: string[] | null = null;
  for (const job of jobs) {
    const l = await jobLabor(db, job.id);
    if (l.budgetHours == null || l.budgetHours <= 0 || l.usedPercent == null) continue;
    const reached = LABOR_THRESHOLDS.filter((t) => l.actualHours >= (l.budgetHours! * t) / 100);
    if (!reached.length) continue;
    const top = reached[reached.length - 1]!;
    for (const t of reached) {
      const key = laborKey(job.id, t, l.budgetHours);
      const r = await runSafely(db, RULE, key, { id: job.id, name: job.name }, async () => {
        const facts = `${l.actualHours} of ${l.budgetHours} budgeted hours clocked (${l.usedPercent}%)`;
        if (t !== top) return { status: 'skipped', summary: `Reached ${t}%: covered by the ${top}% warning (${facts}).`, patch: { detail: { threshold: t, budgetHours: l.budgetHours } } };
        people ??= await benAndManagers(db);
        await notify(db, {
          userIds: people, module: 'crm', kind: 'automation_labor_hours',
          title: `${job.name}: ${t >= 100 ? 'labor budget used up' : `${t}% of the labor budget used`}`.slice(0, 300),
          body: `${facts}${l.openEntries ? `; ${l.openEntries} clock-in${l.openEntries === 1 ? ' is' : 's are'} still open` : ''}.${t >= 100 ? ' Check the remaining work and whether a change order is needed.' : ''}`.slice(0, 1000),
          url: `/projects/${job.id}?tab=labor`, dedupeKey: `automation:labor:${key}`,
        });
        return { status: 'done', summary: `Reached ${t}% of the labor budget: ${facts}.`, patch: { detail: { threshold: t, budgetHours: l.budgetHours, actualHours: l.actualHours } } };
      });
      if (r?.status === 'done') fired++;
    }
  }
  if (!onlyJobId) await markRuleRun(db, RULE, `Checked ${jobs.length} job${jobs.length === 1 ? '' : 's'} with clocked hours: ${fired ? `${fired} warning${fired === 1 ? '' : 's'}` : 'nothing to tell'}.`);
  return { checked: jobs.length, fired };
}
