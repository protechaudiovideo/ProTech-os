import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../../db';
import { currentPrincipal, hasScope, requireModule } from '../../access/middleware';
import { forbidden, parseBody } from '../../lib/http';
import { registerTool } from '../../platform/mcp';
import { performanceHistory, proposalPerformance } from './performance';
import { decide, editHistory, feedback } from './store';

const input = {
  quoteId: z
    .string()
    .regex(/^[A-Za-z0-9_:.-]{1,100}$/)
    .optional(),
};
const token = z.string().regex(/^[0-9a-f]{64}$/);
const choice = z.strictObject({ key: token, revision: token, decision: z.enum(['approved', 'rejected']) });
const read = (db: Db, quoteId?: string) => (quoteId ? editHistory(db, quoteId) : feedback(db));

registerTool({
  name: 'proposals_feedback',
  module: 'proposals',
  access: 'read',
  strictInput: true,
  permitted: (p) => p.access.proposals === 'manage' && hasScope(p, 'proposals', 'manage'),
  description:
    'Read recurring corrections to estimated proposals across distinct clients, with supporting examples and manager decisions. Pass quoteId for the latest 50 human edits on a tracked draft. Requires Proposals manage and proposals:write. Only a signed-in manager can approve preferences in the app.',
  input,
  handler: ({ quoteId }, { db }) => read(db, quoteId),
});

const performance = (db: Db, quoteId?: string) => (quoteId ? performanceHistory(db, quoteId) : proposalPerformance(db));

registerTool({
  name: 'proposals_estimate_performance',
  module: 'proposals',
  access: 'read',
  strictInput: true,
  permitted: (p) => p.isAdmin && p.access.proposals === 'manage' && hasScope(p, 'proposals', 'manage'),
  description:
    'Admin with Proposals manage and proposals:write. Compare new native consultation drafts after pricing with the first owner presentation per opportunity. Includes 7 Eastern days, overlapping system groups, sent and accepted counts and 20 recent outcomes. Changes reflect all net edits, not necessarily errors. Pass quoteId to see up to 50 signed-in edits by category, total change in cents and changed scope paragraph numbers (1-based). No historical backfill, transcript or cost data.',
  input,
  handler: ({ quoteId }, { db }) => performance(db, quoteId),
});

export function feedbackRoutes(db: Db) {
  const r = Router();
  r.use(requireModule('proposals', 'manage'));
  // @mcp proposals_estimate_performance
  r.get('/performance', async (req, res, next) => {
    try {
      if (!currentPrincipal(req).isAdmin) throw forbidden('Admins only.');
      const { quoteId } = z.strictObject(input).parse(req.query);
      res.set('Cache-Control', 'private, no-store').json(await performance(db, quoteId));
    } catch (e) {
      next(e);
    }
  });
  // @mcp proposals_feedback
  r.get('/', async (req, res, next) => {
    try {
      const { quoteId } = z.strictObject(input).parse(req.query);
      res.set('Cache-Control', 'private, no-store').json(await read(db, quoteId));
    } catch (e) {
      next(e);
    }
  });
  // @mcp skip Only a signed-in human manager may change future proposal preferences.
  r.post('/decision', async (req, res, next) => {
    try {
      res.json(await decide(db, req, parseBody(choice, req)));
    } catch (e) {
      next(e);
    }
  });
  return r;
}
