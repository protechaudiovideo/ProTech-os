// Only the opt-in, sync-authorized report calls this inside its read-only snapshot.
// A source pointer explains where to look. It never changes the labor calculation.
import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { unseal } from '../lib/seal';
import { PROTECH_TENANT } from '../proposals/services/tenants';

const validKey = (s: unknown) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(s);
type RecordRow = { kind: string; id: string; parent: string; outcome: string; sealed: string };

export async function fieldSourceRefs(db: Db, jobId: string | null) {
  // Match dtools_labor_records exactly. Never borrow a missing record from a previous run.
  const [latest] = (await db.execute<{ runId: number; runStatus: 'complete' | 'partial' }>(sql`
    select id as "runId", status as "runStatus" from core.dt_sync_runs
    where status in ('complete','partial') order by id desc limit 1`)).rows;
  const held = { runId: latest?.runId ?? null, runStatus: latest?.runStatus ?? null, state: 'held' };
  if (!jobId || !latest) return held;
  const { runId } = latest;

  // The retired importer could link jobs by displayed number. Require identical project
  // and opportunity keys, plus the published links to the same quote, client and live owner.
  const { rows: links } = await db.execute<{ project: string; quote: string; client: string }>(sql`
    with accepted as (
      select q.id, q.tenant_id, q.source, q.dtools_id, q.opportunity_id
      from proposals.opportunities o join proposals.quotes q on q.tenant_id=o.tenant_id and q.opportunity_id=o.id
      where o.core_project_id=${jobId}::uuid and q.status='accepted'
    )
    select j.dtools_id as project, q.dtools_id as quote, hp.parent_id as client
    from accepted q join proposals.opportunities o on o.id=q.opportunity_id and o.tenant_id=q.tenant_id
    join core.projects j on j.id=o.core_project_id and j.dtools_id=o.dtools_id
    join proposals.clients c on c.id=o.client_id and c.tenant_id=q.tenant_id and c.customer_id=j.customer_id
    join core.customers live on live.id=j.customer_id and live.merged_into_id is null and live.removed_at is null
    join proposals.dt_history hp on hp.kind='project' and hp.source_id=j.dtools_id and hp.published
    join core.customers src on src.dtools_id=hp.parent_id and coalesce(src.merged_into_id,src.id)=live.id and src.removed_at is null
    join proposals.dt_history hc on hc.kind='client' and hc.source_id=hp.parent_id and hc.local_id=c.id and hc.published
      and hc.parent_id is null
    join core.dt_sync_records rc on rc.run_id=${runId} and rc.kind='client' and rc.source_id=hc.source_id
      and rc.parent_id is null and rc.outcome in ('created','updated','unchanged')
    join proposals.dt_history ho on ho.kind='opportunity' and ho.source_id=o.dtools_id and ho.local_id=o.id
      and ho.parent_id=hp.parent_id and ho.published
    join proposals.dt_history hq on hq.kind='quote' and hq.source_id=q.dtools_id and hq.local_id=q.id
      and hq.parent_id=o.dtools_id and hq.published
    where (select count(*) from accepted)=1 and q.tenant_id=${PROTECH_TENANT}
      and q.source='dtools' and o.source='dtools' and o.deleted_at is null
      and not exists (select 1 from proposals.projects p where p.core_project_id=j.id or p.quote_id=q.id)
      and not exists (select 1 from proposals.change_order_links l where l.kind='quote' and l.ref_id=q.id)`);
  const [link] = links;
  if (links.length !== 1 || ![link.project, link.quote, link.client].every(validKey)) return held;
  const { project, quote, client } = link;

  // Verify every version in this opportunity's directory, including versions without
  // local mirrors. Bound detail reads to one labor-record page and hold larger sets.
  const maxVersions = 50;
  const { rows } = await db.execute<RecordRow>(sql`
    select kind, source_id as id, parent_id as parent, outcome, sealed from core.dt_sync_records
    where run_id=${runId} and ((kind in ('project','opportunity') and source_id=${project})
      or (kind='quote' and parent_id=${project})) limit ${maxVersions + 3}`);
  if (!rows.some(r => r.kind === 'project')) return held;
  const versions = new Set(rows.filter(r => r.kind === 'quote').map(r => r.id));
  if (!versions.has(quote) || versions.size > maxVersions) return held;
  let directory = false;
  for (const r of rows) {
    if (!validKey(r.id) || !['created','updated','unchanged'].includes(r.outcome)) return held;
    let raw;
    try { raw = unseal<Record<string, unknown> | null>(r.sealed, null); } catch { return held; }
    if (!raw || raw.id !== r.id || (raw.clientId != null && raw.clientId !== client) ||
        (raw.projectId != null && raw.projectId !== project) ||
        (raw.opportunityId != null && raw.opportunityId !== project) ||
        r.parent !== (r.kind === 'quote' ? project : client)) return held;
    if (r.kind === 'opportunity') {
      const ids = raw.quoteIds;
      directory = Array.isArray(ids) && ids.length === versions.size && new Set(ids).size === versions.size &&
        ids.every(id => versions.has(id));
    } else {
      const states = [raw.state, raw.systemState].filter(v => v != null && v !== '');
      if (!states.length || states.some(v => typeof v !== 'string' || !v.trim() || (r.kind === 'project'
        ? !/^completed?$/i.test(v.trim())
        : /^(accepted|accepted and paid|approved)$/i.test(v.trim()) !== (r.id === quote)))) return held;
    }
  }
  if (!directory) return held;
  return {
    ...latest, state: 'matched',
    project: { kind: 'project', sourceId: project, runId },
    quote: { kind: 'quote', sourceId: quote, parentId: project, runId },
    changes: { kind: 'changeOrder', parentId: project, runId },
  };
}
