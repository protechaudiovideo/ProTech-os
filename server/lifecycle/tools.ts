// GrokBot tools for the job lifecycle (LIF-100..102). Bots read a job's stage, blockers and readiness, read the
// daily reports ("I could just have my main bot check that report"), and add scope changes from call and text
// summaries to the job's change-order draft. Bots never price, approve or send a change order, never confirm a
// stage and never see logins.
import type { Principal } from '../access/permissions';
import { fieldProducts } from './field-change';
import { fieldPrice, FIELD_RATE_CENTS } from '@shared/field-change';
import { jobComms } from './comms';
import { hasScope } from '../access/middleware';
import { z } from 'zod';
import { isFieldUser, runsJobs, seesMoney } from '@shared/lifecycle';
import { forbidden } from '../lib/http';
import { myDay } from './my-day';
import { registerTool } from '../platform/mcp';
import { addChangeOrderItem, listChangeOrders, unsentChangeOrderSummaries } from './change-orders';
import { listDailyReports, missingDailyReports } from './daily-reports';
import { computeReadiness } from './readiness';
import { computeLifecycle } from './stages';
import { jobOr404, localDate } from './store';

registerTool({
  name: 'change_order_add_item', module: 'crm', prefix: 'change_order', access: 'write',
  description: 'Add a scope change to a job’s rolling change-order draft (from a call, text or meeting summary). Name the item or the work; catch-all lines like "extra parts" are refused. The same sourceRef is added once. Office draft only, using its technician-hour rule. For Mike’s fixed price use change_order_field_preview without submitting. The office prices and sends it; nothing reaches the client.',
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
      jobId, projectStage: view.projectStage, current: view.current, blocking: view.blocking, readyBlockers: view.readyBlockers,
      stages: view.stages.map((s) => ({ stage: s.label, done: s.done, how: s.how, detail: s.detail })),
      kickoff: view.kickoff.map((k) => ({ item: k.label, done: k.done, detail: k.detail })),
      schedule: { installStart: view.schedule.installStart, installEnd: view.schedule.installEnd, crew: view.schedule.crew.map((c) => c.name) },
      readiness: { ready: readiness.ready, totals: readiness.totals, blockers: readiness.blockers, notReady: readiness.lines.filter((l) => !l.ready).map((l) => ({ item: l.name, required: l.required, onHand: l.onHand, inTransit: l.inTransit, status: l.status })) },
    };
  },
});

registerTool({
  name: 'daily_report_list', module: 'crm', prefix: 'daily_report', access: 'read',
  description: 'Field team only. The daily reports filed for a job, newest first: done, left, went well, didn’t go well, notes, to order, change orders and scope changes.',
  input: { jobId: z.string().uuid(), limit: z.number().int().min(1).max(60).optional() },
  async handler({ jobId, limit }, { db, principal }) {
    if (!isFieldUser(principal)) throw forbidden();
    await jobOr404(db, jobId);
    const reports = await listDailyReports(db, jobId, limit ?? 10);
    return reports.map((r) => ({ date: r.reportDate, by: r.authorName, ...r.sections, toOrder: r.toOrder, scopeChanges: r.scopeChanges, submittedAt: r.submittedAt }));
  },
});

const dayInput = { date: z.iso.date().optional().describe('Philadelphia calendar date, YYYY-MM-DD. Defaults to today.') };
const pageInput = {
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).optional(),
};
function page<T>(rows: T[], { limit = 25, offset = 0 }: { limit?: number; offset?: number }) {
  return { total: rows.length, offset, changeOrders: rows.slice(offset, offset + limit) };
}

registerTool({
  name: 'job_readiness', module: 'crm', prefix: 'job', access: 'read', strictInput: true,
  description: 'Inspect one CRM job’s materials readiness, engineering blockers, all equipment lines, quantities, ETA, staging, pull lists and van sundries. Use job_lifecycle_get for the separate kickoff and sign-off requirements.',
  input: { jobId: z.string().uuid() },
  async handler({ jobId }, { db }) {
    const job = await jobOr404(db, jobId);
    return { jobId, jobName: job.name, ...await computeReadiness(db, jobId) };
  },
});

registerTool({
  name: 'job_my_day', module: 'crm', prefix: 'job', access: 'read', strictInput: true,
  description: 'Field team only. Show the caller’s day, install windows, site details, readiness, pull lists, report status and upcoming assignments. Technicians see their own and unassigned jobs. Managers see the full day. No logins.',
  input: dayInput,
  async handler({ date }, { db, principal }) {
    if (!isFieldUser(principal)) throw forbidden();
    const day = await myDay(db, principal, date, false);
    return {
      date: day.date, upcoming: day.upcoming,
      jobs: day.jobs.map(({ id, name, customerName, customerPhone, address, mapsUrl, assignedToMe, installStart, installEnd, bookedAt, readiness, reportSubmitted }) =>
        ({ id, name, customerName, customerPhone, address, mapsUrl, assignedToMe, installStart, installEnd, bookedAt, readiness, reportSubmitted })),
    };
  },
});

registerTool({
  name: 'daily_report_missing', module: 'crm', prefix: 'daily_report', access: 'read', strictInput: true,
  description: 'Project managers and admins only. List installation jobs missing a daily report for a date. Does not send reminders.',
  input: dayInput,
  async handler({ date = localDate() }, { db, principal }) {
    if (!runsJobs(principal)) throw forbidden();
    return { date, missing: await missingDailyReports(db, date) };
  },
});

registerTool({
  name: 'change_order_list', module: 'crm', prefix: 'change_order', access: 'read', strictInput: true,
  description: 'Read fixedPrice, clientSigned and clientDeclined for field changes. Approved is internal only. Only a signed and accepted change authorizes work. List a CRM job’s change orders, newest first, or find one by exact changeOrderId, lineId, status or line description. Returns all active lines on matching orders. Use to verify change_order_add_item. No pricing, approval notes, promises or attachments.',
  input: {
    jobId: z.string().uuid(), changeOrderId: z.string().uuid().optional(), lineId: z.string().uuid().optional(),
    fixedPrice: z.boolean().optional().describe('True for field changes only, false for ordinary office change orders.'),
    status: z.enum(['draft', 'ready', 'approved', 'declined', 'sent']).optional(),
    q: z.string().trim().min(1).max(100).optional(), ...pageInput,
  },
  async handler(args, { db }) {
    const job = await jobOr404(db, args.jobId);
    // Descriptions sometimes include quoted prices. Filter the visible text, never the hidden original.
    const orders = (await listChangeOrders(db, job.id, false)).map(order => ({
      ...order,
      lines: order.lines.map(line => ({
        ...line,
        description: /[$€£]|\b(?:USD|dollars?|cents?)\b/i.test(line.description) ? '[Description contains pricing]' : line.description,
      })),
    }));
    const term = args.q?.toLowerCase();
    const selected = orders.filter(order =>
      (args.fixedPrice === undefined || !!order.fixedPrice === args.fixedPrice) &&
      (!args.changeOrderId || order.id === args.changeOrderId) && (!args.status || order.status === args.status) &&
      ((!args.lineId && !term) || order.lines.some(line =>
        (!args.lineId || line.id === args.lineId) && (!term || line.description.toLowerCase().includes(term)))));
    const result = page(selected, args);
    return {
      jobId: job.id, jobName: job.name, ...result,
      changeOrders: result.changeOrders.map(({ id, seq, status, readyAt, decidedAt, sentAt, lines, fixedPrice, clientSigned, clientDeclined }) => ({
        id, number: seq, status, readyAt, decidedAt, sentAt, fixedPrice, clientSigned, clientDeclined,
        lines: lines.map(({ id, kind, description, quantity, technicians, hours, source, createdAt }) =>
          ({ id, kind, description, quantity, technicians, hours, source, createdAt })),
      })),
    };
  },
});

registerTool({
  name: 'change_order_unsent', module: 'crm', prefix: 'change_order', access: 'read', strictInput: true,
  description: 'For callers with office financial access, list unsent change orders with active lines, oldest update first. Filter by job, customer or status. No amounts. Use change_order_list with jobId and changeOrderId for details.',
  input: {
    jobId: z.string().uuid().optional(), q: z.string().trim().min(1).max(100).optional(),
    status: z.enum(['draft', 'ready', 'approved']).optional(), ...pageInput,
  },
  async handler(args, { db, principal }) {
    if (!seesMoney(principal)) throw forbidden();
    const term = args.q?.toLowerCase();
    const rows = await unsentChangeOrderSummaries(db);
    return page(rows.filter(row =>
      (!args.jobId || row.jobId === args.jobId) && (!args.status || row.status === args.status) &&
      (!term || [row.jobName, row.customerName].some(name => name?.toLowerCase().includes(term))))
      .map(({ id, jobId, seq, status, jobName, customerName, lines }) =>
        ({ id, jobId, number: seq, status, jobName, customerName, lineCount: lines })), args);
  },
});

registerTool({
  name: 'job_communications', module: 'crm', prefix: 'job', access: 'read', strictInput: true,
  permitted: p => runsJobs(p) && hasScope(p, 'projects', 'view'),
  description: 'Review scheduled client message types, due dates, channels and statuses for a CRM job. Job managers with CRM and Projects read access only. No message text, recipient details, sending or skipping.',
  input: { jobId: z.string().uuid() },
  async handler({ jobId }, { db }) {
    await jobOr404(db, jobId);
    return (await jobComms(db, jobId)).map(({ id, kind, label, channel, dueAt, status, kindOn }) =>
      ({ id, kind, label, channel, dueAt, status, kindOn }));
  },
});

const canPreviewField = (p: Principal) => runsJobs(p) && seesMoney(p) && hasScope(p, 'projects', 'view') && hasScope(p, 'proposals', 'view');

registerTool({
  permitted: canPreviewField,
  name: 'change_order_field_products', module: 'crm', prefix: 'change_order', access: 'read', strictInput: true,
  description: 'Managers with pricing access can find active field equipment and current sell prices for a job. No costs, discounts, approval or sends.',
  input: { jobId: z.string().uuid(), q: z.string().trim().min(1).max(120) },
  async handler({ jobId, q }, { db, principal }) {
    if (!canPreviewField(principal)) throw forbidden();
    await jobOr404(db, jobId);
    return { products: await fieldProducts(db, q) };
  },
});

registerTool({
  permitted: canPreviewField,
  name: 'change_order_field_preview', module: 'crm', prefix: 'change_order', access: 'read', strictInput: true,
  description: 'Preview fixed field labor for a manager. Enter estimated elapsed crew minutes once, regardless of headcount. Excludes equipment and discounts. Never creates, authorizes, sends or invoices a change.',
  input: { minutes: z.number().int().min(0).max(60000), separateTrip: z.boolean() },
  async handler(args, { principal }) {
    if (!canPreviewField(principal)) throw forbidden();
    const { billableMinutes, laborCents } = fieldPrice({ ...args, kind: 'addition', items: [], discountCents: 0 });
    return { crewRateCents: FIELD_RATE_CENTS, billableMinutes, laborCents, requiresClientSignature: true };
  },
});
