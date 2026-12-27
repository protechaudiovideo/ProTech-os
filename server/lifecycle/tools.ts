// GrokBot tools for the job lifecycle (LIF-100..102). Bots read a job's stage, blockers and readiness, read the
// daily reports ("I could just have my main bot check that report"), and add scope changes from call and text
// summaries to the job's change-order draft. Bots never price, approve or send a change order, never confirm a
// stage and never see logins.
import type { Principal } from '../access/permissions';
import { fieldProducts } from './field-change';
import { changeReviewSchema, fieldPrice, billedTechnicians, changeOrderHourlyCents, changeOrderTechnicians, CHANGE_ORDER_TECH_RATE_CENTS, CHANGE_ORDER_TECH_CAP } from '@shared/field-change';
import { createJobDraft, jobComms, prepareComms } from './comms';
import { messageContext } from './message-context';
import { jobAccessStatus } from './job-access';
import { jobDraftSchema } from '@shared/job-messages';
import { hasScope } from '../access/middleware';
import { z } from 'zod';
import { isFieldUser, runsJobs, seesMoney } from '@shared/lifecycle';
import { forbidden } from '../lib/http';
import { myDay } from './my-day';
import { registerTool } from '../platform/mcp';
import { addChangeOrderItem, listChangeOrders, unsentChangeOrderSummaries } from './change-orders';
import './report-tools';
import { filedReport } from './report-day';
import { visitSummary } from './visits';
import { listDailyReports, missingDailyReports } from './daily-reports';
import { computeReadiness } from './readiness';
import { readinessForViewer } from './materials-review';
import { computeLifecycle } from './stages';
import { jobOr404, localDate } from './store';
import { deliveryStates } from '../proposals/portal/delivery';

registerTool({
  name: 'change_order_add_item', module: 'crm', prefix: 'change_order', access: 'write', strictInput: true,
  permitted: p => isFieldUser(p) || runsJobs(p),
  description: 'Add a scope change to a job’s rolling change-order draft (from a call, text or meeting summary). Name the item or the work; catch-all lines like "extra parts" are refused. The same sourceRef is added once. Office draft only. For new labor, include actual technicians and elapsed hours per technician. Billing caps at two technicians. Split intervals where staffing changes. Include review only for an identified requester and confirmed classification. Unconfirmed details stay pending manager review. For Mike’s fixed price use change_order_field_preview without submitting. The office prices and sends it; nothing reaches the client.',
  input: {
    jobId: z.string().uuid().describe('The CRM job (project) id'),
    description: z.string().min(1).max(500).describe('What changed, e.g. "Add 2 in-ceiling speakers in the den"'),
    review: changeReviewSchema.optional(),
    kind: z.enum(['scope', 'equipment', 'labor', 'note']).optional().describe('scope (default), equipment, labor (give actual technicians and hours per technician) or note'),
    quantity: z.number().positive().max(10_000).optional(),
    technicians: changeOrderTechnicians.optional().describe('Required on new labor lines. Give actual headcount even above two.'),
    hours: z.number().positive().max(500).optional().describe('Elapsed hours for this group. Do not multiply by technician count.'),
    note: z.string().max(2000).optional().describe('Where it came from, e.g. "Call with client 12/3"'),
    sourceRef: z.string().max(200).optional().describe('An id for the source (call or message id): the same id is added only once'),
  },
  async handler(args, { db, principal }) {
    await jobOr404(db, args.jobId);
    const out = await addChangeOrderItem(db, {
      jobId: args.jobId, review: args.review, kind: args.kind ?? 'scope', description: args.description, quantity: args.quantity, technicians: args.technicians ?? null, hours: args.hours ?? null,
      note: args.note ?? null, source: 'bot', sourceRef: args.sourceRef ?? null, dedupeKey: args.sourceRef ? `bot:${args.sourceRef}` : null,
      by: { userId: principal.userId, name: principal.tokenName ? `${principal.name} (${principal.tokenName})` : principal.name },
    });
    return { lineId: out.item.id, changeOrder: { id: out.changeOrder.id, number: out.changeOrder.seq, status: out.changeOrder.status }, alreadyThere: out.deduped };
  },
});

registerTool({
  name: 'job_lifecycle_get', module: 'crm', prefix: 'job', access: 'read',
  description: 'A job’s stage (Lead → … → Service), what is blocking the next step, including intake site matches, the current kickoff checklist (job_kickoff_get has the PM package), the install schedule and the T-2 readiness check (lines required vs on hand vs in transit, van sundries). Assigned field staff with Projects scope also see room visit summaries. The short total includes toVerify lines. Verify those quantities first. No price or purchase authority.',
  input: { jobId: z.string().uuid() },
  async handler({ jobId }, { db, principal }) {
    const view = await computeLifecycle(db, jobId, principal);
    const readiness = await computeReadiness(db, jobId);
    return {
      jobId, visits: await visitSummary(db, jobId, principal), projectStage: view.projectStage, current: view.current, blocking: view.blocking, readyBlockers: view.readyBlockers,
      stages: view.stages.map((s) => ({ stage: s.label, done: s.done, how: s.how, detail: s.detail })),
      kickoff: view.kickoff.map((k) => ({ item: k.label, done: k.done, detail: k.detail })),
      schedule: { installStart: view.schedule.installStart, installEnd: view.schedule.installEnd, crew: view.schedule.crew.map((c) => c.name) },
      readiness: { ready: readiness.ready, totals: readiness.totals, blockers: readiness.blockers, notReady: readiness.lines.filter((l) => !l.ready).map((l) => ({ item: l.name, required: l.required, onHand: l.onHand, inTransit: l.inTransit, status: l.status, short: l.short, verifyQuantity: l.verifyQuantity })) },
    };
  },
});

registerTool({
  name: 'daily_report_list', module: 'crm', prefix: 'daily_report', access: 'read', permitted: isFieldUser, strictInput: true,
  description: 'Field team only. The daily reports filed for a job, newest first: done, left, went well, didn’t go well, notes, to order, change orders and scope changes. A null review marks historical reports. Use daily_report_day for crew notes and open issues.',
  input: { jobId: z.string().uuid(), limit: z.number().int().min(1).max(60).optional() },
  async handler({ jobId, limit }, { db, principal }) {
    if (!isFieldUser(principal)) throw forbidden();
    await jobOr404(db, jobId);
    const reports = await listDailyReports(db, jobId, limit ?? 10);
    return reports.map(filedReport).map((r) => ({ id: r.id, date: r.date, by: r.authorName, review: r.review, ...r.sections, toOrder: r.toOrder, scopeChanges: r.scopeChanges, submittedAt: r.submittedAt }));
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
  description: 'Inspect one CRM job’s materials readiness, engineering blockers, counted equipment, ETA, staging, pull lists and van sundries. totals.toVerify is the subset of totals.short needing a count. A line with verifyQuantity needs verification of its short units first. These gaps are never order quantities. The whole-job summary does not release work. With CRM and Projects read access, job managers may see materialsReview on an unlinked legacy job. Review only. Never count, attach or order a possible list. With Projects access see room visit holds and dispatch status. Use job_field_visits for evidence and job_lifecycle_get for kickoff.',
  input: { jobId: z.string().uuid() },
  async handler({ jobId }, { db, principal }) {
    const job = await jobOr404(db, jobId);
    return { jobId, jobName: job.name, ...await readinessForViewer(db, jobId, principal), visits: await visitSummary(db, jobId, principal) };
  },
});

registerTool({
  name: 'job_my_day', module: 'crm', prefix: 'job', access: 'read', strictInput: true, permitted: isFieldUser,
  description: 'Field team only. Show the caller’s day, install windows, site details, readiness, pull lists, confirmed lead, filing status and upcoming assignments. Projects scope also includes open follow-ups and prior work. Technicians see their own and unassigned jobs. In readiness, toVerify is included in short. Check verifyQuantity lines before reporting missing gear. Managers see the full day. If siteReview is present, use its link to check the property before travel. Never infer a route from another property. No logins.',
  input: dayInput,
  async handler({ date }, { db, principal }) {
    if (!isFieldUser(principal)) throw forbidden();
    const day = await myDay(db, principal, date, false);
    const detailed = hasScope(principal, 'projects', 'view');
    return {
      date: day.date, upcoming: day.upcoming, ...(detailed && { issues: day.issues }),
      jobs: await Promise.all(day.jobs.map(async ({ logins: _private, previous, ...job }) => ({
        ...job, ...(detailed && { previous, visits: await visitSummary(db, job.id, principal, day.date) }),
      }))),
    };
  },
});

registerTool({
  name: 'daily_report_missing', module: 'crm', prefix: 'daily_report', access: 'read', strictInput: true, permitted: runsJobs,
  description: 'Project managers and admins only. List installation jobs missing a lead report for a date, including crew note counts and the named lead when assigned. Does not send reminders.',
  input: dayInput,
  async handler({ date = localDate() }, { db, principal }) {
    if (!runsJobs(principal)) throw forbidden();
    return { date, missing: await missingDailyReports(db, date) };
  },
});

registerTool({
  name: 'change_order_list', module: 'crm', prefix: 'change_order', access: 'read', strictInput: true,
  description: 'Managers with field pricing access can verify courtesy status only. Read fixedPrice, clientSigned, clientDeclined, scopeAccepted and linked sourceItemId. Labor lines label laborUnit. New office and field changes use capped_technician_hour. Read technicians for staffing and billableTechnicians for the cap of two. Preserve legacy elapsed_crew_hour and technician_hour. These are calculation units only. Check signed scope and resolve conflicts before quoting. A converted office line finds its field quote. Approved is internal only. A sent change with sentAt=null has a client link but no confirmed send. A send date alone does not establish receipt or approval. Managers with pricing access can inspect delivery by channel. Sent means provider acceptance. When heldForVerification is true, never retry. A line with reviewComplete false needs manager classification. Only a signed and accepted change authorizes work. List a CRM job’s change orders, newest first, or find one by exact changeOrderId, lineId, status or line description. Returns all active lines on matching orders. Use to verify change_order_add_item. No pricing, approval notes, promises or attachments.',
  input: {
    jobId: z.string().uuid(), changeOrderId: z.string().uuid().optional(), lineId: z.string().uuid().optional(),
    fixedPrice: z.boolean().optional().describe('True for field changes only, false for ordinary office change orders.'),
    status: z.enum(['draft', 'ready', 'approved', 'declined', 'sent', 'courtesy']).optional(),
    q: z.string().trim().min(1).max(100).optional(), ...pageInput,
  },
  async handler(args, { db, principal }) {
    const job = await jobOr404(db, args.jobId);
    // Descriptions sometimes include quoted prices. Filter the visible text, never the hidden original.
    const orders = (await listChangeOrders(db, job.id, false, canPreviewField(principal))).map(order => ({
      ...order,
      lines: order.courtesy ? [] : order.lines.map(line => ({
        ...line,
        description: /[$€£]|\b(?:USD|dollars?|cents?)\b/i.test(line.description) ? '[Description contains pricing]' : line.description,
      })),
    }));
    const term = args.q?.toLowerCase();
    const selected = orders.filter(order =>
      (args.fixedPrice === undefined || !!order.fixedPrice === args.fixedPrice) &&
      (!args.changeOrderId || order.id === args.changeOrderId) && (!args.status || order.status === args.status) &&
      ((!args.lineId && !term) || (!!args.lineId && !term && order.sourceItemId === args.lineId) || order.lines.some(line =>
        (!args.lineId || line.id === args.lineId) && (!term || line.description.toLowerCase().includes(term)))));
    const result = page(selected, args);
    const delivery = canPreviewField(principal)
      ? await deliveryStates(db, 'change_order', result.changeOrders.map(order => order.id), job.id) : null;
    return {
      jobId: job.id, jobName: job.name, ...result,
      changeOrders: result.changeOrders.map(({ id, seq, status, readyAt, decidedAt, sentAt, lines, laborUnit, fixedPrice, courtesy, clientSigned, clientDeclined, scopeAccepted, sourceItemId, revisedById }) => ({
        ...(delivery && { delivery: delivery.get(id) }),
        id, number: seq, status, readyAt, decidedAt, sentAt, fixedPrice, courtesy, clientSigned, clientDeclined, scopeAccepted, sourceItemId, revisedById,
        lines: lines.map(({ id, kind, description, quantity, technicians, hours, source, createdAt, reviewComplete }) =>
          ({ id, kind, description, quantity, technicians, hours, source, createdAt, reviewComplete,
            ...(kind === 'labor' && { laborUnit }),
            ...(kind === 'labor' && laborUnit === 'capped_technician_hour' && technicians && { billableTechnicians: billedTechnicians(technicians) }),
          })),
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
  description: 'Review draft types, audience, schedule, review, staleness, holds and confirmed delivery for a CRM job. Sent means the provider accepted the request and supplied a reference. It does not confirm delivery. Unknown holds repeat delivery until verified with the provider. repeatApprovalRequired means a signed-in administrator must explicitly review another copy. Job managers with CRM and Projects read access only. No message text, recipient details, sending or skipping.',
  input: { jobId: z.string().uuid() },
  async handler({ jobId }, { db }) {
    await jobOr404(db, jobId);
    return (await jobComms(db, jobId)).map(({ id, kind, label, channel, dueAt, status, kindOn, audience, reviewed, stale, reason, repeat, deliveredAt }) =>
      ({ id, kind, label, channel, dueAt, status, kindOn, audience, reviewed, stale, repeatApprovalRequired: !!repeat && !reviewed, heldForReview: !!reason || status === 'unknown' || (status === 'prepared' && !reviewed), deliveredAt }));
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
  description: 'Preview fixed field labor for a manager. Enter actual technicians and elapsed minutes once. Returns capped_technician_hour with at most two billed. Office changes use entered hours without field rounding. Excludes equipment and discounts. Never creates, authorizes, sends or invoices a change.',
  input: { minutes: z.number().int().min(0).max(60000), separateTrip: z.boolean(),
    technicians: changeOrderTechnicians.describe('Actual headcount, even if more than two. The calculator applies the billing limit.') },
  async handler(args, { principal }) {
    if (!canPreviewField(principal)) throw forbidden();
    const { billableMinutes, laborCents } = fieldPrice({ ...args, kind: 'addition', items: [], discountCents: 0 });
    return { laborUnit: 'capped_technician_hour', technicians: args.technicians, billableTechnicians: billedTechnicians(args.technicians),
      technicianCap: CHANGE_ORDER_TECH_CAP, technicianRateCents: CHANGE_ORDER_TECH_RATE_CENTS,
      crewRateCents: changeOrderHourlyCents(args.technicians), billableMinutes, laborCents, requiresClientSignature: true };
  },
});


const canCoordinate = (p: Principal) => runsJobs(p) && hasScope(p, 'projects', 'view');
registerTool({
  name: 'job_access_status', module: 'crm', prefix: 'job', access: 'read', strictInput: true, permitted: canCoordinate,
  description: 'Check whether a temporary access form is waiting, received, invalid, revoked or expired. No links, usernames or secrets. A signed-in job manager creates or revokes forms under Logins.',
  input: { jobId: z.uuid() },
  async handler({ jobId },{ db }) {
    await jobOr404(db, jobId);
    return { forms: await jobAccessStatus(db,jobId) };
  },
});
registerTool({
  name: 'job_communication_options', module: 'crm', prefix: 'job', access: 'read', strictInput: true, permitted: canCoordinate,
  description: 'List draft kinds and contextVersion per current client or builder contact for a managed job. No addresses or message content. Verify builder identity before drafting. No delivery.',
  input: { jobId: z.uuid() },
  async handler({ jobId },{ db }) {
    const c = await messageContext(db,jobId);
    return { installStart:c.facts.installStart, materialCount:c.materialCount, options:c.templates.map(t => ({
      kind:t.kind, label:t.label, contactId:t.contactId, audience:t.contactId ? 'builder' : 'client', contextVersion:t.contextVersion,
    })) };
  },
});
registerTool({
  name: 'job_communication_prepare', module: 'crm', prefix: 'job', access: 'write', strictInput: true, permitted: canCoordinate,
  description: 'Refresh scheduled drafts for one job. Stale approvals are invalidated. Never approves or sends. Read back with job_communications.',
  input: { jobId: z.uuid() },
  async handler({ jobId },{ db }) {
    await jobOr404(db,jobId);
    return prepareComms(db, new Date(), jobId);
  },
});
registerTool({
  name: 'job_communication_draft', module: 'crm', prefix: 'job', access: 'write', strictInput: true, permitted: canCoordinate,
  description: 'Create a private project email draft for human review. Use contactId (null for client), kind and contextVersion from job_communication_options. Use a stable requestId and ISO UTC dueAt. Matching drafts reuse the pending item. Do not retry an unknown delivery with a new ID. Repeats require explicit human review. No credentials or private links. Never approves, releases or sends. Verify status with job_communications.',
  input: { jobId: z.uuid(), ...jobDraftSchema.shape },
  async handler({ jobId, ...input },{ db,req }) {
    return createJobDraft(db, req, jobId, input);
  },
});
