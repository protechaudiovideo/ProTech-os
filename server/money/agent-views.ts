// Bearer-token HTTP reads and the shared MCP registry use the same allowlists.
// A billing summary is never an authorization to use a client's private link.
import { atLeast } from '@shared/modules';
import { runsJobs } from '@shared/lifecycle';
import { seesFinances, type Check, type MoneySettings } from '@shared/money';
import { DEFAULT_PAYMENT_SETTINGS, type PaymentSettings } from '@shared/payments';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import type { CloseoutView } from './closeout';
import type { InvoiceView } from './invoices';
import type { LaborView } from './labor';
import type { MilestoneView } from './milestones';
import type { PaymentRow, paymentDetail } from './payments';
import type { qboStatus } from './qbo';
import type { StripeState } from './stripe';
import { cardFeeReview } from './card-fees';

export const reads = (p: Principal, module: string) => p.via !== 'device' && atLeast(p.access[module] ?? 'none', 'view') && hasScope(p, module, 'view');

// A hold always follows the item. Only staff who can read both sources can follow its warehouse link.
export function closeoutLines(p: Principal, lines: CloseoutView['lines']) {
  const staging = reads(p, 'inventory') && reads(p, 'projects');
  return lines.map(({ checkProjectId, ...line }) => checkProjectId
    ? { ...line, productCheckOpen: true, ...(staging ? { checkProjectId } : {}) }
    : line);
}

export const finance = (p: Principal) => seesFinances(p) && reads(p, 'balances');
export const ledger = (p: Principal) => finance(p) && reads(p, 'crm');
// Staff screens retain existing role-based access. Bot tokens also need every source scope.
export const staffFinance = (p: Principal) => p.via === 'session' ? seesFinances(p) : finance(p);
export const staffLedger = (p: Principal) => p.via === 'session' ? seesFinances(p) : ledger(p);
export const labor = (p: Principal) => reads(p, 'crm') && reads(p, 'timeclock') && reads(p, 'proposals')
  && ((runsJobs(p) && reads(p, 'projects')) || finance(p));

export function invoice(i: InvoiceView) {
  return { id: i.id, number: i.number, kind: i.kind, status: i.status, label: i.label, jobId: i.jobId, jobName: i.jobName,
    customerId: i.customerId, customerName: i.customerName, milestoneId: i.milestoneId, amountCents: i.amountCents, paidCents: i.paidCents,
    pendingCents: i.pendingCents, balanceCents: i.balanceCents, dueDate: i.dueDate, overdue: i.overdue, daysOverdue: i.daysOverdue,
    followUpHold: i.followUpHold, issuedAt: i.issuedAt, sendState: i.sendState, sentAt: i.sentAt, paidAt: i.paidAt, voidedAt: i.voidedAt };
}

export function payment(p: PaymentRow) {
  return { id: p.id, status: p.status, method: p.method, provider: p.provider, livemode: p.livemode,
    invoiceId: p.invoiceId, invoiceNumber: p.invoiceNumber, jobId: p.jobId, jobName: p.jobName, customerId: p.customerId, customerName: p.customerName,
    amountCents: p.amountCents, appliedCents: p.appliedCents, refundedCents: p.refundedCents, surchargeCents: p.surchargeCents, feeCents: p.feeCents,
    netCents: p.netCents, receivedAt: p.receivedAt, settledAt: p.settledAt, receiptState: p.receiptState,
    receiptEmails: p.receiptEmails.map(({ phase, state, startedAt }) => ({ phase, state, startedAt })) };
}

export function invoiceDetail(i: InvoiceView) {
  return { ...invoice(i), lines: i.lines.map(({ label, amountCents }) => ({ label, amountCents })) };
}

export function paymentRecord(detail: Awaited<ReturnType<typeof paymentDetail>>) {
  return { payment: payment(detail.payment!), refunds: detail.refunds.map(({ id, amountCents, status, createdAt }) => ({ id, amountCents, status, createdAt })) };
}

export function milestone(m: MilestoneView) {
  return {
    id: m.id, label: m.label, seq: m.seq, trigger: m.trigger, status: m.status, percent: m.percent,
    dueDate: m.dueDate, dueSource: m.dueSource, requiresReview: m.requiresReview, followUpHold: m.followUpHold,
    daysOverdue: m.daysOverdue, approvalStatus: m.approvalStatus, scheduledCents: m.scheduledCents,
    amountCents: m.amountCents, invoiceNumber: m.invoiceNumber, invoicedAt: m.invoicedAt, paidAt: m.paidAt, paidCents: m.paidCents,
  };
}

export function check({ key, label, ok, detail }: Check) {
  return { key, label, ok, ...(key === 'evidence' ? { detail } : {}) };
}

export function hours({ budgetHours, actualHours, varianceHours, usedPercent, budgetSource, openEntries, linkedProjects }: LaborView) {
  return { budgetHours, actualHours, varianceHours, usedPercent, budgetSource, openEntries, linkedProjects };
}

export function quickbooks({ state, connectedAt, sandbox, lastSyncAt, lastSyncStatus }: Awaited<ReturnType<typeof qboStatus>>) {
  return { state, connectedAt, sandbox, lastSyncAt, lastSyncStatus };
}

export function reminderSettings({ remindersToClient, fromEmail }: MoneySettings) {
  return { remindersToClient, fromEmail };
}

export function paymentSettings(settings: PaymentSettings, stripe: StripeState) {
  const { autoSendInvoices, emailInvoices, emailReceipts, changeOrderPercent, livePayments } = settings;
  const fee = cardFeeReview(settings, stripe);
  const { mode, ready, webhookConfigured, outboundEnabled, stripePaymentsEnabled } = stripe;
  return {
    cardFee: { configured: settings.cardFeeEnabled, status: fee.status, appliedToClients: fee.customerPercent > 0 },
    settings: { autoSendInvoices, emailInvoices, emailReceipts, changeOrderPercent, livePayments,
      paymentInstructions: settings.terms === DEFAULT_PAYMENT_SETTINGS.terms ? 'bank_then_card' : 'custom' },
    stripe: { mode, ready, webhookConfigured, outboundEnabled, stripePaymentsEnabled },
  };
}
