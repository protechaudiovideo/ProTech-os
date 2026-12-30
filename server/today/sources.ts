// Read-only queries over other modules' data used by the Today cards and the alert feed (TOD-001..TOD-035).
// Each returns field-safe columns only: no costs, prices or pay.
import { sql } from 'drizzle-orm';
import { deliveryDay, estimateDay } from '../protrack/delivery-day';
import { COUNTED_ITEM_SQL } from '@shared/projects/item-visibility';
import { SITE_NAMES, REASON_LABELS, isSiteId, type SiteData, type SiteReason } from '@shared/balances/types';
import { JOB_LINK_REVIEW_PREFIX } from '@shared/job-links';
import type { Db } from '../db';
import type { VisitView } from '@shared/field-visits';
import type { TodayContext } from './registry';
import { lineReadiness } from '../lifecycle/readiness';
import { getSundriesTemplate } from '../lifecycle/store';
import { useListDate } from '../lifecycle/install-date';
import { fieldReader } from '../lifecycle/visit-checks';
import { scheduleDirections } from '../lifecycle/site-directions';
import { visitBoard } from '../lifecycle/visits';
import { fulfillmentEvidence } from '../purchasing/fulfillment';
import { isAllowance } from '../purchasing/shortage';
import { getBusinessRules } from '../rules/store';

type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

export interface LowStockRow { id: string; name: string; category: string; quantity: number | null; ordered: boolean; location: string | null; locationId: string | null; folderId: string }

/** The inventory "Low stock" list's rule (inventory storage getLowStockItems): project folders excluded. */
export async function lowStockItems(db: Db, limit = 50): Promise<LowStockRow[]> {
  const rows = (await db.execute(sql`
    select i.id, i.name, i.category::text as category, i.quantity, coalesce(i.is_ordered, false) as ordered, i.folder_id,
      l.id as location_id, l.name || ' / ' || f.name as location
    from inventory.items i join inventory.folders f on f.id = i.folder_id join inventory.locations l on l.id = f.location_id
    where lower(trim(l.name)) <> 'projects' and coalesce(i.low_stock_dismissed, false) = false and (
      (i.category = 'consumable' and i.consumable_status in ('low', 'empty'))
      or (i.category in ('device', 'equipment') and i.quantity = 0)
      or (i.category in ('device', 'equipment') and i.low_stock_threshold is not null and i.quantity <= i.low_stock_threshold)
      or (i.category = 'wire' and i.low_stock_length_ft is not null and i.wire_length_ft is not null and i.wire_length_ft::numeric <= i.low_stock_length_ft::numeric))
    order by coalesce(i.is_ordered, false), i.updated_at desc limit ${limit}`)).rows as Row[];
  return rows.map((r) => ({
    id: String(r.id), name: String(r.name), category: String(r.category), quantity: r.quantity === null ? null : Number(r.quantity),
    ordered: Boolean(r.ordered), location: str(r.location), locationId: str(r.location_id), folderId: String(r.folder_id),
  }));
}

export interface PackageRow { id: string; name: string; tracking: string; carrier: string; status: string; po: string | null; eta: string | null; location: string | null }

/** One preview per parcel. Count the full sets before limiting the card to eight rows. */
export async function packagesToday(db: Db, day: string) {
  const rows = (await db.execute(sql`
    with inbound as (
      select id, coalesce(nullif(name, ''), description, 'Package') as name, tracking_number, carrier,
        status, po_number, estimated_delivery, current_location, last_updated,
        case
          when status = 'delivered' then ${deliveryDay(sql`actual_delivery`)} = ${day}::date
          when status = 'out_for_delivery' then true
          else ${estimateDay(sql`estimated_delivery`)} = ${day}::date
        end as due
      from protrack.packages
      where is_archived is not true and is_return = false and status not in ('picked_up','processed','canceled')
    )
    select *, count(*) filter (where due) over () as arrivals,
      count(*) filter (where status = 'exception') over () as problems
    from inbound where due or status = 'exception'
    order by (status = 'exception') desc, case when status = 'exception' then last_updated end desc nulls last,
      (status = 'delivered'), estimated_delivery nulls last, id
    limit 8`)).rows as Row[];
  return { count: Number(rows[0]?.arrivals ?? 0), problems: Number(rows[0]?.problems ?? 0), preview: rows.map(pkg) };
}

/** Packages the carrier reports a problem with. */
export async function packageExceptions(db: Db): Promise<PackageRow[]> {
  const rows = (await db.execute(sql`
    select id, coalesce(nullif(name, ''), description, 'Package') as name, tracking_number, carrier, status, po_number, estimated_delivery, current_location
    from protrack.packages where coalesce(is_archived, false) = false and is_return = false and status = 'exception'
    order by last_updated desc nulls last limit 50`)).rows as Row[];
  return rows.map(pkg);
}

const pkg = (r: Row): PackageRow => ({
  id: String(r.id), name: String(r.name), tracking: String(r.tracking_number ?? ''), carrier: String(r.carrier ?? ''), status: String(r.status),
  po: str(r.po_number), eta: r.estimated_delivery ? new Date(r.estimated_delivery as string).toISOString() : null, location: str(r.current_location),
});

export interface WeekJob {
  jobId: string;
  name: string;
  customer: string | null;
  address: string | null;
  hasContract: boolean;
  propertyId: string | null;
  /** Next day in the range, falling back to a past date for completed calendar entries. */
  date: string;
  listId: string | null;
  crew: string[];
  visits: string[];
  sundries: Record<string, unknown>;
  bench: boolean;
}

const closedStatuses = sql`('archived','closed','complete','completed','cancelled','canceled','lost','declined','inactive')`;
export const openList = sql`lower(trim(coalesce(p.status,''))) not in ${closedStatuses}`;
export const openJob = sql`cp.completed_at is null and jl.stage_confirmations->'complete'->>'at' is null
  and lower(trim(coalesce(cp.status,''))) not in ${closedStatuses}
  and lower(trim(coalesce(cp.dtools_stage,''))) not in ${closedStatuses}
  and lower(trim(coalesce(cp.dtools_stage_group,''))) not in ${closedStatuses}`;

// Keep Today and equipment planning on the same Eastern dates, including a deliberate list-date clear.
// The planning view excludes standalone service calls, failed calendar bookings and closed lists.
export function scheduledDates(from: string, to: string, today: string, planning = false) {
  return sql`
      select p.core_project_id as job_id, p.project_date as d from projects.projects p
        left join core.job_lifecycle jl on jl.job_id = p.core_project_id
        where ${useListDate} and p.core_project_id is not null and p.project_date between ${from}::date and ${to}::date and ${planning ? openList : sql`coalesce(p.status, 'Active') <> 'Archived'`}
      union all
      select v.job_id, v.visit_date from core.field_visits v
        where v.cancelled_at is null and v.visit_date between ${from}::date and ${to}::date
      union all
      select l.job_id, greatest(l.install_start, ${from}::date, least(${today}::date, coalesce(l.install_end, l.install_start)))
        from core.job_lifecycle l
        where l.install_start is not null and l.install_start <= ${to}::date and coalesce(l.install_end, l.install_start) >= ${from}::date
      union all
      select b.project_id, greatest((b.starts_at at time zone 'America/New_York')::date, ${from}::date,
        least(${today}::date, ((b.ends_at - interval '1 microsecond') at time zone 'America/New_York')::date))
        from core.calendar_bookings b
        where b.project_id is not null and ${planning
          ? sql`b.event_type = 'project' and b.status in ('held','synced')`
          : sql`b.event_type in ('project', 'service_call') and b.status <> 'cancelled'`}
          and (b.starts_at at time zone 'America/New_York')::date <= ${to}::date
          and ((b.ends_at - interval '1 microsecond') at time zone 'America/New_York')::date >= ${from}::date
  `;
}

/** Keep multi-day work on the upcoming list even if it started earlier in the week. */
export async function jobsBetween(db: Db, from: string, to: string, today = from, crewUserId?: string): Promise<WeekJob[]> {
  // Confirmed attendance supersedes today's visit, then the install crew.
  // Apply the same visibility rule before other crews consume the preview.
  const crew = sql`coalesce(nullif(a.attendee_ids, '{}'), v.crew, l.crew_user_ids, '{}')`;
  const visible = crewUserId === undefined ? sql`` :
    sql`where cardinality(${crew}) = 0 or ${crewUserId}::uuid = any(${crew})`;
  const rows = (await db.execute(sql`
    with dated as (
      ${scheduledDates(from, to, today)}
    ), jobs as (select job_id, coalesce(min(d) filter (where d >= ${today}::date), min(d)) as d from dated group by job_id)
    select cp.id as job_id, cp.name, c.display_name as customer, j.d::text as date, l.sundries,
      ${crew} crew, v.days,
      exists(select from core.engineering_pending_tests t join core.engineering_job_tests e on e.id=t.id where e.job_id=cp.id) bench,
      (select pl.id from projects.projects pl where pl.core_project_id = cp.id and coalesce(pl.status,'Active') <> 'Archived' order by pl.created_at limit 1) as list_id,
      site.address, site.has_contract, site.property_id
    from jobs j join core.projects cp on cp.id = j.job_id left join core.customers c on c.id = cp.customer_id
    left join intake.job_sites site on site.job_id=cp.id
    left join core.job_lifecycle l on l.job_id = cp.id
    left join core.daily_report_days a on a.job_id=cp.id and a.report_date=j.d
    left join lateral (
      select array_agg(distinct f.visit_date::text) days,
        case when bool_or(f.visit_date=j.d) then coalesce(array_agg(distinct u.id) filter (where f.visit_date=j.d and u.id is not null),'{}') end crew
      from core.field_visits f left join lateral unnest(f.crew_user_ids) u(id) on true
      where f.job_id=cp.id and f.cancelled_at is null and f.visit_date between j.d and ${to}::date
    ) v on true
    ${visible}
    order by j.d < ${today}::date, j.d, cp.name limit 50`)).rows as Row[];
  return rows.map((r) => ({
    jobId: String(r.job_id), name: String(r.name), customer: str(r.customer), address: str(r.address),
    propertyId: str(r.property_id), hasContract: !!r.has_contract,
    date: String(r.date), listId: str(r.list_id), crew: r.crew as string[], visits: (r.days ?? []) as string[],
    sundries: (r.sundries ?? {}) as Record<string, unknown>, bench: !!r.bench,
  }));
}

export type Staging = { pending: number; issue: string | null; badge: string | null; exempt?: boolean };
const hold = (issue: string, badge: string): Staging => ({ pending: 0, issue, badge });

/** A no-material visit is an exception for that visit only. Never infer an exemption
 * from an empty list, a cancelled visit or a plan awaiting manager release. */
type VisitSupply = {
  dispatched: boolean;
  plan: Pick<VisitView['plan'], 'noMaterialsReason'>;
  materials: Pick<VisitView['materials'][number], 'needed' | 'staged' | 'installed' | 'hold'>[];
};
export function visitStaging(visits: VisitSupply[]): Staging {
  if (!visits.length) return hold('Check the room plan with the project manager.', 'Check plan');
  const lines = visits.flatMap(v => v.materials);
  const pending = lines.filter(l => l.hold || Math.max(l.installed, l.staged) < l.needed);
  if (pending.length) return { pending: pending.length, issue: pending[0]!.hold, badge: null };
  if (visits.some(v => !v.dispatched)) return hold('Waiting for the project manager to release the visit.', 'Not released');
  if (visits.some(v => !v.materials.length && !v.plan.noMaterialsReason.trim()))
    return hold('Confirm equipment needs for this visit.', 'Check scope');
  if (!lines.length) return { pending: 0, issue: null, badge: 'No equipment', exempt: true };
  return { pending: 0, issue: null, badge: null };
}

// Today, the week and the risk card share one field-safe read per request. No
// prices, supplier notes or private visit evidence leave this adapter.
async function scheduledWork(ctx: TodayContext) {
  const { db, principal, week, today } = ctx;
  const manager = principal.isAdmin || principal.access.projects === 'manage';
  const jobs = manager ? await jobsBetween(db, week.start, week.end, today)
    : await jobsBetween(db, today, today, today, principal.userId);
  if (!jobs.length) return [];
  const ids = sql.join(jobs.map(j => sql`${j.jobId}`), sql`,`);
  const [{ rows }, rules, template, directions] = await Promise.all([
    db.execute<Row>(sql`
      select pl.core_project_id job_id, i.id, i.item_name, i.item_type, i.qty_required, i.qty_ordered, i.qty_from_locker,
        i.qty_staged, i.qty_installed, i.in_bin_ready, i.installed, i.last_updated_status_1 as status
      from projects.items i join projects.projects pl on pl.id=i.project_id
      where pl.core_project_id in (${ids}) and coalesce(pl.status,'Active') <> 'Archived'
        and ${sql.raw(COUNTED_ITEM_SQL)} and coalesce(i.item_name,'') not like '[Add %'`),
    getBusinessRules(db), getSundriesTemplate(db), scheduleDirections(db, principal, jobs),
  ]);
  const equipment = rows.filter(i => !isAllowance(String(i.item_name ?? ''), rules)
    && String(i.item_type ?? '').trim().toLowerCase() !== 'sundries');
  // Visits use their exact room and phase allocations below. Only consult whole-list
  // counts for jobs without a visit in one of the two time windows.
  const whole = new Set(jobs.filter(j => !j.visits.length || (j.date === today && !j.visits.includes(today))).map(j => j.jobId));
  const counts = await fulfillmentEvidence(db, equipment.filter(i => whole.has(String(i.job_id))).map(i => String(i.id)));
  return Promise.all(jobs.map(async j => {
    const lines = equipment.filter(i => i.job_id === j.jobId).map(i => lineReadiness(i, counts.get(String(i.id))));
    const missing = lines.filter(l => l.required > 0 && (!l.staged || !l.ready));
    const visits = j.visits.length && fieldReader(principal)
      ? (await visitBoard(db, j.jobId, principal)).visits.filter(v => !v.cancelled && j.visits.includes(v.visitDate)) : [];
    function assess(day?: string): Staging {
      if (j.visits.some(d => !day || d === day)) return visitStaging(visits.filter(v => !day || v.visitDate === day));
      if (!j.listId) return hold('No materials list is linked to this job.', 'No list');
      if (missing.length) return { pending: missing.length, issue: missing[0]!.hold, badge: null };
      if (!lines.length || lines.some(l => l.required <= 0)) return hold('Confirm the required equipment quantities.', 'Check list');
      if (j.bench) return hold('Finish the engineering checks.', 'Check tests');
      if (template.some(item => !j.sundries[item])) return hold('Check the van sundries.', 'Check sundries');
      return { pending: 0, issue: null, badge: null };
    }
    return { ...j, ...directions.get(j.jobId)!, lines: rows.filter(i => i.job_id === j.jobId).length, daily: assess(today), weekly: assess() };
  }));
}

const schedule = new WeakMap<TodayContext, ReturnType<typeof scheduledWork>>();
export function todayWork(ctx: TodayContext) {
  if (!schedule.has(ctx)) schedule.set(ctx, scheduledWork(ctx));
  return schedule.get(ctx)!;
}

/** Racks of these jobs that are not locked for install. */
export async function unlockedRacks(db: Db, jobIds: string[]): Promise<Array<{ id: string; name: string; jobId: string; jobName: string }>> {
  if (!jobIds.length) return [];
  const rows = (await db.execute(sql`
    select r.id, coalesce(v.doc->'rack'->>'name', 'Rack') as name, p.core_project_id as job_id, cp.name as job_name
    from rackbuilder.project_racks r join rackbuilder.projects p on p.id = r.project_id
    join core.projects cp on cp.id = p.core_project_id
    left join rackbuilder.rack_versions v on v.rack_id = r.id and v.version = r.current_version
    where p.archived = false and p.core_project_id in (${sql.join(jobIds.map((id) => sql`${id}::uuid`), sql`, `)})
      and (r.approved_version is null or r.approved_version <> r.current_version)
    order by cp.name, name limit 50`)).rows as Row[];
  return rows.map((r) => ({ id: String(r.id), name: String(r.name), jobId: String(r.job_id), jobName: String(r.job_name) }));
}

/** Records not linked to a job automatically and waiting on the job-link review list. */
export async function unmatchedJobLinks(db: Db): Promise<{ count: number; items: Array<{ id: string; label: string; module: string }> }> {
  const like = `${JOB_LINK_REVIEW_PREFIX}%`;
  const rows = (await db.execute(sql`select id, label, source from core.match_reviews where status = 'pending' and source like ${like} order by created_at limit 5`)).rows as Row[];
  const [n] = (await db.execute(sql`select count(*)::int as n from core.match_reviews where status = 'pending' and source like ${like}`)).rows as Row[];
  return { count: Number(n?.n ?? 0), items: rows.map((r) => ({ id: String(r.id), label: String(r.label), module: String(r.source).slice(JOB_LINK_REVIEW_PREFIX.length) })) };
}

export interface BalanceSiteRow { site: string; name: string; problem: string | null; dueCents: number | null; pastDueCents: number; runId: string | null; fetchedAt: string | null }

/** Each distributor's last good balance, past-due amount and whether the reader has a problem. */
export async function balanceSites(db: Db, today: string): Promise<BalanceSiteRow[]> {
  const rows = (await db.execute(sql`select id, data, fetched_at, last_status, last_reason, last_run_id, hold from balances.sites order by id`)).rows as Row[];
  return rows.filter((r) => isSiteId(r.id)).map((r) => {
    const data = r.data as SiteData | null;
    const reason = str(r.last_reason) as SiteReason | null;
    const problem = r.hold ? REASON_LABELS[(str(r.hold) as SiteReason)] ?? 'Paused' : r.last_status === 'error' && reason && reason !== 'ok' ? REASON_LABELS[reason] ?? 'Could not read' : null;
    const pastDue = (data?.invoices ?? []).filter((i) => i.dueDate && i.dueDate < today).reduce((s, i) => s + (i.balanceCents ?? 0), 0);
    return {
      site: String(r.id), name: SITE_NAMES[r.id as keyof typeof SITE_NAMES], problem, dueCents: data?.balanceDueCents ?? null, pastDueCents: pastDue,
      runId: str(r.last_run_id), fetchedAt: r.fetched_at ? new Date(r.fetched_at as string).toISOString() : null,
    };
  });
}

/** The person's open timeclock entry (via the timeclock user linked to the ProTech OS user). */
export async function clockStatus(db: Db, coreUserId: string): Promise<{ linked: boolean; in: boolean; since: string | null; onBreak: boolean; where: string | null }> {
  const [u] = (await db.execute(sql`select id from timeclock.users where core_user_id = ${coreUserId}`)).rows as Row[];
  if (!u) return { linked: false, in: false, since: null, onBreak: false, where: null };
  const [e] = (await db.execute(sql`select e.clock_in_time, e.break_start_time, e.location_type, p.name as project
    from timeclock.time_entries e left join timeclock.projects p on p.id = e.project_id
    where e.user_id = ${String(u.id)} and e.clock_out_time is null order by e.clock_in_time desc limit 1`)).rows as Row[];
  if (!e) return { linked: true, in: false, since: null, onBreak: false, where: null };
  return {
    linked: true, in: true, since: new Date(e.clock_in_time as string).toISOString(), onBreak: Boolean(e.break_start_time),
    where: str(e.project) ?? str(e.location_type),
  };
}
