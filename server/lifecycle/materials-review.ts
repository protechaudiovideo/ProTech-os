import { sql } from 'drizzle-orm';
import { jobLinkReviewSource, type MaterialsLinkReview } from '@shared/job-links';
import { runsJobs } from '@shared/lifecycle';
import { COUNTED_ITEM_SQL } from '@shared/projects/item-visibility';
import type { Principal } from '../access/permissions';
import { canRead } from '../crm/hub';
import type { Db } from '../db';
import { materialsConflict } from '../spine/materials-match';
import { computeReadiness } from './readiness';

type Row = {
  id: string; name: string; number: string; dt: string; customer: string | null; address: string | null;
  title: string; reference: string | null; source: string | null; client: string | null; site: string | null;
  status: string | null; entries: number; duplicate: boolean;
};

// A legacy job and its equipment can be separate even when Link review is empty.
// Query only for a missing list and do not run the global matcher as a side
// effect. A staff member's previous decision or signed handoff takes priority.
async function findList(db: Db, jobId: string): Promise<MaterialsLinkReview | undefined> {
  const { rows } = await db.execute<Row>(sql`
    select j.name, j.number, j.dtools_id dt, c.display_name customer, s.address,
      m.id, m.name title, m.dtools_project_number reference, m.dtools_project_id source,
      m.client_name client, m.site_address site, m.status,
      (select count(*)::int from projects.items i where i.project_id=m.id and ${sql.raw(COUNTED_ITEM_SQL)}) entries,
      exists(select from core.projects x where x.id<>j.id and
        lower(trim(x.number))=lower(trim(j.number))) as duplicate
    from core.projects j
    join core.customers c on c.id=j.customer_id and c.removed_at is null and c.merged_into_id is null
    join intake.job_sites s on s.job_id=j.id and not s.has_contract
    join projects.projects m on (m.dtools_project_id=j.dtools_id or
      lower(trim(m.dtools_project_number))=lower(trim(j.number)))
    where j.id=${jobId} and j.status='active' and j.completed_at is null and trim(j.name)<>''
      and trim(j.dtools_id)<>'' and trim(j.number)<>''
      and m.core_project_id is null
      and not exists (select from projects.projects other where other.core_project_id=j.id)
      and not exists (select from proposals.job_handoffs h where h.materials_project_id=m.id)
      and not exists (select from core.job_kickoff_events e where e.job_id=j.id)
      and not exists (select from core.match_reviews r where r.source=${jobLinkReviewSource('projects')}
        and r.source_ref=m.id and r.status<>'pending')
    limit 2`);
  const match = rows[0];
  if (!match) return;
  if (rows.length !== 1 || match.duplicate) return { kind: 'ambiguous' };
  const job = { dtoolsId: match.dt, number: match.number, customerName: match.customer, address: match.address };
  const list = { dtoolsId: match.source, number: match.reference, customerName: match.client, address: match.site };
  if (match.source !== match.dt || !match.reference?.trim() || match.name.trim().toLowerCase() !== match.title.trim().toLowerCase()
      || materialsConflict(list, job) || !/^[A-Za-z0-9_-]+$/.test(match.id)) return { kind: 'conflict' };
  const status = match.status?.trim().toLowerCase();
  if (status && /^on[ _-]*hold$/.test(status)) return { kind: 'held' };
  if (status && /^(?:complete[d]?|archived|closed|cancell?ed|inactive)$/.test(status)) return { kind: 'closed' };
  if (status !== 'active') return { kind: 'conflict' };
  return {
    kind: 'review', listId: match.id, name: match.name, number: match.number, address: match.address,
    site: match.address && match.site?.trim() ? 'matches' : 'check', entries: match.entries,
  };
}

// Only project managers and admins who can read both modules can see a
// possible list. Never add these details to the technician or Today payload.
export async function readinessForViewer(db: Db, jobId: string, p: Principal) {
  const current = await computeReadiness(db, jobId);
  if (current.hasMaterialsList || p.via === 'device' || p.roleKey === 'technician' || !runsJobs(p)
      || !canRead(p, 'crm') || !canRead(p, 'projects')) return current;
  const materialsReview = await findList(db, jobId);
  return materialsReview ? { ...current, materialsReview } : current;
}
