// Prevent an installment from exceeding net signed authority. A receipt against an
// existing invoice is already included in its face value. Count standalone receipts
// and external invoices only where there is no corresponding native invoice.
import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { conflict } from '../lib/http';

export async function contractCapacity(db: Db, jobId: string, base: number) {
  const [row] = (await db.execute<{
    adjustments: string; covered: string; uncertain: boolean; unlinked: string[];
  }>(sql`
    with changes as (
      select d.change_order_id::text as id, d.accepted_total_cents as amount,
        d.signed_at is not null and d.accepted_at is not null and d.accepted_total_cents is not null and d.declined_at is null
          and d.customer_id is not null and d.customer_id=p.customer_id and d.change_order_id::text=d.ref_id
          and c.id is not null and c.status not in ('courtesy','declined') as verified
      from core.client_documents d
      join core.projects p on p.id=d.job_id
      left join core.change_orders c on c.id=d.change_order_id and c.job_id=d.job_id
      where d.job_id=${jobId} and d.kind='change_order'
        and (d.accepted_at is not null or d.signed_at is not null)
    ), billed as (
      select i.milestone_id, i.change_order_id, i.kind, i.amount_cents, i.number,
        i.customer_id is distinct from p.customer_id as mismatch
      from core.invoices i join core.projects p on p.id=i.job_id
      where i.job_id=${jobId} and i.kind <> 'service' and i.status not in ('void','draft') and i.voided_at is null
    ), external as (
      select case when m.invoiced_at is not null or m.invoice_number is not null then m.amount_cents
        else coalesce(m.paid_cents, case when m.paid_at is not null then m.amount_cents else 0 end) end as amount
      from core.invoice_milestones m where m.job_id=${jobId} and m.archived_at is null
        and not exists(select 1 from billed b where b.milestone_id=m.id)
    )
    select coalesce((select sum(amount) from changes where verified),0)::text adjustments,
      (coalesce((select sum(amount_cents) from billed),0) + coalesce((select sum(amount) from external),0))::text covered,
      (exists(select 1 from changes where verified is not true)
        or exists(select id from changes group by id having count(*) > 1)
        or exists(select 1 from billed where mismatch)
        or exists(select 1 from billed b left join changes c on c.id=b.change_order_id
          where b.kind='change_order' group by b.change_order_id,c.amount having c.amount is null or sum(b.amount_cents)>c.amount)
      ) uncertain,
      array(select distinct kind from billed where milestone_id is null and kind in ('deposit','progress','final')) unlinked
  `)).rows;
  if (!row) return null;
  return { unbilled: base + Number(row.adjustments) - Number(row.covered), uncertain: row.uncertain, unlinked: row.unlinked };
}

/** Only the accepted change can create its own numbered invoice. The signed
 * document constrains both the customer and amount even on a manual retry. */
export async function requireSignedChange(db: Db, jobId: string, changeId: string | null | undefined,
  sourceKey: string, amountCents: number) {
  if (!changeId || sourceKey !== 'change-order:' + changeId)
    throw conflict('Use the signed change order to issue its invoice once.', 'change_required');
  const [r] = (await db.execute(sql`
    select d.accepted_total_cents
    from core.client_documents d join core.projects p on p.id=d.job_id and p.customer_id=d.customer_id
      join core.change_orders c on c.id=d.change_order_id and c.job_id=d.job_id
    where d.kind='change_order' and d.ref_id=${changeId} and d.change_order_id::text=${changeId}
      and d.job_id=${jobId} and c.status not in ('courtesy','declined')
      and d.signed_at is not null and d.accepted_at is not null and d.declined_at is null
      and d.accepted_total_cents >= ${amountCents} and d.invoice_id is null
      and not exists(select 1 from core.invoices i where i.job_id=d.job_id and i.kind='change_order'
        and i.status<>'void' and (i.change_order_id is null or i.change_order_id=d.ref_id))
  `)).rows;
  if (!r) throw conflict('Review the signed change, its amount and any earlier invoice with the office.', 'change_unverified');
}
