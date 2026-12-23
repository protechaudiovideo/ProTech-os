// The mirror is a delivery aid. Replaying a receipt, refund or void must use the
// current native ledger and must never regress to the original event's amounts.
import { and, eq, isNull, sql } from 'drizzle-orm';
import { clientDocuments, clientPortalInvoices, clientPortalPayments, invoices, payments, type Payment } from '@shared/schema';
import type { Db } from '../../db';
import { onInvoiceIssued, onPaymentChanged, onPaymentRecorded, type RecordedPayment } from '../../money/events';
import { onInvoiceVoided } from '../../money/invoices';
import { invoiceLedgers } from '../../money/settlement';
import { notifyStep, timeline } from './documents';
import { linkedSettlement, paymentDocumentFor } from './settlement';

const money = (c: number) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

async function mirrorReceipt(db: Db, p: Payment) {
  const values = { invoiceId: p.invoiceId, jobId: p.jobId, customerId: p.customerId, amountCents: p.amountCents,
    method: p.method, status: p.voidedAt ? 'failed' : p.status, receivedAt: p.receivedAt, updatedAt: new Date() };
  await db.insert(clientPortalPayments).values({ paymentId: p.id, ...values })
    .onConflictDoUpdate({ target: clientPortalPayments.paymentId, set: values });
}

async function refreshInvoice(db: Db, invoiceId: string, paymentId?: string) {
  await db.transaction(async tx => {
    // Serialize back-to-back event deliveries before reading the current ledger.
    await tx.select({ id: invoices.id }).from(invoices).where(eq(invoices.id, invoiceId)).for('update');
    const ledger = (await invoiceLedgers(tx, [invoiceId])).get(invoiceId);
    if (!ledger) return;
    const i = ledger.invoice;
    if (paymentId) {
      const p = ledger.payments.find(row => row.id === paymentId);
      if (!p || p.jobId !== i.jobId || p.customerId !== i.customerId) return;
      await mirrorReceipt(tx, p);
    }
    const values = { number: i.number, kind: i.kind, jobId: i.jobId, customerId: i.customerId, amountCents: i.amountCents,
      paidCents: ledger.settlement.paidCents, dueDate: i.dueDate, issuedAt: i.issuedAt, milestoneId: i.milestoneId,
      changeOrderId: i.changeOrderId, updatedAt: new Date() };
    await tx.insert(clientPortalInvoices).values({ invoiceId, ...values })
      .onConflictDoUpdate({ target: clientPortalInvoices.invoiceId, set: values });

    const d = await paymentDocumentFor(tx, i);
    if (!d || (!d.invoiceId && ['void', 'draft'].includes(i.status))) return;
    const payment = linkedSettlement(d, ledger);
    const paidAt = payment.paidAt ? new Date(payment.paidAt) : null;
    if (d.invoiceId === invoiceId && d.paidAt?.getTime() === paidAt?.getTime()) return;
    const [doc] = await tx.update(clientDocuments).set({ invoiceId, paidAt, updatedAt: new Date() }).where(and(
      eq(clientDocuments.id, d.id), eq(clientDocuments.jobId, d.jobId), eq(clientDocuments.customerId, i.customerId!),
      d.invoiceId ? eq(clientDocuments.invoiceId, invoiceId) : isNull(clientDocuments.invoiceId),
      sql`${clientDocuments.acceptedAt} is not null and ${clientDocuments.signedAt} is not null and ${clientDocuments.declinedAt} is null`,
    )).returning();
    if (!doc || !paidAt || d.paidAt) return;
    const body = `${money(i.amountCents)} applied to invoice ${i.number}.`;
    await timeline(tx, doc, 'paid', `${doc.kind === 'proposal' ? 'Deposit' : 'Change order'} paid: ${doc.title}`, body);
    await notifyStep(tx, doc, 'paid', body);
  });
}

async function onPayment(db: Db, e: RecordedPayment) {
  if (e.invoiceId) return refreshInvoice(db, e.invoiceId, e.paymentId);
  const [row] = await db.select().from(payments).where(and(eq(payments.id, e.paymentId), isNull(payments.invoiceId)));
  if (row) await mirrorReceipt(db, row);
}

onInvoiceIssued((db, e) => refreshInvoice(db, e.invoiceId));
onInvoiceVoided((db, id) => refreshInvoice(db, id));
onPaymentRecorded(onPayment);
onPaymentChanged(onPayment);
