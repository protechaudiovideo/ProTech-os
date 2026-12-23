import { and, isNull, sql } from 'drizzle-orm';
import { customers } from '@shared/schema';

/** Customers shown in lists, search and matching: not folded into another record, not removed. */
export const visibleCustomer = () => and(isNull(customers.mergedIntoId), isNull(customers.removedAt));

/** Directory classification only. Matching, global search, timeline and
 * contact pickers still use visibleCustomer(). Keep established records
 * and history when a returning client asks about a different project. */
export const directoryClient = () => sql<boolean>`(
  ${customers.dtoolsId} is not null
  or coalesce(${customers.source}, '') not in ('lead','consultation','proposals')
  or exists (
    select 1 from proposals.clients pc
    join proposals.opportunities o on o.tenant_id=pc.tenant_id and o.client_id=pc.id
    join proposals.quotes q on q.tenant_id=o.tenant_id and q.opportunity_id=o.id
    where pc.customer_id="customers"."id" and pc.tenant_id='protech' and q.status='accepted'
  )
  or exists (
    select 1 from core.projects j where j.customer_id="customers"."id"
    and (j.dtools_id is not null or j.completed_at is not null or j.status='completed'
      or exists (select 1 from proposals.job_handoffs h where h.core_project_id=j.id))
  )
  or exists (select 1 from core.service_plans sp where sp.customer_id="customers"."id")
)`;
