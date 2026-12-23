import { Router } from 'express';
import { z } from 'zod';
import { coordinationSchema, handoverSchema } from '@shared/job-handover';
import { reviewSchema } from '@shared/job-profit';
import { currentPrincipal } from '../access/middleware';
import type { Db } from '../db';
import { forbidden, parseBody, uuidParam } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { coordinatesHandover, handoverView, readsHandover, recordHandover } from './handover';
import { jobInvoiceHistory } from './job-archive';
import { estimatingLessons, hasProfitScopes, mayReviewProfit, reviewProfit, saveProfitReview } from './job-profit';

registerTool({
  name: 'job_handover', module: 'projects', prefix: 'job', access: 'read', strictInput: true,
  description: 'Read field closeout, training, programming, usability holds, punch owners, dates and recent history for a CRM job. Support ownership requires Service access. Reuse the revision for job_coordinate_handover.',
  permitted: readsHandover, input: { jobId: uuidParam },
  handler: ({ jobId }, { db, principal }) => handoverView(db, jobId, principal),
});
registerTool({
  name: 'job_coordinate_handover', module: 'projects', prefix: 'job', access: 'write', strictInput: true,
  description: 'Managers may assign or edit an open punch item or record an operational debrief. Use a fresh operationId UUID for each change and reuse it on retry. Keep notes free of financial or login details. Physical sign-off, reopening and resolution require a person.',
  permitted: coordinatesHandover, input: { jobId: uuidParam, ...coordinationSchema.shape },
  handler: ({ jobId, ...input }, { db, principal, req }) => recordHandover(db, jobId, principal, input, req),
});
registerTool({
  name: 'money_job_profitability', module: 'balances', prefix: 'money', access: 'read', strictInput: true,
  description: 'Private owner review only. Compare the original estimate, direct costs, labor, returns, signed changes, amounts still unbilled and outstanding receivables. Amounts in cents. Missing values are unknown. Reconcile D-Tools history separately before relying on unbilled figures. No payment links or employee rates. Only a signed-in owner can confirm a review.',
  permitted: hasProfitScopes, input: { jobId: uuidParam },
  async handler({ jobId }, { db, principal }) {
    const view = await reviewProfit(db, jobId, principal);
    return { ...view, history: (await jobInvoiceHistory(db, jobId))?.history };
  },
});

registerTool({
  name: 'money_estimating_lessons', module: 'balances', prefix: 'money', access: 'read', strictInput: true,
  description: 'Private company owner only. Before preparing an estimate, find up to five lessons verified on past job reviews by optional topic. Historical guidance only. Never share private text with clients or change pricing automatically.',
  permitted: hasProfitScopes, input: { topic: z.string().trim().min(2).max(80).optional() },
  handler: ({ topic }, { db, principal }) => estimatingLessons(db, principal, topic ?? ''),
});

export function handoverRoutes(db: Db) {
  const r = Router();
  // @mcp job_handover
  r.get('/jobs/:id/handover', async (req, res) => {
    const p = currentPrincipal(req);
    const view = await handoverView(db, uuidParam.parse(req.params.id), p);
    if (p.via === 'session' && await mayReviewProfit(db, p)) view.access.owner = true;
    res.set('Cache-Control', 'private, no-store').json(view);
  });

  // @mcp job_coordinate_handover
  r.post('/jobs/:id/handover', async (req, res) => {
    const p = currentPrincipal(req);
    if (!readsHandover(p) || (p.via !== 'session' && !coordinatesHandover(p))) throw forbidden();
    const input = p.via === 'session' ? parseBody(handoverSchema, req) : parseBody(coordinationSchema, req);
    res.set('Cache-Control', 'private, no-store').json(await recordHandover(db, uuidParam.parse(req.params.id), p, input, req));
  });

  // @mcp money_job_profitability
  r.get('/jobs/:id/profitability', async (req, res) => {
    const p = currentPrincipal(req);
    if (!hasProfitScopes(p)) throw forbidden();
    res.set('Cache-Control', 'private, no-store').json(await reviewProfit(db, uuidParam.parse(req.params.id), p));
  });

  // @mcp skip Only the signed-in company owner can attest direct costs or settle the private review. money_job_profitability shows the evidence.
  r.put('/jobs/:id/profitability', async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session' || !await mayReviewProfit(db, p)) throw forbidden();
    res.set('Cache-Control', 'private, no-store').json(await saveProfitReview(db, uuidParam.parse(req.params.id), p, parseBody(reviewSchema, req), req));
  });
  return r;
}
