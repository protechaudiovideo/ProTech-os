// Each online payment permits at most one processing notice and one receipt.
// Reserve the exact phase before contacting the provider, including across restarts.
import { and, eq, inArray } from 'drizzle-orm';
import { realGreetingName } from '@shared/money';
import { PAYMENT_METHOD_LABELS, type PaymentMethodValue, type ReceiptEmailEvidence } from '@shared/payments';
import { customers, paymentReceipts, payments, type Payment, type PaymentReceipt } from '@shared/schema';
import type { Db } from '../db';
import { outboundEnabled } from '../env';
import { localDate } from '../lifecycle/store';
import { mayDeliver } from '../platform/delivery-controls';
import { deliveryReceipt, emailSender } from '../platform/email';
import { unclearLegacy } from './delivery';
import { receiptEmail } from './emails';
import { customerReview, invoiceIdentity } from './identity';
import { loadInvoice, payUrlFor } from './invoices';
import { getPaymentSettings } from './payment-settings';
import { getMoneySettings } from './reminders';

export const receiptUrlFor = (token: string, paymentId: string) => `${payUrlFor(token)}/receipt/${paymentId}`;
const review = 'Check the email provider before sending another copy. No automatic retry.';
type Phase = PaymentReceipt['phase'];

function view(row: PaymentReceipt): ReceiptEmailEvidence {
  // A process exit after the provider received a request is indistinguishable
  // from losing the reply. An expired claim never grants another attempt.
  const expired = row.state === 'sending' && (!row.startedAt || Date.now() - row.startedAt.getTime() >= 300_000);
  return { phase: row.phase, state: expired ? 'uncertain' : row.state, startedAt: row.startedAt?.toISOString() ?? null, detail: expired ? review : row.detail };
}

function historical(payment: Payment): ReceiptEmailEvidence | null {
  if (!payment.receiptState) return null;
  // No provider ID or attempt time was stored by the earlier sender.
  const uncertain = unclearLegacy(payment.receiptDetail) || /service refused it \(409\)/.test(payment.receiptDetail ?? '');
  const state = payment.receiptState === 'held' && !uncertain ? 'held'
    : payment.receiptState === 'sent' ? 'recorded' : 'uncertain';
  return { phase: 'earlier', state, startedAt: null, detail: state === 'uncertain' ? review : payment.receiptDetail };
}

export async function receiptHistory(db: Db, entries: Payment[]) {
  const result = new Map<string, ReceiptEmailEvidence[]>();
  if (!entries.length) return result;
  const rows = await db.select().from(paymentReceipts).where(inArray(paymentReceipts.paymentId, entries.map(p => p.id)));
  for (const row of rows) {
    const events = result.get(row.paymentId) ?? [];
    if (row.phase === 'processing') events.unshift(view(row));
    else events.push(view(row));
    result.set(row.paymentId, events);
  }
  for (const payment of entries) {
    if (result.has(payment.id)) continue;
    const prior = historical(payment);
    if (prior) result.set(payment.id, [prior]);
  }
  return result;
}

type Outcome = { state: PaymentReceipt['state'] | 'none'; detail: string | null };
const done = ({ state, detail }: Outcome) => ({ done: true as const, result: { state, detail } });
const skip = done({ state: 'none', detail: null });

/** Only the ledger transaction witnessing a pending transfer clear can
 * attribute an older summary to the processing phase. Never backfill or replay it. */
export async function keepProcessingNotice(db: Db, before: Payment) {
  if (before.status !== 'pending' || before.providerStatus !== 'processing' || before.settledAt) return;
  const previous = historical(before);
  if (!previous) return;
  await db.insert(paymentReceipts).values({
    paymentId: before.id, phase: 'processing', state: previous.state, detail: previous.detail,
  }).onConflictDoNothing();
}

export async function sendReceipt(db: Db, paymentId: string, expectedPhase?: Phase): Promise<Outcome> {
  const claim = await db.transaction(async tx => {
    const [p] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for('update');
    if (!p?.invoiceId || p.provider !== 'stripe' || p.voidedAt || p.refundedCents) return skip;
    const phase = p.status === 'succeeded' ? 'paid'
      : p.status === 'pending' && p.providerStatus === 'processing' ? 'processing' : null;
    if (!phase || (expectedPhase && expectedPhase !== phase)) return skip;

    const prior = await tx.select().from(paymentReceipts).where(eq(paymentReceipts.paymentId, paymentId));
    const previous = prior.find(r => r.phase === phase);
    if (previous) return done(view(previous));
    if (phase === 'processing' && (prior.length || p.settledAt)) return skip;
    const old = !prior.length && historical(p);
    if (old) return done(old);

    const inv = await loadInvoice(tx, p.invoiceId);
    const settings = await getPaymentSettings(tx);
    const money = await getMoneySettings(tx);
    const [c] = p.customerId ? await tx.select().from(customers).where(eq(customers.id, p.customerId)) : [];
    const why = !p.customerId || p.customerId !== inv.customerId || p.jobId !== inv.jobId || !(await invoiceIdentity(tx, inv)) ? customerReview
      : inv.status === 'void' || inv.voidedAt ? 'This invoice was cancelled.'
      : !settings.emailReceipts ? 'Receipt emails are switched off (Payments → Settings).'
      : !outboundEnabled() ? 'Sending is off for ProTech OS (OUTBOUND_ENABLED).'
      : !money.fromEmail ? 'No send-from address is set.'
      : !c?.email ? 'The client has no email address.'
      : !realGreetingName(c.firstName) ? 'The client has no first name for the greeting.'
      : !(await mayDeliver(tx, 'billing', c.email)) ? 'Billing email is paused for this recipient.'
      : null;
    const sender = why ? null : emailSender();
    const startedAt = new Date();
    const state = sender ? 'sending' : 'held';
    const detail = sender ? null : why ?? 'Email is not set up.';
    await tx.insert(paymentReceipts).values({ paymentId, phase, state, detail, startedAt, finishedAt: sender ? null : startedAt });
    await tx.update(payments).set({ receiptState: state, receiptDetail: detail }).where(eq(payments.id, paymentId));
    if (!sender) return done({ state, detail });

    const msg = receiptEmail({
      number: inv.number, label: inv.label, amountCents: p.amountCents,
      methodLabel: p.methodDetail ?? PAYMENT_METHOD_LABELS[p.method as PaymentMethodValue],
      paidOn: localDate(p.receivedAt), balanceCents: Math.max(0, inv.amountCents - inv.paidCents - inv.pendingCents),
      firstName: c!.firstName!.trim(), receiptUrl: receiptUrlFor(inv.payToken, p.id), processing: phase === 'processing',
    });
    return { done: false, phase, status: p.status, sender, message: { from: money.fromEmail, to: c!.email!, ...msg } } as const;
  });
  if (claim.done) return claim.result;

  const { sender, message, phase } = claim;
  const out = await Promise.resolve().then(() => sender.send(message, `receipt:${paymentId}:${phase}`))
    .catch(() => ({ ok: false, status: 0 }));
  const { state, providerId } = deliveryReceipt(out);
  const detail = state === 'uncertain' ? review : state === 'held' ? 'The email provider refused this request (' + out.status + ').' : null;
  await db.transaction(async tx => {
    const [saved] = await tx.update(paymentReceipts).set({ state, providerId, detail, finishedAt: new Date() })
      .where(and(eq(paymentReceipts.paymentId, paymentId), eq(paymentReceipts.phase, phase), eq(paymentReceipts.state, 'sending')))
      .returning({ id: paymentReceipts.paymentId });
    // A slow processing response cannot overwrite a later settled receipt.
    if (saved) await tx.update(payments).set({ receiptState: state, receiptDetail: detail })
      .where(and(eq(payments.id, paymentId), eq(payments.status, claim.status)));
  });
  return { state, detail };
}
