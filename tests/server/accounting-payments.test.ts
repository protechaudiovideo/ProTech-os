// The QuickBooks sync wired to the payments ledger (accounting.md, payments.md): a payment entered in QuickBooks is
// recorded in the ledger as 'quickbooks' and never queued back; a void read from QuickBooks voids the ProTech OS
// invoice without queuing a void back; a void made in ProTech OS queues the QuickBooks void; the backfill lists the
// ledger's invoices and payments.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { accountingRecords, customers, payments, projects } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import '../../server/accounting';
import { paymentsLedger } from '../../server/accounting/payments-ledger';
import { setAccountingLedger } from '../../server/accounting/ledger';
import { issueInvoice } from '../../server/money/invoices-api';
import { loadInvoice, voidInvoice } from '../../server/money/invoices';
import { db, resetDb } from './helpers';

beforeAll(() => { process.env.APP_URL = 'https://os.example.test'; resetEnvCache(); });
beforeEach(async () => { await resetDb(); setAccountingLedger(paymentsLedger); });

async function invoice(amountCents = 200_000) {
  const [c] = await db.insert(customers).values({ displayName: 'Ledger Customer', email: 'ledger@example.com' }).returning();
  const [j] = await db.insert(projects).values({ customerId: c!.id, name: 'Ledger job' }).returning();
  return issueInvoice(db, { sourceKey: `test:${Math.random()}`, kind: 'progress', jobId: j!.id, customerId: c!.id, label: 'Progress', amountCents });
}
const records = () => db.select().from(accountingRecords);

describe('accounting ↔ payments ledger', () => {
  it('a QuickBooks payment is recorded once as quickbooks, pays the invoice and is not queued back', async () => {
    const inv = await invoice();
    const before = (await records()).length;
    const p = { invoiceId: inv.invoiceId, amountCents: 200_000, receivedAt: '2026-12-10T15:00:00Z', method: 'check' as const, providerRef: 'qbo:77', provider: 'quickbooks' as const, note: 'Check 1042 entered in QuickBooks', invoice: null };
    const first = await paymentsLedger.recordPayment(db, p);
    expect(first.paymentId).toEqual(expect.any(String));
    expect((await paymentsLedger.recordPayment(db, p)).paymentId).toBe(first.paymentId);
    const rows = await db.select().from(payments).where(eq(payments.invoiceId, inv.invoiceId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ provider: 'quickbooks', providerRef: 'qbo:77', method: 'check', amountCents: 200_000 });
    expect((await loadInvoice(db, inv.invoiceId)).status).toBe('paid');
    // Nothing new queued to send to QuickBooks for that payment.
    const after = await records();
    expect(after.filter((r) => r.paymentId === first.paymentId && r.direction === 'out')).toHaveLength(0);
    expect(after.length).toBe(before);
    // The backfill sees the ledger's invoice and payment.
    expect((await paymentsLedger.listIssuedInvoices(db)).map((i) => i.invoiceId)).toContain(inv.invoiceId);
    expect((await paymentsLedger.listPayments(db)).map((x) => x.paymentId)).toContain(first.paymentId);
  });

  it('a void from QuickBooks is not sent back; a void made here queues the QuickBooks void', async () => {
    const fromQbo = await invoice(50_000);
    const statusOf = async (id: string) => (await records()).find((r) => r.dedupeKey === `invoice:${id}`)?.status;
    const queued = await statusOf(fromQbo.invoiceId);
    expect(queued).toBeTruthy();
    await paymentsLedger.voidInvoice(db, fromQbo.invoiceId, 'Voided in QuickBooks', null);
    expect((await loadInvoice(db, fromQbo.invoiceId)).status).toBe('void');
    // Read from QuickBooks: the queue is not touched (no void sent back, the queued copy left as it was).
    expect(await statusOf(fromQbo.invoiceId)).toBe(queued);
    expect((await records()).filter((r) => r.invoiceId === fromQbo.invoiceId && r.kind === 'invoice_void')).toHaveLength(0);
    // Voided here before it reached QuickBooks: the queued invoice is dropped (nothing to void there).
    const here = await invoice(60_000);
    await voidInvoice(db, here.invoiceId, 'Wrong amount', null);
    expect(await statusOf(here.invoiceId)).toBe('skipped');
  });
});
