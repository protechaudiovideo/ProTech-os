import { calculateNetwork } from '@shared/network-planner';
import type { NetworkPlan } from '@shared/network-types';
import { sql } from 'drizzle-orm';
import { isLineIncluded } from '@shared/proposals/calc';
import { reducedCoverage } from './estimate-dependencies';
import type { Quote } from '@shared/proposals/schemas';
import { usersWithAccess } from '../../access/recipients';
import { getDb } from '../../db';
import { postInboxItem, registerInboxHandler } from '../../inbox/store';
import { badRequest, forbidden } from '../../lib/http';
import type { AppContext, Principal } from '../context';
import { conflict } from '../http/errors';
import { sha256Hex } from '../ids';

const handler = 'proposals.estimate-review';

function confirmsExistingHome(answer: string, otherChecks: boolean) {
  if (!otherChecks) return /^resolved existing home[.!]?$/i.test(answer.trim());
  const confirmed = /^resolved existing home\.\s+(.+)$/is.exec(answer.trim());
  return !!confirmed && confirmed[1]!.replace(/[^\p{L}\p{N}]/gu, '').length >= 6;
}

// Missing or malformed percentages cannot establish that the standard schedule
// was customized. Older clients could change installments without clearing its key.
function usesGeneratedStandard(quote: Quote, schedule: unknown) {
  if (quote.paymentTermsKey !== 'standard') return false;
  if (!Array.isArray(schedule) || !schedule.every(n => Number.isInteger(n) && n > 0 && n <= 10000) ||
      schedule.reduce((total, n) => total + n, 0) !== 10000) return true;
  return schedule.length === quote.paymentSchedule.length &&
    schedule.every((n, i) => n === quote.paymentSchedule[i]!.basisPoints);
}

// A copied draft still needs review. A new estimate supersedes its parent.
// The creation receipt covers the window before the worker links the run,
// as well as a draft reassigned to the correct client.
export async function estimateReview(ctx: AppContext, tenant: string, quote: Quote, fingerprint: string) {
  if (quote.status !== 'open') return null;
  const run = await ctx.db
    .prepare(
      `
    with recursive lineage as (
      select id, parent_quote_id, version from quotes where tenant_id=? and id=?
      union
      select q.id, q.parent_quote_id, q.version from quotes q join lineage l on l.parent_quote_id=q.id
        where q.tenant_id=?
    ), sources as (
      select l.version, r.id::text as request, r.consultation_id::text as consultation
        from lineage l join proposals.consultation_runs r on r.quote_id=l.id where r.kind='draft'
      union
      select l.version, split_part(split_part(i.request_id,':',3),'.',1),split_part(i.request_id,':',2)
        from lineage l join idempotency i on i.selected_id=l.id
        where i.tenant_id=? and i.request_id like 'cns:%' and split_part(i.request_id,':',4) in ('new','ver')
    )
    select e.id, e.report#>>'{completeness,status}' as status,
      (e.report#>'{commercial,construction}') = 'null'::jsonb as unresolved,
      e.report#>'{commercial,scheduleBps}' as schedule,
      (select jsonb_agg(jsonb_build_object('sku', line->'sku', 'quantity', line->'quantity', 'name',line->'name'))
       from jsonb_array_elements(case when jsonb_typeof(e.report->'items')='array' then e.report->'items' else '[]'::jsonb end) as line) as items
      from sources s join proposals.estimate_runs e on e.request_id::text=s.request and e.source_id=s.consultation
      where e.tenant_id=? and e.kind='native' and e.status='completed'
      order by s.version desc, e.started_at desc limit 1`,
    )
    .get<{
      id: string; status: string; unresolved: boolean | null; schedule: unknown;
      items: Parameters<typeof reducedCoverage>[0] | null;
    }>(
      tenant,
      quote.id,
      tenant,
      tenant,
      tenant,
    );
  const network = await ctx.db
    .prepare('select plan, generation, stale from core.network_plans where quote_id=? and revision=?')
    .get<{ plan: NetworkPlan; generation: number; stale: boolean }>(quote.id, quote.rev);
  const checked = network && calculateNetwork(network.plan);
  const needsNetwork = network && (network.stale || checked?.status !== 'pass');
  const reductions = reducedCoverage(
    run?.items ?? [],
    quote.lines.filter((l) => l.kind === 'equipment' && isLineIncluded(l)),
  );
  // JSON null explicitly records uncertainty. A missing field is historical.
  // A custom schedule has no terms key, even when it uses the same percentages.
  const confirmExistingHome = run?.unresolved === true && usesGeneratedStandard(quote, run.schedule);
  const otherChecks = run?.status === 'incomplete' || !!needsNetwork || reductions.length > 0;
  if (!otherChecks && !confirmExistingHome) return null;
  const identity = [tenant, quote.id, quote.rev, fingerprint, run?.id ?? 'network'];
  // A generic resolution recorded before this check cannot confirm the payment terms.
  if (confirmExistingHome) identity.push(otherChecks ? 'existing-home-and-scope' : 'existing-home');
  if (reductions.length) identity.push(...reductions);
  if (needsNetwork) identity.push(String(network.generation), checked!.version);
  const key = 'estimate-review:' + sha256Hex(JSON.stringify(identity));
  const row = await ctx.db
    .prepare(
      `
    select id, status, answer from core.inbox_items where dedupe_key=? and handler=? and created_by_kind='system'
    and source='proposals' and (status='open' or (answered_by_id is not null and answer ~* '^resolved[[:space:]]+'))`,
    )
    .get<{ id: string; status: string; answer: string | null }>(key, handler);
  const reviewed = row?.status === 'answered' &&
    (!confirmExistingHome || confirmsExistingHome(row.answer ?? '', otherChecks));
  return {
    key,
    reductions,
    confirmExistingHome,
    otherChecks,
    inboxItemId: row?.status === 'open' ? row.id : undefined,
    status: reviewed ? 'reviewed' : row?.status === 'open' ? 'pending' : 'required',
  };
}

type ReviewRequest = {
  review: NonNullable<Awaited<ReturnType<typeof estimateReview>>>;
  tenant: string;
  quote: Quote;
  requestedBy: string;
};

class ReviewNeeded extends Error {
  constructor(readonly request: ReviewRequest) {
    super('Estimate needs review');
  }
}

const constructionDirection = 'Confirm an existing home in the Inbox. For a new build, choose New construction under Scope & terms → Payment schedule and save the proposal first.';

export async function requireEstimateReview(ctx: AppContext, principal: Principal, quote: Quote, fingerprint: string) {
  const review = await estimateReview(ctx, principal.tenantId, quote, fingerprint);
  if (!review || review.status === 'reviewed') return;
  const detail = review.reductions.length
    ? ' Reduced coverage since estimation — ' + review.reductions.join(', ') + '.'
    : '';
  if (principal.via !== 'session' || principal.userId === 'system')
    throw conflict(
      'Ask a proposal manager to review this estimate in ProTech OS.' + detail,
      'estimate_review',
    );
  if (review.status === 'pending')
    throw conflict(
      (review.confirmExistingHome ? constructionDirection :
        'Incomplete estimate. A proposal manager must resolve the flagged work in the Inbox before presentation.') + detail,
      'estimate_review',
    );
  throw new ReviewNeeded({ review, tenant: principal.tenantId, quote, requestedBy: principal.userId });
}

// Wait for publication to roll back before opening the internal decision.
// No customer data or transcript excerpts enter the shared Inbox.
export async function requestEstimateReview(error: unknown): Promise<never> {
  if (!(error instanceof ReviewNeeded)) throw error;
  const detail = await openEstimateReview(error.request);
  const direction = error.request.review.confirmExistingHome ? constructionDirection :
    'Incomplete estimate. Resolve the flagged scope, parts and labor, then answer the review in the Inbox before presenting.';
  throw conflict(detail + direction + ' Nothing was sent.', 'estimate_review');
}

export async function openEstimateReview({ review, quote, tenant, requestedBy }: ReviewRequest) {
  const { key, reductions, confirmExistingHome, otherChecks } = review;
  const detail = reductions.length ? 'Reduced coverage since estimation — ' + reductions.join(', ') + '. ' : '';
  const checks = otherChecks ? 'Check Network Planner and the flagged scope, parts and labor in the saved proposal. ' : '';
  const instructions = confirmExistingHome
    ? 'The estimate used existing-home payments without confirming the construction type. ' +
      'For a new build, choose New construction under Scope & terms → Payment schedule and save the proposal first. ' +
      (otherChecks
        ? 'For an existing home, type “Resolved existing home.” Then add a sentence about what you verified for the other checks. '
        : 'For an existing home, type only “Resolved existing home”. ')
    : 'After resolving the issues, type “Resolved” followed by what you verified. ';
  const db = getDb();
  await postInboxItem(db, {
    dedupeKey: key,
    type: 'decision',
    source: 'proposals',
    createdBy: 'Estimating',
    notify: false,
    title: (confirmExistingHome ? 'Check payment terms for ' : 'Review incomplete estimate ') + quote.number + ' v' + quote.version,
    body: detail + checks + instructions +
      'Only a proposal manager can clear this revision. This does not present or send it.',
    evidenceUrl: '/proposals/quotes/' + quote.id,
    onAnswer: handler,
    data: { quoteId: quote.id, revision: quote.rev, tenant, requestedBy, ...(confirmExistingHome && { confirmExistingHome, otherChecks }) },
  });
  await db.execute(sql`update core.inbox_items set status='expired', remind_at=null, updated_at=now()
    where handler=${handler} and status='open' and data->>'quoteId'=${quote.id}
    and data->>'tenant'=${tenant} and created_by_kind='system' and data->'revision' <= to_jsonb(${quote.rev}::bigint) and dedupe_key<>${key}`);
  return detail;
}

// A corrected schedule may remove the need to answer the previous card.
// Run inside the presentation transaction so a failed release leaves it open.
export async function expireConstructionReview(ctx: AppContext, tenant: string, quote: Quote) {
  await ctx.db.prepare(`
    update core.inbox_items set status='expired', remind_at=null, updated_at=now()
    where handler=? and source='proposals' and type='decision' and created_by_kind='system' and status='open'
      and data->'confirmExistingHome'='true'::jsonb and data->>'tenant'=? and data->>'quoteId'=?
      and data->'revision' <= to_jsonb(?::bigint)
  `).run(handler, tenant, quote.id, quote.rev);
}

registerInboxHandler(handler, async ({ db, item, actor, answer, req }) => {
  const construction = item.data.confirmExistingHome === true;
  if (
    item.createdByKind !== 'system' ||
    actor.kind !== 'person' ||
    !actor.id ||
    (construction && (req?.principal?.via !== 'session' || req.principal.userId !== actor.id)) ||
    !(await usersWithAccess(db, 'proposals', 'manage')).includes(actor.id)
  )
    throw forbidden('A signed-in proposal manager must resolve the estimate.');
  if (construction && !confirmsExistingHome(answer, item.data.otherChecks === true))
    throw badRequest(item.data.otherChecks
      ? 'Type “Resolved existing home.” Then add a sentence about what you verified for the other checks.'
      : 'Type only “Resolved existing home” to confirm. For a new build, change Payment schedule first.');
  if (!/^resolved\s+\S.{5,}/is.test(answer)) throw badRequest('Type “Resolved” followed by what you verified.');
  const { quoteId, tenant, revision } = item.data;
  if (construction) {
    // Client, company or engineering details can change without a quote edit.
    // Recheck the exact current decision, including its document fingerprint.
    const { os } = await import('../os/context');
    const { listPublications } = await import('../services/publications');
    const { ctx, tenantId } = await os();
    const current = tenantId === tenant && typeof quoteId === 'string'
      ? await listPublications(ctx, tenantId, quoteId, false, true) : null;
    if (current?.reviewInboxItemId !== item.id || !current.confirmExistingHome)
      throw badRequest('The proposal changed. Review the current payment terms before answering.');
    return;
  }
  const q = await db.execute(sql`select 1 from proposals.quotes where id=${quoteId} and tenant_id=${tenant}
    and rev=${revision} and status='open'`);
  if (!q.rows.length)
    throw badRequest(
      'The proposal changed. Review the current version and retry presentation to request a new decision.',
    );
});
