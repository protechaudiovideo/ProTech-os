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
      (select jsonb_agg(jsonb_build_object('sku', line->'sku', 'quantity', line->'quantity', 'name',line->'name'))
       from jsonb_array_elements(case when jsonb_typeof(e.report->'items')='array' then e.report->'items' else '[]'::jsonb end) as line) as items
      from sources s join proposals.estimate_runs e on e.request_id::text=s.request and e.source_id=s.consultation
      where e.tenant_id=? and e.kind='native' and e.status='completed'
      order by s.version desc, e.started_at desc limit 1`,
    )
    .get<{ id: string; status: string; items: Parameters<typeof reducedCoverage>[0] | null }>(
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
  if (run?.status !== 'incomplete' && !needsNetwork && !reductions.length) return null;
  const identity = [tenant, quote.id, quote.rev, fingerprint, run?.id ?? 'network'];
  if (reductions.length) identity.push(...reductions);
  if (needsNetwork) identity.push(String(network.generation), checked!.version);
  const key = 'estimate-review:' + sha256Hex(JSON.stringify(identity));
  const row = await ctx.db
    .prepare(
      `
    select id, status from core.inbox_items where dedupe_key=? and handler=? and created_by_kind='system'
    and source='proposals' and (status='open' or (answered_by_id is not null and answer ~* '^resolved[[:space:]]+'))`,
    )
    .get<{ id: string; status: string }>(key, handler);
  return {
    key,
    reductions,
    inboxItemId: row?.status === 'open' ? row.id : undefined,
    status: row?.status === 'answered' ? 'reviewed' : row?.status === 'open' ? 'pending' : 'required',
  };
}

class ReviewNeeded extends Error {
  constructor(
    readonly key: string,
    readonly tenant: string,
    readonly quote: Quote,
    readonly reductions: string[],
    readonly requestedBy: string,
  ) {
    super('Estimate needs review');
  }
}

export async function requireEstimateReview(ctx: AppContext, principal: Principal, quote: Quote, fingerprint: string) {
  const review = await estimateReview(ctx, principal.tenantId, quote, fingerprint);
  if (!review || review.status === 'reviewed') return;
  const detail = review.reductions.length
    ? ' Reduced coverage since estimation — ' + review.reductions.join(', ') + '.'
    : '';
  if (principal.via !== 'session' || principal.userId === 'system')
    throw conflict(
      'Ask a proposal manager to review this incomplete estimate in ProTech OS.' + detail,
      'estimate_review',
    );
  if (review.status === 'pending')
    throw conflict(
      'Incomplete estimate. A proposal manager must resolve the flagged work in the Inbox before presentation.' +
        detail,
      'estimate_review',
    );
  throw new ReviewNeeded(review.key, principal.tenantId, quote, review.reductions, principal.userId);
}

// Wait for publication to roll back before opening the internal decision.
// No customer data or transcript excerpts enter the shared Inbox.
export async function requestEstimateReview(error: unknown): Promise<never> {
  if (!(error instanceof ReviewNeeded)) throw error;
  const detail = await openEstimateReview(error);
  throw conflict(
    detail +
      'Incomplete estimate. Resolve the flagged scope, parts and labor, then answer the review in the Inbox before presenting. Nothing was sent.',
    'estimate_review',
  );
}

export async function openEstimateReview({
  key, quote, tenant, reductions, requestedBy,
}: Pick<ReviewNeeded, 'key' | 'quote' | 'tenant' | 'reductions' | 'requestedBy'>) {
  const detail = reductions.length ? 'Reduced coverage since estimation — ' + reductions.join(', ') + '. ' : '';
  const db = getDb();
  await postInboxItem(db, {
    dedupeKey: key,
    type: 'decision',
    source: 'proposals',
    createdBy: 'Estimating',
    notify: false,
    title: `Review incomplete estimate ${quote.number} v${quote.version}`,
    body:
      detail +
      'Check Network Planner and the flagged scope, parts and labor in the saved proposal. After resolving the issues, type “Resolved” followed by what you verified. Only a proposal manager can clear this revision. This does not present or send it.',
    evidenceUrl: '/proposals/quotes/' + quote.id,
    onAnswer: handler,
    data: { quoteId: quote.id, revision: quote.rev, tenant, requestedBy },
  });
  await db.execute(sql`update core.inbox_items set status='expired', remind_at=null, updated_at=now()
    where handler=${handler} and status='open' and data->>'quoteId'=${quote.id}
    and data->>'tenant'=${tenant} and created_by_kind='system' and data->'revision' <= to_jsonb(${quote.rev}::bigint) and dedupe_key<>${key}`);
  return detail;
}

registerInboxHandler(handler, async ({ db, item, actor, answer }) => {
  if (
    item.createdByKind !== 'system' ||
    actor.kind !== 'person' ||
    !actor.id ||
    !(await usersWithAccess(db, 'proposals', 'manage')).includes(actor.id)
  )
    throw forbidden('A signed-in proposal manager must resolve the estimate.');
  if (!/^resolved\s+\S.{5,}/is.test(answer)) throw badRequest('Type “Resolved” followed by what you verified.');
  const { quoteId, tenant, revision } = item.data;
  const q = await db.execute(sql`select 1 from proposals.quotes where id=${quoteId} and tenant_id=${tenant}
    and rev=${revision} and status='open'`);
  if (!q.rows.length)
    throw badRequest(
      'The proposal changed. Review the current version and retry presentation to request a new decision.',
    );
});
