import { asc, inArray, sql } from 'drizzle-orm';
import type { ReviewResult } from '@shared/engineering';
import type { TestEquipment, TestStep } from '@shared/engineering-tests';
import type { KickoffPerson, KickoffPackage, KickoffView } from '@shared/kickoff';
import type { PlanDoc } from '@shared/layout/types';
import type { ProjectAcceptedRef, QuoteContent } from '@shared/proposals/schemas';
import type { RackDoc, Totals } from '@shared/rackbuilder-rules';
import type { WiringPlan } from '@shared/rack-wiring';
import { jobKickoffEvents } from '@shared/schema/kickoff';
import { getOperationsOwnerId } from '../access/owner';
import type { Db } from '../db';
import type { latestMap } from '../engineering/network-map';
import type { ReceivedEquipment } from '../proposals/os/handoff-review';
import { PROTECH_TENANT } from '../proposals/services/tenants';

export type KickoffRow = typeof jobKickoffEvents.$inferSelect;
export type PlanSource = {
  id: string; name: string; doc: PlanDoc; version: number;
  files: { id: string; status: string; size: number; pageCount: number }[];
};
export type RackSource = {
  id: string; revision: number; locked: boolean; approvedAt: string | null; doc: RackDoc | null;
  totals: Totals | null; findings: { message: string }[] | null; wiring: WiringPlan | null;
};
type Contract = {
  jobId: string; customerId: string; projectId: string; quoteId: string; materialsId: string | null; site: string | null; propertyId: string | null;
  sites: KickoffView['sites'];
  valid: boolean; ambiguous: boolean; linked: boolean; siteMatches: boolean; assignedName: string | null;
  method: string; signed: ProjectAcceptedRef; contract: QuoteContent; revision: number; createdAt: string;
  original: QuoteContent; applied: string[]; additions: string[];
};
type Basis = { intent: string; equipment: Record<string,string> };
type StoredReview = {
  basis: Basis | null; current: Basis | null;
  status: string; checkedAt: string; revision: string; expired: boolean; result: ReviewResult; visibility: string;
};
type Bench = {
  id: string; findingId: string | null; title: string; critical: boolean;
  owner: string | null; pending: boolean; stale: boolean; outcome: string | null; equipment: TestEquipment[]; steps: TestStep[];
};
type SignedChange = { id: string; seq: number; at: string; lines: string[]; applicationId: string | null };
type Material = ReceivedEquipment & { supplier: string | null; sourceQuote: string | null };

// A populated list owned by another job or an ambiguous proposal must never
// supply rooms, marks or instructions to this one. Validate the frozen publication
// and the applied change sequence before anyone can sign off.
export async function kickoffContracts(db: Db, ids: string[]) {
  if (!ids.length) return [];
  return (await db.execute<Contract>(sql`
    select distinct on (j.id) j.id "jobId", j.customer_id "customerId", h.project_id "projectId", h.quote_id "quoteId", h.materials_project_id "materialsId",
      j.property_id "propertyId", j.project_manager "assignedName",
      nullif(concat_ws(', ', nullif(s.address1,''), nullif(s.address2,''), nullif(s.city,''),
        nullif(concat_ws(' ', nullif(s.state,''), nullif(s.postal_code,'')),'')), '') site,
      (j.property_id is null or s.id is not null) "siteMatches",
      coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'label', coalesce(a.label,''), 'billing', a.is_billing,
        'address', concat_ws(', ', nullif(a.address1,''), nullif(a.address2,''), nullif(a.city,''),
          nullif(concat_ws(' ', nullif(a.state,''), nullif(a.postal_code,'')),''))) order by a.id)
        from core.properties a where a.customer_id=j.customer_id and (j.property_id is null or a.id=j.property_id)
      ), '[]'::jsonb) sites,
      (m.id is not null) linked, h.method, h.created_at "createdAt",
      count(*) over (partition by j.id) > 1 ambiguous,
      (p.id is not null and h.core_project_id=j.id and q.status='accepted' and q.tenant_id=h.tenant_id and q.id=h.quote_id
        and c.customer_id=j.customer_id and j.customer_id is not null
        and p.accepted::jsonb->>'quoteId'=h.quote_id
        and p.accepted::jsonb->>'quoteVersion'=q.version::text
        and pub.id=q.accepted_publication_id and pub.fingerprint=p.accepted::jsonb->>'fingerprint'
        and q.acceptance_snapshot::jsonb->>'fingerprint'=pub.fingerprint
        and q.acceptance_snapshot::jsonb->>'method'=h.method
        and q.acceptance_snapshot::jsonb->>'acceptedAt'=p.accepted::jsonb->>'acceptedAt'
        and q.acceptance_snapshot::jsonb->>'publicationId'=pub.id
        and q.acceptance_snapshot::jsonb->'client'=p.accepted::jsonb->'client'
        and q.acceptance_snapshot::jsonb->'client'=pub.document::jsonb->'preparedFor'
        and q.acceptance_snapshot::jsonb->>'approverName'=p.accepted::jsonb->>'approverName'
        and p.contract_quote::jsonb=core.engineering_quote_content(q.id)
      ) valid,
      p.accepted::jsonb signed, p.contract_quote::jsonb contract, p.change_order_revision::int revision,
      q.content::jsonb original, p.applied_change_order_ids::jsonb applied,
      array(select co.id from proposals.change_orders co
        where co.tenant_id=p.tenant_id and co.project_id=p.id and co.status='accepted'
        and co.applied_at is not null order by co.base_revision, co.id) additions
    from core.projects j
    left join proposals.job_handoffs h on h.tenant_id=${PROTECH_TENANT} and
      (h.core_project_id=j.id or h.project_id in (select px.id from proposals.projects px
        where px.core_project_id=j.id and px.tenant_id=${PROTECH_TENANT}))
    left join proposals.projects p on p.id=h.project_id and p.quote_id=h.quote_id and p.core_project_id=j.id and p.tenant_id=h.tenant_id
    left join proposals.clients c on c.id=p.client_id and c.tenant_id=p.tenant_id
    left join proposals.quotes q on q.id=p.quote_id and q.tenant_id=p.tenant_id and q.opportunity_id=p.opportunity_id
    left join proposals.publications pub on pub.id=p.accepted::jsonb->>'publicationId'
      and pub.quote_id=q.id and pub.tenant_id=q.tenant_id
    left join core.properties s on s.id=j.property_id and s.customer_id=j.customer_id
    left join projects.projects m on m.id=h.materials_project_id and m.core_project_id=j.id
    where j.id in (${sql.join(ids.map(id => sql`${id}`), sql`, `)}) and
      (h.project_id is not null or exists(select from core.job_kickoff_events e where e.job_id=j.id)
        or exists(select from proposals.projects pp where pp.core_project_id=j.id and pp.tenant_id=${PROTECH_TENANT}))
    order by j.id, h.created_at desc, h.project_id
  `)).rows;
}

export async function kickoffContract(db: Db, jobId: string) {
  return (await kickoffContracts(db, [jobId]))[0] ?? null;
}

export async function kickoffPeople(db: Db) {
  return (await db.execute<KickoffPerson & { projectManager: boolean } & Record<string, unknown>>(sql`
    select u.id, u.name, (r.key='project_manager' and not r.is_admin) "projectManager",
      (r.is_admin or (r.key='project_manager' and
      coalesce(o.level, p.level, 'none')='manage' and not exists (
        select from unnest(array['crm','layout','proposals','rackbuilder']) required(module)
        left join core.role_permissions rp on rp.role_id=r.id and rp.module=required.module
        left join core.user_permission_overrides up on up.user_id=u.id and up.module=required.module
        where coalesce(up.level, rp.level, 'none')='none'
          or (required.module='crm' and coalesce(up.level,rp.level)='view')
      ))) pm
    from core.users u join core.roles r on r.id=u.role_id
    left join core.role_permissions p on p.role_id=r.id and p.module='projects'
    left join core.user_permission_overrides o on o.user_id=u.id and o.module='projects'
    left join core.role_permissions pc on pc.role_id=r.id and pc.module='crm'
    left join core.user_permission_overrides oc on oc.user_id=u.id and oc.module='crm'
    where u.is_active and (u.auth_method is null or u.invite_accepted_at is not null)
      and (r.is_admin or (coalesce(o.level, p.level, 'none') <> 'none'
        and coalesce(oc.level,pc.level,'none') <> 'none'
        and (coalesce(o.level,p.level) in ('edit','manage') or coalesce(oc.level,pc.level) in ('edit','manage'))))
    order by u.name, u.id
  `)).rows;
}

type Evidence = {
  jobId: string;
  plans: PlanSource[];
  racks: RackSource[];
  materials: Material[];
  review?: StoredReview;
  bench: Bench[];
  network?: Awaited<ReturnType<typeof latestMap>>;
  changes: SignedChange[];
};

// Batch active jobs for Today. Keep the same source joins for one package or
// many. Sequential queries also work on a single transaction connection.
export async function kickoffSources(db: Db, contracts: Contract[]) {
  if (!contracts.length) return [];
  const ids = contracts.map(c => c.jobId);
  const people = await kickoffPeople(db);
  const ownerId = await getOperationsOwnerId(db);
  const events = await db.select().from(jobKickoffEvents).where(inArray(jobKickoffEvents.jobId, ids)).orderBy(asc(jobKickoffEvents.eventNo));
  const keys = contracts.map(({ jobId, projectId, quoteId, materialsId }) => ({ jobId, projectId, quoteId, materialsId }));
  const evidence = (await db.execute<Evidence>(sql`
    select x."jobId",
    coalesce((select jsonb_agg(row) from (
      select p.id, p.name, p.doc, p.version, coalesce((
        select jsonb_agg(jsonb_build_object('id', f.id, 'status', f.status, 'size', f.size, 'pageCount',f.page_count) order by f.id)
        from layout.plan_files f where f.plan_id=p.id
      ), '[]'::jsonb) files
      from layout.plans p where p.core_project_id=x."jobId" and p.deleted_at is null and p.status='current' order by p.id
    ) row), '[]'::jsonb) plans,
    coalesce((select jsonb_agg(row) from (
      select r.id, r.current_version revision,
        (r.current_version is not distinct from r.approved_version and v.approved_at is not null
          and v.approved_by_id is not null and v.doc is not null and not v.unverified_draft) locked,
        v.approved_at::text "approvedAt", v.doc, v.totals, v.findings, v.wiring
      from rackbuilder.projects p join rackbuilder.project_racks r on r.project_id=p.id
      left join rackbuilder.rack_versions v on v.rack_id=r.id and v.version=r.current_version
      where p.core_project_id=x."jobId" and not p.archived order by r.id
    ) row), '[]'::jsonb) racks,
    coalesce((select jsonb_agg(row) from (
      select i.id, l.line_id "lineId", l.quote_id "sourceQuote", i.model_part_sku "modelPartSku",
        i.item_name "itemName", i.location, i.qty_required "qtyRequired", i.who_supplies_item supplier
      from projects.items i join projects.projects m on m.id=i.project_id
      left join core.engineering_material_links l on l.item_id=i.id
      where m.id=x."materialsId" and m.core_project_id=x."jobId"
        and lower(trim(coalesce(i.item_type,''))) <> 'sundries' order by i.id
    ) row), '[]'::jsonb) materials,
    (select to_jsonb(row) from (
      select design_basis as basis, core.engineering_design_basis(quote_id) as current,
        status, checked_at::text "checkedAt", revision, visibility, result,
        (checked_at < now()-interval '30 days' or (status='researching' and next_check < now())) expired
      from core.engineering_reviews where quote_id=x."quoteId" and tenant_id=${PROTECH_TENANT}
      order by checked_at desc, id limit 1
    ) row) review,
    coalesce((select jsonb_agg(row) from (
      select t.id, t.finding_id "findingId", t.title, t.critical, u.name "owner",
        (pending.id is not null) pending, t.basis is distinct from core.bench_basis(t.quote_id,t.equipment) stale,
        t.outcome, t.equipment, t.steps
      from core.engineering_tests t
      left join core.engineering_pending_tests pending on pending.id=t.id
      left join core.users u on u.id=t.assignee and u.is_active
      where t.quote_id=x."quoteId" and exists (
        select from core.engineering_job_tests j where j.id=t.id and j.job_id=x."jobId"
      ) order by t.id
    ) row), '[]'::jsonb) bench,
    (select to_jsonb(row) from (
      select plan,result,basis,applied,stale,generation::float8 as generation
      from core.network_plans where quote_id=x."quoteId" order by revision desc limit 1
    ) row) network,
    coalesce((select jsonb_agg(row) from (
      select co.id, co.seq, d.signed_at::text as "at",
        -- Retain signed evidence even if applying the change failed. Only the
        -- exact accepted change on this proposal can satisfy the handoff.
        (select ch.id from proposals.change_order_links l
          join proposals.change_orders ch on ch.id=l.ref_id and ch.tenant_id=l.tenant_id
          where l.lifecycle_change_order_id=co.id and l.core_project_id=j.id
            and l.tenant_id=${PROTECH_TENANT} and l.kind='change_order'
            and ch.project_id=x."projectId" and ch.status='accepted' and ch.applied_at is not null
            and ch.delta_cents=d.accepted_total_cents and co.status='sent' and d.ref_id=co.id::text
            and (d.signing_total_cents is null or d.signing_total_cents=d.accepted_total_cents)
            and (co.field is null or exists(select 1 from sign.documents s where s.id=d.sign_document_id
              and s.status='Completed' and s.customer_id=d.customer_id))
            and (co.reviewed_site is null or co.reviewed_site=jsonb_build_object('customerId',j.customer_id,'propertyId',j.property_id))
        ) "applicationId", array(
        select case when i.quantity=1 then '' else trim_scale(i.quantity)::text || ' × ' end || i.description
        from core.change_order_items i where i.change_order_id=co.id and i.job_id=co.job_id and i.removed_at is null
          and i.kind <> 'credit' order by i.created_at,i.id
      ) lines from core.change_orders co join core.projects j on j.id=co.job_id
      join core.client_documents d on d.change_order_id=co.id and d.job_id=co.job_id and d.kind='change_order'
        and d.customer_id=j.customer_id and d.signed_at is not null and d.accepted_at is not null and d.declined_at is null
      where co.job_id=x."jobId" and co.status in ('approved','sent') order by co.seq
    ) row), '[]'::jsonb) changes
    from jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) as x("jobId" uuid, "projectId" text, "quoteId" text, "materialsId" text)
  `)).rows;
  const byJob = new Map(evidence.map(row => [row.jobId, row]));
  return contracts.map(c => ({ ...c, ...byJob.get(c.jobId)!, events: events.filter(e => e.jobId === c.jobId), people, ownerId }));
}

export async function kickoffSource(db: Db, contract: Contract) {
  return (await kickoffSources(db, [contract]))[0]!;
}
export type KickoffSource = Awaited<ReturnType<typeof kickoffSource>>;

export async function kickoffVisit(db: Db, jobId: string): Promise<KickoffPackage['visit']> {
  const [visit] = (await db.execute<KickoffPackage['visit']>(sql`
    select l.install_start::text as "start", l.install_end::text as "end",
      array(select u.name from core.users u where u.id = any(l.crew_user_ids) order by u.name) crew,
      (select jsonb_build_object('date',r.report_date,'by',r.author_name,
        'done',r.sections->>'done','left',r.sections->>'left','changes',r.sections->>'changeOrders')
        from core.daily_reports r where r.job_id=j.id order by r.report_date desc,r.updated_at desc limit 1) previous
    from core.projects j left join core.job_lifecycle l on l.job_id=j.id where j.id=${jobId}
  `)).rows;
  return visit!;
}
