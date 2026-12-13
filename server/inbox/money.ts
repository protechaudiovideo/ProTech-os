// Money and Service approvals ↔ the inbox (wired at merge, D-42): invoices that passed the pre-send check, service
// billing and plan renewals go to Ben's inbox; answering runs the same decide functions as the module screens,
// and deciding on those screens settles the inbox item. Nothing is sent, charged or written to QuickBooks.
import { sql } from 'drizzle-orm';
import { planTier } from '@shared/service';
import type { Db } from '../db';
import { decideInvoiceApproval, setInvoiceApprovalHandler } from '../money/approvals';
import { decidePlanRenewal, decideServiceBilling, setPlanRenewalApprovalHandler, setServiceBillingApprovalHandler } from '../service/approvals';
import { postInboxItem, registerInboxHandler, settleInboxByKey, type InboxActor } from './store';

const usd = (c: number | null | undefined) => `$${((c ?? 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const invoiceKey = (milestoneId: string) => `invoice:${milestoneId}`;
export const billingKey = (ticketId: string) => `service-billing:${ticketId}`;
export const renewalKey = (planId: string, renewalDate: string) => `plan-renewal:${planId}:${renewalDate}`;

const noteOf = (answer: string) => (/^(approve|decline)$/i.test(answer) ? null : answer.slice(0, 500));
const personOnly = (actor: InboxActor) => actor.kind === 'person' && !!actor.id;

registerInboxHandler('money.invoice', async ({ db, item, outcome, actor, answer }) => {
  if (!personOnly(actor)) return { ok: false, error: 'Approve invoices signed in as yourself.' };
  await decideInvoiceApproval(db, String(item.data.milestoneId), outcome === 'approved' ? 'approve' : 'decline', actor.id!, noteOf(answer));
});
registerInboxHandler('service.billing', async ({ db, item, outcome, actor, answer }) => {
  if (!personOnly(actor)) return { ok: false, error: 'Approve service billing signed in as yourself.' };
  await decideServiceBilling(db, String(item.data.ticketId), outcome === 'approved' ? 'approve' : 'decline', actor.id!, noteOf(answer));
});
registerInboxHandler('service.renewal', async ({ db, item, outcome, actor, answer }) => {
  if (!personOnly(actor)) return { ok: false, error: 'Decide renewals signed in as yourself.' };
  await decidePlanRenewal(db, String(item.data.planId), outcome === 'approved' ? 'approve' : 'decline', actor.id!, noteOf(answer));
});

setInvoiceApprovalHandler(async (db, r) => {
  const [job] = (await db.execute<{ customer_id: string | null }>(sql`select customer_id from core.projects where id = ${r.milestone.jobId}`)).rows;
  const { item } = await postInboxItem(db, {
    type: 'invoice_send', dedupeKey: invoiceKey(r.milestone.id), customerId: job?.customer_id ?? null, coreProjectId: r.milestone.jobId,
    title: `Invoice for ${r.customerName ?? r.jobName}: ${r.milestone.label}, ${usd(r.amountCents)}`.slice(0, 300),
    // A milestone with a ProTech OS invoice (docs/features/payments.md PAY-041): approving emails it with its pay link.
    body: r.milestone.invoiceNumber
      ? `${r.jobName}: ${r.milestone.label} (${Number(r.milestone.percent)}%), invoice ${r.milestone.invoiceNumber}. The pre-send check passed. Approve to email it to the client with its pay link (held, with the reason, until invoice emails and sending are on).`
      : `${r.jobName}: ${r.milestone.label} (${Number(r.milestone.percent)}%). The pre-send check passed. Approve it, then the office sends it from D-Tools/QuickBooks and records the number. Nothing is sent from here.`,
    evidenceUrl: `/projects/${r.milestone.jobId}?tab=invoices`, source: 'money', createdBy: 'Invoicing',
    onAnswer: 'money.invoice', data: { milestoneId: r.milestone.id },
  });
  return { channel: 'inbox', ref: item.id };
});

setServiceBillingApprovalHandler(async (db, r) => {
  const { item } = await postInboxItem(db, {
    type: 'service_billing', dedupeKey: billingKey(r.ticket.id), customerId: r.ticket.customerId ?? null,
    title: `Service billing for ${r.customerName ?? 'client'}: ${usd(r.ticket.billingAmountCents)}`.slice(0, 300),
    body: `Ticket “${r.ticket.title}”. Approve it, then the office records the invoice number. Nothing is sent or charged from here.`,
    evidenceUrl: `/service/tickets/${r.ticket.id}`, source: 'service', createdBy: 'Service',
    onAnswer: 'service.billing', data: { ticketId: r.ticket.id },
  });
  return { channel: 'inbox', ref: item.id };
});

setPlanRenewalApprovalHandler(async (db, r) => {
  const tier = planTier(r.plan.tier)?.name ?? r.plan.tier;
  const { item } = await postInboxItem(db, {
    type: 'plan_renewal', dedupeKey: renewalKey(r.plan.id, r.plan.renewalDate), customerId: r.plan.customerId,
    title: `Service plan renews ${r.plan.renewalDate}: ${r.customerName ?? 'client'}`.slice(0, 300),
    body: `${tier}, ${r.plan.billingPeriod === 'annual' ? 'annual' : 'monthly'} (${usd(r.plan.priceCents)}). Approve the renewal, or decline to mark it not renewing. Nothing is charged from ProTech OS.`,
    evidenceUrl: '/service/plans', source: 'service', createdBy: 'Service plans',
    onAnswer: 'service.renewal', data: { planId: r.plan.id },
  });
  return { channel: 'inbox', ref: item.id };
});

/** The module screens decided it: settle the inbox item with the same outcome (its handler does not run again). */
export function settleMoneyItem(db: Db, dedupeKey: string, decision: 'approve' | 'decline', actor: InboxActor) {
  return settleInboxByKey(db, dedupeKey, decision === 'approve' ? 'Approve' : 'Decline', actor, decision === 'approve' ? 'approved' : 'declined');
}
