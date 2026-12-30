import { sql } from 'drizzle-orm';
import { equipmentSteps, type EquipmentProgress, type EquipmentState, type EquipmentStep } from '@shared/equipment-progress';
import { COUNTED_ITEM_SQL } from '@shared/projects/item-visibility';
import { isClientSupplied } from '@shared/projects/equipment-status';
import { atLeast } from '@shared/modules';
import type { TodayCardItem } from '@shared/today';
import { hasScope } from '../access/middleware';
import type { Db } from '../db';
import { lineReadiness } from '../lifecycle/readiness';
import { addDays } from '../purchasing/context';
import { fulfillmentSnapshot } from '../purchasing/fulfillment';
import { accountedFor, roomTiming } from '../purchasing/fulfillment-data';
import { isAllowance, pendingByLine } from '../purchasing/shortage';
import { getBusinessRules } from '../rules/store';
import { canSetEquipmentDeadlines, equipmentDeadlines } from './equipment-deadlines';
import { registerTodayProvider, type TodayContext } from './registry';
import { openJob, openList, scheduledDates } from './sources';

async function schedule(db: Db, today: string) {
  return (await db.execute<{
    id: string; linked: boolean; name: string; date: string; held: boolean; count: number;
  }>(sql`
    with dated as (${scheduledDates(today, '9999-12-31', today, true)}), upcoming as (
      select cp.id::text id, true linked, cp.name, d.day,
        coalesce(cp.status,'') ~* '^on[ _-]*hold$' or coalesce(cp.dtools_stage,'') ~* '^on[ _-]*hold$' held
      from (select job_id,min(d) as day from dated group by job_id) d
      join core.projects cp on cp.id=d.job_id left join core.job_lifecycle jl on jl.job_id=cp.id
      where ${openJob}
      union all
      select p.id, false, p.name, p.project_date, coalesce(p.status,'') ~* '^on[ _-]*hold$'
      from projects.projects p where p.core_project_id is null and p.project_date >= ${today}::date and ${openList}
    )
    select id,linked,name,day::text date,held,count(*) over()::int as count from upcoming
    order by day,name,id limit 50`)).rows;
}

type Line = {
  name: string;
  source: boolean;
  order: boolean;
  processed: boolean;
  staged: boolean;
  client: boolean;
  orderBy: string;
  checkBy: string;
  hold: string | null;
};
type Item = Record<string, unknown> & { id: string; project_id: string; item_name: string; model_part_sku: string };
type Snapshot = Awaited<ReturnType<typeof fulfillmentSnapshot>>;
type Rules = Awaited<ReturnType<typeof getBusinessRules>>;

function progress(row: Item, date: string, jobId: string | undefined, rules: Rules, facts: Snapshot, pending: number): Line {
  const evidence = facts.evidence.get(row.id);
  const line = lineReadiness(row, evidence);
  const client = isClientSupplied(line.status, String(row.who_supplies_item ?? ''));
  const rooms = facts.rooms.filter(r => r.itemId === row.id && r.projectId === row.project_id);
  const visits = facts.contexts.get(jobId ?? '')?.visits ?? [];
  const windows = rooms.map(r => roomTiming(r, visits, date, rules));
  const earliest = (dates: (string | null)[], fallback: string) => dates.filter((d): d is string => !!d).sort()[0] ?? fallback;
  const orderBy = earliest(windows.map(w => w.orderBy), addDays(date, -rules.orderTiming.standardDaysBefore));
  const checkBy = addDays(earliest(windows.map(w => w.installDate), date), -rules.orderTiming.recheckDaysBefore);
  // A placed order and its later receipt describe the same units. Count separate
  // stock allocations once. A checkout request is a plan, never proof of purchase.
  const placed = facts.orders.filter(o => o.itemId === row.id).reduce((n, o) => n + Math.max(o.placed, o.received), 0);
  const covered = Math.max(line.onHand, accountedFor({
    ordered: Math.max(placed, Number(row.qty_ordered ?? 0)), locker: Math.max(0, Number(row.qty_from_locker ?? 0)),
  }, rooms));
  const valid = line.required > 0 && !!(row.item_name?.trim() || row.model_part_sku?.trim());
  const order = valid && (client || covered >= line.required);
  return {
    name: line.name, client, order, orderBy, checkBy,
    source: valid && (order || covered + pending >= line.required),
    processed: valid && line.ready, staged: valid && line.ready && line.staged,
    hold: !valid ? 'Check the item name and quantity.' : line.hold ??
      (evidence?.damaged ? 'Check damaged equipment.' : null),
  };
}

const finished = {
  accounted: (l: Line) => l.source && !l.hold,
  ordered: (l: Line) => l.order,
  processed: (l: Line) => l.processed,
  staged: (l: Line) => l.staged,
};

function summarize(lines: Line[], key: EquipmentStep, today: string, date: string, rules: Rules, override: string | null) {
  const applicable = lines.filter(l => !l.client || key === 'accounted');
  const open = applicable.filter(l => !finished[key](l));
  const ordering = key === 'accounted' || key === 'ordered';
  const days = ordering ? rules.orderTiming.standardDaysBefore : rules.orderTiming.recheckDaysBefore;
  const automatic = (open.length ? open : applicable).map(l => ordering ? l.orderBy : l.checkBy).sort()[0] ?? addDays(date, -days);
  const deadline = override ?? automatic;
  const state: EquipmentState = !lines.length && key !== 'accounted' ? 'unknown'
    : lines.length && !applicable.length ? 'exempt'
    : applicable.length && !open.length ? 'complete'
    : deadline < today ? 'overdue' : deadline === today ? 'due' : 'waiting';
  return { key, state, deadline, automatic, complete: applicable.length - open.length, total: applicable.length,
    remaining: open.slice(0, 3).map(l => l.name) };
}

const actions = { accounted: 'Check list', ordered: 'Orders', processed: 'Processing', staged: 'Staging' };
const shortDay = (date: string) => new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });

async function upcomingProjects({ db, principal, today }: TodayContext) {
  const jobs = await schedule(db, today);
  const base = { title: 'Upcoming projects', count: jobs[0]?.count ?? 0, href: '/jobs', linkLabel: 'All projects',
    empty: 'Add an installation date or a project visit to see equipment checks here.' };
  if (!jobs.length) return { ...base, items: [] };
  const jobIds = jobs.filter(j => j.linked).map(j => j.id);
  const projectIds = jobs.filter(j => !j.linked).map(j => j.id);
  const [lists, dates, rules] = await Promise.all([
    db.execute<{ id: string; name: string; job: string | null; held: boolean; review: boolean }>(sql`
      select p.id,p.name,p.core_project_id job,coalesce(p.status,'') ~* '^on[ _-]*hold$' held,ae.review_orders review
      from projects.projects p left join projects.accepted_equipment ae on ae.project_id=p.id
      where ${openList} and (p.core_project_id = any(${sql.param(jobIds)}::uuid[])
        or (p.core_project_id is null and p.id = any(${sql.param(projectIds)}::text[]))) order by p.name,p.id`),
    equipmentDeadlines(db, jobIds, projectIds), getBusinessRules(db),
  ]);
  const { rows } = await db.execute<Item>(sql`
    select i.id,i.project_id,i.item_name,i.model_part_sku,i.qty_required,i.qty_ordered,i.qty_from_locker,
      i.qty_staged,i.qty_installed,i.in_bin_ready,i.installed,i.last_updated_status_1 status,i.who_supplies_item
    from projects.items i where i.project_id = any(${sql.param(lists.rows.map(l => l.id))}::text[])
      and ${sql.raw(COUNTED_ITEM_SQL)} and coalesce(i.item_name,'') not like '[Add %'
      and concat_ws(' ',i.item_type,i."group") !~* 'sundr' order by i.item_name,i.id`);
  const items = rows.filter(r => !isAllowance(r.item_name || r.model_part_sku || '', rules));
  const ids = items.map(r => r.id);
  const [facts, requests] = await Promise.all([fulfillmentSnapshot(db, ids), pendingByLine(db, ids)]);
  const canStage = atLeast(principal.access.inventory ?? 'none', 'view') && hasScope(principal, 'inventory', 'view');
  const projects = jobs.map((job): TodayCardItem => {
    const own = lists.rows.filter(l => job.linked ? l.job === job.id : !l.job && l.id === job.id);
    const target = job.linked ? { jobId: job.id } : { projectId: job.id };
    const lines = items.filter(row => own.some(l => l.id === row.project_id))
      .map(r => progress(r, job.date, target.jobId, rules, facts, requests.get(r.id) ?? 0));
    const { revision, ...overrides } = dates.get(job.id) ?? { revision: 0, accounted: null, ordered: null, processed: null, staged: null };
    const steps = equipmentSteps.map(key => summarize(lines, key, today, job.date, rules, overrides[key]));
    const next = steps.filter(s => ['due', 'overdue', 'waiting'].includes(s.state))
      .sort((a,b) => a.deadline.localeCompare(b.deadline) || Number(b.key === 'ordered') - Number(a.key === 'ordered'))[0];
    const hold = lines.find(l => l.hold);
    const note = job.held || own.some(l => l.held) ? 'Project on hold.' : own.some(l => l.review)
      ? 'Review prior orders against this list.' : !own.length ? 'No materials list linked.'
      : !lines.length ? 'Confirm equipment needs.' : hold ? hold.name + ' · ' + hold.hold : null;
    const status = next?.state ?? (note ? 'waiting' : 'complete');
    const equipment: EquipmentProgress = {
      ...target, date: job.date, lists: own.map(({ id, name }) => ({ id, name })),
      canEdit: canSetEquipmentDeadlines(principal), canStage, revision, overrides, status, note, steps,
    };
    const badge = !lines.length ? (!own.length ? 'Missing list' : 'Check list')
      : next ? actions[next.key] + (status === 'overdue' ? ' overdue' : status === 'due' ? ' due today' : ' by ' + shortDay(next.deadline))
      : note ? 'Review needed' : lines.every(l => l.client) ? 'Client supplied' : 'Equipment staged';
    return { id: job.id, title: job.name, subtitle: job.date, badge, equipment,
      href: job.linked ? '/projects/' + job.id : '/jobs/projects/' + encodeURIComponent(job.id) };
  });
  return { ...base, items: projects, summary: base.count > projects.length ? 'Showing the next 50 projects.' : null };
}

registerTodayProvider({
  id: 'upcoming-projects', roles: ['admin', 'project_manager'], module: 'projects', level: 'manage',
  order: 3, load: upcomingProjects,
});
