// D-Tools connection, sync and the matching review list (Customers "manage"), plus the timeline
// import that history from Notion and other sources comes in through (Customers "edit").
import { Router } from 'express';
import { and, desc, eq, inArray, isNotNull, isNull, notLike, sql } from 'drizzle-orm';
import { z } from 'zod';
import { customerLinks, customers, leads, matchReviews, products, projects, syncRuns, timelineEvents } from '@shared/schema';
import type { Db } from '../db';
import { badRequest, conflict, notFound, parseBody, uuidParam } from '../lib/http';
import { currentPrincipal, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import { dtools, dtoolsConfigured, DToolsError } from '../integrations/dtools';
import { runJob } from '../platform/jobs';
import { lastDToolsRun, runDToolsSync } from './dtools-sync';
import { CUT_OVER_MESSAGE, getCutover, isDToolsCutOver } from '../datamove/dtools/cutover';
import { matchCustomer, sameAddressCustomers, sameNameCustomers, type MatchResult } from './matching';
import { visibleCustomer } from './visible';
import { addTimeline, TIMELINE_KINDS } from './timeline';
import { JOB_LINK_REVIEW_PREFIX } from '@shared/job-links';

export const importEvent = z.object({
  sourceRef: z.string().trim().min(1).max(200),
  kind: z.enum(TIMELINE_KINDS),
  occurredAt: z.string().datetime({ offset: true }),
  title: z.string().trim().min(1).max(300),
  body: z.string().max(50_000).optional().nullable(),
  customerId: z.string().uuid().optional(),
  match: z.object({ email: z.string().max(254).optional().nullable(), phone: z.string().max(40).optional().nullable(), name: z.string().max(200).optional().nullable(), address1: z.string().max(200).optional().nullable() }).optional(),
  /** Events from one source record (e.g. one Notion client profile) share one review item. */
  group: z.string().trim().min(1).max(200).optional(),
  groupLabel: z.string().trim().min(1).max(300).optional(),
});
export const importBody = z.object({ source: z.string().trim().regex(/^[a-z0-9-]{2,40}$/, 'Use lowercase letters, numbers and dashes'), events: z.array(importEvent).min(1).max(500) });

type ImportEvent = z.infer<typeof importEvent>;
type StoredEvent = { sourceRef: string; kind: (typeof TIMELINE_KINDS)[number]; title: string; body: string | null; occurredAt: string };
const stored = (e: ImportEvent): StoredEvent => ({ sourceRef: e.sourceRef, kind: e.kind, title: e.title, body: e.body ?? null, occurredAt: e.occurredAt });

async function addImported(db: Db, source: string, customerId: string, e: StoredEvent, actorUserId: string | null) {
  return addTimeline(db, { customerId, kind: e.kind, title: e.title, body: e.body, occurredAt: new Date(e.occurredAt), module: source, sourceRef: e.sourceRef, actorUserId });
}

/**
 * Timeline import (plan §3). Matched events are added. The rest wait on the review list, one item
 * per source record; once Ben picks the customer there, later imports of that record go straight
 * to that customer, and a dismissed record is skipped. Safe to run again.
 */
export async function importTimeline(db: Db, input: z.infer<typeof importBody>, actorUserId: string | null) {
  const source = `import:${input.source}`;
  const counts = { added: 0, alreadyThere: 0, toReview: 0, skipped: 0 };
  const matchCache = new Map<string, MatchResult>();
  for (const e of input.events) {
    const reviewRef = e.group ?? e.sourceRef;
    let customerId = e.customerId;
    let candidates: string[] = [];
    let reason = 'no_match';
    let review: typeof matchReviews.$inferSelect | undefined;
    if (!customerId) [review] = await db.select().from(matchReviews).where(and(eq(matchReviews.source, source), eq(matchReviews.sourceRef, reviewRef)));
    if (!customerId && review?.status === 'dismissed') {
      counts.skipped++;
      continue;
    }
    if (!customerId && review?.status === 'resolved' && review.resolvedCustomerId) customerId = review.resolvedCustomerId;
    if (!customerId && e.match) {
      const key = JSON.stringify(e.match);
      const m = matchCache.get(key) ?? (await matchCustomer(db, e.match));
      matchCache.set(key, m);
      if (m.status === 'matched') customerId = m.customerId;
      else if (m.status === 'several') [candidates, reason] = [m.candidateIds, 'several_matches'];
      else {
        // Same name, or same address under another name (a business filed under its owner):
        // offered as suggestions, never linked automatically.
        const byName = await sameNameCustomers(db, e.match.name);
        const byAddress = await sameAddressCustomers(db, e.match.address1);
        candidates = [...new Set([...byName, ...byAddress])];
        if (byName.length) reason = 'same_name_only';
        else if (byAddress.length) reason = 'same_address_only';
      }
    }
    if (customerId) {
      if (await addImported(db, source, customerId, stored(e), actorUserId)) counts.added++;
      else counts.alreadyThere++;
      continue;
    }
    if (review) {
      const events = ((review.payload as { events?: StoredEvent[] } | null)?.events ?? []);
      if (events.some((x) => x.sourceRef === e.sourceRef)) counts.alreadyThere++;
      else {
        await db.update(matchReviews).set({ payload: { events: [...events, stored(e)] } }).where(eq(matchReviews.id, review.id));
        counts.toReview++;
      }
      continue;
    }
    await db.insert(matchReviews).values({
      source, sourceRef: reviewRef, label: e.groupLabel ?? e.title,
      reason,
      details: { match: e.match ?? null, candidateIds: candidates }, payload: { events: [stored(e)] },
    });
    counts.toReview++;
  }
  return counts;
}

/** Folds duplicate D-Tools records into the one kept: its leads, projects and history move over. */
async function foldInto(db: Db, keepId: string, otherIds: string[], actorUserId: string) {
  await db.transaction(async (tx) => {
    const others = await tx.select().from(customers).where(inArray(customers.id, otherIds));
    for (const o of others) {
      await tx.update(leads).set({ customerId: keepId }).where(eq(leads.customerId, o.id));
      await tx.update(projects).set({ customerId: keepId }).where(eq(projects.customerId, o.id));
      await tx.update(timelineEvents).set({ customerId: keepId }).where(eq(timelineEvents.customerId, o.id));
      await tx.update(customerLinks).set({ revokedAt: new Date() }).where(and(eq(customerLinks.customerId, o.id), isNull(customerLinks.revokedAt)));
      await tx.update(customers).set({ mergedIntoId: keepId, updatedById: actorUserId, updatedAt: new Date() }).where(eq(customers.id, o.id));
      if (o.notes?.trim()) {
        await tx.update(customers).set({ notes: sql`concat_ws(E'\n\n', ${customers.notes}, ${`From the duplicate record ${o.number ?? o.displayName}: ${o.notes}`})` }).where(eq(customers.id, keepId));
      }
    }
    // Customers already folded into a record that is now folded point at the kept one.
    await tx.update(customers).set({ mergedIntoId: keepId }).where(inArray(customers.mergedIntoId, otherIds));
  });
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
    const cut = await getCutover(db);
    res.json({
      configured: dtoolsConfigured(), imported: { customers: c?.n ?? 0, projects: p?.n ?? 0, products: pr?.n ?? 0 }, lastRun: last, recentRuns: recent,
      cutOver: cut?.active ? { at: cut.cutAt, by: cut.cutByName } : null,
    });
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
    if (await isDToolsCutOver(db)) throw conflict(CUT_OVER_MESSAGE, 'cut_over');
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
    // Job-link items (records not yet attached to a job) have their own Link review page (SPN-004).
    const notJobLink = notLike(matchReviews.source, `${JOB_LINK_REVIEW_PREFIX}%`);
    const rows = await db.select().from(matchReviews).where(status === 'all' ? notJobLink : and(eq(matchReviews.status, status), notJobLink)).orderBy(desc(matchReviews.createdAt)).limit(500);
    const ids = [...new Set(rows.flatMap((r) => [...((r.details as { customerIds?: string[]; candidateIds?: string[] } | null)?.customerIds ?? []), ...((r.details as { candidateIds?: string[] } | null)?.candidateIds ?? [])]))];
    const resolvedIds = rows.map((r) => r.resolvedCustomerId).filter((x): x is string => Boolean(x));
    const allIds = [...new Set([...ids, ...resolvedIds])];
    const people = allIds.length
      ? await db.select({
          id: customers.id, name: customers.displayName, number: customers.number, email: customers.email, phone: customers.phone, source: customers.source,
          mergedIntoId: customers.mergedIntoId, removedAt: customers.removedAt,
          projects: sql<number>`(select count(*)::int from core.projects pr where pr.customer_id = "customers"."id")`,
        }).from(customers).where(inArray(customers.id, allIds))
      : [];
    const [counts] = await db.select({
      pending: sql<number>`count(*) filter (where status = 'pending')::int`, resolved: sql<number>`count(*) filter (where status = 'resolved')::int`, dismissed: sql<number>`count(*) filter (where status = 'dismissed')::int`,
    }).from(matchReviews).where(notJobLink);
    res.json({ items: rows, customers: people, counts });
  });

  /**
   * Import item: attach it to a customer (its timeline events are added).
   * Possible duplicate: "different" (nothing changes), "same_person" (the others fold into
   * keepCustomerId) or "removed" (removeCustomerIds are hidden from ProTech OS; D-Tools is untouched).
   */
  r.post('/reviews/:id/resolve', manage, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(
      z.object({
        customerId: z.string().uuid().optional(),
        outcome: z.enum(['different', 'same_person', 'removed']).optional(),
        keepCustomerId: z.string().uuid().optional(),
        removeCustomerIds: z.array(z.string().uuid()).min(1).optional(),
      }),
      req,
    );
    const [row] = await db.select().from(matchReviews).where(eq(matchReviews.id, id));
    if (!row || row.source.startsWith(JOB_LINK_REVIEW_PREFIX)) throw notFound();
    if (row.status !== 'pending') throw conflict('Already handled.');
    const p = currentPrincipal(req);
    let outcome: string;
    let resolvedCustomerId: string | null = null;
    if (row.source.startsWith('import:')) {
      if (!body.customerId) throw badRequest('Pick the customer this belongs to.');
      const [c] = await db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, body.customerId), visibleCustomer()));
      if (!c) throw badRequest('That customer does not exist.');
      const payload = row.payload as { events?: StoredEvent[] } | null;
      for (const e of payload?.events ?? []) await addImported(db, row.source, body.customerId, e, p.userId);
      outcome = 'attached';
      resolvedCustomerId = body.customerId;
    } else {
      const group: string[] = (row.details as { customerIds?: string[] } | null)?.customerIds ?? [];
      outcome = body.outcome ?? 'different';
      if (outcome === 'same_person') {
        if (!body.keepCustomerId || !group.includes(body.keepCustomerId)) throw badRequest('Pick which record to keep.');
        await foldInto(db, body.keepCustomerId, group.filter((g) => g !== body.keepCustomerId), p.userId);
        const folded = await db.select({ number: customers.number, name: customers.displayName }).from(customers).where(inArray(customers.id, group.filter((g) => g !== body.keepCustomerId)));
        await addTimeline(db, { customerId: body.keepCustomerId, kind: 'note', title: `Duplicate D-Tools record ${folded.map((f) => f.number ?? f.name).join(', ')} folded into this customer (same person)`, actorUserId: p.userId });
        resolvedCustomerId = body.keepCustomerId;
      }
      if (outcome === 'removed') {
        const ids = body.removeCustomerIds ?? [];
        if (!ids.length || ids.some((r) => !group.includes(r))) throw badRequest('Pick the record to remove.');
        await db.update(customers).set({ removedAt: new Date(), updatedById: p.userId, updatedAt: new Date() }).where(inArray(customers.id, ids));
      }
    }
    await db.update(matchReviews).set({ status: 'resolved', outcome, resolvedCustomerId, resolvedById: p.userId, resolvedAt: new Date() }).where(eq(matchReviews.id, id));
    await audit(db, req, { module: 'crm', action: `review.${outcome}`, entity: 'match_review', entityId: id, after: body });
    res.json({ ok: true, outcome });
  });

  /** Puts a folded or removed customer back. */
  r.post('/customers/:id/restore', manage, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const p = currentPrincipal(req);
    const [row] = await db.update(customers).set({ mergedIntoId: null, removedAt: null, updatedById: p.userId, updatedAt: new Date() }).where(eq(customers.id, id)).returning({ id: customers.id });
    if (!row) throw notFound();
    await audit(db, req, { module: 'crm', action: 'customer.restored', entity: 'customer', entityId: id });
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
