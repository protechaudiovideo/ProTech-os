import { sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { hasScope } from '../access/middleware';
import { isOperationsOwner } from '../access/owner';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { forbidden } from '../lib/http';

type SignedChangeCoverage = { incompleteJobs: number; uncertainJobs: number };
const required = ['crm', 'projects', 'proposals', 'balances', 'missioncontrol', 'purchasing', 'inventory'];

/**
 * Owner operations snapshot, including completed work. Compare the signed
 * amount with live invoice face values per change, as in reconcileJob. Never
 * subtract a receipt, treat unrelated invoices as coverage or net two changes.
 * A single statement keeps the two counts on the same database snapshot.
 */
export async function signedChangeCoverage(db: Db, p: Principal): Promise<SignedChangeCoverage> {
  if (!p.isAdmin || p.via === 'device' || !atLeast(p.access.crm ?? 'none', 'edit')
      || !required.every(key => atLeast(p.access[key] ?? 'none', 'view') && hasScope(p, key, 'view'))
      || (p.via === 'token' && !p.scopes?.includes('core:read'))
      || !await isOperationsOwner(db, p)) throw forbidden();

  const [counts] = (await db.execute<SignedChangeCoverage>(sql`
    with documents as (
      select d.id, d.job_id, d.customer_id, d.change_order_id::text as change_id,
        d.accepted_total_cents as authorized,
        d.accepted_at is not null and d.signed_at is not null and d.accepted_total_cents is not null
          and (d.signing_total_cents is null or d.signing_total_cents=d.accepted_total_cents)
          and count(*) over (partition by d.change_order_id)=1
          and c.id::text=d.ref_id and c.job_id=d.job_id and c.status='sent'
          and d.customer_id=p.customer_id and u.is_active and u.removed_at is null and u.merged_into_id is null
          and (p.property_id is null or s.customer_id=p.customer_id)
          and (c.reviewed_site is null or c.reviewed_site=jsonb_build_object(
            'customerId',p.customer_id,'propertyId',p.property_id))
          and (d.invoice_id is null or linked.id is not null and
            (linked.status in ('draft','void') or linked.voided_at is not null or linked.change_order_id=c.id::text))
          as verified
      from core.client_documents d
      join core.projects p on p.id=d.job_id
      left join core.customers u on u.id=p.customer_id
      left join core.properties s on s.id=p.property_id
      left join core.change_orders c on c.id=d.change_order_id
      left join core.invoices linked on linked.id::text=d.invoice_id
      where d.kind='change_order' and (d.signed_at is not null or d.accepted_at is not null)
        and d.declined_at is null and coalesce(c.status,'') not in ('courtesy','declined')
        and c.field->>'kind' is distinct from 'courtesy'
        and lower(p.status) not in ('cancelled','canceled','deleted','archived','lost')
    ), issued as (
      select job_id, customer_id, change_order_id, kind, milestone_id, status, amount_cents
      from core.invoices where status not in ('draft','void') and voided_at is null
        and (kind='change_order' or change_order_id is not null)
    ), unmatched as (
      select distinct i.job_id from issued i
      left join core.change_orders c on c.id::text=i.change_order_id and c.job_id=i.job_id
      where i.kind='change_order' and c.id is null
    ), billed as (
      select d.id, sum(i.amount_cents) as total,
        bool_or(i.job_id is distinct from d.job_id or i.customer_id is distinct from d.customer_id
          or i.kind<>'change_order' or i.milestone_id is not null or i.amount_cents<=0
          or i.status not in ('issued','sent','partially_paid','paid')) as conflict
      from documents d join issued i on i.change_order_id=d.change_id
      group by d.id
    ), coverage as (
      select d.job_id, case
        when d.verified is not true or b.conflict or b.total>d.authorized or m.job_id is not null then 'review'
        when coalesce(b.total,0)<d.authorized then 'incomplete'
      end as result
      from documents d left join billed b on b.id=d.id left join unmatched m on m.job_id=d.job_id
      where d.authorized is null or d.authorized>0
    )
    select count(distinct job_id) filter(where result='incomplete')::int as "incompleteJobs",
      count(distinct job_id) filter(where result='review')::int as "uncertainJobs"
    from coverage
  `)).rows;
  return counts!;
}
