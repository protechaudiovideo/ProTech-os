import type { Request } from 'express';
import { desc, eq, sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { jobBudgets, jobHandovers, jobProfitReviews } from '@shared/schema';
import { emptyProfitInputs, profitComparison, type ProfitEvidence, type ProfitView, type ReviewSubmission } from '@shared/job-profit';
import { hasScope } from '../access/middleware';
import { isOperationsOwner } from '../access/owner';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { conflict, forbidden, HttpError } from '../lib/http';
import { fieldProgress } from '../lifecycle/visits';
import { jobOr404 } from '../lifecycle/store';
import { lockBillingJob, reviewEvidence } from './evidence';
import { handoverSite } from './handover-proof';
import { installationLines } from './installed';
import { reconcileJob } from './job-reconciliation';

const sources = ['balances', 'crm', 'projects', 'timeclock', 'purchasing', 'proposals', 'inventory', 'service'];
export const hasProfitScopes = (p: Principal) => p.isAdmin && p.via !== 'device' && p.access.balances === 'manage'
  && sources.every(key => atLeast(p.access[key] ?? 'none', 'view') && hasScope(p, key, 'view'));
export const mayReviewProfit = async (db: Db, p: Principal) => hasProfitScopes(p) && await isOperationsOwner(db, p);

async function materialsEvidence(db: Db, jobId: string): Promise<ProfitEvidence['materials']> {
  // Attribute by exact project/order links. A matching name or a historical
  // vendor ledger entry alone is never counted as a job cost.
  const [orders, returns, lines, followup] = await Promise.all([
    db.execute<{ received: number; open: number; missing: number; cost: string | null; conflicts: number; discrepancies: number }>(sql`
      with linked as (
        select o.id, o.status, o.mismatch_status,
          ((o.core_project_id is not null and p.core_project_id is not null and o.core_project_id<>p.core_project_id)
          or exists(select 1 from purchasing.order_lines ol join projects.items i on i.id=ol.project_item_id
            join projects.projects ip on ip.id=i.project_id where ol.order_id=o.id and ip.core_project_id is distinct from ${jobId})) as ambiguous
        from purchasing.orders o left join projects.projects p on p.id=o.project_id
        where (o.core_project_id=${jobId} or p.core_project_id=${jobId}) and o.status not in ('cancelled','declined')
      )
      select count(distinct o.id) filter(where o.status='received' and not ambiguous)::int as received,
        count(distinct o.id) filter(where o.status<>'received' and not ambiguous)::int as open,
        count(distinct o.id) filter(where o.ambiguous)::int as conflicts,
        count(distinct o.id) filter(where o.mismatch_status='open')::int as discrepancies,
        count(*) filter(where not ambiguous and o.status='received' and
          (l.placed_unit_cost_cents is null or l.received_quantity <= 0 or l.received_quantity is null))::int as missing,
        sum(l.placed_unit_cost_cents::bigint*l.received_quantity)
          filter(where not ambiguous and o.status='received' and l.received_quantity>0) as cost
      from linked o left join purchasing.order_lines l on l.order_id=o.id`),
    db.execute<{ n: number; open: number; credits: string | null; missing: number; conflicts: number }>(sql`
      with linked as (
        select r.status, r.refund_received_cents, r.refund_checked_at, r.refund_expected_cents,
          (r.order_id is not null and ol.order_id is not null and ol.order_id<>r.order_id) as different_order,
          array_remove(array[o.core_project_id, op.core_project_id, lo.core_project_id, lp.core_project_id,
            p.core_project_id, ip.core_project_id], null) as jobs
        from purchasing.returns r
        left join purchasing.order_lines ol on ol.id=r.order_line_id
        left join purchasing.orders o on o.id=r.order_id
        left join purchasing.orders lo on lo.id=ol.order_id
        left join projects.projects lp on lp.id=lo.project_id
        left join projects.projects op on op.id=o.project_id
        left join projects.projects p on p.id=r.project_id
        left join projects.items i on i.id=r.project_item_id
        left join projects.projects ip on ip.id=i.project_id
      ), relevant as (
        select *, not different_order and ${jobId}::uuid=all(jobs) as matched from linked where ${jobId}::uuid=any(jobs)
      )
      select count(*) filter(where matched)::int as n,
        count(*) filter(where not matched)::int as conflicts,
        count(*) filter(where matched and status not in ('closed','refunded'))::int as open,
        count(*) filter(where matched and status in ('closed','refunded')
          and (status='refunded' or refund_expected_cents>0 or refund_received_cents>0)
          and (refund_received_cents is null or refund_checked_at is null))::int as missing,
        sum(refund_received_cents) filter(where matched and status in ('closed','refunded') and refund_checked_at is not null) as credits
      from relevant`),
    installationLines(db, jobId),
    // These independent work queues may describe a single returned device.
    // They supply holds only. Only checked supplier refunds supply amounts.
    db.execute<{ warehouse: number; requests: number; pending: number; credits: number }>(sql`
      with service_work as (
        select r.installed_on, r.retested_on, r.credit from core.service_returns r
        join core.service_tickets t on t.id=r.ticket_id
        join core.site_equipment e on e.id=r.equipment_id
        left join core.job_handovers h on h.job_id=${jobId}
        where (t.job_id=${jobId} or e.job_id=${jobId})
          and (h.punch_complete_on is null or (t.created_at at time zone 'America/New_York')::date<=h.punch_complete_on)
      )
      select (select count(*)::int from purchasing.custody c
        join purchasing.room_requirements r on r.id=c.requirement_id
        join projects.projects p on p.id=r.project_id
        where p.core_project_id=${jobId} and c.credit_pending and r.archived_at is null) as warehouse,
      (select count(*)::int from purchasing.native_returns n
        join purchasing.order_lines l on l.id=n.order_line_id join purchasing.orders o on o.id=l.order_id
        left join projects.projects p on p.id=o.project_id
        where (o.core_project_id=${jobId} or p.core_project_id=${jobId}) and n.status not in ('closed','cancelled')) as requests,
      count(*) filter(where installed_on is null or retested_on is null)::int as pending,
      count(*) filter(where credit in ('review','pending'))::int as credits
      from service_work`),
  ]);
  const o = orders.rows[0]!, r = returns.rows[0]!, queue = followup.rows[0]!;
  return {
    receivedOrders: o.received, openOrders: o.open, unknownCosts: o.missing,
    placedCostsCents: o.cost == null || o.missing ? null : Number(o.cost),
    discrepancies: o.discrepancies, unmatchedOrders: o.conflicts + r.conflicts,
    returns: r.n, openReturns: r.open, missingCredits: r.missing,
    receivedCreditsCents: r.credits == null ? null : Number(r.credits),
    unconfirmed: lines.hasMaterialsList ? lines.rows.filter(line => !line.done).length : null,
    openWarehouseCredits: queue.warehouse, openReturnRequests: queue.requests,
    pendingReplacements: queue.pending, serviceCreditsToReview: queue.credits,
  };
}

async function laborEvidence(db: Db, jobId: string): Promise<ProfitEvidence['labor']> {
  // Actual job hours are not a cost. Today's wage is not proof of a past
  // expense, so no pay rate or individual payroll record is read.
  const [[budget], entries] = await Promise.all([
    db.select({ hours: jobBudgets.budgetHours }).from(jobBudgets).where(eq(jobBudgets.jobId, jobId)),
    db.execute<{ hours: string | null; open: number; days: number }>(sql`
      select count(*) filter(where te.clock_out_time is null)::int as open,
        count(distinct te.clock_in_time::date) filter(where te.clock_out_time is not null)::int as days,
        round(sum(greatest(0, extract(epoch from (te.clock_out_time-te.clock_in_time))/3600.0 - coalesce(te.break_minutes, 0)/60.0))
          filter(where te.clock_out_time is not null), 2) as hours
      from timeclock.projects p join timeclock.time_entries te on te.project_id=p.id
      where p.core_project_id=${jobId} and te.location_type is distinct from 'service-call'`),
  ]);
  const row = entries.rows[0]!;
  return { hours: row.hours == null ? null : Number(row.hours), openEntries: row.open, clockDays: row.days, budgetHours: budget?.hours ?? null };
}

async function privateEvidence(db: Db, jobId: string): Promise<ProfitEvidence> {
  const job = await jobOr404(db, jobId);
  const [reconciliation, labor, materials, [handover], punches, scope, billing, progress] = await Promise.all([
    reconcileJob(db, jobId, job.customerId), laborEvidence(db, jobId), materialsEvidence(db, jobId),
    db.select({ handover: jobHandovers.handoverOn, punch: jobHandovers.punchCompleteOn, revision: jobHandovers.revision })
      .from(jobHandovers).where(eq(jobHandovers.jobId, jobId)),
    db.execute<{ open: number }>(sql`select count(*)::int as open from core.job_punch_items where job_id=${jobId} and resolved_on is null`),
    handoverSite(db, jobId), reviewEvidence(db, jobId), fieldProgress(db, jobId),
  ]);
  return {
    ...reconciliation, labor, materials, handoverOn: handover?.handover ?? null,
    punchCompleteOn: handover?.punch ?? null, openPunch: punches.rows[0]!.open,
    handoverRevision: handover?.revision ?? 0,
    fieldReviewRequired: !!handover?.handover && (!scope.handed || !scope.programmed || !scope.trained
      || !!billing.installConflict || !!billing.prewireConflict || !!billing.handoverConflict
      || !billing.row?.firstInstallOn || !!billing.row.prewireReturnOn
      || billing.row.handoverOn !== handover.handover || billing.row.punchCompleteOn !== handover.punch
      || !!progress?.handoverBlockers.length),
  };
}

async function latestReview(db: Db, jobId: string) {
  const [row] = await db.select().from(jobProfitReviews).where(eq(jobProfitReviews.jobId, jobId))
    .orderBy(desc(jobProfitReviews.revision)).limit(1);
  return row;
}

// Query errors may include statement parameters. Ensure unexpected private
// review failures never reach the generic error logger with their values.
async function confidential<T>(action: () => Promise<T>): Promise<T> {
  try { return await action(); }
  catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(500, 'The private review is unavailable. Reload the job before retrying.', 'review_unavailable');
  }
}

async function recentLessons(db: Db, jobId: string | null, query = '') {
  const rows = await db.execute<{ lesson: string; reviewed: string | Date }>(sql`
    select inputs->>'lesson' as lesson, reviewed_at as reviewed from (
      select distinct on (job_id) job_id, inputs, reviewed_at, finalized
      from core.job_profit_reviews where job_id is distinct from ${jobId}::uuid order by job_id, revision desc
    ) latest where finalized and trim(inputs->>'lesson')<>''
      and strpos(lower(inputs->>'lesson'), lower(${query}::text))>0
      order by reviewed_at desc, job_id limit 5`);
  return rows.rows.map(row => ({ lesson: row.lesson, reviewedAt: new Date(row.reviewed).toISOString() }));
}

/** Only return the owner's historical guidance as verified on the stated date.
 * Never include job references or inject private lessons into shared estimates. */
export async function estimatingLessons(db: Db, p: Principal, query: string) {
  if (!await mayReviewProfit(db, p)) throw forbidden();
  return confidential(() => recentLessons(db, null, query));
}

/** Permission is checked before a job lookup, even when called outside the route. */
export async function reviewProfit(db: Db, jobId: string, p: Principal): Promise<ProfitView> {
  if (!await mayReviewProfit(db, p)) throw forbidden();
  return confidential(() => loadReview(db, jobId));
}

async function loadReview(db: Db, jobId: string): Promise<ProfitView> {
  const [evidence, stored, lessons] = await Promise.all([privateEvidence(db, jobId), latestReview(db, jobId), recentLessons(db, jobId)]);
  const inputs = stored?.inputs ?? emptyProfitInputs;
  const sourceRevision = sha256(JSON.stringify(evidence));
  const stale = !!stored && stored.sourceRevision !== sourceRevision;
  const review = profitComparison(evidence, inputs);
  return {
    jobId, evidence, inputs, review, lessons, revision: stored?.revision ?? 0,
    sourceRevision, stale, final: !!stored?.finalized && !stale && !review.gaps.length,
    lastReviewedAt: stored?.reviewedAt.toISOString() ?? null,
  };
}

export async function saveProfitReview(db: Db, jobId: string, p: Principal, input: ReviewSubmission, req: Request) {
  if (p.via !== 'session' || !await mayReviewProfit(db, p)) throw forbidden();
  await confidential(() => db.transaction(async tx => {
    await lockBillingJob(tx, jobId);
    if (!await isOperationsOwner(tx, p)) throw forbidden();
    const stored = await latestReview(tx, jobId);
    const evidence = await privateEvidence(tx, jobId);
    const sourceRevision = sha256(JSON.stringify(evidence));
    if (input.revision !== (stored?.revision ?? 0) || input.sourceRevision !== sourceRevision)
      throw conflict('Job records changed. Review the latest evidence before saving.', 'stale_review');
    const result = profitComparison(evidence, input.inputs);
    if (input.finalize && result.gaps.length) throw conflict(result.gaps.join(' '), 'incomplete_review');
    const revision = input.revision + 1;
    await tx.insert(jobProfitReviews).values({
      jobId, ownerId: p.userId, inputs: input.inputs, finalized: input.finalize, evidence, sourceRevision, revision,
    });
    await audit(tx, req, { module: 'balances', action: 'job.review_saved', entity: 'job', entityId: jobId, after: { revision } });
  }));
  return reviewProfit(db, jobId, p);
}
