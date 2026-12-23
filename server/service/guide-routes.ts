import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db';
import { currentPrincipal } from '../access/middleware';
import { parseBody, uuidParam } from '../lib/http';
import { guideReview, guideStatus, providerVerification, reviewGuide, verifyProvider } from './owner-guide';
import { callOutcome, personalCalls, recordCall } from './personal-calls';
import { recordReturn, returnAction } from './returns';
import { assignBody, assignTime, matchBody, reviewTime } from './work-review';

export function guideRoutes(db: Db) {
  const r = Router();
  // @mcp service_guide_preview
  r.get('/guides/:id', async (req, res) => {
    res
      .set('Cache-Control', 'no-store')
      .json(await guideStatus(db, currentPrincipal(req), uuidParam.parse(req.params.id)));
  });
  // @mcp skip Human confirmation of client demonstration, receipt or exact portal publication
  r.post('/guides/:id/review', async (req, res) => {
    res.json(await reviewGuide(db, req, uuidParam.parse(req.params.id), parseBody(guideReview, req)));
  });
  // @mcp skip Human verification of the provider's number and 24-hour routing
  r.post('/support-contact', async (req, res) => {
    res.json(await verifyProvider(db, req, parseBody(providerVerification, req)));
  });
  // @mcp service_personal_calls core_today
  r.get('/check-ins', async (req, res) => {
    const { jobId } = z.object({ jobId: z.uuid().optional() }).strict().parse(req.query);
    res
      .set('Cache-Control', 'no-store')
      .json({ calls: await personalCalls(db, currentPrincipal(req), undefined, jobId) });
  });
  // @mcp skip Only the signed-in operations owner confirms a personal call
  r.post('/check-ins/:id', async (req, res) => {
    res.json(await recordCall(db, req, uuidParam.parse(req.params.id), parseBody(callOutcome, req)));
  });
  // @mcp service_return_record service_ticket_get
  r.post('/tickets/:id/returns', async (req, res) => {
    res.json(await recordReturn(db, req, uuidParam.parse(req.params.id), parseBody(returnAction, req)));
  });
  // @mcp skip Billing-sensitive decisions require a signed-in service manager
  r.post('/tickets/:id/reconcile', async (req, res) => {
    res.json(await reviewTime(db, req, uuidParam.parse(req.params.id), parseBody(matchBody, req)));
  });
  // @mcp skip Signed-in service managers assign shared service-call time to a single ticket
  r.post('/tickets/:id/assign-time', async (req, res) => {
    res.json(await assignTime(db, req, uuidParam.parse(req.params.id), parseBody(assignBody, req)));
  });
  return r;
}
