// D-Tools connection, sync and the matching review list (Customers "manage"), plus the timeline
// import that history from Notion and other sources comes in through (Customers "edit").
import { Router } from 'express';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { customers, matchReviews, products, projects, syncRuns } from '@shared/schema';
import type { Db } from '../db';
import { badRequest, conflict, notFound, parseBody, uuidParam } from '../lib/http';
import { currentPrincipal, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import { dtools, dtoolsConfigured, DToolsError } from '../integrations/dtools';
import { runJob } from '../platform/jobs';
import { lastDToolsRun, runDToolsSync } from './dtools-sync';
import { matchCustomer } from './matching';
import { addTimeline, TIMELINE_KINDS } from './timeline';

export const importEvent = z.object({
  sourceRef: z.string().trim().min(1).max(200),
  kind: z.enum(TIMELINE_KINDS),
  occurredAt: z.string().datetime({ offset: true }),
  title: z.string().trim().min(1).max(300),
  body: z.string().max(50_000).optional().nullable(),
  customerId: z.string().uuid().optional(),
  match: z.object({ email: z.string().max(254).optional().nullable(), phone: z.string().max(40).optional().nullable(), name: z.string().max(200).optional().nullable(), address1: z.string().max(200).optional().nullable() }).optional(),
});
export const importBody = z.object({ source: z.string().trim().regex(/^[a-z0-9-]{2,40}$/, 'Use lowercase letters, numbers and dashes'), events: z.array(importEvent).min(1).max(500) });

/** Timeline import: matched events are added; the rest wait on the review list (plan §3). */
export async function importTimeline(db: Db, input: z.infer<typeof importBody>, actorUserId: string | null) {
  const counts = { added: 0, alreadyThere: 0, toReview: 0 };
  for (const e of input.events) {
    let customerId = e.customerId;
    let candidates: string[] = [];
    if (!customerId && e.match) {
      const m = await matchCustomer(db, e.match);
      if (m.status === 'matched') customerId = m.customerId;
      if (m.status === 'several') candidates = m.candidateIds;
    }
    if (customerId) {
      const row = await addTimeline(db, { customerId, kind: e.kind, title: e.title, body: e.body, occurredAt: new Date(e.occurredAt), module: `import:${input.source}`, sourceRef: e.sourceRef, actorUserId });
      if (row) counts.added++;
      else counts.alreadyThere++;
    } else {
      const inserted = await db
        .insert(matchReviews)
        .values({
          source: `import:${input.source}`, sourceRef: e.sourceRef, label: e.title, reason: candidates.length ? 'several_matches' : 'no_match',
          details: { match: e.match ?? null, candidateIds: candidates }, payload: { kind: e.kind, title: e.title, body: e.body ?? null, occurredAt: e.occurredAt },
        })
        .onConflictDoNothing()
        .returning({ id: matchReviews.id });
      if (inserted.length) counts.toReview++;
      else counts.alreadyThere++;
    }
  }
  return counts;
}

export function crmAdminRoutes(db: Db) {
  const r = Router();
  const manage = requireModule('crm', 'manage');
  const edit = requireModule('crm', 'edit');

  r.get('/dtools/status', manage, async (_req, res) => {
    const [[c], [p], [pr], last, recent] = await Promise.all([
      db.select({ n: sql<number>`count(*)::int` }).from(customers).where(isNotNull(customers.dtoolsId)),
      db.select({ n: sql<number>`count(*)::int` }).from(projects).where(isNotNull(projects.dtoolsId)),
      db.select({ n: sql<number>`count(*)::int` }).from(products).where(isNotNull(products.dtoolsId)),
      lastDToolsRun(db),
      db.select().from(syncRuns).where(eq(syncRuns.source, 'dtools')).orderBy(desc(syncRuns.startedAt)).limit(10),
    ]);
    res.json({ configured: dtoolsConfigured(), imported: { customers: c?.n ?? 0, projects: p?.n ?? 0, products: pr?.n ?? 0 }, lastRun: last, recentRuns: recent });
  });

  // Reads one page of each list to prove the key works. Nothing is written anywhere.
  r.post('/dtools/test', manage, async (_req, res) => {
    if (!dtoolsConfigured()) throw badRequest('Add DTOOLS_API_KEY and DTOOLS_BASIC_AUTH in Vercel first.', 'not_configured');
    try {
      const [c, p, pr] = await Promise.all([dtools.clients(1), dtools.projects(1), dtools.products(1)]);
      res.json({ ok: true, totals: { customers: c.total, projects: p.total, products: pr.total } });
    } catch (err) {
      const status = err instanceof DToolsError ? err.status : 0;
      res.json({ ok: false, status, error: err instanceof Error ? err.message : String(err) });
    }
  });

  r.post('/dtools/sync', manage, async (req, res) => {
    if (!dtoolsConfigured()) throw badRequest('Add DTOOLS_API_KEY and DTOOLS_BASIC_AUTH in Vercel first.', 'not_configured');
    const [running] = await db.select({ id: syncRuns.id }).from(syncRuns).where(and(eq(syncRuns.source, 'dtools'), eq(syncRuns.status, 'running'), sql`${syncRuns.startedAt} > now() - interval '10 minutes'`));
    if (running) throw conflict('A D-Tools sync is already running.', 'sync_running');
    const p = currentPrincipal(req);
    const result = await runDToolsSync(db, { trigger: 'manual', startedById: p.userId });
    await audit(db, req, { module: 'crm', action: 'dtools.sync', after: result.counts });
    res.json(result);
  });

  // ---------- Review list ----------

  r.get('/reviews', manage, async (req, res) => {
    const status = z.enum(['pending', 'resolved', 'dismissed', 'all']).default('pending').parse(req.query.status || undefined);
    const rows = await db.select().from(matchReviews).where(status === 'all' ? undefined : eq(matchReviews.status, status)).orderBy(desc(matchReviews.createdAt)).limit(500);
    const ids = [...new Set(rows.flatMap((r) => [...((r.details as { customerIds?: string[]; candidateIds?: string[] } | null)?.customerIds ?? []), ...((r.details as { candidateIds?: string[] } | null)?.candidateIds ?? [])]))];
    const people = ids.length ? await db.select({ id: customers.id, name: customers.displayName, email: customers.email, phone: customers.phone, source: customers.source }).from(customers).where(inArray(customers.id, ids)) : [];
    const [counts] = await db.select({
      pending: sql<number>`count(*) filter (where status = 'pending')::int`, resolved: sql<number>`count(*) filter (where status = 'resolved')::int`, dismissed: sql<number>`count(*) filter (where status = 'dismissed')::int`,
    }).from(matchReviews);
    res.json({ items: rows, customers: people, counts });
  });

  /** For an import row: attach it to a customer (adds the timeline event). For a duplicate: mark it handled. */
  r.post('/reviews/:id/resolve', manage, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const { customerId } = parseBody(z.object({ customerId: z.string().uuid().optional() }), req);
    const [row] = await db.select().from(matchReviews).where(eq(matchReviews.id, id));
    if (!row) throw notFound();
    if (row.status !== 'pending') throw conflict('Already handled.');
    const p = currentPrincipal(req);
    if (row.source.startsWith('import:')) {
      if (!customerId) throw badRequest('Pick the customer this belongs to.');
      const payload = row.payload as { kind: (typeof TIMELINE_KINDS)[number]; title: string; body: string | null; occurredAt: string };
      await addTimeline(db, { customerId, kind: payload.kind, title: payload.title, body: payload.body, occurredAt: new Date(payload.occurredAt), module: row.source, sourceRef: row.sourceRef, actorUserId: p.userId });
    }
    await db.update(matchReviews).set({ status: 'resolved', resolvedCustomerId: customerId ?? null, resolvedById: p.userId, resolvedAt: new Date() }).where(eq(matchReviews.id, id));
    await audit(db, req, { module: 'crm', action: 'review.resolved', entity: 'match_review', entityId: id, after: { customerId } });
    res.json({ ok: true });
  });

  r.post('/reviews/:id/dismiss', manage, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const p = currentPrincipal(req);
    const [row] = await db.update(matchReviews).set({ status: 'dismissed', resolvedById: p.userId, resolvedAt: new Date() }).where(and(eq(matchReviews.id, id), eq(matchReviews.status, 'pending'))).returning();
    if (!row) throw notFound();
    await audit(db, req, { module: 'crm', action: 'review.dismissed', entity: 'match_review', entityId: id });
    res.json({ ok: true });
  });

  // ---------- Timeline import ----------

  r.post('/timeline/import', edit, async (req, res) => {
    const body = parseBody(importBody, req);
    const p = currentPrincipal(req);
    const [run] = await db.insert(syncRuns).values({ source: `import:${body.source}`, trigger: p.via === 'token' ? 'bot' : 'manual', startedById: p.userId }).returning();
    const counts = await importTimeline(db, body, p.userId);
    await db.update(syncRuns).set({ finishedAt: new Date(), status: 'ok', counts }).where(eq(syncRuns.id, run!.id));
    await audit(db, req, { module: 'crm', action: 'timeline.import', after: { source: body.source, events: body.events.length, ...counts } });
    res.json(counts);
  });

  // Lets an admin run the hourly D-Tools job's lease-protected path by hand (same code as the schedule).
  r.post('/dtools/run-job', manage, async (_req, res) => {
    res.json(await runJob(db, 'dtools-sync'));
  });

  return r;
}
