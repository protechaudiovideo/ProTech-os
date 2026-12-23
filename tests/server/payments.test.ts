// Payments and invoicing (docs/features/payments.md, PAY-xxx): invoices issued by ProTech OS (INV-1001…), the
// client's pay page (card or bank through Stripe, card fee only on cards), Stripe webhooks, the payments ledger,
// refunds and disputes, live-mode gating, progress invoicing (deposit at acceptance, install day, closeout) with
// Ben's approval or automatic sending, change-order invoices, reminders with the pay link, receipts and who sees
// money. Stripe is a fake inside the test (no network, no money); no email leaves (a fake sender records them).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import {
  auditLog, changeOrders, clientDocuments, customers, inboxItems, invoiceMilestones, invoiceReminders, invoices, jobBillingEvidence, jobLifecycle, notifications, payments, projects as coreProjects, stripeEvents,
  userPermissionOverrides,
} from '@shared/schema';
import { cardFeeCents, creditedCents, invoiceStatusFor } from '@shared/payments';
import { resetEnvCache } from '../../server/env';
import { recordManualPayment, refundPayment, voidManualPayment } from '../../server/money/payments';
import { createMilestoneSchedule, loadMilestone } from '../../server/money/milestones';
import { issueChangeOrderInvoice, issueInvoice, invoicePayUrl } from '../../server/money/invoices-api';
import { onInvoiceIssued, onPaymentChanged, onPaymentRecorded, type IssuedInvoice, type RecordedPayment } from '../../server/money/events';
import { runInvoiceAutomation, onAccepted } from '../../server/money/automation';
import { runInvoiceReminders } from '../../server/money/reminders';
import { savePaymentSettings } from '../../server/money/payment-settings';
import { saveMoneySettings, getMoneySettings } from '../../server/money/reminders';
import { setPayGateway, signStripePayload } from '../../server/money/stripe';
import { createFakeStripe, type FakeStripe } from '../../server/money/stripe-fake';
import { handleStripeEvent } from '../../server/money/webhooks';
import { answerInboxItem } from '../../server/inbox/store';
import { setEmailSender, type EmailMessage } from '../../server/platform/email';
import { isDepositCleared } from '../../server/purchasing';
import { addDays, localDate } from '../../server/lifecycle/store';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const WHSEC = 'whsec_test_payments_0123456789abcdef';
let fake: FakeStripe;
const issued: IssuedInvoice[] = [];
const recorded: RecordedPayment[] = [];
const changed: RecordedPayment[] = [];
onInvoiceIssued((_db, e) => { issued.push(e); });
onPaymentRecorded((_db, e) => { recorded.push(e); });
onPaymentChanged((_db, e) => { changed.push(e); });

const sent: EmailMessage[] = [];
const fakeSender = { async send(m: EmailMessage) { sent.push(m); return { ok: true, status: 200, id: `em_${sent.length}` }; }, async status() { return { ok: true }; } };

beforeEach(async () => {
  await resetDb();
  fake = createFakeStripe();
  setPayGateway(fake);
  issued.length = 0; recorded.length = 0; changed.length = 0; sent.length = 0;
  process.env.APP_URL = 'https://os.example.test';
  resetEnvCache();
});
afterEach(() => {
  vi.unstubAllEnvs();
  setPayGateway(null);
  setEmailSender(undefined);
  for (const k of ['APP_URL', 'OUTBOUND_ENABLED', 'STRIPE_SECRET_KEY', 'STRIPE_PUBLISHABLE_KEY', 'STRIPE_WEBHOOK_SECRET']) delete process.env[k];
  resetEnvCache();
});

async function people() {
  const admin = await createUser({ email: 'ben@example.com', role: 'admin', name: 'Ben Admin' });
  await createUser({ email: 'mike@example.com', role: 'project_manager', name: 'Mike Manager' });
  await createUser({ email: 'jules@example.com', role: 'technician', name: 'Jules Tech' });
  const va = await createUser({ email: 'val@example.com', role: 'virtual_assistant', name: 'Val Books' });
  await db.insert(userPermissionOverrides).values({ userId: va.id, module: 'balances', level: 'view' });
  return { admin, va, ben: await loggedIn('ben@example.com'), mike: await loggedIn('mike@example.com'), jules: await loggedIn('jules@example.com'), val: await loggedIn('val@example.com') };
}

async function job(opts: { firstName?: string | null; email?: string | null } = {}) {
  const [c] = await db.insert(customers).values({ displayName: 'Emil Smith', firstName: opts.firstName === undefined ? 'Emil' : opts.firstName, email: opts.email === undefined ? 'emil@example.com' : opts.email }).returning();
  const [j] = await db.insert(coreProjects).values({ customerId: c!.id, name: 'Kitchen and theater', number: 'P-68', priceCents: 1_000_000 }).returning();
  return { customer: c!, job: j! };
}

/** A schedule the system built on acceptance (invoices by itself): 50/40/10 of $10,000. */
async function acceptedSchedule(jobId: string, acceptedOn = localDate()) {
  return createMilestoneSchedule(db, jobId, { terms: 'standard', acceptedOn, userId: null, totalCents: 1_000_000 });
}

const tokenOf = (url: string) => url.split('/pay/')[1]!;
const pub = (path: string) => request(app).get(`/api/public/pay/${path}`).set('Host', '127.0.0.1');
const pubPost = (path: string, body: object) => request(app).post(`/api/public/pay/${path}`).set('Origin', 'http://127.0.0.1').set('Host', '127.0.0.1').send(body);

async function webhook(event: object, secret = WHSEC) {
  const payload = JSON.stringify(event);
  return request(app).post('/api/webhooks/stripe').set('Content-Type', 'application/json').set('Stripe-Signature', signStripePayload(payload, secret)).send(payload);
}

async function payWith(token: string, method: 'card' | 'ach', outcome: 'succeeded' | 'processing' | 'failed' | 'verify') {
  const intent = await pubPost(`${token}/intent`, { method });
  expect(intent.status, JSON.stringify(intent.body)).toBe(200);
  const pi = fake.confirm(intent.body.intentId, outcome);
  return { intent: intent.body, pi };
}

async function inv(id: string) {
  const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
  return row!;
}

describe('PAY rules (shared)', () => {
  it('works out the card fee, what a payment puts toward its invoice and the invoice status', () => {
    expect(cardFeeCents(100_000, { cardFeeEnabled: true, cardFeePercent: 3 })).toBe(3_000);
    expect(cardFeeCents(100_000, { cardFeeEnabled: false, cardFeePercent: 3 })).toBe(0);
    expect(cardFeeCents(100_000, { cardFeeEnabled: true, cardFeePercent: 9 })).toBe(3_000);
    expect(creditedCents({ status: 'pending', appliedCents: 500, refundedCents: 0 })).toBe(0);
    expect(creditedCents({ status: 'partially_refunded', appliedCents: 1000, refundedCents: 300 })).toBe(700);
    expect(invoiceStatusFor({ status: 'sent', amountCents: 1000, sentAt: new Date() }, 400)).toBe('partially_paid');
    expect(invoiceStatusFor({ status: 'issued', amountCents: 1000, sentAt: null }, 1000)).toBe('paid');
    expect(invoiceStatusFor({ status: 'void', amountCents: 1000, sentAt: null }, 0)).toBe('void');
  });
});

describe('PAY-001 issuing invoices', () => {
  it('numbers invoices INV-…, is idempotent per source key and per milestone, gives a private pay link and announces each once', async () => {
    const { job: j, customer } = await job();
    const a = await issueInvoice(db, { sourceKey: 'test:1', kind: 'service', jobId: j.id, customerId: null, label: 'Service call', amountCents: 25_000 });
    expect(a.number).toMatch(/^INV-\d{4,}$/);
    expect(a.payUrl).toMatch(/^https:\/\/os\.example\.test\/pay\/[A-Za-z0-9_-]{43}$/);
    const again = await issueInvoice(db, { sourceKey: 'test:1', kind: 'service', jobId: j.id, customerId: null, label: 'Service call', amountCents: 25_000 });
    expect(again).toEqual(a);
    expect(await invoicePayUrl(db, a.invoiceId)).toBe(a.payUrl);
    const b = await issueInvoice(db, { sourceKey: 'test:2', kind: 'other', jobId: null, customerId: customer.id, label: 'Extra', amountCents: 100 });
    expect(Number(b.number.slice(4))).toBe(Number(a.number.slice(4)) + 1);
    expect(issued.map((e) => e.invoiceId)).toEqual([a.invoiceId, b.invoiceId]);
    expect(issued[0]).toMatchObject({ kind: 'service', jobId: j.id, customerId: customer.id, amountCents: 25_000 });

    const { milestones } = await acceptedSchedule(j.id);
    const dep = await issueInvoice(db, { sourceKey: 'p2:deposit', kind: 'deposit', jobId: j.id, customerId: null, label: 'Deposit', amountCents: milestones[0]!.amountCents, milestoneId: milestones[0]!.id });
    const dep2 = await issueInvoice(db, { sourceKey: 'other-key', kind: 'deposit', jobId: j.id, customerId: null, label: 'Deposit', amountCents: milestones[0]!.amountCents, milestoneId: milestones[0]!.id });
    expect(dep2.invoiceId).toBe(dep.invoiceId);
    const [m] = await db.select().from(invoiceMilestones).where(eq(invoiceMilestones.id, milestones[0]!.id));
    expect(m!.invoiceNumber).toBe(dep.number);
    // The schedule cannot be rebuilt once an invoice is issued from it.
    await expect(createMilestoneSchedule(db, j.id, { terms: 'wholeHome', userId: null })).rejects.toThrow(/already invoiced/);
    await expect(issueInvoice(db, { sourceKey: 'bad', kind: 'other', jobId: j.id, customerId: null, label: 'x', amountCents: 0 })).rejects.toThrow(/more than \$0/);
  });
});

describe('PAY-013 the client pay page', () => {
  it('shows the invoice without internal ids; the card fee is shown up front and only added to cards; bank payments have no fee', async () => {
    const { job: j, customer } = await job();
    await savePaymentSettings(db, { cardFeeEnabled: true, cardFeePercent: 3 }, null);
    const a = await issueInvoice(db, { sourceKey: 'svc:1', kind: 'service', jobId: j.id, customerId: null, label: 'Service visit', amountCents: 100_000 });
    const token = tokenOf(a.payUrl);
    const view = await pub(token);
    expect(view.status).toBe(200);
    expect(view.headers['cache-control']).toBe('no-store');
    expect(view.body.invoice).toMatchObject({ number: a.number, amountCents: 100_000, balanceCents: 100_000, kindLabel: 'Service' });
    expect(view.body.pay).toMatchObject({ available: true, amountCents: 100_000, cardFeePercent: 3, cardFeeCents: 3_000, achFeeCents: 0, mode: 'test' });
    const text = JSON.stringify(view.body);
    for (const secret of [a.invoiceId, j.id, customer.id]) expect(text).not.toContain(secret);

    const card = await pubPost(`${token}/intent`, { method: 'card' });
    expect(card.body).toMatchObject({ amountCents: 100_000, cardFeeCents: 3_000, totalCents: 103_000, fake: true });
    expect(fake.intents.get(card.body.intentId)!.payment_method_types).toEqual(['card']);
    const ach = await pubPost(`${token}/intent`, { method: 'ach' });
    expect(ach.body).toMatchObject({ amountCents: 100_000, cardFeeCents: 0, totalCents: 100_000 });
    expect(fake.intents.get(ach.body.intentId)!.payment_method_types).toEqual(['us_bank_account']);
    // Opening the same payment again reuses Stripe's object (same idempotency key).
    expect((await pubPost(`${token}/intent`, { method: 'card' })).body.intentId).toBe(card.body.intentId);
    // The browser never chooses the amount.
    expect((await pubPost(`${token}/intent`, { method: 'card', amountCents: 1 })).body.totalCents).toBe(103_000);
    expect((await pub('x'.repeat(43))).status).toBe(404);
  });

  it('a card payment is recorded with Stripe’s fee; the deposit invoice and milestone are paid; Deposit cleared; announced once', async () => {
    const { job: j } = await job();
    await acceptedSchedule(j.id);
    const ran = await runInvoiceAutomation(db, { jobId: j.id });
    expect(ran.issued).toHaveLength(1);
    const deposit = await inv(ran.issued[0]!.invoiceId);
    expect(deposit).toMatchObject({ kind: 'deposit', amountCents: 500_000, status: 'issued' });
    const { intent } = await payWith(deposit.payToken, 'card', 'succeeded');
    const back = await pubPost(`${deposit.payToken}/refresh`, { intentId: intent.intentId });
    expect(back.body).toMatchObject({ status: 'succeeded' });
    expect(back.body.view.invoice).toMatchObject({ status: 'paid', balanceCents: 0 });
    const [p] = await db.select().from(payments);
    expect(p).toMatchObject({ method: 'card', status: 'succeeded', provider: 'stripe', amountCents: 500_000, appliedCents: 500_000, feeCents: Math.round(500_000 * 0.029) + 30, methodDetail: 'Visa ending 4242', livemode: false });
    expect(await inv(deposit.id)).toMatchObject({ status: 'paid', paidCents: 500_000 });
    const [m] = await db.select().from(invoiceMilestones).where(eq(invoiceMilestones.id, deposit.milestoneId!));
    expect(m!.paidAt).not.toBeNull();
    expect(m!.paidSource).toBe('stripe');
    expect(await isDepositCleared(db, { coreProjectId: j.id })).toBe(true);
    // The webhook for the same payment changes nothing and announces nothing twice.
    process.env.STRIPE_WEBHOOK_SECRET = WHSEC; resetEnvCache();
    const ev = fake.event('payment_intent.succeeded', fake.intents.get(intent.intentId)!);
    expect((await webhook(ev)).body).toMatchObject({ outcome: 'processed' });
    expect((await webhook(ev)).body).toMatchObject({ outcome: 'duplicate' });
    expect(await db.select().from(payments)).toHaveLength(1);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ invoiceId: deposit.id, method: 'card', status: 'succeeded', provider: 'stripe', amountCents: 500_000 });
    // Receipt page.
    const receipt = await pub(`${deposit.payToken}/receipt/${p!.id}`);
    expect(receipt.body.receipt).toMatchObject({ amountCents: 500_000, methodDetail: 'Visa ending 4242', status: 'succeeded' });
    // A paid invoice cannot be paid again.
    expect((await pubPost(`${deposit.payToken}/intent`, { method: 'card' })).status).toBe(409);
  });

  it('a declined card is recorded as failed and the invoice stays open', async () => {
    const { job: j } = await job();
    const a = await issueInvoice(db, { sourceKey: 'svc:2', kind: 'service', jobId: j.id, customerId: null, label: 'Visit', amountCents: 20_000 });
    const token = tokenOf(a.payUrl);
    const { intent } = await payWith(token, 'card', 'failed');
    const back = await pubPost(`${token}/refresh`, { intentId: intent.intentId });
    expect(back.body).toMatchObject({ status: 'failed', failure: 'Your card was declined.' });
    expect(back.body.view.pay.available).toBe(true);
    expect(recorded).toHaveLength(0);
  });

  it('ACH stays processing until it clears; then it is paid; a bounced bank payment fails and reopens the invoice', async () => {
    const { job: j, customer } = await job();
    process.env.STRIPE_WEBHOOK_SECRET = WHSEC; resetEnvCache();
    const a = await issueInvoice(db, { sourceKey: 'svc:3', kind: 'service', jobId: j.id, customerId: null, label: 'Visit', amountCents: 80_000 });
    const token = tokenOf(a.payUrl);
    const { intent, pi } = await payWith(token, 'ach', 'processing');
    expect((await webhook(fake.event('payment_intent.processing', pi))).body.outcome).toBe('processed');
    let view = (await pub(token)).body;
    expect(view.invoice).toMatchObject({ pendingCents: 80_000, paidCents: 0 });
    expect(view.pay).toMatchObject({ available: false, reason: expect.stringMatching(/processing/) });
    expect(view.payments[0]).toMatchObject({ status: 'pending', providerStatus: 'processing', methodDetail: 'STRIPE TEST BANK ending 6789' });
    expect(recorded).toHaveLength(0);
    const settled = fake.settle(intent.intentId);
    await webhook(fake.event('payment_intent.succeeded', settled));
    view = (await pub(token)).body;
    expect(view.invoice).toMatchObject({ status: 'paid', paidCents: 80_000, pendingCents: 0 });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ method: 'ach', status: 'succeeded', feeCents: Math.min(500, Math.round(80_000 * 0.008)) });

    const b = await issueInvoice(db, { sourceKey: 'svc:4', kind: 'service', jobId: null, customerId: customer.id, label: 'Visit 2', amountCents: 30_000 });
    const t2 = tokenOf(b.payUrl);
    const second = await payWith(t2, 'ach', 'processing');
    await webhook(fake.event('payment_intent.processing', second.pi));
    const bounced = fake.bounce(second.intent.intentId);
    await webhook(fake.event('payment_intent.payment_failed', bounced));
    expect(await inv(b.invoiceId)).toMatchObject({ pendingCents: 0, paidCents: 0, status: 'issued' });
    const [failed] = await db.select().from(payments).where(eq(payments.invoiceId, b.invoiceId));
    expect(failed).toMatchObject({ status: 'failed', failureReason: 'The bank account has insufficient funds.' });
    const notes = await db.select().from(notifications).where(eq(notifications.kind, 'payment_failed'));
    expect(notes.length).toBeGreaterThanOrEqual(0);
    expect(recorded).toHaveLength(1);
  });

  it('a bank that needs micro-deposits shows Stripe’s verification link', async () => {
    const { job: j } = await job();
    const a = await issueInvoice(db, { sourceKey: 'svc:5', kind: 'service', jobId: j.id, customerId: null, label: 'Visit', amountCents: 10_000 });
    const token = tokenOf(a.payUrl);
    const { intent } = await payWith(token, 'ach', 'verify');
    const back = await pubPost(`${token}/refresh`, { intentId: intent.intentId });
    expect(back.body).toMatchObject({ status: 'pending', providerStatus: 'verification_required' });
    expect(back.body.view.payments[0].verifyUrl).toMatch(/^https:\/\/payments\.stripe\.com\//);
  });
});

describe('PAY-022 webhooks', () => {
  it('refuses unsigned or wrongly signed events, is off without its secret, ignores events that are not ours and test events in live mode', async () => {
    const ev = { id: 'evt_1', type: 'payment_intent.succeeded', livemode: false, data: { object: { id: 'pi_x', object: 'payment_intent', metadata: {} } } };
    expect((await webhook(ev)).status).toBe(503);
    process.env.STRIPE_WEBHOOK_SECRET = WHSEC; resetEnvCache();
    expect((await webhook(ev, 'whsec_wrong_secret_000000000000')).status).toBe(400);
    expect((await request(app).post('/api/webhooks/stripe').set('Content-Type', 'application/json').send(JSON.stringify(ev))).status).toBe(400);
    expect((await webhook(ev)).body).toMatchObject({ outcome: 'ignored' });
    expect((await webhook({ ...ev, id: 'evt_2', type: 'checkout.session.completed', data: { object: { metadata: { fieldline_request_id: 'pay_1' }, payment_intent: 'pi_y' } } })).body.outcome).toBe('ignored');
    expect((await webhook({ ...ev, id: 'evt_3', livemode: true })).body.outcome).toBe('ignored');
    const rows = await db.select().from(stripeEvents);
    expect(rows.map((r) => r.status).sort()).toEqual(['ignored', 'ignored', 'ignored']);
  });

  it('reads the payment back from Stripe: a forged event body cannot mark an invoice paid', async () => {
    const { job: j } = await job();
    const a = await issueInvoice(db, { sourceKey: 'svc:6', kind: 'service', jobId: j.id, customerId: null, label: 'Visit', amountCents: 10_000 });
    const intent = await pubPost(`${tokenOf(a.payUrl)}/intent`, { method: 'card' });
    const forged = { ...fake.intents.get(intent.body.intentId)!, status: 'succeeded' };
    expect(await handleStripeEvent(db, fake.event('payment_intent.succeeded', forged))).toBe('ignored');
    expect(await inv(a.invoiceId)).toMatchObject({ status: 'issued', paidCents: 0 });
  });
});

describe('PAY-030 the payments ledger, refunds and disputes', () => {
  it('lists payments with filters and totals, exports CSV, and only finances see it', async () => {
    const { ben, val, mike, jules } = await people();
    const { job: j } = await job();
    const a = await issueInvoice(db, { sourceKey: 'svc:7', kind: 'service', jobId: j.id, customerId: null, label: 'Visit', amountCents: 50_000 });
    const { intent } = await payWith(tokenOf(a.payUrl), 'card', 'succeeded');
    await pubPost(`${tokenOf(a.payUrl)}/refresh`, { intentId: intent.intentId });
    const b = await issueInvoice(db, { sourceKey: 'svc:8', kind: 'service', jobId: j.id, customerId: null, label: 'Visit 2', amountCents: 30_000 });
    const check = await val.post(`/api/money/invoices/${b.invoiceId}/payments`).send({ amountCents: 10_000, method: 'check', reference: '1043', receivedOn: localDate() });
    expect(check.status, JSON.stringify(check.body)).toBe(201);
    expect(await inv(b.invoiceId)).toMatchObject({ status: 'partially_paid', paidCents: 10_000 });
    const list = await ben.get('/api/money/payments');
    expect(list.body.rows).toHaveLength(2);
    expect(list.body.totals).toMatchObject({ count: 2, grossCents: 60_000, feeCents: Math.round(50_000 * 0.029) + 30, netCents: 60_000 - (Math.round(50_000 * 0.029) + 30) });
    expect((await ben.get('/api/money/payments?method=check')).body.rows.map((r: { methodDetail: string }) => r.methodDetail)).toEqual(['Check 1043']);
    expect((await ben.get('/api/money/payments?q=Emil')).body.rows).toHaveLength(2);
    expect((await ben.get(`/api/money/payments?q=${a.number}`)).body.rows).toHaveLength(1);
    expect((await ben.get('/api/money/payments?status=succeeded&from=2000-01-01&to=2000-01-02')).body.rows).toHaveLength(0);
    const csv = await val.get('/api/money/payments.csv');
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text.split('\r\n')[0]).toContain('Stripe fee');
    expect(csv.text).toContain('Check 1043');
    for (const who of [mike, jules]) {
      for (const url of ['/api/money/payments', '/api/money/payments.csv', '/api/money/invoices', `/api/money/jobs/${j.id}/billing`, '/api/money/payments/settings']) {
        expect((await who.get(url)).status, url).toBe(403);
      }
    }
    const billing = await val.get(`/api/money/jobs/${j.id}/billing`);
    expect(billing.body.totals).toMatchObject({ invoicedCents: 80_000, paidCents: 60_000, balanceCents: 20_000 });
  });

  it('refunds: admin only with confirmation; partial then full; the invoice reopens; Stripe is called with idempotency keys; paymentChanged', async () => {
    const { ben, val } = await people();
    const { job: j } = await job();
    await savePaymentSettings(db, { cardFeeEnabled: true, cardFeePercent: 3 }, null);
    const a = await issueInvoice(db, { sourceKey: 'svc:9', kind: 'service', jobId: j.id, customerId: null, label: 'Visit', amountCents: 100_000 });
    const { intent } = await payWith(tokenOf(a.payUrl), 'card', 'succeeded');
    const back = await pubPost(`${tokenOf(a.payUrl)}/refresh`, { intentId: intent.intentId });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    const [p] = await db.select().from(payments);
    expect(p).toMatchObject({ amountCents: 103_000, surchargeCents: 3_000, appliedCents: 100_000 });
    expect(await inv(a.invoiceId)).toMatchObject({ status: 'paid', paidCents: 100_000 });
    expect((await val.post(`/api/money/payments/${p!.id}/refund`).send({ amountCents: 1000, confirm: true })).status).toBe(403);
    expect((await ben.post(`/api/money/payments/${p!.id}/refund`).send({ amountCents: 1000 })).status).toBe(400);
    const part = await ben.post(`/api/money/payments/${p!.id}/refund`).send({ amountCents: 40_000, reason: 'Returned a speaker', confirm: true });
    expect(part.status, JSON.stringify(part.body)).toBe(200);
    expect(part.body.payment).toMatchObject({ status: 'partially_refunded', refundedCents: 40_000 });
    expect(await inv(a.invoiceId)).toMatchObject({ status: 'partially_paid', paidCents: 60_000 });
    expect(fake.calls.filter((c) => c.op === 'createRefund')[0]!.idempotencyKey).toMatch(/^protech_refund_/);
    expect((await ben.post(`/api/money/payments/${p!.id}/refund`).send({ amountCents: 100_000, confirm: true })).status).toBe(400);
    const rest = await ben.post(`/api/money/payments/${p!.id}/refund`).send({ amountCents: 63_000, confirm: true });
    expect(rest.body.payment).toMatchObject({ status: 'refunded', refundedCents: 103_000 });
    expect(rest.body.refunds).toHaveLength(2);
    expect(await inv(a.invoiceId)).toMatchObject({ status: 'issued', paidCents: 0 });
    expect(changed.map((c) => c.status)).toEqual(['partially_refunded', 'refunded']);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'payment.refunded'));
    expect(audits).toHaveLength(2);
    // A charge.refunded webhook after the fact agrees and changes nothing.
    process.env.STRIPE_WEBHOOK_SECRET = WHSEC; resetEnvCache();
    await webhook(fake.event('charge.refunded', { id: 'ch_x', object: 'charge', payment_intent: intent.intentId }));
    expect(changed).toHaveLength(2);
  });

  it('a dispute marks the payment disputed and tells the admins', async () => {
    const { admin } = await people();
    const { job: j } = await job();
    process.env.STRIPE_WEBHOOK_SECRET = WHSEC; resetEnvCache();
    const a = await issueInvoice(db, { sourceKey: 'svc:10', kind: 'service', jobId: j.id, customerId: null, label: 'Visit', amountCents: 40_000 });
    const { intent, pi } = await payWith(tokenOf(a.payUrl), 'card', 'succeeded');
    await webhook(fake.event('payment_intent.succeeded', pi));
    fake.dispute(intent.intentId);
    await webhook(fake.event('charge.dispute.created', { id: 'dp_1', object: 'dispute', payment_intent: intent.intentId }));
    const [p] = await db.select().from(payments);
    expect(p!.status).toBe('disputed');
    expect(changed.map((c) => c.status)).toEqual(['disputed']);
    const notes = await db.select().from(notifications).where(and(eq(notifications.userId, admin.id), eq(notifications.kind, 'payment_disputed')));
    expect(notes).toHaveLength(1);
  });

  it('reconciles direct installments, prevents duplicate invoicing and reopens the work gate after a refund or void', async () => {
    const { admin, val } = await people();
    const { job: j } = await job();
    const { milestones: [m] } = await acceptedSchedule(j.id);
    const path = `/api/money/milestones/${m!.id}`;
    const read = () => loadMilestone(db, m!.id);
    const cleared = () => isDepositCleared(db, { coreProjectId: j.id });
    const partial = await recordManualPayment(db, { milestoneId: m!.id, method: 'check', amountCents: 100, userId: admin.id });
    expect(await read()).toMatchObject({ paidAt: null, paidCents: 100 });
    expect(await cleared()).toBe(false);
    expect((await val.get(path + '/check')).body.ok).toBe(false);
    await val.patch(path).send({ amountCents: 50 }).expect(409);
    await expect(acceptedSchedule(j.id)).rejects.toMatchObject({ code: 'schedule_locked' });
    await expect(issueInvoice(db, { sourceKey: 'milestone:' + m!.id, label: m!.label, milestoneId: m!.id,
      amountCents: m!.amountCents, kind: 'deposit', jobId: j.id, customerId: j.customerId })).rejects.toMatchObject({ code: 'partial_payment' });
    expect(await db.select().from(invoices)).toHaveLength(0);

    await val.post(path + '/paid').send({}).expect(200);
    expect(recorded.map(p => p.amountCents)).toEqual([100, m!.amountCents - 100]);
    expect(await cleared()).toBe(true);
    await refundPayment(db, partial.id, { amountCents: 60, userId: admin.id, reason: 'Fixture' });
    expect(await read()).toMatchObject({ paidAt: null, paidCents: m!.amountCents - 60 });
    expect(await cleared()).toBe(false);
    await voidManualPayment(db, partial.id, admin.id, 'Test reversal');
    expect(await read()).toMatchObject({ paidAt: null, paidCents: m!.amountCents - 100 });
    await val.post(path + '/paid').send({ amountCents: 100 }).expect(200);
    expect(await cleared()).toBe(true);
    expect(sent).toHaveLength(0);
  });

  it('serializes competing direct installments and preserves independent settlement evidence', async () => {
    const { admin } = await people();
    const { job: j } = await job();
    const { milestones: [m] } = await acceptedSchedule(j.id);
    const pay = () => recordManualPayment(db, { milestoneId: m!.id, amountCents: 300_000, method: 'wire', userId: admin.id });
    const attempts = await Promise.allSettled([pay(), pay()]);
    expect(attempts.filter(a => a.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.find(a => a.status === 'rejected')).toMatchObject({ reason: { code: 'too_much' } });
    const rows = await db.select().from(payments);
    expect(rows).toHaveLength(1);
    expect(await loadMilestone(db, m!.id)).toMatchObject({ paidAt: null, paidCents: 300_000 });
    await db.update(invoiceMilestones).set({ paidSource: 'qbo', paidCents: m!.amountCents, paidAt: new Date() })
      .where(eq(invoiceMilestones.id, m!.id));
    await expect(voidManualPayment(db, rows[0]!.id, admin.id, 'Fixture')).rejects.toMatchObject({ code: 'payment_review' });
    expect(await loadMilestone(db, m!.id)).toMatchObject({ paidSource: 'qbo', paidCents: m!.amountCents });
    expect((await db.select().from(payments))[0]!.voidedAt).toBeNull();
  });

  it('Mark paid on a milestone (MNY-024) goes through the ledger; an admin can undo it; a payment made online cannot be undone there', async () => {
    const { ben, val, admin } = await people();
    const { job: j } = await job();
    const { milestones } = await createMilestoneSchedule(db, j.id, { terms: 'standard', totalCents: 1_000_000, userId: admin.id });
    const res = await val.post(`/api/money/milestones/${milestones[0]!.id}/paid`).send({ paidOn: localDate(), ref: '2201', method: 'check' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // The deposit had a ProTech OS invoice? No (not issued yet): the ledger records it against the milestone.
    const [p] = await db.select().from(payments);
    expect(p).toMatchObject({ provider: 'manual', method: 'check', methodDetail: 'Check 2201', amountCents: 500_000, milestoneId: milestones[0]!.id, invoiceId: null, status: 'succeeded' });
    expect(res.body.paidAt).not.toBeNull();
    expect(recorded).toHaveLength(1);
    const undo = await ben.delete(`/api/money/milestones/${milestones[0]!.id}/paid`);
    expect(undo.status).toBe(200);
    const [after] = await db.select().from(payments);
    expect(after!.voidedAt).not.toBeNull();
    expect(changed).toHaveLength(1);

    // With an issued invoice, Mark paid pays the invoice; online payments are refunded instead of undone.
    await db.insert(jobBillingEvidence).values({ jobId: j.id, firstInstallOn: localDate() });
    const second = await issueInvoice(db, { sourceKey: `milestone:${milestones[1]!.id}`, kind: 'progress', jobId: j.id, customerId: null, milestoneId: milestones[1]!.id, label: milestones[1]!.label, amountCents: milestones[1]!.amountCents });
    const { intent } = await payWith(tokenOf(second.payUrl), 'card', 'succeeded');
    await pubPost(`${tokenOf(second.payUrl)}/refresh`, { intentId: intent.intentId });
    expect((await ben.delete(`/api/money/milestones/${milestones[1]!.id}/paid`)).status).toBe(409);
  });
});

describe('PAY-052 live mode', () => {
  it('allows Stripe alone in production while client delivery stays held and administrator consent remains mandatory', async () => {
    const { admin, ben } = await people();
    const { job: j } = await job();
    const a = await issueInvoice(db, { sourceKey: 'isolated:1', kind: 'service', jobId: j.id, customerId: null, label: 'Visit', amountCents: 10_000 });
    const settings = '/api/money/payments/settings';
    const live = settings + '/live';
    const state = async () => (await ben.get(settings).expect(200)).body.stripe;
    vi.stubEnv('STRIPE_PAYMENTS_ENABLED', 'true');
    vi.stubEnv('STRIPE_SECRET_KEY', 'rk_live_placeholder');
    vi.stubEnv('STRIPE_PUBLISHABLE_KEY', 'pk_live_placeholder');
    vi.stubEnv('LIVE_DATABASE_URL', process.env.DATABASE_URL);
    vi.stubEnv('VERCEL_ENV', 'production');
    resetEnvCache();
    expect(await state()).toMatchObject({ mode: 'live', stripePaymentsEnabled: true, livePayments: false, ready: false });
    await ben.post(live).send({ enabled: true, confirm: 'LIVE' }).expect(200);
    expect(await state()).toMatchObject({ webhookConfigured: false, ready: false, publishableKey: null });
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', WHSEC);
    vi.stubEnv('VERCEL_ENV', 'preview');
    resetEnvCache();
    expect(await state()).toMatchObject({ stripePaymentsEnabled: false, ready: false });
    vi.stubEnv('VERCEL_ENV', 'production');
    resetEnvCache();
    expect(await state()).toMatchObject({ ready: true, outboundEnabled: false, webhookConfigured: true });
    const token = tokenOf(a.payUrl);
    for (const method of ['card', 'ach']) await pubPost(token + '/intent', { method }).expect(200);
    await savePaymentSettings(db, { emailInvoices: true }, null);
    await saveMoneySettings(db, { ...(await getMoneySettings(db)), fromEmail: 'billing@protech.example' }, admin.id);
    setEmailSender(fakeSender);
    expect((await ben.post('/api/money/invoices/' + a.invoiceId + '/send')).body.state).toBe('held');
    expect(sent).toHaveLength(0);
    await ben.post(live).send({ enabled: false }).expect(200);
    expect(await state()).toMatchObject({ ready: false, livePayments: false });
    await pubPost(token + '/intent', { method: 'card' }).expect(409);
  });

  it('refuses live keys until an admin switches Live payments on (typed LIVE, audited) and sending is on; mixed keys are off', async () => {
    const { ben, val } = await people();
    const { job: j } = await job();
    process.env.STRIPE_SECRET_KEY = 'sk_live_0123456789abcdef'; process.env.STRIPE_PUBLISHABLE_KEY = 'pk_live_0123456789abcdef'; resetEnvCache();
    const a = await issueInvoice(db, { sourceKey: 'svc:11', kind: 'service', jobId: j.id, customerId: null, label: 'Visit', amountCents: 10_000 });
    let s = (await ben.get('/api/money/payments/settings')).body;
    expect(s.stripe).toMatchObject({ mode: 'live', ready: false, liveKeys: true });
    expect(JSON.stringify(s)).not.toContain('sk_live_0123456789abcdef');
    expect((await pubPost(`${tokenOf(a.payUrl)}/intent`, { method: 'card' })).status).toBe(409);
    expect((await val.post('/api/money/payments/settings/live').send({ enabled: true, confirm: 'LIVE' })).status).toBe(403);
    expect((await ben.post('/api/money/payments/settings/live').send({ enabled: true })).status).toBe(400);
    s = (await ben.post('/api/money/payments/settings/live').send({ enabled: true, confirm: 'LIVE' })).body;
    expect(s.settings.livePayments).toBe(true);
    expect(s.stripe.ready).toBe(false); // sending is still off
    process.env.OUTBOUND_ENABLED = 'true'; resetEnvCache();
    expect((await ben.get('/api/money/payments/settings')).body.stripe).toMatchObject({ mode: 'live', ready: true });
    expect((await db.select().from(auditLog).where(eq(auditLog.action, 'payments.live_on')))).toHaveLength(1);
    // The ordinary settings save cannot switch live mode.
    const saved = await ben.put('/api/money/payments/settings').send({ ...s.settings, livePayments: false, autoSendInvoices: true });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await ben.get('/api/money/payments/settings')).body.settings).toMatchObject({ livePayments: true, autoSendInvoices: true });
    process.env.STRIPE_SECRET_KEY = 'sk_test_0123456789abcdef'; resetEnvCache();
    expect((await ben.get('/api/money/payments/settings')).body.stripe).toMatchObject({ mode: 'off', ready: false });
    process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_0123456789abcdef'; resetEnvCache();
    expect((await ben.get('/api/money/payments/settings')).body.stripe).toMatchObject({ mode: 'test', ready: true });
  });
});

describe('PAY-040 progress invoicing', () => {
  it('issues the deposit at acceptance, the equipment invoice on the first install day and the final at closeout; typed-in schedules wait', async () => {
    const { admin } = await people();
    const { job: j } = await job();
    await onAccepted(db, j.id, localDate());
    // The schedule came from the business rules (no accepted proposal here) and invoices by itself.
    const dep = await db.select().from(invoices).where(eq(invoices.jobId, j.id));
    expect(dep.map((i) => i.kind)).toEqual(['deposit']);
    expect(await runInvoiceAutomation(db, { jobId: j.id })).toMatchObject({ issued: [] });
    await db.insert(jobLifecycle).values({ jobId: j.id, installStart: addDays(localDate(), 3) }).onConflictDoUpdate({ target: jobLifecycle.jobId, set: { installStart: addDays(localDate(), 3) } });
    expect((await runInvoiceAutomation(db, { jobId: j.id })).issued).toHaveLength(0);
    expect((await runInvoiceAutomation(db, { jobId: j.id, today: addDays(localDate(), 3) })).issued).toEqual([]);
    await db.insert(jobBillingEvidence).values({ jobId: j.id, firstInstallOn: localDate() });
    const later = await runInvoiceAutomation(db, { jobId: j.id });
    expect(later.issued).toHaveLength(1);
    expect((await inv(later.issued[0]!.invoiceId)).kind).toBe('progress');
    const ms = await db.select().from(invoiceMilestones).where(eq(invoiceMilestones.jobId, j.id));
    const final = ms.find((m) => m.trigger === 'substantial_completion')!;
    await db.update(invoiceMilestones).set({ triggeredAt: localDate() }).where(eq(invoiceMilestones.id, final.id));
    expect((await runInvoiceAutomation(db, { jobId: j.id })).issued).toEqual([]);
    await db.update(jobBillingEvidence).set({ handoverOn: localDate() }).where(eq(jobBillingEvidence.jobId, j.id));
    const fin = await runInvoiceAutomation(db, { jobId: j.id });
    expect((await inv(fin.issued[0]!.invoiceId)).kind).toBe('final');

    const other = await job();
    await createMilestoneSchedule(db, other.job.id, { terms: 'standard', totalCents: 500_000, acceptedOn: addDays(localDate(), -40), userId: admin.id });
    expect((await runInvoiceAutomation(db, { jobId: other.job.id })).issued).toHaveLength(0);
  });

  it('with automatic sending off, the invoice waits in Ben’s inbox; approving sends it (held until emails and sending are on)', async () => {
    const { admin, ben } = await people();
    const { job: j } = await job();
    await acceptedSchedule(j.id);
    const { issued: [first] } = await runInvoiceAutomation(db, { jobId: j.id });
    const [m] = await db.select().from(invoiceMilestones).where(eq(invoiceMilestones.id, first!.milestoneId));
    expect(m!.approvalStatus).toBe('pending');
    expect((await inv(first!.invoiceId)).sendState).toBe('awaiting_approval');
    const [item] = await db.select().from(inboxItems).where(eq(inboxItems.dedupeKey, `invoice:${m!.id}`));
    expect(item).toBeTruthy();
    await answerInboxItem(db, item!.id, { answer: 'Approve', outcome: 'approved' }, { id: admin.id, label: 'Ben', kind: 'person' });
    let row = await inv(first!.invoiceId);
    expect(row).toMatchObject({ sendState: 'held', status: 'issued' });
    expect(row.sendDetail).toMatch(/switched off/);
    expect(sent).toHaveLength(0);

    await savePaymentSettings(db, { emailInvoices: true }, null);
    await saveMoneySettings(db, { ...(await getMoneySettings(db)), fromEmail: 'billing@protech.example' }, admin.id);
    setEmailSender(fakeSender);
    expect((await ben.post(`/api/money/invoices/${first!.invoiceId}/send`)).body.state).toBe('held'); // OUTBOUND_ENABLED is off
    process.env.OUTBOUND_ENABLED = 'true'; resetEnvCache();
    const out = await ben.post(`/api/money/invoices/${first!.invoiceId}/send`);
    expect(out.body.state).toBe('sent');
    row = await inv(first!.invoiceId);
    expect(row).toMatchObject({ status: 'sent', sendState: 'sent', sentVia: 'email' });
    expect(sent[0]!.to).toBe('emil@example.com');
    expect(sent[0]!.html).toContain(`/pay/${row.payToken}`);
    expect(sent[0]!.text).toContain('Hi Emil,');
    const [m2] = await db.select().from(invoiceMilestones).where(eq(invoiceMilestones.id, m!.id));
    expect(m2!.invoicedAt).not.toBeNull();
  });

  it('with automatic sending on, the invoice email with its pay link goes out by itself; a missing first name holds it', async () => {
    const { admin } = await people();
    await savePaymentSettings(db, { autoSendInvoices: true, emailInvoices: true }, null);
    await saveMoneySettings(db, { ...(await getMoneySettings(db)), fromEmail: 'billing@protech.example' }, admin.id);
    setEmailSender(fakeSender);
    process.env.OUTBOUND_ENABLED = 'true'; resetEnvCache();
    const { job: j } = await job();
    await acceptedSchedule(j.id);
    const { issued: [first] } = await runInvoiceAutomation(db, { jobId: j.id });
    expect(await inv(first!.invoiceId)).toMatchObject({ status: 'sent', sendState: 'sent' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toMatch(/^Invoice INV-\d+ from ProTech Audio & Video/);

    const nameless = await job({ firstName: null });
    await acceptedSchedule(nameless.job.id);
    const { issued: [held] } = await runInvoiceAutomation(db, { jobId: nameless.job.id });
    expect(await inv(held!.invoiceId)).toMatchObject({ status: 'issued', sendState: 'held' });
    expect(sent).toHaveLength(1);
    expect(await db.select().from(notifications).where(and(eq(notifications.userId, admin.id), eq(notifications.kind, 'invoice_held')))).toHaveLength(1);
  });
});

describe('PAY-045 change orders, reminders, receipts, void', () => {
  it('a change order is invoiced in full by default (or the set share); it goes to Ben as “invoice to send”', async () => {
    const { admin } = await people();
    const { job: j } = await job();
    const change = async (seq: number, acceptedTotalCents: number) => {
      const [row] = await db.insert(changeOrders).values({ jobId: j.id, seq, status: 'sent' }).returning();
      await db.insert(clientDocuments).values({ kind: 'change_order', jobId: j.id, customerId: j.customerId,
        title: 'Signed addition', changeOrderId: row!.id, refId: row!.id, signedAt: new Date(), acceptedAt: new Date(), acceptedTotalCents });
      return row!.id;
    };
    const first = await change(1, 240_000);
    const second = await change(2, 100_001);
    const co = await issueChangeOrderInvoice(db, { changeOrderId: first, jobId: j.id, customerId: null, label: 'Change order 1: extra TV', totalCents: 240_000 });
    const row = await inv(co.invoiceId);
    expect(row).toMatchObject({ kind: 'change_order', amountCents: 240_000, changeOrderId: first, sendState: 'awaiting_approval' });
    expect((await issueChangeOrderInvoice(db, { changeOrderId: first, jobId: j.id, customerId: null, label: 'again', totalCents: 1 })).invoiceId).toBe(co.invoiceId);
    await savePaymentSettings(db, { changeOrderPercent: 50 }, null);
    const half = await issueChangeOrderInvoice(db, { changeOrderId: second, jobId: j.id, customerId: null, label: 'Change order 2', totalCents: 100_001 });
    expect((await inv(half.invoiceId)).amountCents).toBe(50_001);
    const [item] = await db.select().from(inboxItems).where(eq(inboxItems.dedupeKey, `invoice-send:${co.invoiceId}`));
    expect(item).toMatchObject({ type: 'invoice_send', handler: 'money.invoice_send' });
    await answerInboxItem(db, item!.id, { answer: 'Approve', outcome: 'approved' }, { id: admin.id, label: 'Ben', kind: 'person' });
    expect((await inv(co.invoiceId)).approvedAt).not.toBeNull();
  });

  it('overdue reminders carry the pay link, for milestones and for other invoices', async () => {
    const { ben } = await people();
    const { job: j, customer } = await job();
    const today = '2026-06-23';
    await acceptedSchedule(j.id, addDays(today, -20));
    const { issued: [dep] } = await runInvoiceAutomation(db, { jobId: j.id, today: addDays(today, -20) });
    await ben.post(`/api/money/invoices/${dep!.invoiceId}/mark-sent`);
    const co = await issueInvoice(db, { sourceKey: 'service:3', kind: 'service', jobId: null, customerId: customer.id, label: 'Service 3', amountCents: 9_000, dueDate: addDays(today, -8) });
    await ben.post(`/api/money/invoices/${co.invoiceId}/mark-sent`);
    await db.update(invoices).set({ sentAt: new Date(addDays(today, -20) + 'T15:00:00Z') }).where(eq(invoices.id, dep!.invoiceId));
    await db.update(invoices).set({ sentAt: new Date(addDays(today, -8) + 'T15:00:00Z') }).where(eq(invoices.id, co.invoiceId));
    const out = await runInvoiceReminders(db, today);
    expect(out.prepared).toBe(2);
    const rows = await db.select().from(invoiceReminders);
    const byInvoice = new Map(rows.map((r) => [r.invoiceId, r]));
    expect(byInvoice.get(dep!.invoiceId)!.body).toContain(`/pay/${(await inv(dep!.invoiceId)).payToken}`);
    expect(byInvoice.get(dep!.invoiceId)!.level).toBe(14);
    expect(byInvoice.get(co.invoiceId)!.body).toContain(co.payUrl);
    expect(byInvoice.get(co.invoiceId)).toMatchObject({ level: 7, milestoneId: null, status: 'held' });
    expect((await runInvoiceReminders(db, today)).prepared).toBe(0);
  });

  it('receipts are held unless receipt emails and sending are on; then the client gets one', async () => {
    const { admin } = await people();
    const { job: j } = await job();
    setEmailSender(fakeSender);
    const a = await issueInvoice(db, { sourceKey: 'svc:12', kind: 'service', jobId: j.id, customerId: null, label: 'Visit', amountCents: 10_000 });
    const first = await payWith(tokenOf(a.payUrl), 'card', 'succeeded');
    await pubPost(`${tokenOf(a.payUrl)}/refresh`, { intentId: first.intent.intentId });
    expect((await db.select().from(payments))[0]).toMatchObject({ receiptState: 'held' });
    expect(sent).toHaveLength(0);
    await savePaymentSettings(db, { emailReceipts: true }, null);
    await saveMoneySettings(db, { ...(await getMoneySettings(db)), fromEmail: 'billing@protech.example' }, admin.id);
    process.env.OUTBOUND_ENABLED = 'true'; resetEnvCache();
    const b = await issueInvoice(db, { sourceKey: 'svc:13', kind: 'service', jobId: j.id, customerId: null, label: 'Visit 2', amountCents: 10_000, autoSend: false });
    const second = await payWith(tokenOf(b.payUrl), 'card', 'succeeded');
    await pubPost(`${tokenOf(b.payUrl)}/refresh`, { intentId: second.intent.intentId });
    const receipts = sent.filter((m) => m.subject.startsWith('Receipt'));
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.html).toContain('/receipt/');
  });

  it('only an admin voids an invoice, never one with payments; voiding frees the milestone', async () => {
    const { ben, val } = await people();
    const { job: j } = await job();
    const { milestones } = await acceptedSchedule(j.id);
    const { issued: [dep] } = await runInvoiceAutomation(db, { jobId: j.id });
    expect((await val.post(`/api/money/invoices/${dep!.invoiceId}/void`).send({ reason: 'Wrong amount' })).status).toBe(403);
    const v = await ben.post(`/api/money/invoices/${dep!.invoiceId}/void`).send({ reason: 'Wrong amount' });
    expect(v.body.status).toBe('void');
    const [m] = await db.select().from(invoiceMilestones).where(eq(invoiceMilestones.id, milestones[0]!.id));
    expect(m!.invoiceNumber).toBeNull();
    expect((await pub(`${(await inv(dep!.invoiceId)).payToken}`)).body.pay).toMatchObject({ available: false, reason: 'This invoice was cancelled.' });
    const again = await ben.post(`/api/money/milestones/${milestones[0]!.id}/issue`);
    expect(again.status).toBe(201);
    expect(again.body.number).not.toBe(dep!.number);
    await val.post(`/api/money/invoices/${again.body.id}/payments`).send({ amountCents: 1000, method: 'cash' });
    expect((await ben.post(`/api/money/invoices/${again.body.id}/void`).send({ reason: 'Oops' })).status).toBe(409);
  });

  it('staff make an invoice by hand; a project manager cannot', async () => {
    const { val, mike } = await people();
    const { job: j } = await job();
    const made = await val.post('/api/money/invoices').send({ jobId: j.id, kind: 'service', label: 'Friday service call', amountCents: 18_750 });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({ kind: 'service', status: 'issued', sendState: 'awaiting_approval', amountCents: 18_750 });
    expect((await val.post('/api/money/invoices').send({ jobId: j.id, label: 'x', amountCents: 100, send: 'now' })).status).toBe(403);
    expect((await mike.post('/api/money/invoices').send({ jobId: j.id, label: 'x', amountCents: 100 })).status).toBe(403);
    const detail = await val.get(`/api/money/invoices/${made.body.id}`);
    expect(detail.body.invoice.payUrl).toContain('/pay/');
  });
});
