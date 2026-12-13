// The job's invoices and payments for the client portal (CLP-043..045), kept from the money events (P1 emits them,
// server/money/events.ts). A payment on a deposit or change-order invoice marks that document paid, tells Ben and
// goes on the customer's timeline.
import { and, eq, sql } from 'drizzle-orm';
import { clientDocuments, clientPortalInvoices, clientPortalPayments } from '@shared/schema';
import type { Db } from '../../db';
import { onInvoiceIssued, onPaymentChanged, onPaymentRecorded, type RecordedPayment } from '../../money/events';
import { notifyStep, timeline, updateDocument } from './documents';

const money = (c: number) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const COUNTED = ['succeeded', 'partially_refunded', 'disputed'];

onInvoiceIssued(async (db, e) => {
  const values = {
    number: e.number, kind: e.kind, jobId: e.jobId, customerId: e.customerId, amountCents: e.amountCents, dueDate: e.dueDate,
    issuedAt: new Date(e.issuedAt), milestoneId: e.milestoneId ?? null, changeOrderId: e.changeOrderId ?? null, updatedAt: new Date(),
  };
  await db.insert(clientPortalInvoices).values({ invoiceId: e.invoiceId, ...values }).onConflictDoUpdate({ target: clientPortalInvoices.invoiceId, set: values });
  // The deposit or change-order invoice of a document the client accepted (when P1 issued it on its own).
  if (e.kind === 'change_order' && e.changeOrderId) {
    await db.update(clientDocuments).set({ invoiceId: e.invoiceId, updatedAt: new Date() })
      .where(and(eq(clientDocuments.kind, 'change_order'), eq(clientDocuments.refId, e.changeOrderId), sql`${clientDocuments.invoiceId} is null`));
  }
  if (e.kind === 'deposit' && e.jobId) {
    await db.update(clientDocuments).set({ invoiceId: e.invoiceId, updatedAt: new Date() })
      .where(and(eq(clientDocuments.kind, 'proposal'), eq(clientDocuments.jobId, e.jobId), sql`${clientDocuments.acceptedAt} is not null and ${clientDocuments.invoiceId} is null`));
  }
});

async function onPayment(db: Db, e: RecordedPayment) {
  const values = { invoiceId: e.invoiceId, jobId: e.jobId, customerId: e.customerId, amountCents: e.amountCents, method: e.method, status: e.status, receivedAt: new Date(e.receivedAt), updatedAt: new Date() };
  await db.insert(clientPortalPayments).values({ paymentId: e.paymentId, ...values }).onConflictDoUpdate({ target: clientPortalPayments.paymentId, set: values });
  if (!e.invoiceId) return;
  const [paid] = (await db.execute(sql`select coalesce(sum(amount_cents), 0)::bigint as n from core.client_portal_payments where invoice_id = ${e.invoiceId} and status in ('succeeded', 'partially_refunded', 'disputed')`)).rows as Array<{ n: string }>;
  await db.update(clientPortalInvoices).set({ paidCents: Number(paid?.n ?? 0), updatedAt: new Date() }).where(eq(clientPortalInvoices.invoiceId, e.invoiceId));
  if (!COUNTED.includes(e.status)) return;
  const [d] = await db.select().from(clientDocuments).where(eq(clientDocuments.invoiceId, e.invoiceId));
  if (!d || d.paidAt) return;
  const doc = await updateDocument(db, d.id, { paidAt: new Date(e.receivedAt) });
  const body = `${money(e.amountCents)} by ${e.method === 'ach' ? 'bank transfer (ACH)' : e.method}.`;
  await timeline(db, doc, 'paid', `${doc.kind === 'proposal' ? 'Deposit' : 'Change order'} paid: ${doc.title}`, body);
  await notifyStep(db, doc, 'paid', body);
}

onPaymentRecorded(onPayment);
onPaymentChanged(onPayment);
