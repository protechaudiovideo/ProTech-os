import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import type { ReportIssueKind } from '@shared/daily-reports';

type Candidate = { id: string; kind: ReportIssueKind; jobId: string; resolvedAt: Date | null };
const orderHold = 'Waiting for Purchasing to confirm the full quantity was ordered or the request was cancelled.';
const scopeHold = 'Waiting for a decision on the linked change. Check with the project manager.';

/**
 * Project only a field-safe hold. No order, pricing, signer or review details
 * are returned to the field. Existing closed reports remain historical records.
 * The caller rechecks on a write after locking the job and issue revision.
 */
export async function reportResolutionHolds(db: Db, candidates: Candidate[], lock = false) {
  const open = candidates.filter(i => !i.resolvedAt && (i.kind === 'part' || i.kind === 'scope'));
  const holds = new Map<string, string>();
  if (!open.length) return holds;
  const ids = sql`array[${sql.join(open.map(i => sql`${i.id}`), sql`,`)}]::uuid[]`;
  if (lock) {
    // The update path takes one issue at a time. Serialize conversion to a
    // fixed quote, or wait for a Purchasing edit before checking the result.
    if (open[0]!.kind === 'scope') {
      await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'change-order:' + open[0]!.jobId}))`);
    } else {
      await db.execute(sql`select p.id from core.daily_report_issues i
        join core.lifecycle_purchase_requests r on r.id=i.request_id and r.job_id=i.job_id
        join purchasing.requests p on p.id::text=r.external_ref and p.core_project_id=i.job_id
        where i.id=any(${ids}) for share of p`);
    }
  }
  // Preparing a cart already marks its requests on_order. Only a placed
  // order with matching lines establishes that the requested quantity was bought.
  const { rows } = await db.execute<{ id: string; kind: string; linked: boolean; done: boolean }>(sql`
    with wanted as (
      select id,job_id,kind,quantity,request_id,change_item_id from core.daily_report_issues where id=any(${ids})
    )
    select i.id,i.kind,p.id is not null as linked,
      (p.status='cancelled' and p.order_id is null) or
      (p.status='on_order' and o.status in ('placed','shipped','partial','received')
        and o.placed_at is not null and o.uncertain_at is null and o.mismatch_status<>'open'
        and (select sum(l.placed_quantity) from purchasing.order_lines l
          where l.order_id=o.id and l.request_id=p.id) >= greatest(i.quantity,p.quantity)) as done
    from wanted i
    left join core.lifecycle_purchase_requests r on r.id=i.request_id and r.job_id=i.job_id
      and r.source in ('daily_report','daily_report_match') and r.source_ref=i.id::text
    left join purchasing.requests p on p.id::text=r.external_ref and p.core_project_id=i.job_id and p.issue_ref=i.id::text
    left join purchasing.orders o on o.id=p.order_id and o.project_id=p.project_id and o.core_project_id=i.job_id
    where i.kind='part'
    union all
    select i.id,i.kind,line.id is not null,
      case when line.removed_at is not null and count(co.id)=0 then line.removed_by_id is not null
        else count(co.id)>0 and bool_and(coalesce(
          (co.status='declined' and co.decided_at is not null and co.decided_by_id is not null)
          or (co.status='courtesy' and co.field->>'kind'='courtesy' and co.decided_at is not null and co.decided_by_id is not null)
          or (co.status='sent' and doc.id is not null and (
            (doc.signed_at is not null and doc.accepted_at is not null and doc.declined_at is null and doc.accepted_total_cents is not null)
            or (doc.declined_at is not null and doc.signed_at is null and doc.accepted_at is null)
          )),false)) end as done
    from wanted i join core.projects j on j.id=i.job_id
    left join core.change_order_items line on line.id=i.change_item_id and line.job_id=i.job_id and line.kind='scope'
    -- Conversion retires the original line. A pending replacement or revision
    -- keeps the issue open, even after an earlier version was declined.
    left join core.change_orders co on co.job_id=i.job_id and (
      (line.removed_at is null and co.id=line.change_order_id) or co.field->>'sourceItemId'=line.id::text)
    left join core.client_documents doc on doc.job_id=i.job_id and doc.customer_id=j.customer_id
      and doc.kind='change_order' and doc.change_order_id=co.id and doc.ref_id=co.id::text
    where i.kind='scope' group by i.id,i.kind,line.id,line.removed_at,line.removed_by_id`);
  for (const issue of open) holds.set(issue.id, issue.kind === 'part' ? orderHold : scopeHold);
  for (const row of rows) {
    if (row.done) holds.delete(row.id);
    else if (!row.linked) holds.set(row.id, row.kind === 'part'
      ? 'Ask the project manager to verify the missing Purchasing link.'
      : 'Ask the project manager to verify the missing change order link.');
  }
  return holds;
}
