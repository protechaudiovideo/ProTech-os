// The job summary (SPN-010): one call that answers "what is this job, whose is it, where, at what stage, and
// what is attached to it in each module". Used by the CRM job hub, /api/jobs/:id/summary and the
// crm_get_job_summary MCP tool. Later features add their own counts with registerJobCount (e.g. racks once
// Rack Builder links to jobs, orders once purchasing exists).
import { sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { hasScope } from '../access/middleware';
import { COUNTED_ITEM_SQL } from '@shared/projects/item-visibility';
import type { JobLinkModule } from '@shared/job-links';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { canReadJobSign, JOB_SIGN } from './job-sign';
import { jobIntakes, type JobIntakes } from '../intake/sites';
import { importedHistory, type ImportedHistory } from './imported-history';
import { jobPackageCount } from './packages';
import { linkedRecords } from './links';

export interface JobSummary {
  id: string;
  name: string;
  number: string | null;
  status: string;
  stage: { group: string | null; stage: string | null; label: string | null };
  projectManager: string | null;
  customer: { id: string; name: string; email: string | null; phone: string | null } | null;
  address: string | null;
  /**
   * The D-Tools difference report state of the job's materials lists (SPN-052): reconciled when every linked
   * list's latest report is reconciled; null when no list has a report yet.
   */
  equipment: { reconciled: boolean | null; needsReview: number };
  /** Retained field lists are accessible without repeating their equipment. */
  fieldHistory: Array<{ id: string; name: string }>;
  /** Records in each module that belong to this job. */
  links: Record<JobLinkModule, Array<{ id: string; name: string }>>;
  /**
   * Where the job's proposal comes from (plan 5.9, D-36: D-Tools stays mirrored until ProTech OS replaces it):
   * 'protech_os' when a proposal was made (or accepted) in ProTech OS, 'dtools' for a D-Tools project, else null.
   */
  source: 'protech_os' | 'dtools' | null;
  /** Published source documents and possible links for this viewer. */
  history: ImportedHistory | null;
  /** ProTech OS proposals in progress for this job. */
  proposalDrafts: number;
  counts: {
    equipmentLines: number;
    /** null until Rack Builder links racks to jobs (registerJobCount('racks', ...)). */
    racks: number | null;
    timeEntries: number;
    packages: number;
    /** Visible job envelopes, not evidence of signing. Null without Sign access. */
    signDocuments: number | null;
    intakes: number;
    proposals: number;
    designs: number;
    [extra: string]: number | null;
  };
}

type CountFn = (db: Db, job: { id: string; customerId: string | null }) => Promise<number | null>;
const extraCounts = new Map<string, CountFn>();

/** Lets another module add a per-job count to the summary (e.g. `racks`). */
export function registerJobCount(name: string, fn: CountFn) {
  extraCounts.set(name, fn);
}

type Row = Record<string, unknown>;
const one = async (db: Db, q: ReturnType<typeof sql>) => Number(((await db.execute(q)).rows[0] as Row | undefined)?.n ?? 0);

export async function getJobSummary(db: Db, coreProjectId: string, resolvedSite?: JobIntakes, viewer?: Principal): Promise<JobSummary | null> {
  const [p] = (await db.execute(sql`select p.*, c.display_name, c.email, c.phone, c.mobile, site.address as site_address from core.projects p
    left join core.customers c on c.id = p.customer_id
    left join intake.property_keys site on site.id=p.property_id and site.customer_id=c.id
      and c.removed_at is null and c.merged_into_id is null where p.id = ${coreProjectId}`)).rows as Row[];
  if (!p) return null;
  const customerId = p.customer_id ? String(p.customer_id) : null;
  const site = resolvedSite ?? await jobIntakes(db, coreProjectId);
  const [links, history, fieldHistory] = await Promise.all([
    linkedRecords(db, coreProjectId), viewer && p.dtools_id ? importedHistory(db, coreProjectId, viewer) : null,
    viewer && viewer.via !== 'device' && atLeast(viewer.access.projects ?? 'none', 'view') && hasScope(viewer, 'projects', 'view')
      ? db.execute<{id:string; name:string}>(sql`select id, name from projects.projects
          where history_job_id=${coreProjectId} order by name, id`).then(r => r.rows) : [],
  ]);
  const ids = (m: JobLinkModule) => links[m].map((r) => r.id);
  const inList = (list: string[]) => (list.length ? sql.join(list.map((v) => sql`${v}`), sql`, `) : sql`null`);
  const projectIds = ids('projects');
  const timeclockIds = ids('timeclock');

  const [equipmentLines, timeEntries, packages, orders, signDocuments] = await Promise.all([
    projectIds.length ? one(db, sql`select count(*)::int as n from projects.items i where i.project_id in (${inList(projectIds)}) and ${sql.raw(COUNTED_ITEM_SQL)}`) : 0,
    timeclockIds.length ? one(db, sql`select count(*)::int as n from timeclock.time_entries where project_id in (${inList(timeclockIds)})`) : 0,
    one(db, jobPackageCount(coreProjectId)),
    // Count once through the primary list when an order predates its CRM link.
    // A held field copy or disagreement between job IDs cannot supply an order.
    one(db, sql`select count(*)::int as n from purchasing.orders o
      left join projects.projects m on m.id=o.project_id
      where o.status <> 'cancelled' and m.history_of_id is null
        and coalesce(o.core_project_id,m.core_project_id)=${coreProjectId}
        and (o.core_project_id is null or m.core_project_id is null or m.core_project_id=o.core_project_id)`),
    viewer && !canReadJobSign(viewer) ? null : customerId
      ? one(db, sql`select count(*)::int as n from ${JOB_SIGN} js where js.job_id=${coreProjectId}`) : 0,
  ]);
  const counts: JobSummary['counts'] = {
    equipmentLines, racks: null, timeEntries, packages, orders, signDocuments, intakes: site.current,
    proposals: links.proposals.length + (history?.quotes.length ?? 0), designs: links.origin.length + links.kgear.length,
  };
  // Extensions can fill an empty count, but cannot replace a complete spine count
  // with an older module's direct-link-only calculation.
  for (const [name, fn] of extraCounts) {
    if (counts[name] === undefined || name === 'racks') counts[name] = await fn(db, { id: coreProjectId, customerId });
  }

  let equipment: JobSummary['equipment'] = { reconciled: null, needsReview: 0 };
  if (projectIds.length) {
    const reports = (await db.execute(sql`select distinct on (project_id) project_id, reconciled_at, needs_review from projects.dtools_diff_reports
      where project_id in (${inList(projectIds)}) order by project_id, created_at desc`)).rows as Row[];
    if (reports.length) {
      equipment = {
        reconciled: reports.length === projectIds.length && reports.every((r) => r.reconciled_at),
        needsReview: reports.reduce((t, r) => t + (r.reconciled_at ? 0 : Number(r.needs_review ?? 0)), 0),
      };
    }
  }

  const [drafts, handoffs] = await Promise.all([
    one(db, sql`select count(*)::int as n from proposals.opportunities where core_project_id = ${coreProjectId}`),
    one(db, sql`select count(*)::int as n from proposals.job_handoffs where core_project_id = ${coreProjectId}`),
  ]);
  const source: JobSummary['source'] = handoffs ? 'protech_os' : p.dtools_id ? 'dtools' : drafts || links.proposals.length ? 'protech_os' : null;
  const stage = [p.dtools_stage_group, p.dtools_stage].filter(Boolean).map(String);
  return {
    id: String(p.id),
    name: String(p.name),
    number: p.number ? String(p.number) : null,
    status: String(p.status),
    stage: { group: p.dtools_stage_group ? String(p.dtools_stage_group) : null, stage: p.dtools_stage ? String(p.dtools_stage) : null, label: stage.join(' · ') || null },
    projectManager: p.project_manager ? String(p.project_manager) : null,
    customer: customerId ? { id: customerId, name: String(p.display_name ?? ''), email: (p.email as string | null) ?? null, phone: ((p.mobile ?? p.phone) as string | null) ?? null } : null,
    address: p.site_address ? String(p.site_address) : null,
    history,
    equipment,
    links, fieldHistory,
    source,
    proposalDrafts: drafts,
    counts,
  };
}
