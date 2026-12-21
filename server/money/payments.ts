import { mayDeliver } from '../platform/delivery-controls';
// The payments ledger (docs/features/payments.md PAY-030..PAY-038): every payment, from Stripe (card or bank) or
// recorded by hand (check, cash, wire), with its method, status, Stripe's fee, net, refunds, invoice, job and
// customer. A payment updates its invoice (paid, partially paid, the milestone and "Deposit cleared").
//
// Events (server/money/events.ts): emitPaymentRecorded once, when a payment first counts as money received
// (succeeded; a bank payment only once it clears); emitPaymentChanged for every later change of such a payment
// (refund, dispute, a payment by hand undone). Pending and failed attempts are never announced.
import { and, desc, eq, gte, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { customers, invoices, paymentRefunds, payments, projects as coreProjects, type Payment, type InvoiceMilestone } from '@shared/schema';
import { creditedCents, PAYMENT_METHOD_LABELS, PAYMENT_STATUS_LABELS, type PaymentMethodValue, type PaymentStatusValue } from '@shared/payments';
import { realGreetingName } from '@shared/money';
import type { Db } from '../db';
import { outboundEnabled } from '../env';
import { badRequest, conflict, HttpError, notFound } from '../lib/http';
import { emailSender } from '../platform/email';
import { notify } from '../platform/notifications';
import { notifySlack } from '../integrations/slack';
import { addTimeline } from '../crm/timeline';
import { adminIds } from '../lifecycle/approvals';
import { addDays, localDate, updateLifecycle } from '../lifecycle/store';
import { classifyStripeError } from '../proposals/services/payments/gateway';
import { lockMilestone, updateMilestone } from './milestones';
import { recordPayment } from './approvals';
import { emitPaymentChanged, emitPaymentRecorded, type RecordedPayment } from './events';
import { loadInvoice, loadMilestoneSafe, payUrlFor, recomputeInvoice } from './invoices';
import { receiptEmail } from './emails';
import { getPaymentSettings } from './payment-settings';
import { getMoneySettings } from './reminders';
import { payGateway, stripeState, type PayCharge, type PayGateway, type PayIntent } from './stripe';

const usd = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function eventOf(p: Payment): RecordedPayment {
  return {
    paymentId: p.id, invoiceId: p.invoiceId, jobId: p.jobId, customerId: p.customerId, amountCents: p.amountCents, feeCents: p.feeCents,
    method: p.method as RecordedPayment['method'], status: p.status as RecordedPayment['status'], provider: p.provider as RecordedPayment['provider'],
    providerRef: p.providerRef, receivedAt: p.receivedAt.toISOString(),
  };
}

const counts = (status: string) => status !== 'pending' && status !== 'failed';

/** Sends paymentRecorded the first time a payment counts as money in, paymentChanged for later changes. */
async function announce(db: Db, before: Payment | null, after: Payment) {
  if (after.voidedAt && before?.announced) { await emitPaymentChanged(db, eventOf(after)); return; }
  if (!after.announced && counts(after.status) && !after.voidedAt) {
    const [row] = await db.update(payments).set({ announced: true }).where(and(eq(payments.id, after.id), eq(payments.announced, false))).returning();
    if (row) await emitPaymentRecorded(db, eventOf(row));
    return;
  }
  if (after.announced && before && (before.status !== after.status || before.refundedCents !== after.refundedCents || before.feeCents !== after.feeCents)) {
    await emitPaymentChanged(db, eventOf(after));
  }
}

// ---------- Stripe ----------

export function methodOf(pi: PayIntent): PaymentMethodValue {
  const pm = typeof pi.payment_method === 'object' && pi.payment_method ? pi.payment_method.type : pi.payment_method_types?.[0];
  return pm === 'us_bank_account' ? 'ach' : 'card';
}

function methodDetail(pi: PayIntent): string | null {
  const pm = typeof pi.payment_method === 'object' ? pi.payment_method : null;
  if (!pm) return null;
  if (pm.type === 'card') {
    const brand = pm.card?.brand ? pm.card.brand.charAt(0).toUpperCase() + pm.card.brand.slice(1) : 'Card';
    return pm.card?.last4 ? `${brand} ending ${pm.card.last4}` : brand;
  }
  if (pm.type === 'us_bank_account') {
    const bank = pm.us_bank_account?.bank_name?.trim() || 'Bank account';
    return pm.us_bank_account?.last4 ? `${bank} ending ${pm.us_bank_account.last4}` : bank;
  }
  return null;
}

const chargeOf = (pi: PayIntent): PayCharge | null => (pi.latest_charge && typeof pi.latest_charge === 'object' ? pi.latest_charge : null);

/** Stripe's PaymentIntent → our status (null: nothing to record yet, e.g. not paid or 3-D Secure in progress). */
export function intentState(pi: PayIntent): { status: PaymentStatusValue; providerStatus: string | null; verifyUrl: string | null; failure: string | null } | null {
  const c = chargeOf(pi);
  switch (pi.status) {
    case 'succeeded': {
      if (c?.disputed) return { status: 'disputed', providerStatus: null, verifyUrl: null, failure: null };
      const refunded = c?.amount_refunded ?? 0;
      if (refunded > 0) return { status: refunded >= pi.amount ? 'refunded' : 'partially_refunded', providerStatus: null, verifyUrl: null, failure: null };
      return { status: 'succeeded', providerStatus: null, verifyUrl: null, failure: null };
    }
    case 'processing':
      return { status: 'pending', providerStatus: 'processing', verifyUrl: null, failure: null };
    case 'requires_action': {
      if (pi.next_action?.type !== 'verify_with_microdeposits') return null;
      const url = pi.next_action.verify_with_microdeposits?.hosted_verification_url ?? null;
      return { status: 'pending', providerStatus: 'verification_required', verifyUrl: url && /^https:\/\/[a-z0-9.-]*stripe\.com\//i.test(url) ? url : null, failure: null };
    }
    case 'requires_payment_method':
      return pi.last_payment_error ? { status: 'failed', providerStatus: null, verifyUrl: null, failure: (pi.last_payment_error.message ?? pi.last_payment_error.code ?? 'Declined').slice(0, 300) } : null;
    case 'canceled':
      return { status: 'failed', providerStatus: null, verifyUrl: null, failure: 'Canceled' };
    default:
      return null;
  }
}

/**
 * Records what a Stripe PaymentIntent says about one of our invoices (from a webhook or the pay page's check after
 * paying). The intent must carry our invoice id and number, be in US dollars and match the mode we run in.
 */
export async function applyPaymentIntent(db: Db, pi: PayIntent, gateway: PayGateway, live: boolean): Promise<Payment | null> {
  const invoiceId = pi.metadata?.protech_invoice_id;
  if (!invoiceId || pi.object !== 'payment_intent') return null;
  if ((pi.currency ?? '').toLowerCase() !== 'usd' || pi.livemode !== live) return null;
  const inv = await loadInvoice(db, invoiceId).catch(() => null);
  if (!inv || pi.metadata?.protech_invoice_number !== inv.number) return null;
  const state = intentState(pi);
  const c = chargeOf(pi);
  let fee: number | null = null;
  if (state && counts(state.status) && c?.balance_transaction) {
    if (typeof c.balance_transaction === 'object') fee = c.balance_transaction.fee;
    else fee = await gateway.retrieveBalanceTransaction(c.balance_transaction).then((b) => b.fee).catch(() => null);
  }
  const surcharge = Math.max(0, Math.min(pi.amount, Number(pi.metadata?.protech_card_fee_cents ?? 0) || 0));
  let before: Payment | null = null;
  let after: Payment | null = null;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`pay:${pi.id}`}))`);
    [before = null] = await tx.select().from(payments).where(and(eq(payments.provider, 'stripe'), eq(payments.providerRef, pi.id)));
    if (!state) { after = before; return; }
    const fields = {
      status: state.status, providerStatus: state.providerStatus, verifyUrl: state.verifyUrl, failureReason: state.failure,
      methodDetail: methodDetail(pi) ?? before?.methodDetail ?? null, chargeId: c?.id ?? before?.chargeId ?? null,
      refundedCents: Math.max(c?.amount_refunded ?? 0, before?.refundedCents ?? 0),
      feeCents: fee ?? before?.feeCents ?? null,
      settledAt: state.status !== 'pending' && state.status !== 'failed' ? before?.settledAt ?? new Date() : null,
      updatedAt: new Date(),
    };
    if (before) {
      [after] = await tx.update(payments).set(fields).where(eq(payments.id, before.id)).returning();
    } else {
      [after] = await tx.insert(payments).values({
        ...fields, invoiceId: inv.id, jobId: inv.jobId, customerId: inv.customerId, method: methodOf(pi), provider: 'stripe', providerRef: pi.id,
        livemode: pi.livemode, amountCents: pi.amount, surchargeCents: surcharge, appliedCents: pi.amount - surcharge,
      }).returning();
    }
  });
  const b = before as Payment | null;
  const a = after as Payment | null;
  if (!a) return null;
  await recomputeInvoice(db, inv.id);
  await announce(db, b, a);
  await afterChange(db, b, a);
  const [fresh] = await db.select().from(payments).where(eq(payments.id, a.id));
  return fresh!;
}

/** Notifications, receipts and the timeline for a payment that changed state. */
async function afterChange(db: Db, before: Payment | null, after: Payment) {
  if (before?.status === after.status) return;
  const inv = after.invoiceId ? await loadInvoice(db, after.invoiceId) : null;
  const label = inv ? `invoice ${inv.number}` : 'a milestone';
  const [cust] = after.customerId ? await db.select({ name: customers.displayName }).from(customers).where(eq(customers.id, after.customerId)) : [];
  const who = cust?.name ?? 'A client';
  const url = `/payments?payment=${after.id}`;
  if (after.status === 'succeeded' || (after.status === 'pending' && !before)) {
    if (after.customerId && after.status === 'succeeded') {
      await addTimeline(db, { customerId: after.customerId, projectId: after.jobId, kind: 'note', module: 'money', sourceRef: `payment:${after.id}`, title: `Payment received: ${usd(after.amountCents)}`, body: `${PAYMENT_METHOD_LABELS[after.method as PaymentMethodValue] ?? after.method}${after.methodDetail ? ` (${after.methodDetail})` : ''} for ${label}` });
    }
    await notify(db, {
      userIds: await adminIds(db), module: 'crm', kind: 'payment_received', url, dedupeKey: `payment:${after.id}:${after.status}`,
      title: after.status === 'pending' ? `Bank payment started: ${who}, ${usd(after.amountCents)}` : `Payment received: ${who}, ${usd(after.amountCents)}`,
      body: `${after.methodDetail ?? PAYMENT_METHOD_LABELS[after.method as PaymentMethodValue]} for ${label}.${after.status === 'pending' ? ' It clears in a few business days.' : ''}`,
    });
    if (after.status === 'succeeded' && inv && !inv.milestoneId) {
      await notifySlack(db, 'payment_received', { customerName: cust?.name ?? null, amountCents: after.amountCents, invoiceNumber: inv.number, url: `/invoices/${inv.id}`, dedupeKey: `payment:${after.id}`, note: after.methodDetail ?? undefined });
    }
    if (after.provider === 'stripe' && (after.status === 'succeeded' || after.providerStatus === 'processing')) await sendReceipt(db, after.id).catch(() => undefined);
  } else if (after.status === 'failed' && before?.status === 'pending') {
    await notify(db, { userIds: await adminIds(db), module: 'crm', kind: 'payment_failed', url, dedupeKey: `payment-failed:${after.id}`, title: `Bank payment failed: ${who}, ${usd(after.amountCents)}`, body: `${after.failureReason ?? 'The bank refused it.'} ${label} is unpaid again.` });
  } else if (after.status === 'disputed') {
    await notify(db, { userIds: await adminIds(db), module: 'crm', kind: 'payment_disputed', url, dedupeKey: `payment-disputed:${after.id}`, title: `Payment disputed: ${who}, ${usd(after.amountCents)}`, body: `The client’s bank opened a dispute on ${label}. Answer it in Stripe.` });
  }
}

// ---------- receipts ----------

export const receiptUrlFor = (token: string, paymentId: string) => `${payUrlFor(token)}/receipt/${paymentId}`;

/** The receipt email (PAY-016): only with "Email receipts" on, sending on, a send-from address and the client's email. */
export async function sendReceipt(db: Db, paymentId: string): Promise<{ state: string; detail: string | null }> {
  const [p] = await db.select().from(payments).where(eq(payments.id, paymentId));
  if (!p?.invoiceId) return { state: 'none', detail: null };
  const inv = await loadInvoice(db, p.invoiceId);
  const settings = await getPaymentSettings(db);
  const money = await getMoneySettings(db);
  const [c] = p.customerId ? await db.select().from(customers).where(eq(customers.id, p.customerId)) : [];
  const why = !settings.emailReceipts ? 'Receipt emails are switched off (Payments → Settings).'
    : !outboundEnabled() ? 'Sending is off for ProTech OS (OUTBOUND_ENABLED).'
      : !money.fromEmail ? 'No send-from address is set.'
        : !c?.email ? 'The client has no email address.'
          : !realGreetingName(c.firstName) ? 'The client has no first name for the greeting.'
            : null;
  const sender = !why && await mayDeliver(db, 'billing', c!.email!) ? emailSender() : null;
  const state = p.status === 'pending' ? 'processing' : 'paid';
  if (!sender) {
    await db.update(payments).set({ receiptState: 'held', receiptDetail: why ?? 'Email is not set up.' }).where(eq(payments.id, p.id));
    return { state: 'held', detail: why };
  }
  const msg = receiptEmail({
    number: inv.number, label: inv.label, amountCents: p.amountCents, methodLabel: p.methodDetail ?? PAYMENT_METHOD_LABELS[p.method as PaymentMethodValue],
    paidOn: localDate(p.receivedAt), balanceCents: Math.max(0, inv.amountCents - inv.paidCents - inv.pendingCents), firstName: c!.firstName!.trim(),
    receiptUrl: receiptUrlFor(inv.payToken, p.id), processing: p.status === 'pending',
  });
  const out = await sender.send({ from: money.fromEmail, to: c!.email!, ...msg }, `receipt:${p.id}:${state}`).catch(() => ({ ok: false, status: 0 }));
  await db.update(payments).set({ receiptState: out.ok ? 'sent' : 'held', receiptDetail: out.ok ? null : `The email service refused it (${out.status}).` }).where(eq(payments.id, p.id));
  return { state: out.ok ? 'sent' : 'held', detail: null };
}

// ---------- recorded by hand ----------

export interface ManualPaymentInput {
  invoiceId?: string | null; milestoneId?: string | null; amountCents: number; method: PaymentMethodValue; receivedOn?: string | null;
  reference?: string | null; note?: string | null; userId: string | null;
  /** 'quickbooks' for a payment the accounting sync read from QuickBooks (never sent back there). Default 'manual'. */
  provider?: 'manual' | 'quickbooks';
}

// A direct payment has no invoice to recompute. Hold the same milestone lock as
// invoice issuance, and never replace imported or independently cleared evidence.
async function directBalance(db: Db, m: InvoiceMilestone) {
  const rows = await db.select().from(payments).where(and(eq(payments.milestoneId, m.id),
    isNull(payments.invoiceId), isNull(payments.voidedAt)));
  const paid = rows.reduce((n, row) => n + creditedCents(row), 0);
  if (rows.some(row => row.provider !== 'manual') || (m.paidSource && m.paidSource !== 'manual') ||
      paid !== (m.paidCents ?? 0) || (m.paidAt && !paid)) {
    throw conflict('Reconcile the existing milestone payment before changing it.', 'payment_review');
  }
  return paid;
}

async function setDirectBalance(db: Db, m: InvoiceMilestone, paid: number, userId: string | null, received?: ManualPaymentInput) {
  if (paid === m.amountCents && paid > 0) {
    await recordPayment(db, m, { amountCents: paid, paidOn: received?.receivedOn, ref: received?.reference?.trim() || null, source: 'manual', actorUserId: userId });
    return;
  }
  await updateMilestone(db, m.id, { paidAt: null, paidCents: paid || null, paidSource: paid ? 'manual' : null, paymentRef: null });
  if (m.paidAt && m.trigger === 'acceptance') {
    await updateLifecycle(db, m.jobId, userId, life => {
      const stageConfirmations = { ...life.stageConfirmations };
      if (stageConfirmations.deposit_cleared?.byName !== 'Invoicing') return {};
      delete stageConfirmations.deposit_cleared;
      return { stageConfirmations };
    });
  }
}

/** A check, cash, wire (or a card taken elsewhere) recorded by a person (MNY-024 goes through here too). */
export async function recordManualPayment(db: Db, input: ManualPaymentInput): Promise<Payment> {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) throw badRequest('The amount must be more than $0.');
  const row = input.milestoneId && !input.invoiceId
    ? await db.transaction(async tx => insertManualPayment(tx, input, await lockMilestone(tx, input.milestoneId!)))
    : await insertManualPayment(db, input, input.milestoneId ? await loadMilestoneSafe(db, input.milestoneId) : null);
  await announce(db, null, row);
  if (row.customerId && row.invoiceId) {
    const inv = await loadInvoice(db, row.invoiceId);
    await addTimeline(db, { customerId: row.customerId, projectId: row.jobId, kind: 'note', module: 'money', sourceRef: `payment:${row.id}`, title: `Payment recorded: ${usd(row.amountCents)}`, body: `${row.methodDetail} for invoice ${inv.number}`, actorUserId: input.userId });
  }
  return row;
}

async function insertManualPayment(db: Db, input: ManualPaymentInput, milestone: InvoiceMilestone | null) {
  let jobId: string | null = null;
  let customerId: string | null = null;
  let invoiceId: string | null = input.invoiceId ?? null;
  let directPaid = 0;
  if (input.milestoneId && !milestone) throw notFound('No such milestone.');
  if (!invoiceId && milestone) {
    const [live] = await db.select().from(invoices).where(and(eq(invoices.milestoneId, milestone.id), sql`${invoices.status} <> 'void'`));
    invoiceId = live?.id ?? null;
  }
  if (invoiceId) {
    const inv = await loadInvoice(db, invoiceId);
    if (milestone && inv.milestoneId !== milestone.id) throw badRequest('Invoice and milestone do not match.');
    if (inv.status === 'void') throw conflict('This invoice is void.', 'void');
    const open = inv.amountCents - inv.paidCents - inv.pendingCents;
    if (input.amountCents > open) throw badRequest(`That is more than the ${usd(Math.max(0, open))} still owed on ${inv.number}.`, 'too_much');
    jobId = inv.jobId;
    customerId = inv.customerId;
  } else if (milestone) {
    if (milestone.paidAt) throw conflict('This milestone is already paid.', 'paid');
    directPaid = await directBalance(db, milestone) + input.amountCents;
    if (directPaid > milestone.amountCents) throw badRequest('The payment exceeds the remaining milestone balance.', 'too_much');
    jobId = milestone.jobId;
    const [j] = await db.select({ customerId: coreProjects.customerId }).from(coreProjects).where(eq(coreProjects.id, milestone.jobId));
    customerId = j?.customerId ?? null;
  } else {
    throw badRequest('Pick the invoice (or milestone) this payment is for.');
  }
  const ref = input.reference?.trim() || null;
  const detail = `${PAYMENT_METHOD_LABELS[input.method]}${ref ? ` ${ref}` : ''}`;
  const receivedAt = input.receivedOn ? new Date(`${input.receivedOn}T17:00:00Z`) : new Date();
  const [row] = await db.insert(payments).values({
    invoiceId, milestoneId: milestone?.id ?? null, jobId, customerId, method: input.method, status: 'succeeded', provider: input.provider ?? 'manual', providerRef: ref,
    amountCents: input.amountCents, appliedCents: input.amountCents, feeCents: 0, methodDetail: detail, note: input.note?.trim() || null,
    receivedAt, settledAt: receivedAt, recordedById: input.userId,
  }).returning();
  if (invoiceId) await recomputeInvoice(db, invoiceId, input.userId);
  else if (milestone) await setDirectBalance(db, milestone, directPaid, input.userId, input);
  return row!;
}

// Lock the milestone before re-reading a direct installment. A concurrent
// refund, void or replacement cannot spend the same balance twice.
async function changePayment(db: Db, id: string, userId: string,
  change: (db: Db, p: Payment) => Promise<Payment>) {
  const [existing] = await db.select().from(payments).where(eq(payments.id, id));
  if (!existing) throw notFound('No such payment.');
  if (existing.provider !== 'manual' || existing.invoiceId || !existing.milestoneId) {
    return change(db, existing);
  }
  return db.transaction(async tx => {
    const m = await lockMilestone(tx, existing.milestoneId!);
    const [p] = await tx.select().from(payments).where(eq(payments.id, id)).for('update');
    if (!p) throw notFound('No such payment.');
    if (p.voidedAt) return change(tx, p);
    const before = await directBalance(tx, m);
    const after = await change(tx, p);
    const balance = before - creditedCents(p) + (after.voidedAt ? 0 : creditedCents(after));
    await setDirectBalance(tx, m, balance, userId);
    return after;
  });
}

/** An admin takes back a payment recorded by hand (kept, marked failed/undone, never deleted). */
export async function voidManualPayment(db: Db, id: string, userId: string, note: string | null): Promise<Payment> {
  return changePayment(db, id, userId, async (db, p) => {
    if (p.provider !== 'manual') throw conflict('Payments made online are taken back with a refund.', 'not_manual');
    if (p.voidedAt) return p;
    const [row] = await db.update(payments).set({ status: 'failed', voidedAt: new Date(), failureReason: note ? `Undone: ${note}` : 'Undone by an admin', updatedAt: new Date() }).where(eq(payments.id, id)).returning();
    if (p.invoiceId) await recomputeInvoice(db, p.invoiceId, userId);
    await announce(db, p, row!);
    return row!;
  });
}

// ---------- refunds ----------

export async function refundPayment(db: Db, id: string, input: { amountCents: number; reason: string | null; userId: string }): Promise<Payment> {
  return changePayment(db, id, input.userId, (tx, payment) => applyRefund(tx, payment, input));
}

async function applyRefund(db: Db, p: Payment, input: { amountCents: number; reason: string | null; userId: string }) {
  const id = p.id;
  if (p.voidedAt) throw conflict('This payment was undone.', 'voided');
  if (!['succeeded', 'partially_refunded'].includes(p.status)) throw conflict(p.status === 'pending' ? 'A bank payment can be refunded once it has cleared.' : p.status === 'disputed' ? 'This payment is disputed; answer the dispute in Stripe.' : 'This payment cannot be refunded.', 'not_refundable');
  const left = p.amountCents - p.refundedCents;
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0 || input.amountCents > left) throw badRequest(`Refund between $0.01 and ${usd(left)}.`, 'bad_amount');
  let refundId: string | null = null;
  let refundStatus = 'succeeded';
  const key = `protech_refund_${p.id}_${p.refundedCents}_${input.amountCents}`;
  if (p.provider === 'stripe') {
    const state = await stripeState(db);
    if (!state.ready) throw conflict('Stripe is not set up, so this refund cannot be made from here. Refund it in Stripe.', 'stripe_off');
    if ((state.mode === 'live') !== p.livemode) throw conflict(`This payment was made in ${p.livemode ? 'live' : 'test'} mode; Stripe is now in ${state.mode} mode.`, 'mode_mismatch');
    try {
      const r = await payGateway(state).createRefund({ paymentIntentId: p.providerRef!, amountCents: input.amountCents, metadata: { protech_payment_id: p.id } }, key);
      refundId = r.id;
      refundStatus = r.status === 'failed' || r.status === 'canceled' ? 'failed' : r.status === 'succeeded' ? 'succeeded' : 'pending';
    } catch (err) {
      const c = classifyStripeError(err);
      throw new HttpError(c.kind === 'unknown' ? 503 : 502, c.kind === 'unknown' ? 'Stripe did not answer. Try again: the same refund is reused, never doubled.' : `Stripe refused the refund${(err as { message?: string }).message ? `: ${(err as { message: string }).message}` : ''}.`, 'stripe_error');
    }
  }
  await db.insert(paymentRefunds).values({ paymentId: p.id, amountCents: input.amountCents, reason: input.reason, status: refundStatus, stripeRefundId: refundId, idempotencyKey: key, createdById: input.userId })
    .onConflictDoNothing();
  if (refundStatus === 'failed') throw new HttpError(502, 'Stripe could not make the refund.', 'refund_failed');
  const refunded = p.refundedCents + input.amountCents;
  const [row] = await db.update(payments).set({ refundedCents: refunded, status: refunded >= p.amountCents ? 'refunded' : 'partially_refunded', updatedAt: new Date() }).where(eq(payments.id, id)).returning();
  if (p.invoiceId) await recomputeInvoice(db, p.invoiceId, input.userId);
  await announce(db, p, row!);
  if (p.customerId) await addTimeline(db, { customerId: p.customerId, projectId: p.jobId, kind: 'note', module: 'money', sourceRef: `refund:${p.id}:${refunded}`, title: `Refund: ${usd(input.amountCents)}`, body: input.reason, actorUserId: input.userId });
  return row!;
}

// ---------- the list ----------

export interface PaymentFilters { from?: string; to?: string; status?: string; method?: string; q?: string; jobId?: string; customerId?: string; invoiceId?: string; limit?: number; offset?: number }

export interface PaymentRow {
  id: string; receivedAt: Date; settledAt: Date | null; status: string; statusLabel: string; method: string; methodLabel: string; methodDetail: string | null;
  provider: string; providerRef: string | null; livemode: boolean; amountCents: number; surchargeCents: number; appliedCents: number;
  feeCents: number | null; refundedCents: number; netCents: number; invoiceId: string | null; invoiceNumber: string | null;
  jobId: string | null; jobName: string | null; customerId: string | null; customerName: string | null; providerStatus: string | null;
  verifyUrl: string | null; failureReason: string | null; note: string | null; voided: boolean; receiptState: string | null; receiptDetail: string | null;
}

function where(f: PaymentFilters): SQL | undefined {
  const w: SQL[] = [];
  if (f.from) w.push(gte(payments.receivedAt, new Date(`${f.from}T00:00:00-05:00`)));
  if (f.to) w.push(lt(payments.receivedAt, new Date(`${addDays(f.to, 1)}T00:00:00-05:00`)));
  if (f.status === 'voided') w.push(sql`${payments.voidedAt} is not null`);
  else if (f.status) { w.push(eq(payments.status, f.status)); w.push(isNull(payments.voidedAt)); }
  if (f.method) w.push(eq(payments.method, f.method));
  if (f.jobId) w.push(eq(payments.jobId, f.jobId));
  if (f.customerId) w.push(eq(payments.customerId, f.customerId));
  if (f.invoiceId) w.push(eq(payments.invoiceId, f.invoiceId));
  if (f.q?.trim()) {
    const like = `%${f.q.trim().replace(/[%_\\]/g, '')}%`;
    w.push(or(
      sql`exists (select 1 from core.customers c where c.id = ${payments.customerId} and c.display_name ilike ${like})`,
      sql`exists (select 1 from core.projects j where j.id = ${payments.jobId} and (j.name ilike ${like} or j.number ilike ${like}))`,
      sql`exists (select 1 from core.invoices i where i.id = ${payments.invoiceId} and i.number ilike ${like})`,
      sql`${payments.methodDetail} ilike ${like}`,
    )!);
  }
  return w.length ? and(...w) : undefined;
}

export async function listPayments(db: Db, f: PaymentFilters = {}): Promise<{ rows: PaymentRow[]; totals: { count: number; grossCents: number; feeCents: number; refundedCents: number; netCents: number; pendingCents: number } }> {
  const rows = await db.select().from(payments).where(where(f)).orderBy(desc(payments.receivedAt), desc(payments.id)).limit(Math.min(f.limit ?? 500, 5000)).offset(f.offset ?? 0);
  const out = await toRows(db, rows);
  const live = rows.filter((r) => counts(r.status) && !r.voidedAt);
  const gross = live.reduce((t, r) => t + r.amountCents, 0);
  const fee = live.reduce((t, r) => t + (r.feeCents ?? 0), 0);
  const refunded = live.reduce((t, r) => t + r.refundedCents, 0);
  return {
    rows: out,
    totals: { count: live.length, grossCents: gross, feeCents: fee, refundedCents: refunded, netCents: gross - fee - refunded, pendingCents: rows.filter((r) => r.status === 'pending' && !r.voidedAt).reduce((t, r) => t + r.amountCents, 0) },
  };
}

async function toRows(db: Db, rows: Payment[]): Promise<PaymentRow[]> {
  const invIds = [...new Set(rows.map((r) => r.invoiceId).filter(Boolean))] as string[];
  const jobIds = [...new Set(rows.map((r) => r.jobId).filter(Boolean))] as string[];
  const custIds = [...new Set(rows.map((r) => r.customerId).filter(Boolean))] as string[];
  const invs = invIds.length ? await db.select({ id: invoices.id, number: invoices.number }).from(invoices).where(inArray(invoices.id, invIds)) : [];
  const jobs = jobIds.length ? await db.select({ id: coreProjects.id, name: coreProjects.name }).from(coreProjects).where(inArray(coreProjects.id, jobIds)) : [];
  const custs = custIds.length ? await db.select({ id: customers.id, name: customers.displayName }).from(customers).where(inArray(customers.id, custIds)) : [];
  const n = <T extends { id: string }>(list: T[], key: keyof T) => new Map(list.map((x) => [x.id, x[key] as unknown as string]));
  const inN = n(invs, 'number'), jN = n(jobs, 'name'), cN = n(custs, 'name');
  const out: PaymentRow[] = rows.map((r) => {
    const money = counts(r.status) && !r.voidedAt;
    return {
      id: r.id, receivedAt: r.receivedAt, settledAt: r.settledAt, status: r.voidedAt ? 'voided' : r.status, statusLabel: r.voidedAt ? 'Undone' : PAYMENT_STATUS_LABELS[r.status as PaymentStatusValue] ?? r.status,
      method: r.method, methodLabel: PAYMENT_METHOD_LABELS[r.method as PaymentMethodValue] ?? r.method, methodDetail: r.methodDetail, provider: r.provider, providerRef: r.providerRef, livemode: r.livemode,
      amountCents: r.amountCents, surchargeCents: r.surchargeCents, appliedCents: r.appliedCents, feeCents: r.feeCents, refundedCents: r.refundedCents,
      netCents: money ? r.amountCents - (r.feeCents ?? 0) - r.refundedCents : 0,
      invoiceId: r.invoiceId, invoiceNumber: r.invoiceId ? inN.get(r.invoiceId) ?? null : null, jobId: r.jobId, jobName: r.jobId ? jN.get(r.jobId) ?? null : null,
      customerId: r.customerId, customerName: r.customerId ? cN.get(r.customerId) ?? null : null, providerStatus: r.providerStatus, verifyUrl: r.verifyUrl,
      failureReason: r.failureReason, note: r.note, voided: !!r.voidedAt, receiptState: r.receiptState, receiptDetail: r.receiptDetail,
    };
  });
  return out;
}

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  // Spreadsheet formula injection: a leading =, +, - or @ is quoted with an apostrophe.
  const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const dollars = (c: number | null) => (c == null ? '' : (c / 100).toFixed(2));

export function paymentsCsv(rows: PaymentRow[]): string {
  const head = ['Date', 'Status', 'Method', 'Detail', 'Customer', 'Job', 'Invoice', 'Amount', 'Card fee charged', 'Toward invoice', 'Stripe fee', 'Refunded', 'Net', 'Source', 'Reference'];
  const lines = rows.map((r) => [
    localDate(r.receivedAt), r.statusLabel, r.methodLabel, r.methodDetail, r.customerName, r.jobName, r.invoiceNumber, dollars(r.amountCents), dollars(r.surchargeCents),
    dollars(r.appliedCents), dollars(r.feeCents), dollars(r.refundedCents), dollars(r.netCents), r.provider === 'stripe' ? (r.livemode ? 'Stripe' : 'Stripe (test)') : r.provider === 'manual' ? 'Recorded by hand' : r.provider,
    r.provider === 'manual' ? r.providerRef : r.providerRef,
  ].map(csvCell).join(','));
  return [head.join(','), ...lines].join('\r\n') + '\r\n';
}

export async function paymentDetail(db: Db, id: string) {
  const found = await db.select().from(payments).where(eq(payments.id, id));
  if (!found.length) throw notFound('No such payment.');
  const [row] = await toRows(db, found);
  const refunds = await db.select().from(paymentRefunds).where(eq(paymentRefunds.paymentId, id)).orderBy(desc(paymentRefunds.createdAt));
  return { payment: row, refunds: refunds.map((r) => ({ id: r.id, amountCents: r.amountCents, reason: r.reason, status: r.status, createdAt: r.createdAt })) };
}

/** What a payment puts toward its invoice (re-exported for the pages). */
export { creditedCents };
