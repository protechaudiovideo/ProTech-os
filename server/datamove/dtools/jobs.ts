// The D-Tools move-out worker (D-43): every minute, continue a running move-out for about 50 s. With nothing
// running it does one query and returns. Bots can read the status (read-only).
import { z } from 'zod';
import { registerJob } from '../../platform/jobs';
import { registerTool } from '../../platform/mcp';
import { moveOverview, tickWithLease, TICK_BUDGET_MS } from './move';

registerJob({
  name: 'dtools-move',
  schedule: '* * * * *',
  leaseSeconds: 120,
  async run({ db }) {
    return (await tickWithLease(db, { budgetMs: TICK_BUDGET_MS })).message;
  },
});

registerTool({
  name: 'dtools_move_status', module: 'crm', prefix: 'dtools', access: 'read',
  description: 'Status of the D-Tools move-out (D-Tools → ProTech OS): whether D-Tools is cut over, the latest run with counts per kind (read, created, updated, skipped, needs review), and what still needs Ben. Read-only; no prices.',
  input: { reviewLimit: z.number().int().min(0).max(100).default(20) },
  async handler({ reviewLimit }, { db }) {
    const o = await moveOverview(db);
    const run = o.run && { mode: o.run.mode, status: o.run.status, step: o.run.stepLabel, counts: o.run.counts, error: o.run.error, startedAt: o.run.startedAt, finishedAt: o.run.finishedAt };
    return {
      configured: o.configured, cutOver: o.cutover.active, cutAt: o.cutover.cutAt, run, totals: o.totals,
      needsReview: { count: o.review.items.length, customersToPick: o.review.customersToPick, items: o.review.items.slice(0, reviewLimit).map((i) => ({ kind: i.kind, label: i.label, note: i.note })) },
    };
  },
});
