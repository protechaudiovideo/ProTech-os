// Purchasing ↔ the inbox (TOD-026, TOD-027). An order that needs Ben's yes (requestPurchaseApproval) and the monthly
// vendor payment run proposal (proposePaymentRun) each post an approval item; Approve / Decline there does exactly what
// the Purchasing screen's buttons do (decidePurchaseApproval / decidePaymentRun). Deciding on the Purchasing screen
// settles the item. A newer request for the same order (or a newer payment run) makes the older item "no longer
// needed". Nothing is ordered or paid by the app: approving only records the decision (GrokBot places orders; paying
// stays in Account Balances).
import { and, eq, like, sql } from 'drizzle-orm';
import { inboxItems, type PaymentRun, type PurchaseOrder } from '@shared/schema';
import type { Db } from '../db';
import { forbidden } from '../lib/http';
import { decidePurchaseApproval, orderTitle } from '../purchasing/orders';
import { decidePaymentRun } from '../purchasing/payments';
import { expireInboxItems, postInboxItem, registerInboxHandler, type InboxActor } from './store';

export const PURCHASE_HANDLER = 'purchasing.approve';
export const PAYMENT_RUN_HANDLER = 'purchasing.payment_run';
const orderPrefix = (orderId: string) => `purchasing:approval:${orderId}:`;
const money = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Purchases and payment runs are Ben's: a signed-in admin (the Purchasing screen's rule, assertApprover). */
async function assertAdmin(db: Db, actor: InboxActor) {
  if (actor.kind !== 'person' || !actor.id) throw forbidden('Only Ben (an admin) can approve or decline this.');
  const [row] = (await db.execute<{ is_admin: boolean }>(sql`select r.is_admin from core.users u join core.roles r on r.id = u.role_id where u.id = ${actor.id}`)).rows;
  if (!row?.is_admin) throw forbidden('Only Ben (an admin) can approve or decline this.');
}

const note = (answer: string) => (/^(approve|decline)$/i.test(answer.trim()) ? null : answer.slice(0, 1000));

registerInboxHandler(PURCHASE_HANDLER, async ({ db, item, outcome, actor, answer }) => {
  await assertAdmin(db, actor);
  await decidePurchaseApproval(db, String(item.data.orderId), outcome === 'approved' ? 'approve' : 'decline', { name: actor.label, kind: 'person', userId: actor.id }, note(answer));
});

registerInboxHandler(PAYMENT_RUN_HANDLER, async ({ db, item, outcome, actor }) => {
  await assertAdmin(db, actor);
  await decidePaymentRun(db, String(item.data.paymentRunId), outcome === 'approved' ? 'approve' : 'decline', { name: actor.label, kind: 'person', userId: actor.id });
});

/** requestPurchaseApproval: one inbox item per request (the PO's people already got Purchasing's notification). */
export async function postPurchaseApprovalItem(db: Db, order: PurchaseOrder) {
  const key = `${orderPrefix(order.id)}${order.updatedAt.getTime()}`;
  await expireInboxItems(db, and(like(inboxItems.dedupeKey, `${orderPrefix(order.id)}%`), sql`${inboxItems.dedupeKey} <> ${key}`)!, 'Replaced by a newer request for this order');
  const [job] = order.coreProjectId
    ? (await db.execute<{ customer_id: string | null }>(sql`select customer_id from core.projects where id = ${order.coreProjectId}`)).rows
    : [];
  const total = order.approvedTotalCents ?? null;
  return postInboxItem(db, {
    type: 'purchase_approval', dedupeKey: key, customerId: job?.customer_id ?? null, coreProjectId: order.coreProjectId ?? null,
    clientLabel: order.customerName || order.poName || null,
    title: `Approve the ${orderTitle(order)}${total ? ` (${money(total)})` : ''}?`.slice(0, 300),
    body: order.approvalReasons.length ? order.approvalReasons.join(' ') : 'It needs your yes.',
    options: ['Approve', 'Decline'], evidenceUrl: `/purchasing/orders/${order.id}`, source: 'purchasing', createdBy: 'Purchasing',
    onAnswer: PURCHASE_HANDLER, data: { orderId: order.id }, notify: false,
  });
}

/** proposePaymentRun: the run's approval item; an older proposed run's item is no longer needed. */
export async function postPaymentRunItem(db: Db, run: PaymentRun) {
  await expireInboxItems(db, and(like(inboxItems.dedupeKey, 'purchasing:payment-run:%'), sql`${inboxItems.dedupeKey} <> ${`purchasing:payment-run:${run.id}`}`)!, 'Replaced by a newer payment run');
  return postInboxItem(db, {
    type: 'payment_run', dedupeKey: `purchasing:payment-run:${run.id}`, clientLabel: 'Vendor payments',
    title: `Vendor payment run for ${run.runDate}: ${money(run.totalCents)}`,
    body: `${run.overStop ? 'The entire run exceeds $25,000 and is on hold. ' : ''}${run.warnings.length ? 'Review the vendor warnings. ' : ''}Approval records your decision. Each payment requires a separate checkout.`,
    options: ['Approve', 'Decline'], evidenceUrl: '/purchasing/payment-run', source: 'purchasing', createdBy: 'Purchasing',
    onAnswer: PAYMENT_RUN_HANDLER, data: { paymentRunId: run.id }, notify: false,
  });
}

/** The Purchasing screen decided an order: settle its open inbox item the same way. */
export async function settlePurchaseItem(db: Db, orderId: string, decision: 'approve' | 'decline', actor: InboxActor) {
  return db.update(inboxItems)
    .set({ status: decision === 'approve' ? 'approved' : 'declined', answer: decision === 'approve' ? 'Approve' : 'Decline', answeredById: actor.id, answeredByLabel: actor.label, answeredAt: new Date(), remindAt: null, updatedAt: new Date() })
    .where(and(like(inboxItems.dedupeKey, `${orderPrefix(orderId)}%`), eq(inboxItems.status, 'open')))
    .returning({ id: inboxItems.id });
}

/** The Purchasing screen decided a payment run. */
export async function settlePaymentRunItem(db: Db, runId: string, decision: 'approve' | 'decline', actor: InboxActor) {
  return db.update(inboxItems)
    .set({ status: decision === 'approve' ? 'approved' : 'declined', answer: decision === 'approve' ? 'Approve' : 'Decline', answeredById: actor.id, answeredByLabel: actor.label, answeredAt: new Date(), remindAt: null, updatedAt: new Date() })
    .where(and(eq(inboxItems.dedupeKey, `purchasing:payment-run:${runId}`), eq(inboxItems.status, 'open')))
    .returning({ id: inboxItems.id });
}

