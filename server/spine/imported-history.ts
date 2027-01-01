// A read-only index of the existing D-Tools mirror. An archived decision never
// grants a signature, a receipt, a materials handoff or permission to issue.
import { sql } from 'drizzle-orm';
import { jobLinkReviewSource } from '@shared/job-links';
import { atLeast } from '@shared/modules';
import { canReadFinances } from '../access/financial-activity';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { unseal } from '../lib/seal';
import { jobInvoiceHistory } from '../money/job-archive';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { materialsConflict } from './materials-match';

import type { ImportedHistory } from '@shared/job-links';
export type { ImportedHistory } from '@shared/job-links';
type Material = ImportedHistory['materials'][number];

const allowed = (p: Principal, module: string) =>
  p.via !== 'device' && atLeast(p.access[module] ?? 'none', 'view') && hasScope(p, module, 'view');

/** Both D-Tools ID columns are unique. Do not fall back to a customer name,
 * address or project number. Respect explicit unlinks and sold handoffs. */
export async function importedMaterials(db: Db, jobId: string, viewer?: Principal): Promise<Material[]> {
  if (!viewer || !allowed(viewer, 'crm') || !allowed(viewer, 'projects')) return [];
  const { rows } = await db.execute<Material & {
    client: string | null; site: string | null; number: string | null;
    customer: string; address: string | null; jobNumber: string | null; source: string;
  }>(sql`
    select m.id, m.name, coalesce(m.status, 'Unknown') as status, m.client_name as client,
      m.site_address as site, m.dtools_project_number as number, j.number as "jobNumber",
      j.dtools_id as source, c.display_name as customer, s.address
    from core.projects j
    join core.customers c on c.id=j.customer_id and c.removed_at is null and c.merged_into_id is null
    join intake.job_sites s on s.job_id=j.id
    join projects.projects m on m.dtools_project_id=j.dtools_id and m.core_project_id is null and m.history_of_id is null
    where j.id=${jobId} and trim(j.dtools_id)<>''
      and not exists (select 1 from core.match_reviews r
        where r.source=${jobLinkReviewSource('projects')} and r.source_ref=m.id and r.status<>'pending')
      and not exists (select 1 from proposals.job_handoffs h
        where (h.materials_project_id=m.id and h.core_project_id is distinct from j.id)
           or (h.core_project_id=j.id and h.materials_project_id is distinct from m.id))
      and (not s.has_contract or exists (select 1 from proposals.job_handoffs h
        where h.core_project_id=j.id and h.materials_project_id=m.id))`);
  return rows.filter(r => !materialsConflict(
    { dtoolsId: r.source, number: r.number, customerName: r.client, address: r.site },
    { dtoolsId: r.source, number: r.jobNumber, customerName: r.customer, address: r.address },
  )).map(({ id, name, status }) => ({ id, name, status }));
}

type Document = {
  kind: 'project' | 'quote' | 'change'; source_id: string; parent_id: string;
  number: string; title: string; payload: string | null; client: string; project: string;
};
type Fields = Record<string, unknown>;
const words = (v: unknown) => typeof v === 'string' ? v.trim().toLowerCase() : '';
const label = (value: string) => /@|\/\/|www\.|[?\x00-\x1f]|\b(?:iban|routing|password|token)\b/i.test(value)
  ? '' : value.trim().slice(0, 240);

// A reopened document can retain its old acceptedDate. Conflicting state
// fields cannot establish acceptance. Keep arbitrary source strings private.
function decision(raw: Fields) {
  const states = [raw.state, raw.systemState].map(words).filter(Boolean);
  if (!states.length && raw.status) states.push(words(raw.status));
  const approvals = states.filter(s => ['accepted', 'approved', 'accepted and paid'].includes(s));
  if (approvals.length) return approvals.length === states.length ? 'accepted' : 'review';
  const first = states[0];
  if (['open', 'draft', 'reopened', 'in progress'].includes(first)) return 'draft';
  if (['sent', 'presented', 'pending', 'pending approval', 'declined', 'rejected', 'void', 'cancelled', 'canceled'].includes(first)) return first;
  return 'review';
}

function internalChange(raw: Fields) {
  const flags = [raw.isInternal, raw.isInternalChangeOrder].filter((v): v is boolean => typeof v === 'boolean');
  for (const field of [raw.changeOrderType, raw.type]) {
    if (words(field) === 'internal') flags.push(true);
    if (['external', 'client', 'customer'].includes(words(field))) flags.push(false);
  }
  return new Set(flags).size === 1 ? flags[0] : null;
}

async function documents(db: Db, jobId: string) {
  // The converted opportunity normally shares the project source ID. For
  // other keys insist on an explicit same-client link to this exact job.
  const { rows } = await db.execute<Document>(sql`
    with home as (
      select j.id, j.customer_id, h.source_id, h.parent_id
      from core.projects j
      join core.customers c on c.id=j.customer_id and c.removed_at is null and c.merged_into_id is null
      join proposals.dt_history h on h.kind='project' and h.source_id=j.dtools_id and h.published
      join core.customers src on src.dtools_id=h.parent_id and src.removed_at is null
        and coalesce(src.merged_into_id,src.id)=c.id
      where j.id=${jobId} and trim(j.dtools_id)<>''
    ), opportunities as (
      select h.source_id, h.local_id
      from home j join proposals.dt_history h on h.kind='opportunity' and h.published and h.parent_id=j.parent_id
      left join proposals.opportunities o on o.dtools_id=h.source_id and o.tenant_id=${PROTECH_TENANT}
      left join proposals.clients c on c.id=o.client_id and c.tenant_id=o.tenant_id
      where (h.source_id=j.source_id or (o.core_project_id=j.id and not exists (
        select 1 from core.projects other where other.dtools_id=h.source_id and other.id<>j.id)))
        and (o.core_project_id is null or o.core_project_id=j.id) and o.deleted_at is null
        and (o.id is null or (o.source='dtools' and c.customer_id=j.customer_id))
        and (h.local_id is null or h.local_id=o.id)
    )
    select h.kind, h.source_id, h.parent_id, h.number, h.title,
      case when h.kind<>'project' then h.payload end as payload, j.parent_id as client, j.source_id as project
    from home j join proposals.dt_history h on h.published and (
      (h.kind='project' and h.source_id=j.source_id) or
      (h.kind='change' and h.parent_id=j.source_id) or
      (h.kind='quote' and exists (
        select 1 from opportunities o
        left join proposals.quotes q on q.dtools_id=h.source_id and q.tenant_id=${PROTECH_TENANT}
        where o.source_id=h.parent_id and (h.local_id is null or h.local_id=q.id)
          and (q.id is null or (q.source='dtools' and q.opportunity_id=o.local_id))
          and not exists (select 1 from proposals.projects p where p.quote_id=q.id and p.tenant_id=q.tenant_id)
      )))
    order by h.number, h.source_id`);
  const result: Pick<ImportedHistory, 'href' | 'quotes' | 'changes' | 'needsReview'> = {
    href: null, quotes: [], changes: [], needsReview: false,
  };
  for (const r of rows) {
    const href = '/proposals/history/' + r.kind + '/' + encodeURIComponent(r.source_id);
    if (r.kind === 'project') { result.href = href; continue; }
    let raw: Fields | null;
    try { raw = unseal<Fields | null>(r.payload, null); } catch { raw = null; }
    if (!raw || raw.id !== r.source_id || (raw.projectId != null && raw.projectId !== r.project) ||
        (r.kind === 'quote' && raw.opportunityId != null && raw.opportunityId !== r.parent_id) ||
        (raw.clientId != null && raw.clientId !== r.client)) {
      result.needsReview = true;
      continue;
    }
    const entry = { id: r.source_id, number: label(r.number), status: decision(raw), href };
    if (entry.status === 'review') result.needsReview = true;
    if (r.kind === 'quote') {
      const v = raw.version;
      result.quotes.push({ ...entry, version: typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null });
    } else {
      result.changes.push({ ...entry, title: label(r.title), internal: internalChange(raw) });
    }
  }
  result.quotes.sort((a, b) => Number(b.status === 'accepted') - Number(a.status === 'accepted') ||
    (b.version ?? 0) - (a.version ?? 0));
  if (result.quotes.filter(q => q.status === 'accepted').length > 1) result.needsReview = true;
  return result;
}

export async function importedHistory(db: Db, jobId: string, viewer?: Principal): Promise<ImportedHistory | null> {
  if (!viewer || !allowed(viewer, 'crm')) return null;
  // Summary metadata only. The history detail route separately requires a signed-in session.
  const proposals = allowed(viewer, 'proposals');
  const [docs, materials, archive] = await Promise.all([
    proposals ? documents(db, jobId) : null,
    importedMaterials(db, jobId, viewer),
    canReadFinances(viewer) ? jobInvoiceHistory(db, jobId) : null,
  ]);
  if (!docs?.href && !materials.length && !archive) return null;
  const invoices = archive && {
    total: archive.history.rows.length,
    unmatched: archive.history.rows.filter(row => row.match === 'unmatched').length,
    possibleDuplicate: archive.history.rows.filter(row => row.match === 'possible_duplicate').length,
    needsReconciliation: archive.history.needsReconciliation,
  };
  return { ...(docs ?? { href: null, quotes: [], changes: [], needsReview: false }), materials, invoices };
}
