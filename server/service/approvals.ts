// Service approvals for Ben (plan 5.8 "service billing: hours plus rate, approval in the inbox, then the invoice";
// plan renewals). The approvals inbox (plan 5.2) is built in parallel; until the lead wires it in, the default
// handlers notify admins with a link to the ticket or plan, where an admin approves (a temporary admin action).
//
// To wire the inbox at merge:
//   setServiceBillingApprovalHandler(async (db, r) => postInboxItem(db, { type: 'service_billing', dedupeKey: `service-billing:${r.ticket.id}`, ... }))
//     → answer with decideServiceBilling(db, ticketId, 'approve' | 'decline', userId, note)
//   setPlanRenewalApprovalHandler(async (db, r) => postInboxItem(db, { type: 'plan_renewal', dedupeKey: `plan-renewal:${r.plan.id}:${r.plan.renewalDate}`, ... }))
//     → answer with decidePlanRenewal(db, planId, 'approve' | 'decline', userId, note)
// Nothing here charges, invoices or emails anyone.
import { eq, sql } from 'drizzle-orm';
import { servicePlans, serviceTickets, type ServicePlan, type ServiceTicket } from '@shared/schema';
import { planTier } from '@shared/service';
import type { Db } from '../db';
import { conflict, notFound } from '../lib/http';
import { notify } from '../platform/notifications';
import { adminIds } from '../lifecycle/approvals';

type Row = Record<string, unknown>;
const usd = (c: number | null | undefined) => `$${((c ?? 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const customerName = async (db: Db, id: string | null) => (id ? String(((await db.execute(sql`select display_name from core.customers where id = ${id}`)).rows[0] as Row | undefined)?.display_name ?? '') || null : null);

// ---------- Service billing ----------

export interface ServiceBillingRequest { ticket: ServiceTicket; customerName: string | null }
export type ServiceBillingHandler = (db: Db, r: ServiceBillingRequest) => Promise<{ channel: string; ref?: string }>;

export const notifyAdminsBillingHandler: ServiceBillingHandler = async (db, r) => {
  const hours = ((r.ticket.billingMinutes ?? 0) / 60).toFixed(2);
  await notify(db, {
    userIds: await adminIds(db), module: 'service', kind: 'service_billing_approval',
    title: `Service billing ready for you: ${r.customerName ?? `Ticket ${r.ticket.number}`}`,
    body: `Ticket ${r.ticket.number} “${r.ticket.title}”: ${hours} h × ${usd(r.ticket.billingRateCents)} = ${usd(r.ticket.billingAmountCents)}. Approve it or send it back on the ticket.`,
    url: `/service/tickets/${r.ticket.id}`, dedupeKey: `service-billing:${r.ticket.id}:${r.ticket.billingPreparedAt?.getTime() ?? 0}`,
  });
  return { channel: 'notification' };
};

let billingHandler: ServiceBillingHandler = notifyAdminsBillingHandler;
export function setServiceBillingApprovalHandler(h: ServiceBillingHandler | null) {
  billingHandler = h ?? notifyAdminsBillingHandler;
}

/** Called when a ticket's billing is prepared and sent for approval (billing status `pending_approval`). */
export async function requestServiceBillingApproval(db: Db, ticket: ServiceTicket) {
  return billingHandler(db, { ticket, customerName: await customerName(db, ticket.customerId) });
}

export async function decideServiceBilling(db: Db, ticketId: string, decision: 'approve' | 'decline', userId: string, _note: string | null) {
  const [t] = await db.select().from(serviceTickets).where(eq(serviceTickets.id, ticketId));
  if (!t) throw notFound('No such ticket.');
  if (t.billingStatus !== 'pending_approval') throw conflict('This ticket’s billing is not waiting for approval.', 'not_pending');
  const [row] = await db.update(serviceTickets).set(decision === 'approve'
    ? { billingStatus: 'approved', billingApprovedAt: new Date(), billingApprovedById: userId, updatedAt: new Date() }
    : { billingStatus: 'prepared', billingApprovedAt: null, billingApprovedById: null, updatedAt: new Date() }).where(eq(serviceTickets.id, ticketId)).returning();
  return row!;
}

// ---------- Plan renewals ----------

export interface PlanRenewalRequest { plan: ServicePlan; customerName: string | null }
export type PlanRenewalHandler = (db: Db, r: PlanRenewalRequest) => Promise<{ channel: string; ref?: string }>;

export const notifyAdminsRenewalHandler: PlanRenewalHandler = async (db, r) => {
  const tier = planTier(r.plan.tier)?.name ?? r.plan.tier;
  await notify(db, {
    userIds: await adminIds(db), module: 'service', kind: 'plan_renewal',
    title: `Service plan renews ${r.plan.renewalDate}: ${r.customerName ?? 'client'}`,
    body: `${tier}, ${r.plan.billingPeriod === 'annual' ? 'annual' : 'monthly'} (${usd(r.plan.priceCents)}). Approve the renewal or mark it not renewing on the Plans page. Nothing is charged from ProTech OS.`,
    url: '/service/plans', dedupeKey: `plan-renewal:${r.plan.id}:${r.plan.renewalDate}`,
  });
  return { channel: 'notification' };
};

let renewalHandler: PlanRenewalHandler = notifyAdminsRenewalHandler;
export function setPlanRenewalApprovalHandler(h: PlanRenewalHandler | null) {
  renewalHandler = h ?? notifyAdminsRenewalHandler;
}

export async function requestPlanRenewalApproval(db: Db, plan: ServicePlan) {
  return renewalHandler(db, { plan, customerName: await customerName(db, plan.customerId) });
}

/** Approve: the plan renews on its date. Decline: it ends on its renewal date. */
export async function decidePlanRenewal(db: Db, planId: string, decision: 'approve' | 'decline', _userId: string, note: string | null) {
  const [p] = await db.select().from(servicePlans).where(eq(servicePlans.id, planId));
  if (!p) throw notFound('No such plan.');
  if (p.status !== 'active') throw conflict('This plan is not active.', 'not_active');
  const [row] = await db.update(servicePlans).set({ renewalApproval: decision === 'approve' ? 'approved' : 'declined', note: note ?? p.note, updatedAt: new Date() })
    .where(eq(servicePlans.id, planId)).returning();
  return row!;
}
