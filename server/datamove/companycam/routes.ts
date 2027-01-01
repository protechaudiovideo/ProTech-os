import './incremental';
import { archiveFolders } from './folders';
// Admin → Data move → CompanyCam and the Integrations card's connection (CCM-001.., CCM-050..). Admins only (signed in,
// not a bot). The token is accepted here once, tested, sealed, and never sent back. Starts, stops and review
// decisions are in the audit log (without the token).
import { Router } from 'express';
import { and, asc, eq, gt, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { companycamPhotos, companycamProjects, customers, projects as coreProjects, properties } from '@shared/schema';
import type { Db } from '../../db';
import { currentPrincipal, requireAdmin } from '../../access/middleware';
import { parseBody } from '../../lib/http';
import { audit } from '../../core/audit';
import { companyCamToken, connect, connectionState, disconnect } from './connection';
import { CompanyCamClient, CompanyCamRateLimited, PER_PAGE, tuning } from './client';
import { overview, PAGE_BUDGET_MS, resolveProject, startRun, stopRun, tickWithLease } from './move';

import { photoArchiveReceipt, originalAuditStatus, startOriginalAudit, tickOriginalAudit } from './original-audit';

const VIEWS = ['review', 'matched', 'skipped', 'all'] as const;

export function companyCamMoveRoutes(db: Db) {
  const r = Router();
  r.use(requireAdmin);
  r.use('/folders', archiveFolders(db));

  r.get('/', async (_req, res) => {
    const overviewData = await overview(db);
    const archive = overviewData.connection.connected ? null : await photoArchiveReceipt(db);
    res.json(archive ? { ...overviewData, archive } : overviewData);
  });

  // Source metadata only. This must never invoke the move's verification phase,
  // which can repair missing originals and ignores unfinished or skipped projects.
  r.get('/source-counts', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const sourceQuery = z.strictObject({
      view: z.enum(['all', 'unresolved', 'skipped']).default('all'),
      after: z.coerce.number().int().min(0).max(2147483647).default(0),
      page: z.coerce.number().int().min(1).max(1000000).default(1),
    }).safeParse(req.query);
    if (!sourceQuery.success) return res.status(400).json({ error: 'invalid_page' });
    const { after, page, view } = sourceQuery.data;
    const scope = 'ledger-projects-only';
    const filter = view === 'all' ? undefined : eq(companycamProjects.decision, view === 'unresolved' ? 'needs_review' : 'skipped');
    const [project, more] = await db.select({
      id: companycamProjects.id, cc: companycamProjects.ccId, archived: companycamProjects.archived,
    }).from(companycamProjects).where(and(gt(companycamProjects.id, after), filter)).orderBy(asc(companycamProjects.id)).limit(2);
    if (!project) return res.json({ scope, view, ledgerProjectId: null, sourcePhotos: 0, pages: 0, next: null });
    const token = await companyCamToken(db);
    if (!token) return res.status(409).json({ scope, error: 'not_connected' });
    const deadline = tuning.now() + 12000;
    const client = new CompanyCamClient(token, { deadline });
    const seen = new Set<string>();
    let pages = 0, sourcePhotos = 0, complete = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Source timeout')), 15000);
    });
    try {
      if (!/^[a-zA-Z0-9_-]+$/.test(project.cc)) throw Error();
      // Use the API's offset pagination so no provider cursor ever leaves the server.
      do {
        const path = `/projects/${project.cc}/photos?per_page=${PER_PAGE}&page=${page + pages}`;
        const { data, headers } = await Promise.race([client.get<unknown>(path), timeout]);
        if (!Array.isArray(data) || data.length > PER_PAGE) throw Error();
        for (const photo of data) {
          if (!photo?.id || seen.has(String(photo.id)) ||
              (photo.project_id != null && String(photo.project_id) !== project.cc)) throw Error();
          seen.add(String(photo.id));
          if (photo.status !== 'deleted') sourcePhotos++;
        }
        pages++;
        const hasNext = headers.get('x-has-next');
        if (hasNext === 'true' && !data.length) throw Error();
        complete = hasNext === 'false' || (hasNext == null && !headers.get('x-next-cursor') && data.length < PER_PAGE);
      } while (!complete && pages < 5 && tuning.now() < deadline);
    } catch (err) {
      return res.status(err instanceof CompanyCamRateLimited ? 429 : 502).json({ scope, error: 'source_unavailable' });
    } finally {
      clearTimeout(timer);
    }
    const next = !complete ? { view, after, page: page + pages } : more ? { view, after: project.id, page: 1 } : null;
    res.json({ scope, view, ledgerProjectId: project.id, archived: project.archived, page, pages, sourcePhotos, complete, next });
  });

  // ---- the connection (Integrations card) ----
  async function connectionCard() {
    const state = await connectionState(db);
    if (!state.connected && await photoArchiveReceipt(db)) return { ...state, retired: true };
    return state;
  }
  r.get('/connection', async (_req, res) => {
    res.json(await connectionCard());
  });
  r.put('/connection', async (req, res) => {
    const { token } = parseBody(z.object({ token: z.string().min(1).max(600) }), req);
    const p = currentPrincipal(req);
    const state = await connect(db, token, { id: p.userId, name: p.name });
    await audit(db, req, { module: 'admin', action: 'companycam.connected', entity: 'integration', entityId: 'companycam', after: { companyName: state.companyName } });
    res.json(state);
  });
  r.delete('/connection', async (req, res) => {
    const p = currentPrincipal(req);
    await disconnect(db, { id: p.userId, name: p.name });
    await audit(db, req, { module: 'admin', action: 'companycam.disconnected', entity: 'integration', entityId: 'companycam' });
    res.json(await connectionCard());
  });

  r.get('/original-audit', async (_req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.json(await originalAuditStatus(db));
  });
  r.post('/original-audit', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const { action } = parseBody(z.strictObject({ action: z.enum(['start', 'tick']) }), req);
    if (action === 'start') {
      const state = await overview(db);
      if (!state.connection.connected || state.run?.status === 'running') {
        return res.status(409).json({ error: 'Connect CompanyCam and finish the current move before checking originals.' });
      }
      await audit(db, req, { module: 'admin', action: 'companycam_move.audit_started', entity: 'companycam_run', entityId: String(state.run?.id ?? 'none') });
      return res.json(await startOriginalAudit(db));
    }
    res.json(await tickOriginalAudit(db));
  });

  // ---- runs ----
  r.post('/start', async (req, res) => {
    const body = parseBody(z.object({
      mode: z.enum(['dry_run', 'import', 'verify']),
      concurrency: z.number().int().min(1).max(8).optional(),
      comments: z.boolean().optional(),
      archiveUnmatched: z.boolean().optional(),
    }), req);
    const p = currentPrincipal(req);
    const run = await startRun(db, body.mode, { id: p.userId, name: p.name }, { concurrency: body.concurrency, comments: body.comments, archiveUnmatched: body.archiveUnmatched });
    await audit(db, req, { module: 'admin', action: `companycam_move.${body.mode}_started`, entity: 'companycam_run', entityId: String(run.id), after: run.options });
    const first = await tickWithLease(db, { budgetMs: PAGE_BUDGET_MS });
    res.status(201).json({ run: first.run ?? run, message: first.message });
  });

  // Previews have no scheduled jobs: while a run is going and this page is open, the page calls this again and again
  // (the same lease as the every-minute job, so two calls never overlap).
  r.post('/tick', async (_req, res) => {
    res.json(await tickWithLease(db, { budgetMs: PAGE_BUDGET_MS }));
  });

  r.post('/stop', async (req, res) => {
    const p = currentPrincipal(req);
    const run = await stopRun(db, { name: p.name });
    if (run) await audit(db, req, { module: 'admin', action: 'companycam_move.stopped', entity: 'companycam_run', entityId: String(run.id) });
    res.json(await overview(db));
  });

  // ---- projects and the review list ----
  r.get('/projects', async (req, res) => {
    const q = z.object({
      view: z.enum(VIEWS).default('review'), q: z.string().max(100).optional(), page: z.coerce.number().int().min(1).max(10_000).default(1),
    }).parse(req.query);
    const PAGE = 50;
    const where = and(
      q.view === 'review' ? eq(companycamProjects.decision, 'needs_review')
        : q.view === 'matched' ? inArray(companycamProjects.decision, ['matched', 'resolved', 'new_customer', 'unassigned'])
          : q.view === 'skipped' ? eq(companycamProjects.decision, 'skipped') : undefined,
      q.q?.trim() ? or(ilike(companycamProjects.name, `%${q.q.trim()}%`), sql`${companycamProjects.address}->>'street_address_1' ilike ${`%${q.q.trim()}%`}`) : undefined,
    );
    const [rows, total] = await Promise.all([
      db.select({
        p: companycamProjects, customerName: customers.displayName, jobName: coreProjects.name, jobNumber: coreProjects.number,
        copied: sql<number>`(select count(*)::int from datamove.companycam_photos x where x.cc_project_id = ${companycamProjects.ccId} and x.status = 'copied')`,
        failed: sql<number>`(select count(*)::int from datamove.companycam_photos x where x.cc_project_id = ${companycamProjects.ccId} and x.status = 'failed')`,
      }).from(companycamProjects)
        .leftJoin(customers, eq(customers.id, companycamProjects.customerId))
        .leftJoin(coreProjects, eq(coreProjects.id, companycamProjects.jobId))
        .where(where).orderBy(asc(sql`lower(${companycamProjects.name})`), asc(companycamProjects.id)).limit(PAGE).offset((q.page - 1) * PAGE),
      db.select({ n: sql<number>`count(*)::int` }).from(companycamProjects).where(where).then((x) => Number(x[0]?.n ?? 0)),
    ]);
    // Names of the suggested customers, for the review list.
    const candidateIds = [...new Set(rows.flatMap((r) => r.p.candidates.map((c) => c.customerId)))];
    const names = candidateIds.length
      ? new Map((await db.select({ id: customers.id, name: customers.displayName }).from(customers).where(inArray(customers.id, candidateIds))).map((c) => [c.id, c.name]))
      : new Map<string, string>();
    res.json({
      total, page: q.page, pageSize: PAGE,
      items: rows.map(({ p, customerName, jobName, jobNumber, copied, failed }) => ({
        id: p.id, ccId: p.ccId, name: p.name, address: p.address, contact: p.contact, archived: p.archived, decision: p.decision, method: p.method, note: p.note,
        customerId: p.customerId, customerName, jobId: p.jobId, jobName: jobName ? [jobNumber, jobName].filter(Boolean).join(' ') : null,
        candidates: p.candidates.map((c) => ({ ...c, name: names.get(c.customerId) ?? null })),
        ccPhotoCount: p.ccPhotoCount, importState: p.importState, copied: Number(copied), failed: Number(failed),
        verifyState: p.verifyState, verifiedCcCount: p.verifiedCcCount, verifiedLocalCount: p.verifiedLocalCount, resolvedByName: p.resolvedByName,
      })),
    });
  });

  r.post('/projects/:id/resolve', async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const body = parseBody(z.discriminatedUnion('action', [
      z.object({ action: z.literal('customer'), customerId: z.string().uuid(), jobId: z.string().uuid().nullable().optional() }),
      z.object({ action: z.literal('new_customer') }),
      z.object({ action: z.literal('skip') }),
      z.object({ action: z.literal('review') }),
    ]), req);
    const p = currentPrincipal(req);
    const row = await resolveProject(db, id, body, { id: p.userId, name: p.name });
    res.json({ id: row.id, decision: row.decision, customerId: row.customerId, jobId: row.jobId });
  });

  /** The customer picker on the review list: name or address, with each customer's jobs (no money). */
  r.get('/customers', async (req, res) => {
    const term = z.string().max(100).default('').parse(req.query.q ?? '').trim();
    const like = `%${term}%`;
    const found = await db.selectDistinct({ id: customers.id, name: customers.displayName }).from(customers)
      .leftJoin(properties, eq(properties.customerId, customers.id))
      .where(and(isNull(customers.mergedIntoId), isNull(customers.removedAt), term ? or(ilike(customers.displayName, like), ilike(customers.companyName, like), ilike(properties.address1, like)) : undefined))
      .orderBy(asc(customers.displayName)).limit(20);
    const ids = found.map((c) => c.id);
    const [addrs, jobs] = ids.length ? await Promise.all([
      db.select({ customerId: properties.customerId, address1: properties.address1, city: properties.city }).from(properties).where(inArray(properties.customerId, ids)),
      db.select({ id: coreProjects.id, customerId: coreProjects.customerId, name: coreProjects.name, number: coreProjects.number, status: coreProjects.status }).from(coreProjects).where(inArray(coreProjects.customerId, ids)),
    ]) : [[], []];
    res.json({
      items: found.map((c) => ({
        id: c.id, name: c.name,
        address: addrs.filter((a) => a.customerId === c.id).map((a) => [a.address1, a.city].filter(Boolean).join(', '))[0] ?? null,
        jobs: jobs.filter((j) => j.customerId === c.id).map((j) => ({ id: j.id, name: [j.number, j.name].filter(Boolean).join(' '), status: j.status })),
      })),
    });
  });

  /** Photos that could not be copied, with the reason (the latest 100). */
  r.get('/failed', async (_req, res) => {
    const rows = await db.select({
      ccId: companycamPhotos.ccId, attempts: companycamPhotos.attempts, lastError: companycamPhotos.lastError, updatedAt: companycamPhotos.updatedAt,
      projectName: companycamProjects.name,
    }).from(companycamPhotos).leftJoin(companycamProjects, eq(companycamProjects.ccId, companycamPhotos.ccProjectId))
      .where(eq(companycamPhotos.status, 'failed')).orderBy(sql`${companycamPhotos.updatedAt} desc`).limit(100);
    res.json({ items: rows });
  });

  return r;
}
