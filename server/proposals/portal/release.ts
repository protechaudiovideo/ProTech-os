import { sql } from 'drizzle-orm';
import { isOperationsOwner } from '../../access/owner';
import type { Principal } from '../../access/permissions';
import type { Db } from '../../db';
import { PROTECH_TENANT } from '../services/tenants';

/** A general-purpose job or customer link also opens proposals already
 * published there. Keep the original sales release authority while a
 * decision is pending. Accepted jobs continue through normal PM access. */
export async function canShareDestination(db: Db, p: Principal, target: { jobId: string } | { customerId: string }) {
  const matches = 'jobId' in target ? sql`exists (select 1 from core.client_documents d
    where d.kind='proposal' and d.ref_id=q.id and d.job_id=${target.jobId} and d.customer_id=c.customer_id)`
    : sql`c.customer_id=${target.customerId}`;
  const { rows } = await db.execute(sql`
    select 1 from proposals.quotes q
    join proposals.opportunities o on o.tenant_id=q.tenant_id and o.id=q.opportunity_id
    join proposals.clients c on c.tenant_id=o.tenant_id and c.id=o.client_id
    where q.tenant_id=${PROTECH_TENANT} and q.status='presented' and ${matches}
      and exists (select 1 from proposals.publications pub
          where pub.quote_id=q.id and pub.tenant_id=q.tenant_id and pub.shared_at is not null)
    limit 1`);
  return !rows.length || (p.via === 'session' && await isOperationsOwner(db, p));
}
