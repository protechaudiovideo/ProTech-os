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

// Only expose named counts from the same reports managers see. Never forward a
// raw report or a database error (which could contain SQL or client details).
const count = z.number().int().nonnegative();
const reviews = z.object({ reviewed: count, unchanged: count, material: count });
const performanceCounts = reviews.extend({
  tracked: count, pending: count, sent: count, accepted: count, weekly: reviews,
  first20Presentations: reviews.extend({ remaining: count }),
});
async function summary<T>(db: Db, readCounts: (tx: Pick<Db, 'execute'>) => Promise<T>) {
  try {
    return await db.transaction(readCounts, { accessMode: 'read only', isolationLevel: 'repeatable read' });
  } catch {
    throw new Error('Estimating summary unavailable.');
  }
}

registerTool({
  name: 'proposals_feedback_summary',
  module: 'proposals',
  access: 'read',
  strictInput: true,
  tokenOnly: true,
  permitted: (p) => p.access.proposals === 'manage',
  description:
    'Dedicated estimating:read only, Proposals manage required. Counts of tracked opportunities and correction patterns by decision, including retained decisions. Recurring means at least two distinct clients. No arguments, examples or quote history.',
  input: {},
  handler: (_, { db }) => summary(db, async (tx) => {
    const { tracked, patterns } = await feedback(tx);
    return {
      tracked,
      recurring: patterns.filter((p) => p.count >= 2).length,
      pending: patterns.filter((p) => p.status === 'pending').length,
      approved: patterns.filter((p) => p.status === 'approved').length,
      rejected: patterns.filter((p) => p.status === 'rejected').length,
    };
  }),
});

registerTool({
  name: 'proposals_estimate_performance_summary',
  module: 'proposals',
  access: 'read',
  strictInput: true,
  tokenOnly: true,
  permitted: (p) => p.isAdmin && p.access.proposals === 'manage',
  description:
    'Dedicated estimating:read only, admin with Proposals manage required. Counts by opportunity for native consultation drafts, including the last seven Eastern dates. first20Presentations counts the earliest owner presentations for retained opportunities and how many remain to reach 20. Material means a net edit, which can include a change in scope. No arguments, client or price details.',
  input: {},
  handler: (_, { db }) => summary(db, async (tx) => performanceCounts.parse(await proposalPerformance(tx))),
});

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
    'Admin with Proposals manage and proposals:write. Compare new native consultation drafts after pricing with the first owner presentation per opportunity. first20Presentations counts the earliest owner presentations for retained opportunities and how many remain to reach 20. The 20 recent outcomes can include pending drafts. Includes 7 Eastern days, overlapping system groups, sent and accepted counts. Net edits can include customer changes. Pass quoteId to see up to 50 signed-in edits by category, total change in cents and changed scope paragraph numbers (1-based). No historical backfill, transcript or cost data.',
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
