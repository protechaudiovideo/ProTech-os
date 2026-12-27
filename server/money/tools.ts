// Read-only projections. Never return a full payment, invoice, processor response or customer pay link.
import { BILLING_PERIODS } from '@shared/service';
import { serviceRateCents } from '../service/tickets';
import { z } from 'zod';
import * as agent from './agent-views';
import { getPaymentSettings } from './payment-settings';
import { stripeState } from './stripe';
import { isFieldUser, runsJobs } from '@shared/lifecycle';
import { INVOICE_STATUSES, PAYMENT_METHODS, PAYMENT_STATUSES } from '@shared/payments';
import { badRequest, forbidden } from '../lib/http';
import { canSync } from '../dtools/access';
import { jobOr404 } from '../lifecycle/store';
import { registerTool } from '../platform/mcp';
import { collectionQueue, inspectCollection, subjectInput } from './collections';
import { reviewEvidence } from './evidence';
import { jobInvoiceHistory } from './job-archive';
import { closeoutView } from './closeout';
import { invoiceViews, listInvoices } from './invoices';
import { invoiceLedger } from './settlement';
import { jobLabor } from './labor';
import { jobCrewTime } from './crew-time';
import { fieldReconciliation } from './field-reconciliation';
import { fieldSourceRefs } from './field-sources';
import { checkMilestone, loadMilestone, milestoneViews } from './milestones';
import { listPayments, paymentDetail } from './payments';
import { qboStatus } from './qbo';
import { getMoneySettings } from './reminders';

const { reads, finance, invoice, payment } = agent;
const office = { module: 'balances', prefix: 'money', access: 'read', strictInput: true, permitted: finance } as const;
const ledger = { ...office, permitted: agent.ledger };
const jobRead = { module: 'crm', prefix: 'money', access: 'read', strictInput: true } as const;
const id = z.string().uuid();
const filters = { jobId: id.optional(), customerId: id.optional(), offset: z.number().int().min(0).max(2147483647).optional(),
  limit: z.number().int().min(1).max(100).optional() };

registerTool({
  ...ledger, name: 'money_invoices',
  description: 'Find invoices by number, label, customer or job. Filter by status (open includes issued, sent and partially paid). Amounts in cents. Use nextOffset for more. With jobId, history lists separately verified D-Tools invoices and possible duplicate holds. Never infer payment from history.',
  input: { ...filters, q: z.string().trim().min(1).max(100).optional(), status: z.enum([...INVOICE_STATUSES, 'open']).optional() },
  async handler({ offset = 0, limit = 30, ...args }, { db }) {
    const history = args.jobId ? (await jobInvoiceHistory(db, args.jobId, args.customerId))?.history : undefined;
    const rows = await listInvoices(db, { ...args, limit: limit + 1, offset });
    return { history, invoices: rows.slice(0, limit).map(invoice), nextOffset: rows.length > limit ? offset + limit : null };
  },
});

registerTool({
  ...ledger, name: 'money_invoice_get',
  description: 'Inspect one invoice, line items, outstanding balance in cents and reminder holds. Promised dates pause through that day. Pending transfers and disputes also pause reminders. A sending email is in progress. An uncertain result requires a signed-in administrator to check the provider. Never retry it blindly. Use settlement.state to distinguish open, partial, processing, review, paid and void. Only settlement.paid confirms the invoice is covered after refunds and excluding card surcharges. Use money_payments with invoiceId to check receipts. Job history is read-only D-Tools context, separate from payments. No private checkout links.',
  input: { invoiceId: id },
  async handler({ invoiceId }, { db }) {
    const { invoice: native, settlement } = await invoiceLedger(db, invoiceId);
    const [row] = await invoiceViews(db, [native]);
    const history = row?.jobId ? (await jobInvoiceHistory(db, row.jobId))?.history : undefined;
    return { history, ...agent.invoiceDetail(row!), settlement };
  },
});

registerTool({
  ...ledger, name: 'money_payments',
  description: 'List ledger payments by invoice, customer, job, status, method or inclusive dates. Amounts in cents. Voided and pending entries are not settled payments. receiptEmails separates the processing notice from the settled receipt. Uncertain emails require provider review and must not be retried. Pass nextOffset for more.',
  input: { ...filters, invoiceId: id.optional(), status: z.enum([...PAYMENT_STATUSES, 'voided']).optional(), method: z.enum(PAYMENT_METHODS).optional(),
    from: z.iso.date().optional(), to: z.iso.date().optional() },
  async handler({ offset = 0, limit = 30, ...args }, { db }) {
    if (args.from && args.to && args.from > args.to) throw badRequest('Start date must not follow end date.');
    const { rows } = await listPayments(db, { ...args, limit: limit + 1, offset });
    return { payments: rows.slice(0, limit).map(payment), nextOffset: rows.length > limit ? offset + limit : null };
  },
});

registerTool({
  ...ledger, name: 'money_payment_get',
  description: 'Read one payment, its invoice attribution, settlement and refund history in cents. receiptEmails gives the phase, time and outcome. Sent means the email provider accepted it. Recorded is an older entry without a provider ID. Check uncertain outcomes with the provider. No processor references, bank details or notes.',
  input: { paymentId: id },
  async handler({ paymentId }, { db }) {
    const detail = await paymentDetail(db, paymentId);
    return agent.paymentRecord(detail);
  },
});

registerTool({
  ...ledger, name: 'money_collection_plan',
  description: 'Read the office follow-up queue or one sent invoice. Unconfirmed first delivery has no overdue day. Use invoices for native invoices and milestones for external numbers. Inspect due morning, personal draft status, text eligibility, pauses, installation review, owner decisions and uncertain delivery. No message content, links to pay, sending, contact changes or suspension.',
  input: { target: subjectInput.strict().optional(), offset: filters.offset, limit: filters.limit },
  async handler({ target, offset = 0, limit = 50 }, { db }) {
    const scoped = target ? (await inspectCollection(db, target))?.view : null;
    const queue = target ? scoped ? [scoped] : [] : await collectionQueue(db);
    return { total: queue.length, items: queue.slice(offset, offset + limit).map(({ email, text, ...item }) => item) };
  },
});

registerTool({
  ...ledger, name: 'money_milestones',
  description: 'Inspect the agreed invoice schedule, event status, due dates, review holds, issuance, approval and payment. Review the original payer and job link when the signed customer no longer matches. Prewire, equipment installation and trained handover require distinct observations. A date on the calendar does not earn an invoice. Positive paidCents without paidAt indicates direct installments, not full clearance. Use money_milestone_check before requesting a human review. Review read-only D-Tools history even when no schedule exists. Historical invoices never prove payment. Amounts in cents.',
  input: { jobId: id },
  async handler({ jobId }, { db }) {
    await jobOr404(db, jobId);
    const history = (await jobInvoiceHistory(db, jobId))?.history;
    const { schedule, milestones } = await milestoneViews(db, jobId);
    return { jobId, history, schedule: schedule && { terms: schedule.termsName, totalCents: schedule.totalCents, autoInvoice: schedule.autoInvoice },
      milestones: milestones.map(agent.milestone) };
  },
});

registerTool({
  ...ledger, name: 'money_milestone_check',
  description: 'Check the signed customer, job, earned event and amount before requesting human review. Includes direct partial payments, optional invoice number duplication and read-only D-Tools invoice history. Unresolved history needs office reconciliation. Does not issue, approve or send anything.',
  input: { milestoneId: id, invoiceNumber: z.string().trim().min(1).max(60).optional() },
  async handler({ milestoneId, invoiceNumber }, { db }) {
    const milestone = await loadMilestone(db, milestoneId);
    const history = (await jobInvoiceHistory(db, milestone.jobId))?.history;
    const checks = await checkMilestone(db, milestone, undefined, invoiceNumber);
    return { milestoneId, history, ok: !history?.needsReconciliation && checks.every(c => c.ok), checks: checks.map(agent.check) };
  },
});

registerTool({
  ...office, name: 'money_quickbooks_status',
  description: 'Read stored QuickBooks connection and last sync status. Does not refresh credentials or start a sync.',
  input: {},
  async handler(_, { db }) {
    return agent.quickbooks(await qboStatus(db));
  },
});

registerTool({
  ...office, name: 'money_reminder_settings',
  description: 'Check overdue reminder settings and sender address. The existing email switch applies to standard 7, 14 and 30 day levels. Project drafts and text reviews stay private. See money_collection_plan. Review payment promises, replies, disputes and pending transfers before follow-up. Delivery has separate controls. No message content or sends.',
  input: {},
  async handler(_, { db }) {
    return agent.reminderSettings(await getMoneySettings(db));
  },
});

registerTool({
  ...jobRead, name: 'money_field_reconciliation',
  permitted: p => p.isAdmin && agent.labor(p),
  description: 'Admin labor evidence for completed jobs. Use jobId for one job. With all sync scopes, includeSourceRefs can return exact dtools_labor_records filters. Held means no safe lookup. linkedPersonHours combines usable employee time and subcontractor invoiced person-hours. Estimated boundaries are a subset of invoiced time. Unsupported records stay separate. Only employees contribute site presence, PM, travel, lunch and crew evidence. installationPersonHours includes paid lunch. handsOnPersonHours, elapsed installationCrewHours and programmingHours exclude known lunch. Missing lunch is unknown. disputedLunchEntries counts entries on days when a saved lunch no longer fits the punches. Check the shift times before comparing. [pm] or [project management] identifies PM work. [addition] has no signed change ID. Check proposalUnit, issues and excludedEntries. Compare only non-null varianceHours. No worker identities, payroll or edits.',
  input: {
    limit: z.number().int().min(1).max(50).optional(), offset: filters.offset,
    jobId: filters.jobId.describe('One exact completed job. Omit offset.'),
    includeSourceRefs: z.literal(true).optional().describe('Requires jobId and all D-Tools sync scopes. For a matched legacy job, pass sourceRefs.project, quote or changes to dtools_labor_records. Keep runId. Partial archives can omit records. Never sum changes or treat a match as verified hours or signatures.'),
  },
  async handler({ limit, offset, jobId, includeSourceRefs }, { db, principal }) {
    if (jobId && offset) throw badRequest('Omit offset when looking up one job.');
    if (!includeSourceRefs) return fieldReconciliation(db, limit, offset, jobId);
    if (!canSync(principal)) throw forbidden();
    if (!jobId) throw badRequest('Source references require an exact jobId.');
    return db.transaction(async tx => {
      const report = await fieldReconciliation(tx, 1, 0, jobId);
      const item = report.items[0];
      // A non-null original already passed the report's single accepted proposal and owner checks.
      const sourceRefs = await fieldSourceRefs(tx, item?.quotedHours != null ? item.jobId : null);
      return { ...report, sourceRefs };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  },
});

registerTool({
  ...jobRead, name: 'money_job_labor',
  permitted: agent.labor,
  description: 'Compare the budget with summed person-hours across all linked closed Timeclock entries after recorded breaks. Open entries are counted separately. Use money_job_crew_time for elapsed on-site hours or money_field_reconciliation for completed jobs and programming. No staff breakdown, wages or billing amounts.',
  input: { jobId: id },
  async handler({ jobId }, { db }) {
    await jobOr404(db, jobId);
    return { jobId, ...agent.hours(await jobLabor(db, jobId)) };
  },
});

registerTool({
  ...jobRead, name: 'money_job_crew_time',
  permitted: agent.labor,
  description: 'Gross elapsed on-site hours on a linked job by Eastern day. Compare all usable records, including manual and invoice entries, with clock-only coverage. Gross windows include lunch. An estimated invoice boundary cannot prove attendance. For completed jobs use money_field_reconciliation for employee coverage. One, two and threePlus count hours by concurrent crew size. Excludes service, travel and open shifts. Check onSite.auditEditedEntries separately. Conflicts count affected entries and person-hours overlapping other work or drives, merged per person. No names, rates or budget decisions.',
  input: { jobId: id },
  async handler({ jobId }, { db }) {
    await jobOr404(db, jobId);
    return { jobId, ...await jobCrewTime(db, jobId) };
  },
});

registerTool({
  ...jobRead, name: 'money_job_evidence',
  permitted: p => reads(p, 'projects') && isFieldUser(p),
  description: 'Read only. Actual prewire, return, equipment installation, cancellation, trained handover and final punch dates. Lists conflicting room evidence and where a person can correct it. No invoices, notes, staff identities, sign-offs or payment actions.',
  input: { jobId: id },
  async handler({ jobId }, { db }) {
    await jobOr404(db, jobId);
    const { row, prewireConflict, installConflict, handoverConflict } = await reviewEvidence(db, jobId);
    return {
      jobId, prewireCompleteOn: row?.prewireCompleteOn ?? null, prewireReturnOn: row?.prewireReturnOn ?? null,
      firstInstallOn: row?.firstInstallOn ?? null, installCanceledOn: row?.installCanceledOn ?? null,
      handoverOn: row?.handoverOn ?? null, punchCompleteOn: row?.punchCompleteOn ?? null,
      conflicts: [prewireConflict, installConflict, handoverConflict].filter(Boolean), reviewIn: '/projects/' + jobId + '?tab=closeout',
    };
  },
});

registerTool({
  ...jobRead, name: 'money_job_closeout',
  permitted: p => reads(p, 'projects') && (runsJobs(p) || isFieldUser(p)),
  description: 'Inspect installation progress, outstanding materials and open change orders. An open equipment check holds its line even without a room. Inventory read access also provides a link ID for inventory_staging. Use job_handover for training, usability and punch work. Register and plan status require Service scope. Final invoice status requires finance access. No sign-offs.',
  input: { jobId: id },
  async handler({ jobId }, { db, principal }) {
    const view = await closeoutView(db, jobId, finance(principal));
    const steps = view.steps.filter(s => {
      if (s.key === 'register' || s.key === 'plan') return reads(principal, 'service');
      if (s.key === 'final_invoice') return finance(principal);
      return ['installed', 'change_orders', 'guide'].includes(s.key);
    }).map(({ key, label, done }) => ({ key, label, done }));
    return { jobId, steps, ...(finance(principal) ? { finalInvoiceState: view.finalMilestone?.state ?? null } : {}), installed: view.lines.filter(l => l.done).length, total: view.lines.length,
      outstanding: agent.closeoutLines(principal, view.lines.filter(l => !l.done)), openChangeOrders: view.openChangeOrders };
  },
});

registerTool({
  ...office, name: 'money_payment_settings',
  description: 'Inspect invoice email, receipt, change order and payment readiness settings. Card fee status distinguishes saved preference from application to clients. Unverified fees are withheld. Simulation applies only to isolated tests. No rates or funding details. New invoice instructions prefer bank transfer and offer card, or are custom. Existing invoices and schedules retain their terms. Delivery has separate approval and destination controls. No client links, custom text, keys, provider calls or setting changes.',
  input: {},
  async handler(_, { db }) {
    return agent.paymentSettings(await getPaymentSettings(db), await stripeState(db));
  },
});

registerTool({
  ...office, name: 'money_service_rate',
  permitted: p => finance(p) && reads(p, 'service'),
  description: 'Read the office service rate in cents and supported plan billing periods. Requires finance access and both Balances and Service read scopes. Does not change rates.',
  input: {},
  handler: async (_, { db }) => ({ hourlyRateCents: await serviceRateCents(db), billingPeriods: BILLING_PERIODS }),
});
