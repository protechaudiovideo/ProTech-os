// Labor variance (plan 5.7 "labor variance and job costing"; MNY-050..MNY-053): budgeted hours vs the hours
// clocked in Timeclock on the job's linked Timeclock projects. The budget is typed in, or taken from the accepted
// proposal's labor lines: a ProTech OS proposal's project, else (MNY-057) the accepted D-Tools quotes the D-Tools
// move-out imported and linked to the job, whose labor lines carry hours as their quantity. Hours only: no pay
// rates or costs. The automations warn at 80% and 100% of the budget (AUT-040).
import { eq, sql } from 'drizzle-orm';
import { jobBudgets } from '@shared/schema';
import { laborVariance, type LaborVariance } from '@shared/money';
import type { Db } from '../db';
import { calculateQuote } from '@shared/proposals/calc';
import { proposalFacts } from './milestones';

type Row = Record<string, unknown>;

/** Worked hours of a closed entry: clock-out minus clock-in minus breaks. */
const HOURS_SQL = sql`greatest(0, extract(epoch from (te.clock_out_time - te.clock_in_time)) / 3600.0 - coalesce(te.break_minutes, 0) / 60.0)`;

/**
 * Accepted D-Tools quotes imported into Proposals and linked to the job (DTM-024: their opportunity carries the job),
 * for jobs with no ProTech OS proposal project. Their hours: labor lines' quantity plus equipment lines' labor hours.
 */
export async function importedQuoteHours(db: Db, jobId: string): Promise<number | null> {
  const rows = (await db.execute(sql`select q.content from proposals.quotes q join proposals.opportunities o on o.id = q.opportunity_id and o.tenant_id = q.tenant_id
    where o.core_project_id = ${jobId} and q.status = 'accepted' and q.source = 'dtools'`)).rows as Row[];
  let hours = 0;
  let any = false;
  for (const r of rows) {
    try {
      hours += calculateQuote(JSON.parse(String(r.content ?? '{}'))).hours;
      any = true;
    } catch { /* unreadable content: no hours from it */ }
  }
  return any ? Math.round(hours * 100) / 100 : null;
}

/** The hours the accepted proposal(s) budget for the job, and where they come from. */
export async function proposalLaborHours(db: Db, jobId: string): Promise<{ hours: number | null; from: 'protech' | 'dtools' | null }> {
  const facts = await proposalFacts(db, jobId);
  if (facts?.laborHours != null) return { hours: facts.laborHours, from: 'protech' };
  const imported = await importedQuoteHours(db, jobId);
  return imported != null ? { hours: imported, from: 'dtools' } : { hours: null, from: null };
}

export interface LaborView extends LaborVariance {
  budgetSource: 'manual' | 'proposal' | null;
  proposalHours: number | null;
  /** Where the proposal hours come from: a ProTech OS proposal, or accepted D-Tools quotes imported by the move-out. */
  proposalHoursFrom: 'protech' | 'dtools' | null;
  note: string | null;
  byWorker: Array<{ name: string; hours: number }>;
  byType: Array<{ type: string; hours: number }>;
  openEntries: number;
  linkedProjects: number;
}

export async function jobLabor(db: Db, jobId: string): Promise<LaborView> {
  const [budget] = await db.select().from(jobBudgets).where(eq(jobBudgets.jobId, jobId));
  const proposal = await proposalLaborHours(db, jobId);
  const [linked] = (await db.execute(sql`select count(*)::int as n from timeclock.projects where core_project_id = ${jobId}`)).rows as Row[];
  const rows = (await db.execute(sql`select coalesce(nullif(u.display_name, ''), u.first_name || ' ' || u.last_name, 'Unknown') as worker, te.location_type, sum(${HOURS_SQL}) as hours
    from timeclock.time_entries te join timeclock.projects p on p.id = te.project_id left join timeclock.users u on u.id = te.user_id
    where p.core_project_id = ${jobId} and te.clock_out_time is not null group by 1, 2`)).rows as Row[];
  const [open] = (await db.execute(sql`select count(*)::int as n from timeclock.time_entries te join timeclock.projects p on p.id = te.project_id
    where p.core_project_id = ${jobId} and te.clock_out_time is null`)).rows as Row[];
  const sum = (pick: (r: Row) => string) => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(pick(r), (m.get(pick(r)) ?? 0) + Number(r.hours ?? 0));
    return [...m].map(([k, h]) => ({ k, hours: Math.round(h * 100) / 100 })).sort((a, b) => b.hours - a.hours);
  };
  const actual = rows.reduce((t, r) => t + Number(r.hours ?? 0), 0);
  const manual = budget?.budgetHours != null ? Number(budget.budgetHours) : null;
  const budgetHours = manual ?? proposal.hours ?? null;
  return {
    ...laborVariance(budgetHours, actual),
    budgetSource: manual != null ? 'manual' : proposal.hours != null ? 'proposal' : null,
    proposalHours: proposal.hours,
    proposalHoursFrom: proposal.from,
    note: budget?.note ?? null,
    byWorker: sum((r) => String(r.worker)).map((x) => ({ name: x.k, hours: x.hours })),
    byType: sum((r) => String(r.location_type)).map((x) => ({ type: x.k, hours: x.hours })),
    openEntries: Number(open?.n ?? 0),
    linkedProjects: Number(linked?.n ?? 0),
  };
}

export async function setJobBudget(db: Db, jobId: string, budgetHours: number | null, note: string | null, userId: string) {
  const values = { budgetHours, note, updatedById: userId, updatedAt: new Date() };
  await db.insert(jobBudgets).values({ jobId, ...values }).onConflictDoUpdate({ target: jobBudgets.jobId, set: values });
}

/** Share of clocked hours not tagged to a job (the plan's "71% of hours are untagged"), over the last `days` days. */
export async function untaggedHours(db: Db, days = 30): Promise<{ totalHours: number; untaggedHours: number; untaggedPercent: number | null }> {
  const [r] = (await db.execute(sql`select coalesce(sum(${HOURS_SQL}), 0) as total,
      coalesce(sum(${HOURS_SQL}) filter (where p.core_project_id is null), 0) as untagged
    from timeclock.time_entries te left join timeclock.projects p on p.id = te.project_id
    where te.clock_out_time is not null and te.clock_in_time > ${new Date(Date.now() - days * 86_400_000)}`)).rows as Row[];
  const total = Math.round(Number(r?.total ?? 0) * 100) / 100;
  const untagged = Math.round(Number(r?.untagged ?? 0) * 100) / 100;
  return { totalHours: total, untaggedHours: untagged, untaggedPercent: total > 0 ? Math.round((untagged / total) * 100) : null };
}

/** Labor variance across active jobs that have a budget or clocked hours (Invoices overview). */
export async function laborOverview(db: Db) {
  const jobs = (await db.execute(sql`select distinct j.id, j.name from core.projects j
    where j.status <> 'archived' and (exists (select 1 from core.job_budgets b where b.job_id = j.id)
      or exists (select 1 from timeclock.projects p where p.core_project_id = j.id)
      or exists (select 1 from proposals.projects pp where pp.core_project_id = j.id)
      or exists (select 1 from proposals.opportunities po join proposals.quotes pq on pq.opportunity_id = po.id where po.core_project_id = j.id and pq.status = 'accepted' and pq.source = 'dtools'))
    order by j.name limit 200`)).rows as Row[];
  const out = [];
  for (const j of jobs) {
    const l = await jobLabor(db, String(j.id));
    if (l.budgetHours == null && l.actualHours === 0) continue;
    out.push({ jobId: String(j.id), jobName: String(j.name), budgetHours: l.budgetHours, actualHours: l.actualHours, varianceHours: l.varianceHours, usedPercent: l.usedPercent });
  }
  return out;
}
