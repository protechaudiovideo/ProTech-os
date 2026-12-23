// A job link identifies the site. It is never proof that the current job owner
// accepted another client's agreement. Use exact IDs, including on replays.
import { sql, type SQL } from 'drizzle-orm';
import type { Invoice } from '@shared/schema';
import type { Db } from '../db';
import { conflict } from '../lib/http';

export const customerReview = 'Review the signed customer and linked job before continuing. Nothing was reassigned.';
export const customerConflict = () => conflict(customerReview, 'billing_customer_review');

type Identity = { customerId: string | null; valid: boolean; quoteIds: string[] };

function identityRows(where: SQL) {
  return sql`
    select j.id as "jobId", j.customer_id as "customerId", linked.quote_id as "quoteId",
      (linked.quote_id is null or linked.verified) is true as verified
    from core.projects j
    left join lateral (
      select q.id as quote_id,
        (p.id is not null and p.core_project_id = j.id and p.client_id = c.id
          and p.opportunity_id = o.id and q.status = 'accepted'
          and c.customer_id is not null and c.customer_id = j.customer_id
          and (o.core_project_id is null or o.core_project_id = j.id)
          and (h.project_id is null or (h.core_project_id = j.id and h.quote_id = q.id and h.tenant_id = q.tenant_id))
          and not exists (select 1 from proposals.signature_requests s
            where s.tenant_id=q.tenant_id and s.quote_id=q.id and s.status in ('signed','accepted')
              and s.customer_id is distinct from j.customer_id)
          and not exists (select 1 from core.client_documents d
            where d.kind='proposal' and d.ref_id=q.id
              and (d.job_id <> j.id or d.customer_id is distinct from j.customer_id))
          and not exists (select 1 from core.timeline_events t
            where t.module='proposals' and t.source_ref='handoff:' || p.id
              and (t.project_id is distinct from j.id or t.customer_id is distinct from j.customer_id))
        ) as verified
      from proposals.quotes q
      join proposals.opportunities o on o.id=q.opportunity_id and o.tenant_id=q.tenant_id
      join proposals.clients c on c.id=o.client_id and c.tenant_id=q.tenant_id
      left join proposals.projects p on p.quote_id=q.id and p.tenant_id=q.tenant_id
      left join proposals.job_handoffs h on h.project_id=p.id
      where p.core_project_id=j.id or h.core_project_id=j.id
        or (o.core_project_id=j.id and q.status='accepted' and q.source is distinct from 'dtools')
    ) linked on true
    where ${where}`;
}

export function agreementCustomerMatches(jobId: SQL) {
  return sql`(select bool_and(identity.verified) from (${identityRows(sql`j.id=${jobId}`)}) identity)`;
}

export async function billingIdentities(db: Db, jobIds: string[]) {
  const owners = new Map<string, Identity>();
  if (!jobIds.length) return owners;
  const rows = (await db.execute<{
    jobId: string; customerId: string | null; quoteId: string | null; verified: boolean;
  }>(identityRows(sql`j.id in (${sql.join(jobIds.map(id => sql`${id}::uuid`), sql`,`)})`))).rows;
  for (const row of rows) {
    const owner: Identity = owners.get(row.jobId) ?? { customerId: row.customerId, valid: true, quoteIds: [] };
    if (!row.verified) owner.valid = false;
    if (row.quoteId) owner.quoteIds.push(row.quoteId);
    owners.set(row.jobId, owner);
  }
  return owners;
}

export async function billingIdentity(db: Db, jobId: string): Promise<Identity> {
  return (await billingIdentities(db, [jobId])).get(jobId) ?? { customerId: null, valid: false, quoteIds: [] };
}

export async function requireSignedCustomer(db: Db, jobId: string, customerId: string | null, quoteId: string) {
  const owner = await billingIdentity(db, jobId);
  if (!owner.valid || !customerId || owner.customerId !== customerId || !owner.quoteIds.includes(quoteId))
    throw customerConflict();
}

export type InvoiceTarget = {
  jobId: string; customerId: string | null; kind: string;
  quoteId?: string; changeOrderId?: string | null; milestoneId?: string | null;
};

export async function invoiceIdentity(db: Db, inv: Invoice, target?: InvoiceTarget) {
  if (target && (!target.customerId || inv.customerId !== target.customerId || inv.jobId !== target.jobId ||
      inv.kind !== target.kind || (target.changeOrderId !== undefined && inv.changeOrderId !== target.changeOrderId) ||
      (target.milestoneId !== undefined && inv.milestoneId !== target.milestoneId))) return false;
  if (!inv.jobId) return !inv.milestoneId && !target;
  const owner = await billingIdentity(db, inv.jobId);
  if (!owner.valid || inv.customerId !== owner.customerId) return false;
  if (target?.quoteId && (owner.quoteIds.length !== 1 || owner.quoteIds[0] !== target.quoteId || !inv.milestoneId)) return false;
  if (inv.milestoneId) {
    const [row] = (await db.execute(sql`select 1 from core.invoice_milestones where id=${inv.milestoneId}
      and job_id=${inv.jobId} and archived_at is null`)).rows;
    if (!row) return false;
  }
  return true;
}

export async function requireInvoiceIdentity(db: Db, invoice: Invoice, target?: InvoiceTarget) {
  if (!(await invoiceIdentity(db, invoice, target))) throw customerConflict();
}
