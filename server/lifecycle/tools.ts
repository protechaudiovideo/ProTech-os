// GrokBot tools for the job lifecycle (LIF-100..102). Bots read a job's stage, blockers and readiness, read the
// daily reports ("I could just have my main bot check that report"), and add scope changes from call and text
// summaries to the job's change-order draft. Bots never price, approve or send a change order, never confirm a
// stage and never see logins.
import { z } from 'zod';
import { registerTool } from '../platform/mcp';
import { addChangeOrderItem } from './change-orders';
import { listDailyReports } from './daily-reports';
import { computeReadiness } from './readiness';
import { computeLifecycle } from './stages';
import { jobOr404 } from './store';

registerTool({
  name: 'change_order_add_item', module: 'crm', prefix: 'change_order', access: 'write',
  description: 'Add a scope change to a job’s rolling change-order draft (from a call, text or meeting summary). Name the item or the work; catch-all lines like "extra parts" are refused. The same sourceRef is added once. Labor is billed at the change-order rate per technician-hour from the business rules. The office prices and sends it; nothing reaches the client.',
  input: {
    jobId: z.string().uuid().describe('The CRM job (project) id'),
    description: z.string().min(1).max(500).describe('What changed, e.g. "Add 2 in-ceiling speakers in the den"'),
    kind: z.enum(['scope', 'equipment', 'labor', 'note']).optional().describe('scope (default), equipment, labor (give technicians and hours) or note'),
    quantity: z.number().positive().max(10_000).optional(),
    technicians: z.number().int().min(1).max(20).optional(),
    hours: z.number().positive().max(500).optional(),
    note: z.string().max(2000).optional().describe('Where it came from, e.g. "Call with client 12/3"'),
    sourceRef: z.string().max(200).optional().describe('An id for the source (call or message id): the same id is added only once'),
  },
  async handler(args, { db, principal }) {
    await jobOr404(db, args.jobId);
    const out = await addChangeOrderItem(db, {
      jobId: args.jobId, kind: args.kind ?? 'scope', description: args.description, quantity: args.quantity, technicians: args.technicians ?? null, hours: args.hours ?? null,
      note: args.note ?? null, source: 'bot', sourceRef: args.sourceRef ?? null, dedupeKey: args.sourceRef ? `bot:${args.sourceRef}` : null,
      by: { userId: principal.userId, name: principal.tokenName ? `${principal.name} (${principal.tokenName})` : principal.name },
    });
    return { lineId: out.item.id, changeOrder: { id: out.changeOrder.id, number: out.changeOrder.seq, status: out.changeOrder.status }, alreadyThere: out.deduped };
  },
});

registerTool({
  name: 'job_lifecycle_get', module: 'crm', prefix: 'job', access: 'read',
  description: 'A job’s stage (Lead → … → Service), what is blocking the next step, the kickoff checklist, the install schedule and the T-2 readiness check (lines required vs on hand vs in transit, van sundries). No prices.',
  input: { jobId: z.string().uuid() },
  async handler({ jobId }, { db, principal }) {
    const view = await computeLifecycle(db, jobId, principal);
    const readiness = await computeReadiness(db, jobId);
    return {
      current: view.current, blocking: view.blocking,
      stages: view.stages.map((s) => ({ stage: s.label, done: s.done, how: s.how, detail: s.detail })),
      kickoff: view.kickoff.map((k) => ({ item: k.label, done: k.done, detail: k.detail })),
      schedule: { installStart: view.schedule.installStart, installEnd: view.schedule.installEnd, crew: view.schedule.crew.map((c) => c.name) },
      readiness: { ready: readiness.ready, totals: readiness.totals, blockers: readiness.blockers, notReady: readiness.lines.filter((l) => !l.ready).map((l) => ({ item: l.name, required: l.required, onHand: l.onHand, inTransit: l.inTransit, status: l.status })) },
    };
  },
});

registerTool({
  name: 'daily_report_list', module: 'crm', prefix: 'daily_report', access: 'read',
  description: 'The daily reports filed for a job, newest first: done, left, went well, didn’t go well, notes, to order, change orders and scope changes.',
  input: { jobId: z.string().uuid(), limit: z.number().int().min(1).max(60).optional() },
  async handler({ jobId, limit }, { db }) {
    await jobOr404(db, jobId);
    const reports = await listDailyReports(db, jobId, limit ?? 10);
    return reports.map((r) => ({ date: r.reportDate, by: r.authorName, ...r.sections, toOrder: r.toOrder, scopeChanges: r.scopeChanges, submittedAt: r.submittedAt }));
  },
});
