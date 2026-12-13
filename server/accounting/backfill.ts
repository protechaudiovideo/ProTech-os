// Backfill (ACC-070, ACC-071): send invoices issued and payments recorded before the sync existed. First a dry-run
// list (what would be queued, what is already queued or sent), then Ben queues all or some of it. Queued records go
// out like any other (only with "Send to QuickBooks" on and OUTBOUND_ENABLED=true). An invoice QuickBooks already has
// (same number, customer and amount) is linked, not created twice.
import { inArray } from 'drizzle-orm';
import { accountingRecords } from '@shared/schema';
import type { Db } from '../db';
import { accountingLedger } from './ledger';
import { queueInvoiceIssued, queuePayment } from './queue';
import { names } from './store';

export interface BackfillRow { id: string; what: 'invoice' | 'payment'; label: string; customerName: string | null; amountCents: number; date: string; state: 'new' | 'queued' | 'sent' }

export async function backfillPreview(db: Db) {
  const ledger = accountingLedger();
  const invoices = await ledger.listIssuedInvoices(db);
  const payments = (await ledger.listPayments(db)).filter((p) => p.provider !== 'quickbooks' && ['succeeded', 'refunded', 'partially_refunded'].includes(p.status));
  const keys = [...invoices.map((i) => `invoice:${i.invoiceId}`), ...payments.map((p) => `payment:${p.paymentId}`)];
  const recs = keys.length ? await db.select({ k: accountingRecords.dedupeKey, s: accountingRecords.status }).from(accountingRecords).where(inArray(accountingRecords.dedupeKey, keys)) : [];
  const state = (k: string): BackfillRow['state'] => {
    const r = recs.find((x) => x.k === k);
    return !r ? 'new' : r.s === 'sent' ? 'sent' : 'queued';
  };
  const rows: BackfillRow[] = [];
  for (const i of invoices) {
    const n = await names(db, i.customerId, i.jobId);
    rows.push({ id: i.invoiceId, what: 'invoice', label: `Invoice ${i.number}${n.jobName ? ` · ${n.jobName}` : ''}`, customerName: n.customerName, amountCents: i.amountCents, date: i.issuedAt.slice(0, 10), state: state(`invoice:${i.invoiceId}`) });
  }
  for (const p of payments) {
    const n = await names(db, p.customerId, p.jobId);
    const inv = invoices.find((i) => i.invoiceId === p.invoiceId);
    rows.push({ id: p.paymentId, what: 'payment', label: `Payment${inv ? ` on invoice ${inv.number}` : ''}`, customerName: n.customerName, amountCents: p.amountCents, date: p.receivedAt.slice(0, 10), state: state(`payment:${p.paymentId}`) });
  }
  return { rows, counts: { new: rows.filter((r) => r.state === 'new').length, queued: rows.filter((r) => r.state === 'queued').length, sent: rows.filter((r) => r.state === 'sent').length } };
}

/** Queues the new ones (all, or the ids given). Returns how many were queued. */
export async function runBackfill(db: Db, ids?: string[]) {
  const ledger = accountingLedger();
  const want = (id: string) => !ids || ids.includes(id);
  const preview = await backfillPreview(db);
  const fresh = new Set(preview.rows.filter((r) => r.state === 'new').map((r) => `${r.what}:${r.id}`));
  let invoices = 0;
  let payments = 0;
  for (const i of await ledger.listIssuedInvoices(db)) {
    if (!fresh.has(`invoice:${i.invoiceId}`) || !want(i.invoiceId)) continue;
    await queueInvoiceIssued(db, i);
    invoices++;
  }
  for (const p of await ledger.listPayments(db)) {
    if (!fresh.has(`payment:${p.paymentId}`) || !want(p.paymentId)) continue;
    await queuePayment(db, p);
    payments++;
  }
  return { invoices, payments };
}
