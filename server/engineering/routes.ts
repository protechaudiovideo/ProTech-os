import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db';
import { currentPrincipal, requireAdmin, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import { forbidden, parseBody } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { checkConnections, configure, publicSettings, settingsBody } from './settings';
import { listReviews, productLessons, readDesign, reviewView, saveReview } from './reviews';
import { lastSample, paidSample } from './sample';
import { deferResearch } from './worker';

const id = z
  .string()
  .max(120)
  .regex(/^[a-zA-Z0-9_:.-]+$/);
const body = z
  .object({
    revision: z.string().length(64),
    notes: z.string().trim().max(4000),
    answers: z
      .record(z.string().regex(/^[a-f0-9]{24}$/), z.string().trim().min(1).max(1000))
      .refine((v) => Object.keys(v).length <= 60),
    research: z.boolean(),
  })
  .strict();

export function engineeringRoutes(db: Db) {
  const r = Router();
  r.use(requireModule('proposals', 'edit'), (req, res, next) => {
    if (currentPrincipal(req).via !== 'session') throw forbidden();
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  r.get('/reviews', async (req, res) => {
    const p = currentPrincipal(req);
    res.json({ reviews: await listReviews(db, p), settings: p.isAdmin ? await publicSettings(db) : undefined, sample: p.isAdmin ? await lastSample(db) : undefined });
  });
  r.post('/connections/sample', requireAdmin, async (req, res) => {
    const {retryOf}=parseBody(z.object({ confirm: z.literal('paid-web-test'),retryOf:z.string().uuid().optional() }).strict(), req);
    res.json(await paidSample(db, req, retryOf));
  });
  r.post('/connections/check', requireAdmin, async (req, res) => {
    await rateLimit(db, 'engineering-connections:' + currentPrincipal(req).userId, 6, 60000);
    res.json(await checkConnections(db));
  });
  r.put('/settings', requireAdmin, async (req, res) => {
    const result = await configure(db, parseBody(settingsBody, req));
    await audit(db, req, { module: 'proposals', action: 'engineering.settings', after: result });
    res.json(result);
  });
  r.get('/products/:id', async (req, res) => {
    const entries = await productLessons(db, [id.parse(req.params.id)]);
    res.json({ lessons: entries.map((r) => r.lesson) });
  });
  r.get('/quotes/:id', async (req, res) => {
    const state = await readDesign(db, id.parse(req.params.id), currentPrincipal(req));
    res.json(await reviewView(db, state));
  });
  r.post('/quotes/:id', async (req, res) => {
    const p = currentPrincipal(req);
    const quoteId = id.parse(req.params.id);
    const input = parseBody(body, req);
    await rateLimit(db, 'engineering:' + p.userId, 30, 60000);
    const state = await readDesign(db, quoteId, p);
    const saved = await saveReview(db, p, state, input);
    await audit(db, req, {
      module: 'proposals',
      action: 'engineering.check',
      entity: 'proposal',
      entityId: quoteId,
      after: { status: saved.row?.status, revision: saved.row?.revision },
    });
    if (saved.row?.status === 'queued') deferResearch(db, saved.row.id);
    res.json(await reviewView(db, saved));
  });
  return r;
}
