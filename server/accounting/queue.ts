// Money events → the accounting queue (ACC-020..ACC-024, ACC-030..ACC-036). Listening never talks to QuickBooks: it
// only adds records, which the sync run sends when "Send to QuickBooks" is on and OUTBOUND_ENABLED=true. Until then
// they show as "Waiting to send". Every step is idempotent: the same event twice adds nothing.
import { createHash } from 'node:crypto';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { accountingRecords } from '@shared/schema';
import type { Db } from '../db';
import type { IssuedInvoice, RecordedPayment } from '../money/events';
import { addRecord, getLink, names, recordByKey, updateRecord, usd } from './store';

const KIND_WORDS: Record<IssuedInvoice['kind'], string> = {
  deposit: 'deposit', progress: 'progress', final: 'final', change_order: 'change order', service: 'service', other: '',
};

const snapshot = (e: IssuedInvoice) => ({ number: e.number, kind: e.kind, jobId: e.jobId, customerId: e.customerId, amountCents: e.amountCents, dueDate: e.dueDate });
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 12);

async function invoiceSummary(db: Db, e: IssuedInvoice) {
  const n = await names(db, e.customerId, e.jobId);
  return { n, summary: `Invoice ${e.number}${KIND_WORDS[e.kind] ? ` (${KIND_WORDS[e.kind]})` : ''} · ${n.customerName ?? 'no customer'} · ${usd(e.amountCents)}` };
}

/** onInvoiceIssued: create it in QuickBooks; a later event with other amounts/dates/customer becomes an update. */
export async function queueInvoiceIssued(db: Db, e: IssuedInvoice) {
  const key = `invoice:${e.invoiceId}`;
  const existing = await recordByKey(db, key);
  const { n, summary } = await invoiceSummary(db, e);
  const base = { invoiceId: e.invoiceId, customerId: n.customerId, jobId: e.jobId, amountCents: e.amountCents, summary };
  if (!existing) return addRecord(db, { dedupeKey: key, kind: 'invoice', ...base, payload: { ...e } });
  const before = snapshot(existing.payload as unknown as IssuedInvoice);
  if (hash(before) === hash(snapshot(e))) return existing;
  if (existing.status !== 'sent') {
    // Not in QuickBooks yet: send the newest version instead.
    if (existing.status === 'skipped') return existing; // voided before it was sent
    return updateRecord(db, existing.id, { ...base, payload: { ...e } });
  }
  return addRecord(db, { dedupeKey: `invoice-update:${e.invoiceId}:${hash(snapshot(e))}`, kind: 'invoice_update', ...base, summary: `Change to ${summary}`, payload: { ...e } });
}

/**
 * The ProTech OS invoice was voided: void it in QuickBooks (P1 calls this). Nothing happens when QuickBooks already
 * has it voided (e.g. the void came from QuickBooks), so a void never bounces back and forth.
 */
export async function queueInvoiceVoid(db: Db, invoiceId: string, reason = 'Voided in ProTech OS') {
  const link = await getLink(db, 'invoice', invoiceId);
  if (link?.state === 'voided') return null;
  const create = await recordByKey(db, `invoice:${invoiceId}`);
  if (!create && !link) return null;
  if (create && create.status !== 'sent' && !link) {
    await db.update(accountingRecords).set({ status: 'skipped', detail: `${reason} before it was sent; nothing to void in QuickBooks.`, updatedAt: new Date() })
      .where(and(eq(accountingRecords.invoiceId, invoiceId), inArray(accountingRecords.kind, ['invoice', 'invoice_update']), ne(accountingRecords.status, 'sent')));
    return null;
  }
  // Pending changes to a voided invoice are moot.
  await db.update(accountingRecords).set({ status: 'skipped', detail: 'The invoice was voided.', updatedAt: new Date() })
    .where(and(eq(accountingRecords.invoiceId, invoiceId), eq(accountingRecords.kind, 'invoice_update'), ne(accountingRecords.status, 'sent')));
  return addRecord(db, {
    dedupeKey: `invoice-void:${invoiceId}`, kind: 'invoice_void', invoiceId, customerId: create?.customerId ?? null, jobId: create?.jobId ?? null,
    amountCents: create?.amountCents ?? null, summary: `Void ${create?.summary ?? `invoice ${invoiceId}`}`, payload: { invoiceId, reason },
  });
}

async function paymentSummary(db: Db, e: RecordedPayment) {
  const n = await names(db, e.customerId, e.jobId);
  const inv = e.invoiceId ? await recordByKey(db, `invoice:${e.invoiceId}`) : null;
  const number = (inv?.payload as { number?: string } | undefined)?.number;
  const method = { card: 'card', ach: 'ACH', check: 'check', cash: 'cash', wire: 'wire', other: '' }[e.method];
  return { n, summary: `Payment${method ? ` by ${method}` : ''}${number ? ` on invoice ${number}` : ''} · ${n.customerName ?? 'no customer'} · ${usd(e.amountCents)}` };
}

/** The refunded total so far, when the payments engine says (an optional `refundedCents` on the event). */
const refundedTotal = (e: RecordedPayment) => {
  const r = (e as RecordedPayment & { refundedCents?: number | null }).refundedCents;
  if (typeof r === 'number' && r > 0) return r;
  return e.status === 'refunded' ? e.amountCents : null;
};

/** onPaymentRecorded / onPaymentChanged. Payments that came from QuickBooks are never sent back. */
export async function queuePayment(db: Db, e: RecordedPayment) {
  if (e.provider === 'quickbooks') return null;
  const link = await getLink(db, 'payment', e.paymentId);
  if (link?.origin === 'quickbooks') return null;
  const key = `payment:${e.paymentId}`;
  let rec = await recordByKey(db, key);
  const { n, summary } = await paymentSummary(db, e);
  const base = { paymentId: e.paymentId, invoiceId: e.invoiceId, customerId: n.customerId, jobId: e.jobId, amountCents: e.amountCents, summary, payload: { ...e } };

  if (e.status === 'pending') {
    if (!rec) return addRecord(db, { dedupeKey: key, kind: 'payment', ...base, status: 'pending', waitingFor: 'Not cleared yet: sent to QuickBooks once the bank payment succeeds.' });
    if (rec.status === 'pending') return updateRecord(db, rec.id, base);
    return rec;
  }
  if (e.status === 'failed') {
    if (!rec) return addRecord(db, { dedupeKey: key, kind: 'payment', ...base, status: 'skipped', detail: 'The payment failed; nothing to send.' });
    if (rec.status !== 'sent') return updateRecord(db, rec.id, { ...base, status: 'skipped', waitingFor: null, detail: 'The payment failed before it was sent; nothing to send.' });
    return addRecord(db, { dedupeKey: `payment-void:${e.paymentId}`, kind: 'payment_void', ...base, summary: `Void ${summary} (failed after it was recorded)` });
  }
  if (e.status === 'disputed') {
    return addRecord(db, { dedupeKey: `dispute:${e.paymentId}`, kind: 'notice', ...base, summary: `Disputed: ${summary}`, status: 'skipped', detail: 'Nothing changed in QuickBooks. A lost dispute arrives as a refund.' });
  }

  // succeeded, refunded, partially_refunded: the money came in, so the payment goes to QuickBooks.
  if (!rec) rec = await addRecord(db, { dedupeKey: key, kind: 'payment', ...base });
  else if (rec.status === 'pending' || (rec.status === 'skipped' && !rec.sentAt)) rec = await updateRecord(db, rec.id, { ...base, status: 'waiting', waitingFor: null, detail: null });
  else if (rec.status !== 'sent') rec = await updateRecord(db, rec.id, base);
  else if ((e.feeCents ?? 0) > 0 && !(rec.payload as { feeCents?: number | null }).feeCents) {
    // The fee became known after the payment was sent.
    rec = await updateRecord(db, rec.id, { payload: { ...rec.payload, feeCents: e.feeCents } });
    await queueFee(db, e, summary);
  }

  if (e.status === 'refunded' || e.status === 'partially_refunded') {
    const total = refundedTotal(e);
    if (total == null) {
      return addRecord(db, {
        dedupeKey: `refund-unknown:${e.paymentId}:${hash(e)}`, kind: 'refund', ...base, summary: `Refund of ${summary}`, status: 'skipped',
        detail: 'Partly refunded, but the amount was not given. Enter the refund in QuickBooks by hand.',
      });
    }
    const [done] = (await db.execute(sql`select coalesce(sum(amount_cents), 0)::bigint as n from core.accounting_records where kind = 'refund' and payment_id = ${e.paymentId} and status <> 'skipped'`)).rows as Array<{ n: number }>;
    const delta = total - Number(done?.n ?? 0);
    if (delta > 0) {
      return addRecord(db, { dedupeKey: `refund:${e.paymentId}:${total}`, kind: 'refund', ...base, amountCents: delta, summary: `Refund ${usd(delta)} of ${summary}`, payload: { ...e, refundCents: delta, refundedTotalCents: total } });
    }
  }
  return rec;
}

/** Stripe's fee on a payment, as an expense (when fees are on; checked when it is sent). */
export async function queueFee(db: Db, e: RecordedPayment, paymentSummaryText?: string) {
  if (!e.feeCents || e.feeCents <= 0) return null;
  const n = await names(db, e.customerId, e.jobId);
  return addRecord(db, {
    dedupeKey: `fee:${e.paymentId}`, kind: 'fee', paymentId: e.paymentId, invoiceId: e.invoiceId, customerId: n.customerId, jobId: e.jobId, amountCents: e.feeCents,
    summary: `Stripe fee ${usd(e.feeCents)} · ${paymentSummaryText ?? n.customerName ?? 'payment'}`, payload: { ...e },
  });
}
