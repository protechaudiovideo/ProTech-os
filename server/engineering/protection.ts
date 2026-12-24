import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { notFound } from '../lib/http';
import { PROTECH_TENANT } from '../proposals/services/tenants';

export interface Protection {
  status: 'internal' | 'protected' | 'uncertain' | 'accepted';
  reasons: string[];
  orderClaim: boolean;
  imported?: boolean;
  incomplete?: boolean;
  ordered: boolean;
}

// A copy is a new quote in the same opportunity. Also follow explicit job
// links, including those created during acceptance and for change orders.
// A matching customer, name or address alone never identifies a proposal.
function family(quoteId: string) {
  return sql`
    target as (
      select opportunity_id from proposals.quotes where tenant_id=${PROTECH_TENANT} and id=${quoteId}
    ), job_links as (
      select id as opportunity_id, core_project_id as job from proposals.opportunities where tenant_id=${PROTECH_TENANT}
      union all select opportunity_id, core_project_id from proposals.projects where tenant_id=${PROTECH_TENANT}
      union all select p.opportunity_id, h.core_project_id from proposals.job_handoffs h
        join proposals.projects p on p.id=h.project_id and p.tenant_id=h.tenant_id where h.tenant_id=${PROTECH_TENANT}
      union all select q.opportunity_id, c.core_project_id from proposals.change_order_links c
        join proposals.quotes q on q.id=c.ref_id and q.tenant_id=c.tenant_id where c.kind='quote' and c.tenant_id=${PROTECH_TENANT}
      union all select q.opportunity_id, d.job_id from core.client_documents d
        join proposals.quotes q on q.id=d.ref_id where d.kind='proposal' and q.tenant_id=${PROTECH_TENANT}
    ), jobs as (
      select distinct job from job_links join target using (opportunity_id) where job is not null
    ), opportunities as (
      select * from target union select opportunity_id from job_links join jobs using (job)
    ), family as (
      select q.* from proposals.quotes q join opportunities using (opportunity_id) where q.tenant_id=${PROTECH_TENANT}
    ), materials as (
      select id from projects.projects where core_project_id in (select job from jobs)
      union select materials_project_id from proposals.job_handoffs where tenant_id=${PROTECH_TENANT} and quote_id in (select id from family)
    )`;
}

const related = sql`core_project_id in (select job from jobs) or project_id in (select id from materials)`;

/** Serialize with Fieldline writers and wait for competing order claims to
 * commit before taking a fresh snapshot. Call in the transaction that writes
 * the correction, before locking individual quote rows. No remote work here. */
export async function lockProtection(db: Db, quoteId: string) {
  await db.execute(sql`select pg_advisory_xact_lock(724001)`);
  await db.execute(sql`select q.id from proposals.quotes q join proposals.opportunities o on o.id=q.opportunity_id
    where q.tenant_id=${PROTECH_TENANT} and q.id=${quoteId} for update of q, o`);
  await db.execute(sql`with ${family(quoteId)}
    select id from purchasing.orders where ${related} order by id for update`);
  await db.execute(sql`with ${family(quoteId)}
    select id from projects.items where project_id in (select id from materials) order by id for update`);
  return protection(db, quoteId);
}

/** Recording an offline presentation never republishes a proposal or touches
 * its client-visible state. The first record and its actor cannot be replaced. */
export async function recordPresentation(db: Db, quoteId: string, userId: string) {
  const result = await db.execute(sql`
    insert into core.engineering_presentations (quote_id, presented_at, quote_rev, recorded_by)
      select id, now(), rev, ${userId} from proposals.quotes
        where id=${quoteId} and tenant_id=${PROTECH_TENANT} for update
    on conflict (quote_id) do update set presented_at=excluded.presented_at, quote_rev=excluded.quote_rev,
      recorded_by=excluded.recorded_by where core.engineering_presentations.presented_at is null
    returning quote_id`);
  return result.rows.length === 1;
}

export async function protection(db: Db, quoteId: string): Promise<Protection> {
  const {
    rows: [s],
  } = await db.execute<Record<string, boolean>>(sql`
    with ${family(quoteId)},
    docs as (select * from core.client_documents where job_id in (select job from jobs)
      or (kind='proposal' and ref_id in (select id from family))),
    pubs as (select * from proposals.publications where tenant_id=${PROTECH_TENANT} and quote_id in (select id from family)),
    orders as (select * from purchasing.orders where ${related}),
    items as (select * from projects.items where project_id in (select id from materials)),
    deals as (select * from proposals.opportunities where id in (select opportunity_id from opportunities))
    select
      (exists (select from family where status='accepted' or acceptance_snapshot is not null or accepted_publication_id is not null)
        or exists (select from deals where stage='won')
        or exists (select from proposals.projects where tenant_id=${PROTECH_TENANT} and opportunity_id in (select opportunity_id from opportunities))
        or exists (select from docs where accepted_at is not null or signed_at is not null)
        or exists (select from proposals.publication_events where publication_id in (select id from pubs)
          and kind in ('signed_acceptance', 'offline_acceptance'))
        or exists (select from purchasing.job_flags where (${related}) and accepted_at is not null)) as accepted,
      (exists (select from family where status in ('presented','declined'))
        or exists (select from core.engineering_presentations where quote_id in (select id from family) and presented_at is not null)
        or exists (select from proposals.activity where tenant_id=${PROTECH_TENANT} and ref_type='quote'
          and ref_id in (select id from family) and kind in ('quote.presented','quote.status','quote.accepted'))) as presented,
      (exists (select from docs) or exists (select from pubs where shared_at is not null)
        or exists (select from proposals.signature_requests where tenant_id=${PROTECH_TENANT} and quote_id in (select id from family))) as shared,
      (exists (select from proposals.change_order_links where tenant_id=${PROTECH_TENANT}
        and (core_project_id in (select job from jobs) or (kind='quote' and ref_id in (select id from family))))
        or exists (select from core.change_orders where job_id in (select job from jobs) and status='sent')) as amendment,
      (exists (select from orders where status='claimed') or exists(select from core.engineering_tests t,
        jsonb_array_elements(t.orders) o where t.quote_id in (select id from family) and o->>'status'='claimed')) as claimed,
      (exists(select from core.engineering_tests t, jsonb_array_elements(t.orders) o where t.quote_id in (select id from family)
          and o->>'status' in ('placed','received','closed'))
        or exists (select from orders where placed_at is not null or vendor_order_number is not null
        or status in ('placed','shipped','partial','received'))
        or exists (select from purchasing.order_events where order_id in (select id from orders) and kind='placed')
        or exists (select from items where qty_ordered>0 or lower(last_updated_status_1) in ('ordered','in transit','couriered')
          or lower(last_updated_status_2) in ('ordered','in transit','couriered'))) as ordered,
      (exists (select from deals where source<>'' or dtools_id is not null)
        or exists (select from family where source<>'' or dtools_id is not null)
        or exists (select from core.projects where id in (select job from jobs) and dtools_id is not null)) as imported,
      (exists (select from family q where q.parent_quote_id is not null and not exists
           (select from family p where p.id=q.parent_quote_id and p.opportunity_id=q.opportunity_id and p.version<q.version))
        or exists (select from deals where stage='lost')
        or exists (select from job_links where opportunity_id in (select opportunity_id from opportunities)
          and job is not null group by opportunity_id having count(distinct job)>1)
        or exists (select from pubs p where not exists (select from core.engineering_presentations e where e.quote_id=p.quote_id)
          and not exists (select from proposals.activity a where a.tenant_id=${PROTECH_TENANT} and a.ref_type='quote' and a.ref_id=p.quote_id
            and a.kind='quote.snapshot' and a.at=p.created_at))) as incomplete
    from target`);
  if (!s) throw notFound('Proposal not found.');
  const reasons: string[] = [];
  if (s.accepted) reasons.push('This job has accepted scope. Use the change order process.');
  if (s.presented) reasons.push('A version of this design has been presented.');
  if (s.shared) reasons.push('A client link or signature request exists for this job.');
  if (s.amendment) reasons.push('The job has a linked or sent change order.');
  if (s.ordered) reasons.push('Equipment has been ordered for this job.');
  if (s.claimed) reasons.push('An order is being placed. Wait until the claim is resolved.');
  if (s.imported) reasons.push('External presentation and order history cannot be verified.');
  if (s.incomplete) reasons.push('Proposal history or job links need review.');
  const status = s.accepted
    ? 'accepted'
    : s.claimed || s.imported || s.incomplete
      ? 'uncertain'
      : reasons.length
        ? 'protected'
        : 'internal';
  return { status, reasons, orderClaim: s.claimed, ordered: s.ordered, imported:s.imported, incomplete:s.incomplete };
}
