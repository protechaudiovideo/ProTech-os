// QuickBooks accounting sync (docs/features/accounting.md, ACC-xxx) against a fake QuickBooks (tests/server/fake-qbo.ts):
// nothing is written while "Send to QuickBooks" is off or OUTBOUND_ENABLED is not true; customers are matched (or
// go to the review list) and created; jobs become sub-customers; invoices are created, updated and voided; payments
// are applied with Stripe fees and refunds; ACH waits for the bank; payments and voids entered in QuickBooks come
// back through the ledger without loops; retries back off; a token problem tells Ben once; backfill; who sees what.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  accountingLinks, accountingRecords, auditLog, customers, invoiceMilestones, notifications, projects as coreProjects, properties, qboConnection, userPermissionOverrides,
} from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';
import { setQboFetch } from '../../server/money/qbo';
import { emitInvoiceIssued, emitPaymentChanged, emitPaymentRecorded, type IssuedInvoice, type RecordedPayment } from '../../server/money/events';
import { queueInvoiceVoid, setAccountingLedger, type AccountingLedger } from '../../server/accounting';
import { matchCustomer } from '../../server/accounting/customers';
import { setCategorySharesSource, splitCents } from '../../server/accounting/lines';
import { backoffMs, MAX_ATTEMPTS, runAccountingSync } from '../../server/accounting/sync';
import { listJobs } from '../../server/platform/jobs';
import { FakeQbo } from './fake-qbo';
import { createUser, db, loggedIn, resetDb } from './helpers';

const KEY = randomBytes(32).toString('base64');
let qbo: FakeQbo;

beforeAll(() => {
  process.env.DATA_ENCRYPTION_KEY = KEY;
  resetEnvCache();
});
afterAll(() => {
  delete process.env.DATA_ENCRYPTION_KEY;
  resetEnvCache();
});
beforeEach(async () => {
  await resetDb();
  qbo = new FakeQbo();
  setQboFetch(qbo.fetch);
  setAccountingLedger(null);
  setCategorySharesSource(null);
});
afterEach(() => {
  setQboFetch(null);
  for (const k of ['OUTBOUND_ENABLED', 'QBO_CLIENT_ID', 'QBO_CLIENT_SECRET', 'APP_URL']) delete process.env[k];
  resetEnvCache();
});

async function people() {
  await createUser({ email: 'ben@example.com', role: 'admin', name: 'Ben Admin' });
  await createUser({ email: 'mike@example.com', role: 'project_manager', name: 'Mike Manager' });
  const va = await createUser({ email: 'val@example.com', role: 'virtual_assistant', name: 'Val Assistant' });
  await db.insert(userPermissionOverrides).values({ userId: va.id, module: 'balances', level: 'view' });
  return { ben: await loggedIn('ben@example.com'), mike: await loggedIn('mike@example.com'), val: await loggedIn('val@example.com') };
}

/** QuickBooks keys set and the company connected (as the OAuth callback leaves it). */
async function connect() {
  Object.assign(process.env, { QBO_CLIENT_ID: 'test-client', QBO_CLIENT_SECRET: 'test-secret-not-real', APP_URL: 'https://os.example.com' });
  resetEnvCache();
  await db.insert(qboConnection).values({
    id: 'default', realmId: '123', sealedTokens: seal({ accessToken: 'at', refreshToken: 'rt', accessExpiresAt: Date.now() + 3600_000 }), connectedAt: new Date(Date.now() - 60_000),
  });
}

async function sendOn(ben: Awaited<ReturnType<typeof loggedIn>>, outbound = true) {
  const res = await ben.put('/api/accounting/settings').send({ sendEnabled: true });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  if (outbound) {
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
  }
}

async function job(opts: { name?: string; email?: string; phone?: string; jobName?: string } = {}) {
  const [c] = await db.insert(customers).values({ displayName: opts.name ?? 'Emil Smith', firstName: 'Emil', lastName: 'Smith', email: opts.email ?? 'emil@example.com', mobile: opts.phone ?? '(215) 555-0101' }).returning();
  await db.insert(properties).values({ customerId: c!.id, address1: '12 Elm St', city: 'Philadelphia', state: 'PA', postalCode: '19103', isBilling: true });
  const [j] = await db.insert(coreProjects).values({ customerId: c!.id, name: opts.jobName ?? 'Kitchen and theater', number: 'P-68', priceCents: 1_000_000 }).returning();
  return { customer: c!, job: j! };
}

const invoice = (j: { customer: { id: string }; job: { id: string } }, over: Partial<IssuedInvoice> = {}): IssuedInvoice => ({
  invoiceId: randomUUID(), number: '1042', kind: 'deposit', jobId: j.job.id, customerId: j.customer.id, amountCents: 500_000, dueDate: '2026-12-20', issuedAt: '2026-12-13T15:00:00.000Z', ...over,
});
const payment = (inv: IssuedInvoice, over: Partial<RecordedPayment> = {}): RecordedPayment => ({
  paymentId: randomUUID(), invoiceId: inv.invoiceId, jobId: inv.jobId, customerId: inv.customerId, amountCents: inv.amountCents, feeCents: null,
  method: 'card', status: 'succeeded', provider: 'stripe', providerRef: `pi_${randomBytes(6).toString('hex')}`, receivedAt: '2026-12-14T15:00:00.000Z', ...over,
});

const records = () => db.select().from(accountingRecords);
const rec = async (kindOrKey: string) => (await records()).find((r) => r.dedupeKey === kindOrKey || r.kind === kindOrKey)!;

describe('ACC matching and lines (pure)', () => {
  it('matches a customer by email or name, sends near-misses to review, and splits amounts exactly', () => {
    const list = [
      { Id: '1', DisplayName: 'Emil Smith', PrimaryEmailAddr: { Address: 'EMIL@example.com' } },
      { Id: '2', DisplayName: 'Jane Doe', PrimaryPhone: { FreeFormNumber: '215-555-0101' } },
      { Id: '3', DisplayName: 'Emil Smith:Kitchen', Job: true, ParentRef: { value: '1' } },
      { Id: '4', DisplayName: 'Smith Residence', PrimaryEmailAddr: { Address: 'jane@smith.example' } },
      { Id: '5', DisplayName: 'Smith Residence' },
    ];
    expect(matchCustomer({ displayName: 'Emil  Smith', email: 'emil@example.com' }, list)).toMatchObject({ kind: 'match', qboId: '1' });
    expect(matchCustomer({ displayName: 'Someone New', email: 'emil@example.com' }, list)).toMatchObject({ kind: 'match', qboId: '1', why: 'same email' });
    // Two customers called "Smith Residence", one with the email: email + name beats name alone.
    expect(matchCustomer({ displayName: 'Smith Residence', email: 'jane@smith.example' }, list)).toMatchObject({ kind: 'match', qboId: '4' });
    // Same name twice and nothing else: Ben picks.
    const r = matchCustomer({ displayName: 'Smith Residence' }, list);
    expect(r.kind).toBe('review');
    expect(r.kind === 'review' && r.candidates.map((c) => c.qboId).sort()).toEqual(['4', '5']);
    // A phone alone is not enough (spouses share numbers).
    expect(matchCustomer({ displayName: 'Mary Doe', phone: '(215) 555-0101' }, list).kind).toBe('review');
    expect(matchCustomer({ displayName: 'Nobody', email: 'x@y.z' }, list)).toEqual({ kind: 'none' });
    expect(splitCents(100_001, [3, 1, 0])).toEqual([75_001, 25_000, 0]);
    expect(splitCents(999, [1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(999);
  });
});

describe('ACC-001..005 the switch: everything waits until it is on', () => {
  it('queues invoices and payments while off, writes nothing, then sends them when switched on with OUTBOUND_ENABLED', async () => {
    const { ben, val } = await people();
    await connect();
    const j = await job();
    const inv = invoice(j);
    await emitInvoiceIssued(db, inv);
    await emitPaymentRecorded(db, payment(inv, { feeCents: 1480 }));
    let res = await val.get('/api/accounting');
    expect(res.body).toMatchObject({ connected: true, sendEnabled: false, writing: false, counts: { waiting: 2, sent: 0, failed: 0 } });
    expect(res.body.sendingLabel).toMatch(/^Off/);

    expect(await runAccountingSync(db)).toMatchObject({ status: 'ok', sent: 0 });
    expect(qbo.writes()).toEqual([]);
    // On, but OUTBOUND_ENABLED is not true: still held.
    await sendOn(ben, false);
    res = await val.get('/api/accounting');
    expect(res.body).toMatchObject({ sendEnabled: true, writing: false, blocker: expect.stringContaining('OUTBOUND_ENABLED') });
    await runAccountingSync(db);
    expect(qbo.writes()).toEqual([]);
    expect((await records()).every((r) => r.status === 'waiting')).toBe(true);

    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    const out = await runAccountingSync(db);
    expect(out.status).toBe('ok');
    expect(qbo.all('Invoice')).toHaveLength(1);
    expect(qbo.all('Payment')).toHaveLength(1);
    res = await val.get('/api/accounting');
    expect(res.body.counts).toMatchObject({ waiting: 0, failed: 0 });
    expect(res.body.counts.sent).toBeGreaterThanOrEqual(4); // customer, job, invoice, payment, fee
    // Every write carried a requestid.
    expect(qbo.writes().every((c) => !!c.query.requestid)).toBe(true);
    // The switch was audited.
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'accounting.send_on'));
    expect(audits).toHaveLength(1);
  });
});

describe('ACC-020..024 customers and jobs', () => {
  it('creates the customer and the job as a sub-customer, and reuses an existing QuickBooks customer with the same email', async () => {
    const { ben } = await people();
    await connect();
    await sendOn(ben);
    const a = await job();
    await emitInvoiceIssued(db, invoice(a));
    await runAccountingSync(db);
    const parent = qbo.all('Customer').find((c) => c.DisplayName === 'Emil Smith')!;
    expect(parent).toMatchObject({ GivenName: 'Emil', FamilyName: 'Smith', PrimaryEmailAddr: { Address: 'emil@example.com' }, BillAddr: { City: 'Philadelphia', CountrySubDivisionCode: 'PA' } });
    const sub = qbo.all('Customer').find((c) => c.Job === true)!;
    expect(sub).toMatchObject({ DisplayName: 'Kitchen and theater (P-68)', ParentRef: { value: parent.Id }, BillWithParent: true });
    expect(qbo.all('Invoice')[0]!.CustomerRef).toEqual({ value: sub.Id, name: 'Kitchen and theater (P-68)' });

    // A second customer that QuickBooks already has (entered by the bookkeeper): linked, not duplicated.
    qbo.add('Customer', { DisplayName: 'The Garcias', PrimaryEmailAddr: { Address: 'garcia@example.com' }, Active: true });
    const b = await job({ name: 'Maria Garcia', email: 'garcia@example.com', phone: '(610) 555-0199', jobName: 'Media room' });
    await emitInvoiceIssued(db, invoice(b, { number: '1043' }));
    await runAccountingSync(db);
    expect(qbo.all('Customer').filter((c) => !c.Job).map((c) => c.DisplayName).sort()).toEqual(['Emil Smith', 'The Garcias']);
    const custRec = (await records()).find((r) => r.kind === 'customer' && r.customerId === b.customer.id)!;
    expect(custRec).toMatchObject({ status: 'sent', detail: expect.stringContaining('same email') });
    const [link] = await db.select().from(accountingLinks).where(eq(accountingLinks.localId, b.customer.id));
    expect(link).toMatchObject({ origin: 'matched' });
  });

  it('ambiguous matches wait on the review list; Ben picks one (or creates a new one) and the invoice follows', async () => {
    const { ben, mike } = await people();
    await connect();
    await sendOn(ben);
    qbo.add('Customer', { DisplayName: 'Emil Smith', Active: true });
    qbo.add('Customer', { DisplayName: 'E. Smith', PrimaryPhone: { FreeFormNumber: '215 555 0101' }, Active: true });
    const j = await job({ email: 'other@example.com' });
    await emitInvoiceIssued(db, invoice(j));
    await runAccountingSync(db);
    expect(qbo.all('Invoice')).toHaveLength(0);
    const review = await rec('customer');
    expect(review.status).toBe('review');
    expect(review.candidates!.map((c) => c.name).sort()).toEqual(['E. Smith', 'Emil Smith']);
    expect((await rec('invoice')).waitingFor).toContain('pick the QuickBooks customer');
    let res = await ben.get('/api/accounting');
    expect(res.body.counts.review).toBe(1);

    expect((await mike.post(`/api/accounting/records/${review.id}/pick`).send({ qboCustomerId: review.candidates![0]!.qboId })).status).toBe(403);
    expect((await ben.post(`/api/accounting/records/${review.id}/pick`).send({ qboCustomerId: '999' })).status).toBe(400);
    const pick = review.candidates!.find((c) => c.name === 'Emil Smith')!;
    res = await ben.post(`/api/accounting/records/${review.id}/pick`).send({ qboCustomerId: pick.qboId });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.record.status).toBe('sent');
    const sub = qbo.all('Customer').find((c) => c.Job)!;
    expect(sub.ParentRef).toEqual({ value: pick.qboId });
    expect(qbo.all('Invoice')).toHaveLength(1);

    // A name QuickBooks already uses for an inactive customer: the review list says so; "create a new one" cannot
    // fix that, so it stays there with a plain reason.
    qbo.add('Customer', { DisplayName: 'Old Client', Active: false });
    const k = await job({ name: 'Old Client', email: 'e2@example.com', phone: '(484) 555-0000', jobName: 'Office' });
    await emitInvoiceIssued(db, invoice(k, { number: '1044' }));
    await runAccountingSync(db);
    const r2 = (await records()).find((r) => r.kind === 'customer' && r.customerId === k.customer.id)!;
    expect(r2).toMatchObject({ status: 'review', waitingFor: expect.stringContaining('already uses the name “Old Client”') });
    expect(r2.candidates).toEqual([expect.objectContaining({ name: 'Old Client', why: 'same name (inactive)' })]);
    res = await ben.post(`/api/accounting/records/${r2.id}/pick`).send({ createNew: true });
    expect(res.body.record.status).toBe('review');
    // Picking the inactive one links it.
    res = await ben.post(`/api/accounting/records/${r2.id}/pick`).send({ qboCustomerId: r2.candidates![0]!.qboId });
    expect(res.body.record.status).toBe('sent');
    expect(qbo.all('Invoice').map((i) => i.DocNumber).sort()).toEqual(['1042', '1044']);
  });

  it('with jobs as sub-customers off, invoices go to the customer', async () => {
    const { ben } = await people();
    await connect();
    await sendOn(ben);
    expect((await ben.put('/api/accounting/settings').send({ config: { jobsAsSubCustomers: false } })).status).toBe(200);
    // Changing another option keeps this one.
    const res = await ben.put('/api/accounting/settings').send({ config: { lineMode: 'milestone' } });
    expect(res.body.config).toMatchObject({ jobsAsSubCustomers: false, lineMode: 'milestone', feesEnabled: true });
    const j = await job();
    await emitInvoiceIssued(db, invoice(j));
    await runAccountingSync(db);
    expect(qbo.all('Customer').filter((c) => c.Job)).toHaveLength(0);
    expect((qbo.all('Invoice')[0]!.CustomerRef as { value: string }).value).toBe(qbo.all('Customer')[0]!.Id);
  });
});

describe('ACC-030..036 invoices', () => {
  it('creates the invoice with the ProTech OS number, due date, memo, non-taxable lines and default items; per-category split from the proposal', async () => {
    const { ben } = await people();
    await connect();
    await sendOn(ben);
    const j = await job();
    setCategorySharesSource(async () => ({ equipment: 750_000, labor: 250_000, tax: 0 }));
    const [m] = await db.insert(invoiceMilestones).values({ jobId: j.job.id, seq: 2, label: 'Equipment delivery', percent: 40, trigger: 'first_install_day', scheduledCents: 400_000, amountCents: 400_000 }).returning();
    await emitInvoiceIssued(db, invoice(j, { number: 'INV-2001', kind: 'progress', amountCents: 400_001, milestoneId: m!.id, dueDate: '2027-01-05' }));
    await emitInvoiceIssued(db, invoice(j, { number: 'INV-2000', kind: 'deposit', amountCents: 500_000 }));
    await runAccountingSync(db);
    const prog = qbo.all('Invoice').find((i) => i.DocNumber === 'INV-2001')!;
    expect(prog).toMatchObject({ TxnDate: '2026-12-13', DueDate: '2027-01-05', TotalAmt: 4000.01, EmailStatus: 'NotSet' });
    expect((prog.CustomerMemo as { value: string }).value).toBe('Job: Kitchen and theater (P-68). Equipment delivery (40%). Invoice INV-2001.');
    const lines = prog.Line as Array<{ Amount: number; Description: string; SalesItemLineDetail: { ItemRef: { name: string }; TaxCodeRef: { value: string } } }>;
    expect(lines.map((l) => [l.SalesItemLineDetail.ItemRef.name, l.Amount])).toEqual([['Equipment', 3000.01], ['Labor', 1000]]);
    expect(lines.every((l) => l.SalesItemLineDetail.TaxCodeRef.value === 'NON')).toBe(true);
    expect(lines[0]!.Description).toBe('Equipment — Equipment delivery (40%) · Kitchen and theater (P-68)');
    const dep = qbo.all('Invoice').find((i) => i.DocNumber === 'INV-2000')!;
    expect((dep.Line as Array<{ SalesItemLineDetail: { ItemRef: { name: string } } }>).map((l) => l.SalesItemLineDetail.ItemRef.name)).toEqual(['Deposit']);
    // Items were found or created once, as Service items on the sales income account, and remembered.
    expect(qbo.all('Item').map((i) => i.Name).sort()).toEqual(['Deposit', 'Equipment', 'Labor']);
    expect(qbo.all('Item').every((i) => i.Type === 'Service' && (i.IncomeAccountRef as { value: string }).value === '2')).toBe(true);
    const status = await ben.get('/api/accounting');
    expect(status.body.config.items.equipment).toMatchObject({ name: 'Equipment' });
    const view = await ben.get('/api/accounting/records?status=sent');
    const r = view.body.records.find((x: { summary: string }) => x.summary.startsWith('Invoice INV-2001'));
    expect(r).toMatchObject({ qboType: 'Invoice', qboId: prog.Id, qboUrl: `https://app.qbo.intuit.com/app/invoice?txnId=${prog.Id}` });
  });

  it('per milestone, with a picked item: one line on the mapped item', async () => {
    const { ben } = await people();
    await connect();
    await sendOn(ben);
    const item = qbo.add('Item', { Name: 'Project Installation', Type: 'Service', Active: true });
    await ben.put('/api/accounting/settings').send({ config: { lineMode: 'milestone', items: { project: { id: item.Id, name: 'Project Installation' } } } });
    setCategorySharesSource(async () => ({ equipment: 1, labor: 1, tax: 0 }));
    const j = await job();
    await emitInvoiceIssued(db, invoice(j, { kind: 'final', amountCents: 100_000 }));
    await runAccountingSync(db);
    const lines = qbo.all('Invoice')[0]!.Line as Array<{ Amount: number; SalesItemLineDetail: { ItemRef: { value: string } } }>;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ Amount: 1000, SalesItemLineDetail: { ItemRef: { value: item.Id } } });
  });

  it('is idempotent: the same event twice, a run twice and a lost answer all make one invoice', async () => {
    const { ben } = await people();
    await connect();
    await sendOn(ben);
    const j = await job();
    const inv = invoice(j);
    await emitInvoiceIssued(db, inv);
    await emitInvoiceIssued(db, inv);
    expect((await records()).filter((r) => r.kind === 'invoice')).toHaveLength(1);
    // QuickBooks makes the invoice, but the answer never arrives (a 503 after the write).
    qbo.failures.push({ match: (c) => c.method === 'POST' && c.path === '/invoice', status: 503, afterApply: true });
    let out = await runAccountingSync(db);
    expect(out.failed).toBe(1);
    const failed = await rec('invoice');
    expect(failed).toMatchObject({ status: 'failed', attempts: 1, lastError: expect.stringContaining('tried again') });
    const firstRequest = qbo.writes().find((c) => c.path === '/invoice')!.query.requestid;
    expect(failed.requestId).toBe(firstRequest); // a network problem keeps the requestid
    // Retry now (Ben presses Retry): the invoice already in QuickBooks is found by its number, not created again.
    const res = await ben.post(`/api/accounting/records/${failed.id}/retry`);
    expect(res.body.record.status).toBe('sent');
    expect(qbo.all('Invoice')).toHaveLength(1);
    out = await runAccountingSync(db);
    await emitInvoiceIssued(db, inv);
    await runAccountingSync(db);
    expect(qbo.all('Invoice')).toHaveLength(1);
    expect(qbo.writes().filter((c) => c.path === '/invoice')).toHaveLength(1);
  });

  it('refuses to adopt an invoice with the same number for another customer, in plain words', async () => {
    const { ben } = await people();
    await connect();
    await sendOn(ben);
    qbo.add('Customer', { DisplayName: 'Somebody Else', Active: true });
    qbo.add('Invoice', { DocNumber: '1042', CustomerRef: { value: qbo.all('Customer')[0]!.Id }, TotalAmt: 12, Balance: 12, Line: [] });
    await emitInvoiceIssued(db, invoice(await job()));
    await runAccountingSync(db);
    const r = await rec('invoice');
    expect(r).toMatchObject({ status: 'failed', lastError: expect.stringContaining('already has invoice 1042 for another customer or amount') });
  });

  it('updates the QuickBooks invoice when the amount or due date changes, and voids it when voided; a change before sending just sends the newest', async () => {
    const { ben } = await people();
    await connect();
    const j = await job();
    const inv = invoice(j);
    await emitInvoiceIssued(db, inv);
    await emitInvoiceIssued(db, { ...inv, amountCents: 510_000 }); // changed while still waiting
    expect((await records()).filter((r) => r.kind.startsWith('invoice'))).toHaveLength(1);
    await sendOn(ben);
    await runAccountingSync(db);
    expect(qbo.all('Invoice')[0]!.TotalAmt).toBe(5100);

    await emitInvoiceIssued(db, { ...inv, amountCents: 520_000, dueDate: '2026-12-31' });
    await runAccountingSync(db);
    expect(qbo.all('Invoice')).toHaveLength(1);
    expect(qbo.all('Invoice')[0]).toMatchObject({ TotalAmt: 5200, DueDate: '2026-12-31', SyncToken: '1' });
    expect((await rec('invoice_update')).status).toBe('sent');

    await queueInvoiceVoid(db, inv.invoiceId);
    await queueInvoiceVoid(db, inv.invoiceId);
    await runAccountingSync(db);
    expect(qbo.all('Invoice')[0]).toMatchObject({ TotalAmt: 0, PrivateNote: expect.stringMatching(/^Voided/) });
    expect(qbo.writes().filter((c) => c.query.operation === 'void')).toHaveLength(1);
    // Voided in ProTech OS before it was ever sent: nothing to do in QuickBooks.
    const other = invoice(j, { number: '1050' });
    await ben.put('/api/accounting/settings').send({ sendEnabled: false });
    await emitInvoiceIssued(db, other);
    await queueInvoiceVoid(db, other.invoiceId);
    expect((await rec(`invoice:${other.invoiceId}`)).status).toBe('skipped');
  });
});

describe('ACC-040..046 payments, fees, refunds, ACH', () => {
  it('applies the payment to its invoice in Undeposited Funds and books the Stripe fee to Merchant fees (created) by journal entry', async () => {
    const { ben } = await people();
    await connect();
    await sendOn(ben);
    const inv = invoice(await job());
    await emitInvoiceIssued(db, inv);
    const p = payment(inv, { feeCents: 14_530 });
    await emitPaymentRecorded(db, p);
    await runAccountingSync(db);
    const qInv = qbo.all('Invoice')[0]!;
    expect(qInv.Balance).toBe(0);
    const qPay = qbo.all('Payment')[0]!;
    expect(qPay).toMatchObject({ TotalAmt: 5000, TxnDate: '2026-12-14', DepositToAccountRef: { value: '1' }, CustomerRef: qInv.CustomerRef, PaymentRefNum: p.providerRef!.slice(-21) });
    expect(qPay.Line).toEqual([{ Amount: 5000, LinkedTxn: [{ TxnId: qInv.Id, TxnType: 'Invoice' }] }]);
    const fees = qbo.all('Account').find((a) => a.Name === 'Merchant fees')!;
    expect(fees).toMatchObject({ AccountType: 'Expense', AccountSubType: 'BankCharges' });
    const je = qbo.all('JournalEntry')[0]!;
    expect((je.Line as Array<{ Amount: number; JournalEntryLineDetail: { PostingType: string; AccountRef: { value: string } } }>).map((l) => [l.JournalEntryLineDetail.PostingType, l.JournalEntryLineDetail.AccountRef.value, l.Amount]))
      .toEqual([['Debit', fees.Id, 145.3], ['Credit', '1', 145.3]]);
    // The same payment again (webhook retry) adds nothing.
    await emitPaymentRecorded(db, p);
    await emitPaymentChanged(db, p);
    await runAccountingSync(db);
    expect(qbo.all('Payment')).toHaveLength(1);
    expect(qbo.all('JournalEntry')).toHaveLength(1);
  });

  it('with a bank clearing account picked, the fee is an Expense paid from it; fees can be switched off', async () => {
    const { ben } = await people();
    await connect();
    await sendOn(ben);
    qbo.add('Account', { Name: 'Card fees', AccountType: 'Expense', Active: true });
    const cardFees = qbo.all('Account').find((a) => a.Name === 'Card fees')!;
    await ben.put('/api/accounting/settings').send({ config: { depositAccount: { id: '4', name: 'Stripe Clearing' }, feesAccount: { id: cardFees.Id, name: 'Card fees' } } });
    const inv = invoice(await job());
    await emitInvoiceIssued(db, inv);
    await emitPaymentRecorded(db, payment(inv, { feeCents: 1_000 }));
    await runAccountingSync(db);
    expect(qbo.all('Payment')[0]!.DepositToAccountRef).toEqual({ value: '4' });
    const exp = qbo.all('Purchase')[0]!;
    expect(exp).toMatchObject({ PaymentType: 'Cash', AccountRef: { value: '4' } });
    expect((exp.Line as Array<{ Amount: number; AccountBasedExpenseLineDetail: { AccountRef: { value: string } } }>)[0]).toMatchObject({ Amount: 10, AccountBasedExpenseLineDetail: { AccountRef: { value: cardFees.Id } } });

    await ben.put('/api/accounting/settings').send({ config: { feesEnabled: false } });
    const inv2 = invoice(await job({ name: 'Second Client', email: 's@example.com', phone: '(610) 555-0000' }), { number: '1043' });
    await emitInvoiceIssued(db, inv2);
    await emitPaymentRecorded(db, payment(inv2, { feeCents: 1_000 }));
    await runAccountingSync(db);
    expect(qbo.all('Payment')).toHaveLength(2);
    expect(qbo.all('Purchase')).toHaveLength(1);
  });

  it('ACH waits for the bank, a failed ACH is never sent, and a payment waits for its invoice', async () => {
    const { ben } = await people();
    await connect();
    await sendOn(ben);
    const j = await job();
    const inv = invoice(j);
    const ach = payment(inv, { method: 'ach', status: 'pending', feeCents: 500 });
    await emitPaymentRecorded(db, ach); // before the invoice event arrives
    await runAccountingSync(db);
    expect((await rec(`payment:${ach.paymentId}`))).toMatchObject({ status: 'pending', waitingFor: expect.stringContaining('once the bank payment succeeds') });
    await emitPaymentChanged(db, { ...ach, status: 'succeeded' });
    await runAccountingSync(db);
    expect(await rec(`payment:${ach.paymentId}`)).toMatchObject({ status: 'waiting', waitingFor: expect.stringContaining('Waiting for its invoice') });
    expect(qbo.all('Payment')).toHaveLength(0);
    await emitInvoiceIssued(db, inv);
    await runAccountingSync(db);
    expect(qbo.all('Payment')).toHaveLength(1);
    expect(qbo.all('Invoice')[0]!.Balance).toBe(0);

    const inv2 = invoice(j, { number: '1043', amountCents: 100_000 });
    await emitInvoiceIssued(db, inv2);
    const bad = payment(inv2, { method: 'ach', status: 'pending' });
    await emitPaymentRecorded(db, bad);
    await emitPaymentChanged(db, { ...bad, status: 'failed' });
    await runAccountingSync(db);
    expect(await rec(`payment:${bad.paymentId}`)).toMatchObject({ status: 'skipped' });
    expect(qbo.all('Payment')).toHaveLength(1);
  });

  it('a card payment that fails after it was sent is voided; refunds become refund receipts (full, then partial with the amount)', async () => {
    const { ben } = await people();
    await connect();
    await sendOn(ben);
    const j = await job();
    const inv = invoice(j);
    await emitInvoiceIssued(db, inv);
    const p = payment(inv);
    await emitPaymentRecorded(db, p);
    await runAccountingSync(db);
    await emitPaymentChanged(db, { ...p, status: 'partially_refunded', refundedCents: 100_000 } as RecordedPayment);
    await runAccountingSync(db);
    let rr = qbo.all('RefundReceipt');
    expect(rr).toHaveLength(1);
    expect(rr[0]).toMatchObject({ DepositToAccountRef: { value: '1' }, CustomerRef: qbo.all('Invoice')[0]!.CustomerRef });
    expect((rr[0]!.Line as Array<{ Amount: number; SalesItemLineDetail: { ItemRef: { value: string } } }>)[0]).toMatchObject({ Amount: 1000 });
    // Then the rest: only the difference is refunded.
    await emitPaymentChanged(db, { ...p, status: 'refunded' });
    await emitPaymentChanged(db, { ...p, status: 'refunded' });
    await runAccountingSync(db);
    rr = qbo.all('RefundReceipt');
    expect(rr.map((r) => (r.Line as Array<{ Amount: number }>)[0]!.Amount)).toEqual([1000, 4000]);
    // Partly refunded with no amount given: logged for Ben, nothing guessed.
    const p2 = payment(inv, { amountCents: 1_000 });
    await emitPaymentRecorded(db, p2);
    await emitPaymentChanged(db, { ...p2, status: 'partially_refunded' });
    expect((await records()).find((r) => r.kind === 'refund' && r.paymentId === p2.paymentId)).toMatchObject({ status: 'skipped', detail: expect.stringContaining('amount was not given') });

    const inv3 = invoice(j, { number: '1060', amountCents: 20_000 });
    await emitInvoiceIssued(db, inv3);
    const p3 = payment(inv3);
    await emitPaymentRecorded(db, p3);
    await runAccountingSync(db);
    expect(qbo.all('Invoice').find((i) => i.DocNumber === '1060')!.Balance).toBe(0);
    await emitPaymentChanged(db, { ...p3, status: 'failed' });
    await runAccountingSync(db);
    expect(qbo.writes().some((c) => c.path === '/payment' && c.query.include === 'void')).toBe(true);
    expect(qbo.all('Invoice').find((i) => i.DocNumber === '1060')!.Balance).toBe(200);
  });
});

describe('ACC-050..053 from QuickBooks back, without loops', () => {
  it('a check entered in QuickBooks is recorded through the ledger with provider quickbooks and never sent back; a void comes back once', async () => {
    const { ben } = await people();
    await connect();
    await sendOn(ben);
    const j = await job();
    const inv = invoice(j);
    const inv2 = invoice(j, { number: '1043', amountCents: 200_000 });
    const recorded: Array<{ invoiceId: string; provider: string; providerRef: string; amountCents: number; method: string }> = [];
    const voided: string[] = [];
    const ledger: AccountingLedger = {
      async recordPayment(d, p) {
        recorded.push({ invoiceId: p.invoiceId, provider: p.provider, providerRef: p.providerRef, amountCents: p.amountCents, method: p.method });
        const paymentId = randomUUID();
        // The ledger emits as usual: the accounting listener must ignore it.
        await emitPaymentRecorded(d, { paymentId, invoiceId: p.invoiceId, jobId: inv.jobId, customerId: inv.customerId, amountCents: p.amountCents, feeCents: null, method: p.method, status: 'succeeded', provider: 'quickbooks', providerRef: p.providerRef, receivedAt: p.receivedAt });
        return { paymentId };
      },
      async voidInvoice(d, invoiceId) {
        voided.push(invoiceId);
        await queueInvoiceVoid(d, invoiceId); // what the ledger's own void would trigger
        return {};
      },
      listIssuedInvoices: async () => [],
      listPayments: async () => [],
    };
    setAccountingLedger(ledger);
    await emitInvoiceIssued(db, inv);
    await emitInvoiceIssued(db, inv2);
    const stripe = payment(inv);
    await emitPaymentRecorded(db, stripe);
    await runAccountingSync(db);
    expect(recorded).toEqual([]); // our own payment is not read back
    const qInv2 = qbo.all('Invoice').find((i) => i.DocNumber === '1043')!;
    qbo.add('Payment', { CustomerRef: qInv2.CustomerRef, TotalAmt: 2000, TxnDate: '2026-12-15', PaymentRefNum: '4417', PaymentMethodRef: { name: 'Check' }, Line: [{ Amount: 2000, LinkedTxn: [{ TxnId: qInv2.Id, TxnType: 'Invoice' }] }] });
    const before = qbo.writes().length;
    await runAccountingSync(db);
    await runAccountingSync(db);
    expect(recorded).toEqual([{ invoiceId: inv2.invoiceId, provider: 'quickbooks', providerRef: expect.stringMatching(/^qbo:\d+$/), amountCents: 200_000, method: 'check' }]);
    expect(qbo.writes().length).toBe(before); // nothing written back
    expect(qbo.all('Payment')).toHaveLength(2);
    expect((await records()).filter((r) => r.kind === 'payment')).toHaveLength(1);
    expect((await rec('inbound_payment'))).toMatchObject({ status: 'sent', direction: 'in', summary: expect.stringContaining('Payment from QuickBooks (check) on invoice 1043') });

    // Voided in QuickBooks: voided in ProTech OS, and that void is not sent back.
    qbo.voidInQbo('Invoice', qbo.all('Invoice').find((i) => i.DocNumber === '1042')!.Id as string);
    await runAccountingSync(db);
    await runAccountingSync(db);
    expect(voided).toEqual([inv.invoiceId]);
    expect(qbo.writes().filter((c) => c.query.operation === 'void')).toHaveLength(0);
    expect((await rec('inbound_void')).status).toBe('sent');
  });

  it('with the default ledger, a QuickBooks payment marks the milestone paid', async () => {
    const { ben } = await people();
    await connect();
    await sendOn(ben);
    const j = await job();
    const [m] = await db.insert(invoiceMilestones).values({ jobId: j.job.id, seq: 1, label: 'Deposit', percent: 50, trigger: 'acceptance', scheduledCents: 500_000, amountCents: 500_000, invoiceNumber: '1042', invoicedAt: new Date() }).returning();
    await emitInvoiceIssued(db, invoice(j, { invoiceId: m!.id, milestoneId: m!.id }));
    await runAccountingSync(db);
    const qInv = qbo.all('Invoice')[0]!;
    qbo.add('Payment', { CustomerRef: qInv.CustomerRef, TotalAmt: 5000, TxnDate: '2026-12-16', Line: [{ Amount: 5000, LinkedTxn: [{ TxnId: qInv.Id, TxnType: 'Invoice' }] }] });
    await runAccountingSync(db);
    const [row] = await db.select().from(invoiceMilestones).where(eq(invoiceMilestones.id, m!.id));
    expect(row).toMatchObject({ paidSource: 'qbo', paidCents: 500_000 });
    expect((await rec('inbound_payment')).detail).toContain('marked paid in ProTech OS');
  });
});

describe('ACC-060..062 failures, retries and the token problem', () => {
  it('a refusal is failed in plain words with backoff and a new requestid; it stops after the last try; Retry sends it', async () => {
    const { ben, val } = await people();
    await connect();
    await sendOn(ben);
    const inv = invoice(await job());
    await emitInvoiceIssued(db, inv);
    qbo.failures.push({ match: (c) => c.method === 'POST' && c.path === '/invoice', status: 400, json: { Fault: { type: 'ValidationFault', Error: [{ code: '6000', Message: 'A business validation error has occurred', Detail: 'Transaction date is in a closed period' }] } } });
    const now = new Date();
    await runAccountingSync(db, { now });
    let r = await rec('invoice');
    expect(r).toMatchObject({ status: 'failed', attempts: 1, lastError: 'QuickBooks refused it: Transaction date is in a closed period' });
    expect(r.nextAttemptAt!.getTime()).toBe(now.getTime() + backoffMs(1));
    const firstRid = qbo.writes().find((c) => c.path === '/invoice')!.query.requestid;
    expect(r.requestId).not.toBe(firstRid);
    // Not due yet: the next run leaves it.
    await runAccountingSync(db, { now: new Date(now.getTime() + 60_000) });
    expect((await rec('invoice')).attempts).toBe(1);
    expect(backoffMs(2)).toBe(10 * 60_000);
    expect(backoffMs(20)).toBe(12 * 3600_000);
    // Make it fail until it gives up.
    await db.update(accountingRecords).set({ attempts: MAX_ATTEMPTS - 1, nextAttemptAt: null }).where(eq(accountingRecords.id, r.id));
    qbo.failures.push({ match: (c) => c.method === 'POST' && c.path === '/invoice', status: 400, json: { Fault: { Error: [{ code: '6000', Detail: 'Closed period' }] } } });
    await runAccountingSync(db);
    r = await rec('invoice');
    expect(r).toMatchObject({ status: 'failed', nextAttemptAt: null, lastError: expect.stringContaining('press Retry') });
    expect((await val.post(`/api/accounting/records/${r.id}/retry`)).status).toBe(403);
    const res = await ben.post(`/api/accounting/records/${r.id}/retry`);
    expect(res.body.record).toMatchObject({ status: 'sent', qboType: 'Invoice' });
    expect((await val.get('/api/accounting/records?status=failed')).body.records).toHaveLength(0);
    const scoped = await val.get(`/api/accounting/records?jobId=${inv.jobId}`).expect(200);
    expect(scoped.body.records).toContainEqual(expect.objectContaining({ jobId: inv.jobId, customerId: inv.customerId }));
    const other = await job();
    expect((await val.get(`/api/accounting/records?jobId=${other.job.id}`)).body.records).toEqual([]);
    await val.get('/api/accounting/records?jobId=bad-id').expect(400);
  });

  it('a revoked authorization keeps everything waiting and tells Ben once; reconnecting clears it', async () => {
    const { ben } = await people();
    await connect();
    await sendOn(ben);
    await db.update(qboConnection).set({ sealedTokens: seal({ accessToken: 'old', refreshToken: 'rt', accessExpiresAt: Date.now() - 1000 }) });
    qbo.tokenError = 'invalid_grant';
    await emitInvoiceIssued(db, invoice(await job()));
    expect(await runAccountingSync(db)).toMatchObject({ status: 'error' });
    await runAccountingSync(db);
    const notes = await db.select().from(notifications).where(eq(notifications.kind, 'accounting_token'));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ title: 'QuickBooks needs to be connected again', url: '/accounting' });
    expect((await rec('invoice')).status).toBe('waiting');
    let res = await ben.get('/api/accounting');
    expect(res.body.tokenProblem).toContain('connects QuickBooks again');
    expect(res.body.writing).toBe(false);
    // Ben connects again.
    qbo.tokenError = null;
    await db.update(qboConnection).set({ sealedTokens: seal({ accessToken: 'new', refreshToken: 'rt2', accessExpiresAt: Date.now() + 3600_000 }), connectedAt: new Date(Date.now() + 1000) });
    res = await ben.get('/api/accounting');
    expect(res.body.tokenProblem).toBeNull();
    await runAccountingSync(db);
    expect(qbo.all('Invoice')).toHaveLength(1);
  });

  it('a 401 refreshes the token once (rotated refresh token stored) and a 429 ends the run without failing anything', async () => {
    const { ben } = await people();
    await connect();
    await sendOn(ben);
    const j = await job();
    await emitInvoiceIssued(db, invoice(j));
    await emitInvoiceIssued(db, invoice(j, { number: '1043' }));
    qbo.failures.push({ match: (c) => c.path === '/query', status: 401 });
    qbo.failures.push({ match: (c) => c.method === 'POST' && c.path === '/invoice' && c.body?.DocNumber === '1043', status: 429 });
    const out = await runAccountingSync(db);
    expect(out.detail).toContain('slow down');
    expect(qbo.tokenCalls).toBe(1);
    expect(qbo.all('Invoice')).toHaveLength(1);
    expect((await records()).filter((r) => r.status === 'failed')).toHaveLength(0);
    await runAccountingSync(db);
    expect(qbo.all('Invoice')).toHaveLength(2);
  });
});

describe('ACC-070..086 backfill, the page API and who sees it', () => {
  it('backfill lists existing invoiced and paid milestones (dry run), then queues them once', async () => {
    const { ben, val } = await people();
    await connect();
    const j = await job();
    await db.insert(invoiceMilestones).values([
      { jobId: j.job.id, seq: 1, label: 'Deposit', percent: 50, trigger: 'acceptance', scheduledCents: 500_000, amountCents: 500_000, invoiceNumber: 'D-100', invoicedAt: new Date('2026-10-01T15:00:00Z'), paidAt: new Date('2026-10-05T17:00:00Z'), paidCents: 500_000, paidSource: 'manual' },
      { jobId: j.job.id, seq: 2, label: 'Equipment', percent: 40, trigger: 'first_install_day', scheduledCents: 400_000, amountCents: 400_000, invoiceNumber: 'D-101', invoicedAt: new Date('2026-11-01T15:00:00Z') },
      { jobId: j.job.id, seq: 3, label: 'Final', percent: 10, trigger: 'substantial_completion', scheduledCents: 100_000, amountCents: 100_000 },
    ]);
    expect((await val.get('/api/accounting/backfill')).status).toBe(403);
    let res = await ben.get('/api/accounting/backfill');
    expect(res.body.counts).toEqual({ new: 3, queued: 0, sent: 0 });
    expect(res.body.rows.map((r: { label: string; what: string }) => `${r.what} ${r.label}`)).toEqual(['invoice Invoice D-100 · Kitchen and theater', 'invoice Invoice D-101 · Kitchen and theater', 'payment Payment on invoice D-100']);
    expect(qbo.writes()).toHaveLength(0);
    res = await ben.post('/api/accounting/backfill').send({});
    expect(res.body).toMatchObject({ invoices: 2, payments: 1, held: expect.stringContaining('off') });
    res = await ben.post('/api/accounting/backfill').send({});
    expect(res.body).toMatchObject({ invoices: 0, payments: 0 });
    await sendOn(ben);
    await runAccountingSync(db);
    expect(qbo.all('Invoice').map((i) => i.DocNumber).sort()).toEqual(['D-100', 'D-101']);
    expect(qbo.all('Payment')).toHaveLength(1);
    expect((await ben.get('/api/accounting/backfill')).body.counts).toEqual({ new: 0, queued: 0, sent: 3 });
  });

  it('only admins and Account Balances users see it; only admins change it; the mapping lists QuickBooks items and accounts', async () => {
    const { ben, val, mike } = await people();
    for (const path of ['/api/accounting', '/api/accounting/records', '/api/accounting/mapping']) expect((await mike.get(path)).status, path).toBe(403);
    let res = await val.get('/api/accounting');
    expect(res.body).toMatchObject({ connected: false, permissions: { change: false }, qbo: { state: 'needs_keys' } });
    expect((await val.put('/api/accounting/settings').send({ sendEnabled: true })).status).toBe(403);
    expect((await val.post('/api/accounting/run')).status).toBe(403);
    expect((await val.get('/api/accounting/mapping')).body).toMatchObject({ connected: false });
    await connect();
    qbo.add('Item', { Name: 'Labor', Type: 'Service', Active: true });
    res = await val.get('/api/accounting/mapping');
    expect(res.body.connected).toBe(true);
    expect(res.body.items.map((i: { name: string }) => i.name)).toContain('Labor');
    expect(res.body.accounts.map((a: { name: string }) => a.name)).toContain('Undeposited Funds');
    expect(res.body.defaults.items.labor).toMatchObject({ name: 'Labor', how: 'found' });
    expect(res.body.defaults.items.equipment).toMatchObject({ id: null, how: 'created when first needed' });
    expect(res.body.defaults.depositAccount).toMatchObject({ id: '1', how: 'Undeposited Funds' });
    expect(qbo.writes()).toHaveLength(0);
    res = await ben.put('/api/accounting/settings').send({ config: { lineMode: 'milestone', items: { labor: { id: '9', name: 'Install labor' } } } });
    expect(res.body.config).toMatchObject({ lineMode: 'milestone', jobsAsSubCustomers: true, feesEnabled: true, items: { labor: { id: '9', name: 'Install labor' } } });
    expect((await ben.put('/api/accounting/settings').send({ config: { lineMode: 'weird' } })).status).toBe(400);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'accounting.settings_updated'));
    expect(audits).toHaveLength(1);
  });

  it('registers the 10-minute sync job and its Vercel cron', async () => {
    const { readFileSync } = await import('node:fs');
    expect(listJobs().find((j) => j.name === 'accounting-qbo-sync')).toMatchObject({ schedule: '*/10 * * * *' });
    const crons: Array<{ path: string; schedule: string }> = JSON.parse(readFileSync('vercel.json', 'utf8')).crons;
    expect(crons).toContainEqual({ path: '/api/jobs/accounting-qbo-sync', schedule: '*/10 * * * *' });
  });
});
