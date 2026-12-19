import { and, eq, lte, sql } from 'drizzle-orm';
import { engineeringReviews as reviews, engineeringRuns as runs } from '@shared/schema/engineering';
import type { Db } from '../db';
import { registerJob } from '../platform/jobs';
import { loadPrincipal } from '../access/permissions';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { enrichManuals } from './manuals';
import { research } from './research';
import { indexLessons, readDesign, retainedAnswers, saveReview, visibility, withNotes, type Saved } from './reviews';
import { credentials, reserve } from './settings';

const match = (row: Saved) => and(eq(reviews.id, row.id), eq(reviews.revision, row.revision));
async function readCurrent(db: Db, row: Saved) {
  const actor = await loadPrincipal(db, row.authorId, 'session');
  if (!actor || visibility(actor) !== row.visibility) return null;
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
    .where(and(eq(reviews.id, id), eq(reviews.status, 'queued')))
    .returning();
  if (!row) return;
  try {
    const state = await readCurrent(db, row);
    if (!state) return await failed(db, row, 'The design or access changed. Review the current sources.');
    const context = await enrichManuals(db, withNotes(state.ctx, row.notes, row.answers));
    const apiKey = await reserve(db, row.revision);
    if (!apiKey)
      return await failed(db, row, 'Research is paused or the monthly limit was reached. Local checks remain available.');
    const { inputTokens, outputTokens, searches, ...result } = await research(context, {
      apiKey,
      signal: AbortSignal.timeout(150000),
      fetch,
    });
    const fresh = await readCurrent(db, row);
    const cfg = await credentials(db);
    const keep = fresh && cfg.enabled && cfg.apiKey === apiKey;
    await db
      .update(runs)
      .set({ inputTokens, outputTokens, searches, outcome: keep ? 'completed' : 'superseded' })
      .where(eq(runs.id, row.revision));
    if (!keep) return await failed(db, row, 'The sources or settings changed during research. Run a fresh check.');
    await db.transaction(async (tx) => {
      const [saved] = await tx
        .update(reviews)
        .set({ status: 'completed', checkedAt: new Date(), result })
        .where(and(match(row), eq(reviews.status, 'researching')))
        .returning();
      if (saved) await indexLessons(tx, saved, fresh.ctx);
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
    .where(and(eq(reviews.tenantId, PROTECH_TENANT), eq(reviews.quoteId, quoteId), eq(reviews.visibility, visibility(actor))));
  if (!existing) return;
  const state = await readDesign(db, quoteId, actor);
  const previous = state.row;
  if (!previous || state.fingerprint === previous.fingerprint) return;
  const updated = await saveReview(db, actor, state, {
    revision: state.revision,
    notes: previous.notes,
    answers: retainedAnswers(state.ctx, previous.notes, previous.answers),
    research: false,
  });
  if (updated.row?.status === 'queued') await runResearch(db, updated.row.id);
}

// Revisit saved, explicitly initiated reviews only. No scan or import of past proposals.
export async function engineeringTick(db: Db) {
  const now = new Date();
  await db
    .update(reviews)
    .set({ status: 'failed' })
    .where(and(eq(reviews.status, 'researching'), lte(reviews.nextCheck, now)));
  const [pending] = await db
    .select({ id: reviews.id })
    .from(reviews)
    .where(eq(reviews.status, 'queued'))
    .orderBy(reviews.nextCheck)
    .limit(1);
  if (pending) {
    await runResearch(db, pending.id);
    return 'Processed one queued review.';
  }
  const [due] = await db
    .select()
    .from(reviews)
    .where(and(eq(reviews.tenantId, PROTECH_TENANT), lte(reviews.nextCheck, now)))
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
  const saved = await saveReview(db, actor, state, {
    revision: state.revision,
    notes: due.notes,
    answers: retainedAnswers(state.ctx, due.notes, due.answers),
    research: false,
  });
  if (saved.row?.status === 'queued') await runResearch(db, saved.row.id);
  return 'Rechecked one revised design.';
}
registerJob({ name: 'engineering-review', schedule: '*/5 * * * *', leaseSeconds: 270, run: ({ db }) => engineeringTick(db) });
