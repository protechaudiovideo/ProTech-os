// D-Tools history lives in CRM and Projects. Keep it out of the operational
// Proposals tables so historical approvals can never trigger project automation.
import { sql } from 'drizzle-orm';
import { seesMoney } from '@shared/lifecycle';
import type { DToolsProject } from '@shared/proposals/dtools-projects';
import type { Principal } from '../../access/permissions';
import { canRead } from '../../crm/hub';
import type { Db } from '../../db';
import { forbidden } from '../../lib/http';
import { os } from './context';

function status(value: string | null, stage: string | null): DToolsProject['status'] {
  if (!value) return 'history';
  if (/archived|cancell?ed/i.test(value)) return 'archived';
  if (/^complete(d)?$/i.test(value)) return 'complete';
  return /planning|design|pre-construction/i.test(stage ?? value) ? 'planning' : 'in_progress';
}

export async function dtoolsProjects(db: Db, p: Principal): Promise<DToolsProject[]> {
  if (p.via !== 'session' || !canRead(p, 'proposals')) throw forbidden();
  // Match the history detail route without blocking access to native projects.
  if (!canRead(p, 'crm')) return [];
  const materials = canRead(p, 'projects');
  const { tenantId } = await os();

  // One identity per D-Tools job, including older equipment lists without a
  // CRM link. Never merge jobs by name, address, client or displayed number.
  const rows = await db.execute<{
    source: string; published: boolean; job: string | null; name: string; number: string | null;
    customer: string | null; customer_id: string | null; status: string | null; stage: string | null;
    manager: string | null; price: string | null; opportunity_ids: string[];
    lists: DToolsProject['materials'];
  }>(sql`
    with jobs as (
      select j.id, j.dtools_id, j.name, j.number, j.status, j.dtools_stage, j.project_manager,
        j.price_cents, j.customer_id, c.display_name
      from core.projects j
      left join core.customers c on c.id = j.customer_id
      where c.merged_into_id is null and c.removed_at is null
    ), lists as (
      select m.id, m.name, m.client_name, m.status, m.dtools_project_number,
        m.core_project_id, coalesce(nullif(m.dtools_project_id, ''), j.dtools_id) as source
      from projects.projects m left join jobs j on j.id = m.core_project_id
      where ${materials}
    ), history as (
      select h.source_id, h.title, h.number, c.title as customer
      from proposals.dt_history h
      left join proposals.dt_history c on c.kind = 'client' and c.source_id = h.parent_id and c.published
      where h.kind = 'project' and h.published
    ), sources as (
      select dtools_id as source from jobs where nullif(trim(dtools_id), '') is not null
      union select source from lists where nullif(trim(source), '') is not null
      union select source_id from history
    ), native as (
      select p.core_project_id, h.core_project_id as handoff_job, h.materials_project_id,
        o.core_project_id as opportunity_job, o.dtools_id as opportunity_source
      from proposals.projects p
      left join proposals.job_handoffs h on h.project_id = p.id and h.tenant_id = p.tenant_id
      left join proposals.opportunities o on o.id = p.opportunity_id and o.tenant_id = p.tenant_id
      where p.tenant_id = ${tenantId}
    )
    select s.source, h.source_id is not null as published, j.id as job,
      coalesce(nullif(h.title, ''), j.name, m.name, 'D-Tools project') as name,
      coalesce(nullif(h.number, ''), j.number, m.dtools_project_number) as number,
      j.customer_id, coalesce(nullif(h.customer, ''), j.display_name, m.client_name) as customer,
      coalesce(j.status, m.status) as status, j.dtools_stage as stage,
      j.project_manager as manager, j.price_cents as price,
      (select coalesce(json_agg(json_build_object('id', l.id, 'name', l.name) order by l.id), '[]'::json)
        from lists l where l.source = s.source and (j.id is null or l.core_project_id is null or l.core_project_id = j.id)) as lists,
      array(select o.id from proposals.opportunities o
        join proposals.clients c on c.id = o.client_id and c.tenant_id = o.tenant_id
        where o.tenant_id = ${tenantId} and o.deleted_at is null
          and (o.core_project_id = j.id or (o.core_project_id is null and o.dtools_id = s.source))
          and (j.customer_id is null or c.customer_id is null or c.customer_id = j.customer_id)
        order by o.id) as opportunity_ids
    from sources s
    left join history h on h.source_id = s.source
    left join lateral (select * from lists l where l.source = s.source order by l.id limit 1) m on true
    left join jobs j on j.dtools_id = s.source or (j.dtools_id is null and j.id = m.core_project_id
      and not exists (select 1 from jobs linked where linked.dtools_id = s.source))
    where not exists (
      select 1 from native n where j.id in (n.core_project_id, n.handoff_job, n.opportunity_job)
        or n.opportunity_source = s.source
        or exists (select 1 from lists l where l.source = s.source and l.id = n.materials_project_id)
    )
    order by lower(coalesce(j.name, m.name)), s.source`);
  return rows.rows.map(r => ({
    id: r.source, published: r.published, jobId: r.job, name: r.name, number: r.number ?? '',
    status: status(r.status, r.stage), stage: r.stage, manager: r.manager,
    customer: r.customer, customerId: r.customer_id,
    priceCents: r.price != null && seesMoney(p) ? Number(r.price) : null,
    materials: r.lists, opportunityIds: r.opportunity_ids,
  }));
}
