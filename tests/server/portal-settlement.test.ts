// Real invoice, portal and payment handlers. Stripe, bank and webhook payloads are local fakes.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import {
  changeOrders, clientDocuments, clientPortalInvoices, clientPortalPayments,
  customers, invoices, notifications, paymentRefunds, payments, projects, timelineEvents,
} from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { emitPaymentRecorded } from '../../server/money/events';
import { issue, voidInvoice } from '../../server/money/invoices';
import { savePaymentSettings } from '../../server/money/payment-settings';
import { eventOf, recordManualPayment, refundPayment, voidManualPayment } from '../../server/money/payments';
import { setPayGateway, signStripePayload } from '../../server/money/stripe';
import { createFakeStripe, type FakeStripe } from '../../server/money/stripe-fake';
import { portalFor } from '../../server/proposals/portal/tokens';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

let gateway: FakeStripe;
const secret = 'whsec_test_portal_settlement';
beforeEach(async () => {
  await resetDb();
  gateway = createFakeStripe();
  setPayGateway(gateway);
  vi.stubEnv('APP_URL', 'https://os.example.test');
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret);
  resetEnvCache();
});
afterEach(() => {
  vi.unstubAllEnvs();
  setPayGateway(null);
  resetEnvCache();
});

async function webhook(type: string, value: object) {
  const payload = JSON.stringify(gateway.event(type, value));
  const result = await request(app).post('/api/webhooks/stripe').set('Content-Type', 'application/json')
    .set('Stripe-Signature', signStripePayload(payload, secret)).send(payload).expect(200);
  expect(result.body.outcome).toBe('processed');
}

async function fixture(amountCents = 50_000) {
  const admin = await createUser({ email: 'office@example.test', name: 'Synthetic office', role: 'admin' });
  const [customer] = await db.insert(customers).values({ displayName: 'Test customer' }).returning();
  const customerId = customer!.id;
  const [job] = await db.insert(projects).values({ customerId, name: 'Test job', priceCents: 500_000 }).returning();
  const jobId = job!.id;
  const [co] = await db.insert(changeOrders).values({ jobId, seq: 1, status: 'sent',
    reviewedSite: { customerId, propertyId: null } }).returning();
  const changeOrderId = co!.id;
  const [doc] = await db.insert(clientDocuments).values({
    kind: 'change_order', refId: changeOrderId, changeOrderId, jobId, customerId, title: 'Signed addition',
    acceptedAt: new Date(), signedAt: new Date(), acceptedTotalCents: 50_000, signingTotalCents: 50_000,
  }).returning();
  const { token } = await portalFor(db, jobId, customerId, admin.id);
  const { invoice } = await issue(db, {
    sourceKey: 'change-order:' + changeOrderId, kind: 'change_order', amountCents, label: 'Change order 1',
    changeOrderId, jobId, customerId, dispatch: false,
  });
  const root = '/api/public/portal/' + token;
  const detail = root + '/change-orders/' + changeOrderId;
  const invoicePay = root + '/invoices/' + invoice.id + '/pay';
  const intent = async (method: 'ach' | 'card') => {
    const response = await request(app).post('/api/public/pay/' + invoice.payToken + '/intent')
      .set('Origin', 'http://127.0.0.1').set('Host', '127.0.0.1').send({ method }).expect(200);
    expect(response.body.fake).toBe(true);
    return response.body.intentId as string;
  };
  const notices = () => db.select().from(notifications).where(eq(notifications.kind, 'client_paid'));
  const document = async () => (await db.select().from(clientDocuments).where(eq(clientDocuments.id, doc!.id)))[0]!;
  const mirror = async () => (await db.select().from(clientPortalInvoices).where(eq(clientPortalInvoices.invoiceId, invoice.id)))[0]!;
  const home = async () => (await request(app).get(root).expect(200)).body;
  const payment = async () => (await request(app).get(detail).expect(200)).body.payment;
  const payBlocked = async () => {
    await request(app).post(detail + '/pay').send({}).expect(409);
    await request(app).post(invoicePay).send({}).expect(409);
    expect((await home()).invoices[0].payUrl).toBeNull();
  };
  return { admin, invoice, intent, notices, document, mirror, home, payment, payBlocked, invoicePay, detail };
}

it('a surcharge is separate from invoice credit and a partial refund reopens only the returned amount', async () => {
  const f = await fixture();
  await savePaymentSettings(db, { cardFeeEnabled: true, cardFeePercent: 3 }, f.admin.id);
  const pi = gateway.confirm(await f.intent('card'), 'succeeded');
  expect(pi.amount).toBe(51_500);
  await webhook('payment_intent.succeeded', pi);
  const [charge] = await db.select().from(payments).where(eq(payments.invoiceId, f.invoice.id));
  expect(charge).toMatchObject({ amountCents: 51_500, surchargeCents: 1500, appliedCents: 50_000, status: 'succeeded' });
  expect(charge!.feeCents).toBeGreaterThan(0);
  expect((await f.mirror()).paidCents).toBe(50_000);
  expect((await f.document()).paidAt).toBeInstanceOf(Date);
  expect(await f.payment()).toMatchObject({ paid: true, state: 'paid', paidCents: 50_000 });
  await f.payBlocked();

  await refundPayment(db, charge!.id, { amountCents: 10_000, reason: 'Synthetic private note', userId: f.admin.id });
  // Delayed copies carry the original gross and status. They cannot undo newer ledger evidence.
  await Promise.all([emitPaymentRecorded(db, eventOf(charge!)), emitPaymentRecorded(db, eventOf(charge!))]);
  expect((await f.document()).paidAt).toBeNull();
  expect((await f.mirror()).paidCents).toBe(40_000);
  expect((await db.select().from(clientPortalPayments))[0]!.status).toBe('partially_refunded');
  expect(await f.payment()).toMatchObject({ paid: false, state: 'partial', paidCents: 40_000, balanceCents: 10_000 });
  const home = await f.home();
  expect(home.invoices[0]).toMatchObject({ paidCents: 40_000, balanceCents: 10_000, payUrl: expect.stringContaining('/pay/') });
  expect(home.payments).toEqual([expect.objectContaining({ amountCents: 51_500, refundedCents: 10_000, surchargeCents: 1500 })]);
  expect(JSON.stringify(home.payments)).not.toMatch(/feeCents|provider|card.*4242|Synthetic private note/);
  expect(await f.notices()).toHaveLength(1);
  await request(app).post(f.invoicePay).send({}).expect(200);
  await request(app).post(f.detail + '/pay').send({}).expect(200);

  // A request still with the provider must not look like a completed refund.
  await db.update(paymentRefunds).set({ status: 'pending' }).where(eq(paymentRefunds.paymentId, charge!.id));
  await f.payBlocked();
  expect((await f.home()).payments[0]).toMatchObject({ status: 'refund_pending', refundedCents: null });
  expect(await f.payment()).toMatchObject({ state: 'review', paid: false });
  await db.update(paymentRefunds).set({ status: 'succeeded' }).where(eq(paymentRefunds.paymentId, charge!.id));
  await refundPayment(db, charge!.id, { amountCents: 41_500, reason: null, userId: f.admin.id });
  expect(await f.payment()).toMatchObject({ state: 'open', paidCents: 0, balanceCents: 50_000 });
  await voidInvoice(db, f.invoice.id, 'Closed by office', f.admin.id);
  expect(await f.payment()).toMatchObject({ state: 'void', paid: false, balanceCents: 0 });
  expect((await f.home()).invoices[0]).toMatchObject({ state: 'void', paid: false, balanceCents: 0 });
  await f.payBlocked();
  // Historical summaries can also be missing the pointer. Checkout must not
  // silently re-issue an office cancellation under the released source key.
  await db.update(clientDocuments).set({ invoiceId: null }).where(eq(clientDocuments.invoiceId, f.invoice.id));
  expect(await f.payment()).toMatchObject({ state: 'void', paid: false });
  await request(app).post(f.detail + '/pay').send({}).expect(409);
  expect(await db.select().from(invoices)).toHaveLength(1);
});

it('a bank payment is pending until clearance and a later return reopens it without duplicate receipts', async () => {
  const f = await fixture();
  const id = await f.intent('ach');
  await webhook('payment_intent.processing', gateway.confirm(id, 'processing'));
  expect(await f.payment()).toMatchObject({ state: 'processing', paid: false, pendingCents: 50_000 });
  expect((await f.home()).payments[0]).toMatchObject({ method: 'ach', status: 'pending' });
  expect(await f.notices()).toHaveLength(0);
  await f.payBlocked();
  await webhook('payment_intent.succeeded', gateway.settle(id));
  expect(await f.payment()).toMatchObject({ state: 'paid', paid: true, paidAt: expect.any(String) });
  expect(await f.notices()).toHaveLength(1);
  await webhook('payment_intent.payment_failed', gateway.bounce(id));
  expect((await f.document()).paidAt).toBeNull();
  expect(await f.payment()).toMatchObject({ state: 'open', paid: false, balanceCents: 50_000 });
  expect((await f.home()).payments).toEqual([]);
  expect((await f.mirror()).paidCents).toBe(0);
});

it('a dispute is under review, never labelled paid or offered a duplicate checkout', async () => {
  const f = await fixture();
  const id = await f.intent('card');
  await webhook('payment_intent.succeeded', gateway.confirm(id, 'succeeded'));
  gateway.dispute(id);
  await webhook('charge.dispute.created', { id: 'dp_fake', object: 'dispute', payment_intent: id });
  expect(await f.payment()).toMatchObject({ state: 'review', paid: false, paidAt: null });
  expect((await f.document()).paidAt).toBeNull();
  await f.payBlocked();
});

it('manual installments, payment reversals and historical stale mirrors use the same scoped settlement', async () => {
  const f = await fixture();
  const office = await loggedIn(f.admin.email);
  const jobPath = '/api/client-portal/jobs/' + f.invoice.jobId;
  const pay = (amountCents: number) => recordManualPayment(db, { method: 'check', amountCents,
    invoiceId: f.invoice.id, userId: f.admin.id, reference: 'PRIVATE-PROCESSOR', note: 'PRIVATE-OFFICE' });
  await pay(20_000);
  expect(await f.notices()).toHaveLength(0);
  expect((await f.document()).paidAt).toBeNull();
  expect(await f.payment()).toMatchObject({ paid: false, state: 'partial', paidCents: 20_000, balanceCents: 30_000 });
  const second = await pay(30_000);
  await Promise.all([emitPaymentRecorded(db, eventOf(second)), emitPaymentRecorded(db, eventOf(second))]);
  expect(await f.notices()).toHaveLength(1);
  const history = await db.select().from(timelineEvents).where(eq(timelineEvents.sourceRef, 'client-portal:' + (await f.document()).id + ':paid'));
  expect(history).toHaveLength(1);
  expect(history[0]!.body).toContain('$500.00');
  expect((await office.get(jobPath).expect(200)).body.documents[0].paidAt).toEqual(expect.any(String));
  const manager = await createUser({ name: 'Project manager', email: 'pm@example.test', role: 'project_manager' });
  const pm = await loggedIn(manager.email);
  expect((await pm.get(jobPath).expect(200)).body.documents[0].paidAt).toBeNull();
  const tech = await createUser({ name: 'Installer', email: 'tech@example.test', role: 'technician' });
  await (await loggedIn(tech.email)).get('/api/money/invoices/' + f.invoice.id).expect(403);

  const token = async (scopes: string[]) => {
    const response = await office.post('/api/admin/tokens').send({ name: 'Synthetic token', userId: f.admin.id, scopes }).expect(201);
    return 'Bearer ' + response.body.token;
  };
  const call = (auth: string) => request(app).post('/api/agent/tools/money_invoice_get').set('Authorization', auth).send({ invoiceId: f.invoice.id });
  for (const scopes of [['balances:read'], ['crm:read']]) {
    const response = await call(await token(scopes));
    expect([403,404]).toContain(response.status);
    expect(response.text).not.toMatch(/settlement|PRIVATE|paidAt|payToken/);
  }
  const auth = await token(['balances:read', 'crm:read']);
  expect((await call(auth).expect(200)).body.result.settlement).toMatchObject({ paid: true, state: 'paid', balanceCents: 0 });

  await voidManualPayment(db, second.id, f.admin.id, 'PRIVATE-UNDO');
  expect((await f.document()).paidAt).toBeNull();
  expect((await f.mirror()).paidCents).toBe(20_000);
  // Simulate old persisted data. Public and staff reads must correct it without mutating the record.
  await db.update(clientDocuments).set({ paidAt: new Date() }).where(eq(clientDocuments.invoiceId, f.invoice.id));
  await db.update(clientPortalInvoices).set({ paidCents: 50_000 }).where(eq(clientPortalInvoices.invoiceId, f.invoice.id));
  expect((await office.get(jobPath).expect(200)).body.documents[0].paidAt).toBeNull();
  const home = await f.home();
  expect(home.invoices[0]).toMatchObject({ state: 'partial', balanceCents: 30_000 });
  expect(home.payments).toHaveLength(1);
  expect(JSON.stringify(home)).not.toContain('PRIVATE');
  expect((await f.document()).paidAt).toBeInstanceOf(Date);
  // A dropped issue callback may leave only the native invoice and signed order.
  await db.update(clientDocuments).set({ invoiceId: null }).where(eq(clientDocuments.invoiceId, f.invoice.id));
  expect(await f.payment()).toMatchObject({ state: 'partial', balanceCents: 30_000 });
  expect((await f.document()).invoiceId).toBeNull();
  await request(app).post(f.detail + '/pay').send({}).expect(200);
  expect(await db.select().from(invoices)).toHaveLength(1);
  const tool = await call(auth).expect(200);
  const read = await request(app).get('/api/money/invoices/' + f.invoice.id).set('Authorization', auth).expect(200);
  expect(read.body.invoice.settlement).toEqual(tool.body.result.settlement);
  expect(tool.body.result.settlement).toMatchObject({ state: 'partial', paid: false, paidAt: null, paidCents: 20_000 });
  for (const result of [tool, read]) {
    expect(result.text).not.toContain(f.invoice.payToken);
    expect(result.text).not.toMatch(/PRIVATE|payUrl|verifyUrl|providerRef/);
  }
});

it('a fully paid acceptance installment is distinct from the signed change total', async () => {
  const f = await fixture(25_000);
  await recordManualPayment(db, { invoiceId: f.invoice.id, userId: f.admin.id, amountCents: 25_000, method: 'cash' });
  expect(await f.payment()).toMatchObject({ state: 'installment_paid', paid: false, paidAt: null, balanceCents: 0 });
  expect((await f.home()).changeOrders[0].paid).toBe(false);
  expect((await f.home()).invoices[0].paid).toBe(true);
  expect((await f.document()).paidAt).toBeNull();
  expect(await f.notices()).toHaveLength(0);
  await f.payBlocked();
});

it('a mismatched customer, site or change cannot disclose settlement or a payment link', async () => {
  const f = await fixture();
  const [other] = await db.insert(customers).values({ displayName: 'Other customer' }).returning();
  await db.update(invoices).set({ customerId: other!.id }).where(eq(invoices.id, f.invoice.id));
  expect((await f.home()).invoices).toEqual([]);
  expect(await f.payment()).toMatchObject({ state: 'review', invoiceId: null, paid: false });
  await request(app).post(f.invoicePay).send({}).expect(404);
  await db.update(invoices).set({ customerId: f.invoice.customerId, changeOrderId: randomUUID() }).where(eq(invoices.id, f.invoice.id));
  expect((await f.home()).invoices).toEqual([]);
  expect(await f.payment()).toMatchObject({ state: 'review', invoiceId: null });
  await db.update(invoices).set({ changeOrderId: f.invoice.changeOrderId }).where(eq(invoices.id, f.invoice.id));
  await db.update(changeOrders).set({ reviewedSite: { customerId: f.invoice.customerId!, propertyId: randomUUID() } });
  expect((await f.home()).invoices).toEqual([]);
  expect(await f.payment()).toMatchObject({ state: 'review', invoiceId: null });
  await request(app).post(f.detail + '/pay').send({}).expect(409);
});
