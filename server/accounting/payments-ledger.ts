// Wires the QuickBooks sync to the payments ledger (docs/features/payments.md, accounting.md): a payment entered in
// QuickBooks is recorded in the ledger as provider 'quickbooks' (so it is never sent back), a void read from
// QuickBooks voids the ProTech OS invoice without queuing a void back, and the backfill lists the ledger's invoices
// and payments. An invoice voided in ProTech OS queues the void in QuickBooks.
import { and, eq, ne, sql } from 'drizzle-orm';
import { invoices, payments } from '@shared/schema';
import type { Db } from '../db';
import { loadInvoice, onInvoiceVoided, voidInvoice } from '../money/invoices';
import { eventOf, recordManualPayment } from '../money/payments';
import type { IssuedInvoice } from '../money/events';
import { setAccountingLedger, type AccountingLedger } from './ledger';
import { queueInvoiceVoid } from './queue';

const ledgerMethod = (m: string) => (m === 'card' || m === 'ach' || m === 'check' || m === 'cash' || m === 'wire' ? m : 'other');

export const paymentsLedger: AccountingLedger = {
  async recordPayment(db, p) {
    const inv = await loadInvoice(db, p.invoiceId).catch(() => null);
    if (!inv) return { paymentId: null, detail: 'Not recorded in ProTech OS: the invoice is not in the payments ledger.' };
    const [dupe] = await db.select({ id: payments.id }).from(payments).where(and(eq(payments.provider, 'quickbooks'), eq(payments.providerRef, p.providerRef)));
    if (dupe) return { paymentId: dupe.id, detail: 'Already recorded.' };
    const row = await recordManualPayment(db, {
      invoiceId: inv.id, amountCents: p.amountCents, method: ledgerMethod(p.method) as never, receivedOn: p.receivedAt.slice(0, 10),
      reference: p.providerRef, note: p.note, userId: null, provider: 'quickbooks',
    });
    return { paymentId: row.id };
  },
  async voidInvoice(db, invoiceId, reason) {
    const inv = await voidInvoice(db, invoiceId, reason, null, { fromQuickBooks: true });
    return { detail: `Invoice ${inv.number} voided in ProTech OS.` };
  },
  async listIssuedInvoices(db) {
    const rows = await db.select().from(invoices).where(ne(invoices.status, 'void'));
    return rows.map((r): IssuedInvoice => ({
      invoiceId: r.id, number: r.number, kind: r.kind as IssuedInvoice['kind'], jobId: r.jobId, customerId: r.customerId, amountCents: r.amountCents,
      dueDate: r.dueDate, issuedAt: r.issuedAt.toISOString(), milestoneId: r.milestoneId, changeOrderId: r.changeOrderId,
    }));
  },
  async listPayments(db) {
    const rows = await db.select().from(payments).where(sql`${payments.status} not in ('pending', 'failed') and ${payments.voidedAt} is null`);
    return rows.map(eventOf);
  },
};

setAccountingLedger(paymentsLedger);
onInvoiceVoided(async (db, invoiceId, reason) => { await queueInvoiceVoid(db, invoiceId, reason); });
