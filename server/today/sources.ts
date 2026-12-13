// Read-only queries over other modules' data used by the Today cards and the alert feed (TOD-001..TOD-035).
// Each returns field-safe columns only: no costs, prices or pay.
import { sql } from 'drizzle-orm';
import { COUNTED_ITEM_SQL } from '@shared/projects/item-visibility';
import { SITE_NAMES, REASON_LABELS, isSiteId, type SiteData, type SiteReason } from '@shared/balances/types';
import { JOB_LINK_REVIEW_PREFIX } from '@shared/job-links';
import type { Db } from '../db';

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

const easternDay = (col: string) => sql.raw(`(${col} at time zone 'America/New_York')::date`);

/** Not-archived packages due today (estimated delivery today in Eastern time) or already delivered today. */
export async function packagesToday(db: Db, day: string): Promise<PackageRow[]> {
  const rows = (await db.execute(sql`
    select id, coalesce(nullif(name, ''), description, 'Package') as name, tracking_number, carrier, status, po_number, estimated_delivery, current_location
    from protrack.packages
    where coalesce(is_archived, false) = false and is_return = false and status not in ('processed', 'canceled')
      and (${easternDay('estimated_delivery')} = ${day}::date or ${easternDay('actual_delivery')} = ${day}::date or status = 'out_for_delivery')
    order by status = 'delivered', estimated_delivery nulls last limit 50`)).rows as Row[];
  return rows.map(pkg);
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
  /** core.projects id (the job) */
  jobId: string;
  name: string;
  customer: string | null;
  address: string | null;
  /** yyyy-mm-dd: the first day in the range the job is on the schedule */
  date: string;
  /** The first Projects materials list of the job (checklist and materials), when there is one. */
  listId: string | null;
  lines: number;
  notStaged: number;
  /** The job's crew (job lifecycle); empty = not assigned. */
  crew: string[];
}

/**
 * Jobs on the schedule between two days (yyyy-mm-dd, inclusive), from every place a job gets a date: the job's install
 * window (job lifecycle), a calendar booking (project or service call) and the Projects materials list's job date.
 * Field-safe counts only: equipment lines and lines not staged yet.
 */
export async function jobsBetween(db: Db, from: string, to: string): Promise<WeekJob[]> {
  const rows = (await db.execute(sql`
    with dated as (
      select p.core_project_id as job_id, p.project_date as d from projects.projects p
        where p.core_project_id is not null and p.project_date between ${from}::date and ${to}::date and coalesce(p.status, 'Active') <> 'Archived'
      union all
      select l.job_id, greatest(l.install_start, ${from}::date) from core.job_lifecycle l
        where l.install_start is not null and l.install_start <= ${to}::date and coalesce(l.install_end, l.install_start) >= ${from}::date
      union all
      select b.project_id, greatest((b.starts_at at time zone 'America/New_York')::date, ${from}::date) from core.calendar_bookings b
        where b.project_id is not null and b.event_type in ('project', 'service_call') and b.status <> 'cancelled'
          and (b.starts_at at time zone 'America/New_York')::date <= ${to}::date and (b.ends_at at time zone 'America/New_York')::date >= ${from}::date
    ), jobs as (select job_id, min(d) as d from dated group by job_id)
    select cp.id as job_id, cp.name, c.display_name as customer, j.d::text as date, coalesce(array_to_json(l.crew_user_ids), '[]'::json) as crew_user_ids,
      (select pl.id from projects.projects pl where pl.core_project_id = cp.id order by pl.created_at limit 1) as list_id,
      (select pl.site_address from projects.projects pl where pl.core_project_id = cp.id and coalesce(pl.site_address, '') <> '' order by pl.created_at limit 1) as site_address,
      (select concat_ws(', ', pr.address1, pr.city, concat_ws(' ', pr.state, pr.postal_code)) from core.properties pr
        where pr.id = cp.property_id or (cp.property_id is null and pr.customer_id = cp.customer_id) order by pr.is_billing asc, pr.created_at asc limit 1) as address,
      (select count(*)::int from projects.items i join projects.projects pl on pl.id = i.project_id where pl.core_project_id = cp.id and ${sql.raw(COUNTED_ITEM_SQL)}) as lines,
      (select count(*)::int from projects.items i join projects.projects pl on pl.id = i.project_id where pl.core_project_id = cp.id and ${sql.raw(COUNTED_ITEM_SQL)}
        and coalesce(i.in_bin_ready, 'No') = 'No' and coalesce(i.installed, 'No') <> 'Yes' and coalesce(i.item_type, '') <> 'Sundries') as not_staged
    from jobs j join core.projects cp on cp.id = j.job_id left join core.customers c on c.id = cp.customer_id
    left join core.job_lifecycle l on l.job_id = cp.id
    order by j.d, cp.name limit 50`)).rows as Row[];
  return rows.map((r) => ({
    jobId: String(r.job_id), name: String(r.name), customer: str(r.customer), address: str(r.address) || str(r.site_address),
    date: String(r.date), listId: str(r.list_id), lines: Number(r.lines ?? 0), notStaged: Number(r.not_staged ?? 0),
    crew: ((r.crew_user_ids as string[] | null) ?? []).map(String),
  }));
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
