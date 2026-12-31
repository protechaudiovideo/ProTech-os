import { collectProductSpecs } from '../catalog-specs/worker';
import { catalogResearch } from './catalog-research';
import { inquiryTick } from './inquiries';
import { benchTick } from './bench-sync';
import { observationTick } from './observations';
import { and, eq, lte, or, sql } from 'drizzle-orm';
import { engineeringReviews as reviews, engineeringRuns as runs } from '@shared/schema/engineering';
import type { Db } from '../db';
import { inboxItems } from '@shared/schema/inbox';
import { expireInboxItems } from '../inbox/store';
import { registerJob } from '../platform/jobs';
import { loadPrincipal } from '../access/permissions';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { enrichManuals } from './manuals';
import { notify } from '../platform/notifications';
import { recordUsage } from './usage';
import { research, prepareResearch } from './research';
import { indexLessons, readDesign, retainedAnswers, saveReview, visibility, withNotes, type Saved } from './reviews';
import { credentials, reserveReview, environment } from './settings';

const match = (row: Saved) => and(eq(reviews.id, row.id), eq(reviews.revision, row.revision));
async function readCurrent(db: Db, row: Saved) {
  const actor = await loadPrincipal(db, row.authorId, 'session');
  if (!actor || !['edit', 'manage'].includes(actor.access.proposals) || visibility(actor) !== row.visibility)
    return null;
  const state = await readDesign(db, row.quoteId, actor);
  if (state.row?.revision !== row.revision || state.fingerprint !== row.fingerprint) return null;
  return state;
}
async function failed(db: Db, row: Saved, reason: string) {
  await db
    .update(reviews)
    .set({
      status: 'failed',
      result: { ...row.result, warnings: [...row.result.warnings, reason] },
      nextCheck: new Date(Date.now() + 3600000),
    })
    .where(and(match(row), eq(reviews.status, 'researching')));
}

// The immediate request and scheduler compete for the same revision. Each reservation
// can pay for one run. An interrupted call must be explicitly retried with a new ID.
export async function runResearch(db: Db, id: string) {
  const [row] = await db
    .update(reviews)
    .set({ status: 'researching', checkedAt: new Date(), nextCheck: new Date(Date.now() + 300000) })
    .where(
      and(
        eq(reviews.id, id),
        eq(reviews.status, 'queued'),
        or(eq(reviews.automaticRun, false), lte(reviews.nextCheck, new Date())),
      ),
    )
    .returning();
  if (!row) return;
  try {
    const state = await readCurrent(db, row);
    if (!state) return await failed(db, row, 'The design or access changed. Review the current sources.');
    const context = await enrichManuals(db, withNotes(state.ctx, row.notes, row.answers));
    const plan = await prepareResearch(db, context, row.forceResearch);
    const reservation = plan.needsRequest ? await reserveReview(db, row.revision, row, plan.reused) : null;
    if (reservation?.pending) {
      await notify(db, {
        userIds: [reservation.pending],
        module: 'proposals',
        kind: 'engineering.allowance',
        title: 'Approve an extra Engineering review?',
        body: 'The monthly allowance is used up. Local checks are ready. Review the request before OpenAI runs.',
        url: '/proposals/engineering',
        dedupeKey: 'engineering.allowance:' + row.revision,
      }).catch(() => console.error('Could not deliver Engineering approval notification'));
      return;
    }
    const apiKey = reservation?.apiKey;
    if (plan.needsRequest && !apiKey)
      return await failed(db, row, 'Research is paused or the allowance changed. Local checks remain available.');
    const { inputTokens, outputTokens, searches, ...result } = await research(context, {
      apiKey: apiKey ?? '',
      plan,
      signal: AbortSignal.timeout(150000),
      fetch: apiKey
        ? fetch
        : async () => {
            throw new Error('Missing reservation.');
          },
      onUsage: (delta) => recordUsage(db, row.revision, delta),
    });
    const fresh = await readCurrent(db, row);
    const cfg = await credentials(db);
    const keep = fresh && (!apiKey || (cfg.enabled && cfg.apiKey === apiKey));
    if (apiKey) {
      await db
        .update(runs)
        .set({ incomplete: false, outcome: keep ? 'completed' : 'superseded' })
        .where(eq(runs.id, row.revision));
    }
    if (!keep) return await failed(db, row, 'The sources or settings changed during research. Run a fresh check.');
    await db.transaction(async (tx) => {
      const [saved] = await tx
        .update(reviews)
        .set({ status: 'completed', checkedAt: new Date(), result })
        .where(and(match(row), eq(reviews.status, 'researching')))
        .returning();
      if (!saved) return;
      await indexLessons(tx, saved, fresh.ctx);
      if (!plan.needsRequest && plan.reused > 0) {
        await tx.insert(runs).values({
          id: row.revision,
          quoteId: row.quoteId,
          model: 'local-cache',
          environment: environment(),
          inputTokens,
          outputTokens,
          searches,
          costMicros: 0,
          incomplete: false,
          reused: plan.reused,
          outcome: 'reused',
        });
      }
    });
  } catch {
    await db.update(runs).set({ outcome: 'failed' }).where(eq(runs.id, row.revision));
    await failed(db, row, 'Research could not finish. Check the connection, then retry. Use the local checks only.');
  }
}

export function deferResearch(db: Db, id: string) {
  defer(runResearch(db, id));
}
function defer(work: Promise<void>) {
  const task = work.catch(() => console.error('Engineering research interrupted'));
  const ctx = (globalThis as unknown as Record<symbol, { get?: () => { waitUntil?: (p: Promise<void>) => void } }>)[
    Symbol.for('@vercel/request-context')
  ]?.get?.();
  ctx?.waitUntil?.(task);
}

// A saved proposal can change while someone is researching it. Saving a quote
// never waits for a model call. The scheduler also reconciles changes from other tools.
export function onProposalSaved(db: Db, quoteId: string, actorId: string) {
  defer(refreshAfterSave(db, quoteId, actorId));
}
export async function refreshAfterSave(db: Db, quoteId: string, actorId: string) {
  const actor = await loadPrincipal(db, actorId, 'session');
  if (!actor || !['edit', 'manage'].includes(actor.access.proposals)) return;
  const [existing] = await db
    .select({ id: reviews.id })
    .from(reviews)
    .where(
      and(
        eq(reviews.tenantId, PROTECH_TENANT),
        eq(reviews.quoteId, quoteId),
        eq(reviews.visibility, visibility(actor)),
      ),
    );
  if (!existing) return;
  const state = await readDesign(db, quoteId, actor);
  const previous = state.row;
  if (!previous || state.fingerprint === previous.fingerprint) return;
  await saveReview(db, actor, state, {
    revision: state.revision,
    notes: previous.notes,
    answers: retainedAnswers(state.ctx, previous.notes, previous.answers),
    research: false,
  });
}

// Revisit saved, explicitly initiated reviews only. No scan or import of past proposals.
export async function engineeringTick(db: Db) {
  // Keep the shared scheduled job, but a mailbox or equipment lookup failure
  // must not prevent a paid review from being recorded or a receipt from activating.
  const [review, ...other] = await Promise.allSettled([
    reviewTick(db),
    benchTick(db),
    observationTick(db),
    inquiryTick(db),
    process.env.VERCEL_ENV === 'production' && new Date().getUTCHours() === 0
      ? catalogResearch(db,new Date(),fetch) : Promise.resolve(),
    process.env.VERCEL_ENV === 'production' ? collectProductSpecs(db) : Promise.resolve(),
  ]);
  if (review.status === 'rejected') throw review.reason;
  const failed = ['equipment tests', 'equipment reports', 'supplier inquiries', 'catalog research', 'manufacturer specifications'].filter(
    (_, i) => other[i].status === 'rejected',
  );
  if (failed.length) throw new Error('Engineering could not refresh ' + failed.join(', ') + '.');
  return review.value;
}
async function reviewTick(db: Db) {
  // A draft edit invalidates outstanding requests for the old equipment and totals.
  await expireInboxItems(
    db,
    sql`${inboxItems.handler}='engineering.review' and exists (
    select 1 from core.engineering_decisions d join proposals.quotes q on q.id=d.quote_id
    where d.action='request' and q.rev<>d.quote_rev and ${inboxItems.dedupeKey}='engineering.correction:' || (d.preview->>'id')
  )`,
    'The proposal changed. Review the latest design in Engineering.',
  );
  const now = new Date();
  await db
    .update(reviews)
    .set({ status: 'failed' })
    .where(and(eq(reviews.status, 'researching'), lte(reviews.nextCheck, now)));
  const [pending] = await db
    .select({ id: reviews.id })
    .from(reviews)
    .where(and(eq(reviews.status, 'queued'), lte(reviews.nextCheck, now)))
    .orderBy(reviews.nextCheck)
    .limit(1);
  if (pending) {
    await runResearch(db, pending.id);
    return 'Processed one queued review.';
  }
  const [due] = await db
    .select()
    .from(reviews)
    .where(
      and(
        eq(reviews.tenantId, PROTECH_TENANT),
        sql`${reviews.status} not in ('queued','researching')`,
        lte(reviews.nextCheck, now),
      ),
    )
    .orderBy(
      sql`case when exists (select 1 from proposals.quotes q where q.id=${reviews.quoteId}
      and q.rev<>${reviews.quoteRev}) then 0 else 1 end`,
      reviews.nextCheck,
    )
    .limit(1);
  if (!due) return 'No checks due.';
  await db
    .update(reviews)
    .set({ nextCheck: new Date(Date.now() + 3600000) })
    .where(match(due));
  const actor = await loadPrincipal(db, due.authorId, 'session');
  if (!actor || visibility(actor) !== due.visibility || !['edit', 'manage'].includes(actor.access.proposals))
    return 'Access changed.';
  const state = await readDesign(db, due.quoteId, actor);
  if (state.row?.revision !== due.revision) return 'Review replaced.';
  if (state.fingerprint === due.fingerprint) {
    if (due.quoteRev !== state.ctx.quoteRevision)
      await db.update(reviews).set({ quoteRev: state.ctx.quoteRevision }).where(match(due));
    return 'No design changes.';
  }
  await saveReview(db, actor, state, {
    revision: state.revision,
    notes: due.notes,
    answers: retainedAnswers(state.ctx, due.notes, due.answers),
    research: false,
  });

  return 'Rechecked one revised design.';
}
registerJob({
  name: 'engineering-review',
  schedule: '*/5 * * * *',
  leaseSeconds: 270,
  run: ({ db }) => engineeringTick(db),
});
