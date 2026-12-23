import { measureInput, measureRoute, previewPlan } from './design-review';
import { networkRoutes } from './network';
import { inquiryRoutes } from './inquiries';
import { observationRoutes } from './observations';
import { withCorrections, correct } from './corrections';
import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db';
import { currentPrincipal, requireAdmin, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import { forbidden, parseBody } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { checkConnections, configure, publicSettings, settingsBody } from './settings';
import { listReviews, productLessons, readDesign, saveReview } from './reviews';
import { lastSample, paidSample } from './sample';
import { allowance, decide } from './allowance';
import { engineeringUsage } from './usage';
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
  r.use('/network-plan', networkRoutes(db));
  r.use(requireModule('proposals', 'edit'), (req, res, next) => {
    if (currentPrincipal(req).via !== 'session') throw forbidden();
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  r.use('/inquiries', inquiryRoutes(db));
  r.use('/observations', requireAdmin, observationRoutes(db));
  r.get('/reviews', async (req, res) => {
    const p = currentPrincipal(req);
    const reviews = await listReviews(db, p);
    if (!p.isAdmin) return void res.json({ reviews });
    const [settings, sample, usage, budget] = await Promise.all([
      publicSettings(db),
      lastSample(db),
      engineeringUsage(db),
      allowance(db, p.userId),
    ]);
    res.json({ reviews, settings, sample, usage, allowance: budget });
  });
  r.post('/allowance/:id', requireAdmin, async (req, res) => {
    const { decision } = parseBody(z.object({ decision: z.enum(['approve-once', 'decline']) }).strict(), req);
    const reviewId = await decide(db, req, z.string().uuid().parse(req.params.id), decision === 'approve-once');
    if (decision === 'approve-once') deferResearch(db, reviewId);
    res.json({ ok: true });
  });
  r.post('/connections/sample', requireAdmin, async (req, res) => {
    if (!(await allowance(db, currentPrincipal(req).userId)).owner) throw forbidden();
    const { retryOf } = parseBody(
      z.object({ confirm: z.literal('paid-web-test'), retryOf: z.string().uuid().optional() }).strict(),
      req,
    );
    res.json(await paidSample(db, req, retryOf));
  });
  r.post('/connections/check', requireAdmin, async (req, res) => {
    await rateLimit(db, 'engineering-connections:' + currentPrincipal(req).userId, 6, 60000);
    res.json(await checkConnections(db));
  });
  r.put('/settings', requireAdmin, async (req, res) => {
    const result = await configure(db, parseBody(settingsBody, req), currentPrincipal(req).userId);
    await audit(db, req, { module: 'proposals', action: 'engineering.settings', after: result });
    res.json(result);
  });
  r.get('/products/:id', async (req, res) => {
    const entries = await productLessons(db, [id.parse(req.params.id)]);
    res.json({ lessons: entries.map((r) => r.lesson) });
  });
  // @mcp proposals_design_review layout_get_plan
  r.get('/quotes/:id/layout/:planId', async (req, res) => {
    const { id: quoteId, planId } = req.params;
    res.json(await previewPlan(db, currentPrincipal(req), id.parse(quoteId), z.uuid().parse(planId),
      z.coerce.number().int().min(1).parse(req.query.version)));
  });
  // @mcp proposals_measure_route
  r.post('/quotes/:id/measurement', async (req, res) => {
    const p = currentPrincipal(req);
    await rateLimit(db, 'engineering-measurement:' + p.userId, 30, 60000);
    res.json(await measureRoute(db, p, req, id.parse(req.params.id), parseBody(measureInput, req)));
  });
  // @mcp skip Owner decisions, test proof and draft corrections require a signed-in person reviewing the evidence.
  r.post('/quotes/:id/corrections', async (req, res) => {
    await rateLimit(db, 'engineering-decision:' + currentPrincipal(req).userId, 30, 60000);
    res.json(await correct(db, req, id.parse(req.params.id)));
  });
  // @mcp proposals_design_review
  r.get('/quotes/:id', async (req, res) => {
    const state = await readDesign(db, id.parse(req.params.id), currentPrincipal(req));
    res.json(await withCorrections(db, currentPrincipal(req), state));
  });
  // @mcp skip An explicit designer session is required to save intent or request paid research.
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
    if (saved.row?.status === 'queued' && saved.row.nextCheck.getTime() <= Date.now()) deferResearch(db, saved.row.id);
    res.json(await withCorrections(db, p, saved));
  });
  return r;
}
