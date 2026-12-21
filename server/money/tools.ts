// Read-only projections. Never return a full payment, invoice, processor response or customer pay link.
import { BILLING_PERIODS } from '@shared/service';
import { serviceRateCents } from '../service/tickets';
import { z } from 'zod';
import { atLeast } from '@shared/modules';
import { isFieldUser, runsJobs } from '@shared/lifecycle';
import { seesFinances } from '@shared/money';
import { INVOICE_STATUSES, PAYMENT_METHODS, PAYMENT_STATUSES } from '@shared/payments';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { badRequest } from '../lib/http';
import { jobOr404 } from '../lifecycle/store';
import { registerTool } from '../platform/mcp';
import { closeoutView } from './closeout';
import { invoiceViews, listInvoices, loadInvoice, type InvoiceView } from './invoices';
import { jobLabor } from './labor';
import { checkMilestone, loadMilestone, milestoneViews } from './milestones';
import { listPayments, paymentDetail, type PaymentRow } from './payments';
import { qboStatus } from './qbo';
import { getMoneySettings } from './reminders';

const reads = (p: Principal, module: string) => atLeast(p.access[module] ?? 'none', 'view') && hasScope(p, module, 'view');
const finance = (p: Principal) => seesFinances(p) && reads(p, 'balances');
const office = { module: 'balances', prefix: 'money', access: 'read', strictInput: true, permitted: finance } as const;
const ledger = { ...office, permitted: (p: Principal) => finance(p) && reads(p, 'crm') };
const jobRead = { module: 'crm', prefix: 'money', access: 'read', strictInput: true } as const;
const id = z.string().uuid();
const filters = { jobId: id.optional(), customerId: id.optional(), offset: z.number().int().min(0).max(2147483647).optional(),
  limit: z.number().int().min(1).max(100).optional() };

function invoice(i: InvoiceView) {
  return { id: i.id, number: i.number, kind: i.kind, status: i.status, label: i.label, jobId: i.jobId, jobName: i.jobName,
    customerId: i.customerId, customerName: i.customerName, milestoneId: i.milestoneId, amountCents: i.amountCents, paidCents: i.paidCents,
    pendingCents: i.pendingCents, balanceCents: i.balanceCents, dueDate: i.dueDate, overdue: i.overdue, daysOverdue: i.daysOverdue,
    issuedAt: i.issuedAt, sendState: i.sendState, sentAt: i.sentAt, paidAt: i.paidAt, voidedAt: i.voidedAt };
}

function payment(p: PaymentRow) {
  return { id: p.id, status: p.status, method: p.method, provider: p.provider, livemode: p.livemode,
    invoiceId: p.invoiceId, invoiceNumber: p.invoiceNumber, jobId: p.jobId, jobName: p.jobName, customerId: p.customerId, customerName: p.customerName,
    amountCents: p.amountCents, appliedCents: p.appliedCents, refundedCents: p.refundedCents, surchargeCents: p.surchargeCents, feeCents: p.feeCents,
    netCents: p.netCents, receivedAt: p.receivedAt, settledAt: p.settledAt, receiptState: p.receiptState };
}

registerTool({
  ...ledger, name: 'money_invoices',
  description: 'Find invoices by number, label, customer or job. Filter by status (open includes issued, sent and partially paid). Amounts in cents. Use nextOffset for more.',
  input: { ...filters, q: z.string().trim().min(1).max(100).optional(), status: z.enum([...INVOICE_STATUSES, 'open']).optional() },
  async handler({ offset = 0, limit = 30, ...args }, { db }) {
    const rows = await listInvoices(db, { ...args, limit: limit + 1, offset });
    return { invoices: rows.slice(0, limit).map(invoice), nextOffset: rows.length > limit ? offset + limit : null };
  },
});

registerTool({
  ...ledger, name: 'money_invoice_get',
  description: 'Inspect one invoice, line items and outstanding balance in cents. Use money_payments with invoiceId to check receipts. No private checkout links.',
  input: { invoiceId: id },
  async handler({ invoiceId }, { db }) {
    const [row] = await invoiceViews(db, [await loadInvoice(db, invoiceId)]);
    return { ...invoice(row!), lines: row!.lines.map(({ label, amountCents }) => ({ label, amountCents })) };
  },
});

registerTool({
  ...ledger, name: 'money_payments',
  description: 'List ledger payments by invoice, customer, job, status, method or inclusive dates. Amounts in cents. Voided and pending entries are not settled payments. Pass nextOffset for more.',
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
  description: 'Read one payment, its invoice attribution, settlement and refund history in cents. No processor references, bank details or notes.',
  input: { paymentId: id },
  async handler({ paymentId }, { db }) {
    const detail = await paymentDetail(db, paymentId);
    return { payment: payment(detail.payment!), refunds: detail.refunds.map(({ id, amountCents, status, createdAt }) => ({ id, amountCents, status, createdAt })) };
  },
});

registerTool({
  ...ledger, name: 'money_milestones',
  description: 'Read a job’s invoice schedule, milestone IDs, due dates, approval and payment status. Positive paidCents without paidAt indicates direct installments, not full clearance. Use money_milestone_check before requesting a human review. Amounts in cents.',
  input: { jobId: id },
  async handler({ jobId }, { db }) {
    await jobOr404(db, jobId);
    const { schedule, milestones } = await milestoneViews(db, jobId);
    return { jobId, schedule: schedule && { terms: schedule.termsName, totalCents: schedule.totalCents, autoInvoice: schedule.autoInvoice },
      milestones: milestones.map(m => ({ id: m.id, label: m.label, seq: m.seq, trigger: m.trigger, status: m.status, percent: m.percent,
        dueDate: m.dueDate, daysOverdue: m.daysOverdue, approvalStatus: m.approvalStatus, scheduledCents: m.scheduledCents,
        amountCents: m.amountCents, invoiceNumber: m.invoiceNumber, invoicedAt: m.invoicedAt, paidAt: m.paidAt, paidCents: m.paidCents })) };
  },
});

registerTool({
  ...ledger, name: 'money_milestone_check',
  description: 'Run a read-only milestone pre-send check including direct partial payments and optional invoice number duplication. Does not issue, approve or send anything.',
  input: { milestoneId: id, invoiceNumber: z.string().trim().min(1).max(60).optional() },
  async handler({ milestoneId, invoiceNumber }, { db }) {
    const checks = await checkMilestone(db, await loadMilestone(db, milestoneId), undefined, invoiceNumber);
    return { milestoneId, ok: checks.every(c => c.ok), checks: checks.map(({ key, label, ok }) => ({ key, label, ok })) };
  },
});

registerTool({
  ...office, name: 'money_quickbooks_status',
  description: 'Read stored QuickBooks connection and last sync status. Does not refresh credentials or start a sync.',
  input: {},
  async handler(_, { db }) {
    const { state, connectedAt, sandbox, lastSyncAt, lastSyncStatus } = await qboStatus(db);
    return { state, connectedAt, sandbox, lastSyncAt, lastSyncStatus };
  },
});

registerTool({
  ...office, name: 'money_reminder_settings',
  description: 'Check the configured overdue reminder preference and sender address. Delivery has separate controls. No message content or sends.',
  input: {},
  async handler(_, { db }) {
    const { remindersToClient, fromEmail } = await getMoneySettings(db);
    return { remindersToClient, fromEmail };
  },
});

registerTool({
  ...jobRead, name: 'money_job_labor',
  permitted: p => reads(p, 'timeclock') && reads(p, 'proposals') && ((runsJobs(p) && reads(p, 'projects')) || finance(p)),
  description: 'Compare budgeted hours with closed Timeclock entries for a job. Open entries are counted separately. No staff breakdown, wages or billing amounts.',
  input: { jobId: id },
  async handler({ jobId }, { db }) {
    await jobOr404(db, jobId);
    const { budgetHours, actualHours, varianceHours, usedPercent, budgetSource, openEntries, linkedProjects } = await jobLabor(db, jobId);
    return { jobId, budgetHours, actualHours, varianceHours, usedPercent, budgetSource, openEntries, linkedProjects };
  },
});

registerTool({
  ...jobRead, name: 'money_job_closeout',
  permitted: p => reads(p, 'projects') && (runsJobs(p) || isFieldUser(p)),
  description: 'Inspect installation progress, outstanding materials and open change orders. Register and plan status require Service scope. Final invoice status requires finance access. No sign-offs.',
  input: { jobId: id },
  async handler({ jobId }, { db, principal }) {
    const view = await closeoutView(db, jobId);
    const steps = view.steps.filter(s => {
      if (s.key === 'register' || s.key === 'plan') return reads(principal, 'service');
      if (s.key === 'final_invoice') return finance(principal);
      return ['installed', 'change_orders', 'guide'].includes(s.key);
    }).map(({ key, label, done }) => ({ key, label, done }));
    return { jobId, steps, installed: view.lines.filter(l => l.done).length, total: view.lines.length,
      outstanding: view.lines.filter(l => !l.done), openChangeOrders: view.openChangeOrders };
  },
});

registerTool({
  ...office, name: 'money_service_rate',
  permitted: p => finance(p) && reads(p, 'service'),
  description: 'Read the office service rate in cents and supported plan billing periods. Requires finance access and both Balances and Service read scopes. Does not change rates.',
  input: {},
  handler: async (_, { db }) => ({ hourlyRateCents: await serviceRateCents(db), billingPeriods: BILLING_PERIODS }),
});
