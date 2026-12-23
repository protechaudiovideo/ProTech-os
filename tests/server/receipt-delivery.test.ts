// PAY-016. Only synthetic payment and email providers are available in this fixture.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as schema from '@shared/schema';
import { customers, invoices, paymentReceipts, payments, projects } from '@shared/schema';
import { DEFAULT_MONEY_SETTINGS } from '@shared/money';
import { getPool } from '../../server/db';
import { resetEnvCache } from '../../server/env';
import { issue } from '../../server/money/invoices';
import { savePaymentSettings } from '../../server/money/payment-settings';
import { paymentDetail, sendReceipt } from '../../server/money/payments';
import { saveMoneySettings } from '../../server/money/reminders';
import { setPayGateway } from '../../server/money/stripe';
import { createFakeStripe } from '../../server/money/stripe-fake';
import { handleStripeEvent } from '../../server/money/webhooks';
import { setEmailSender, type EmailResult } from '../../server/platform/email';
import { app, createUser, db, loggedIn, ORIGIN, resetDb } from './helpers';

const accepted = { ok: true, status: 200, id: '  private-evidence  ' };
const other = () => drizzle(getPool(), { schema });
beforeEach(async () => {
  await resetDb();
  vi.stubEnv('VERCEL_ENV', '');
  vi.stubEnv('APP_URL', 'https://private.example.test');
  vi.stubEnv('OUTBOUND_ENABLED', 'true');
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected external request'); }));
  resetEnvCache();
});
afterEach(() => {
  setEmailSender(undefined);
  setPayGateway(null);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function setup() {
  const staff = await createUser({ email: 'staff@example.test', role: 'admin', name: 'Test staff' });
  const [customer] = await db.insert(customers).values({
    email: 'buyer@example.test', firstName: 'Taylor', displayName: 'Taylor Example',
  }).returning();
  const [job] = await db.insert(projects).values({ customerId: customer!.id, name: 'Test theater' }).returning();
  const { invoice } = await issue(db, {
    kind: 'service', customerId: customer!.id, jobId: job!.id, label: 'Service visit',
    sourceKey: randomUUID(), amountCents: 24000, dispatch: false,
  });
  const attempts: { key: string; subject: string; to: string }[] = [];
  const respond = (fn: () => Promise<EmailResult>) => setEmailSender({
    async send({ subject, to }, key) { attempts.push({ key, subject, to }); return fn(); },
    async status() { throw new Error('No provider lookup'); },
  });
  respond(async () => accepted);
  await savePaymentSettings(db, { emailReceipts: true }, staff.id);
  await saveMoneySettings(db, { ...DEFAULT_MONEY_SETTINGS, fromEmail: 'office@example.test' }, staff.id);
  const entry = async () => (await db.insert(payments).values({
    customerId: customer!.id, jobId: job!.id, invoiceId: invoice.id, provider: 'stripe', providerRef: randomUUID(),
    method: 'ach', amountCents: invoice.amountCents, appliedCents: invoice.amountCents, status: 'succeeded', settledAt: new Date(),
  }).returning())[0]!;
  return { staff, customer: customer!, job: job!, invoice, attempts, respond, entry };
}

it.each([
  ['missing provider ID', { ok: true, status: 200 }],
  ['blank provider ID', { ok: true, status: 202, id: '    ' }],
  ['timeout', null],
  ['provider conflict', { ok: false, status: 409 }],
  ['network error', { ok: false, status: 503 }],
  ['contradictory result', { ok: false, status: 400, id: 'private-evidence' }],
] as const)('holds a %s for review through replay from another runtime', async (_, result) => {
  const { attempts, respond, entry } = await setup();
  const payment = await entry();
  respond(async () => { if (!result) throw new Error('Private response'); return result; });
  expect((await sendReceipt(db, payment.id)).state).toBe('uncertain');
  respond(async () => accepted);
  expect((await sendReceipt(other(), payment.id)).state).toBe('uncertain');
  expect(attempts).toEqual([{ key: 'receipt:' + payment.id + ':paid', subject: expect.stringMatching(/^Receipt/), to: 'buyer@example.test' }]);
  const detail = await paymentDetail(db, payment.id);
  expect(detail.payment).toMatchObject({ receiptState: 'uncertain', status: 'succeeded', amountCents: 24000 });
  expect(JSON.stringify(detail)).not.toMatch(/private-evidence|Private response/);
});

it('reserves one settled receipt across runtimes, rejects duplicate work and stores the provider evidence privately', async () => {
  const { attempts, entry } = await setup();
  const payment = await entry();
  await Promise.all([sendReceipt(db, payment.id), sendReceipt(other(), payment.id)]);
  expect((await sendReceipt(db, payment.id)).state).toBe('sent');
  expect(attempts).toHaveLength(1);
  const result = await db.execute(sql`select phase,state,provider_id from core.payment_receipts where payment_id=${payment.id}`);
  expect(result.rows).toEqual([{ phase: 'paid', state: 'sent', provider_id: 'private-evidence' }]);
});

it('does not reopen a claim if the worker disappears after dispatch', async () => {
  const { attempts, entry } = await setup();
  const p = await entry();
  await db.insert(paymentReceipts).values({ paymentId: p.id, phase: 'paid', state: 'sending', startedAt: new Date(Date.now() - 301000) });
  for (const client of [db, other()]) {
    expect((await sendReceipt(client, p.id)).state).toBe('uncertain');
    expect((await paymentDetail(client, p.id)).payment?.receiptState).toBe('uncertain');
  }
  expect(attempts).toHaveLength(0);
  expect(await db.select().from(paymentReceipts)).toMatchObject([{ state: 'sending', providerId: null, finishedAt: null }]);
});

it('keeps processing and settlement separate through webhook replay and a late, ambiguous result', async () => {
  const { attempts, invoice, staff, respond } = await setup();
  const stripe = createFakeStripe();
  setPayGateway(stripe);
  const start = await request(app).post('/api/public/pay/' + invoice.payToken + '/intent')
    .set('Host', '127.0.0.1').set('Origin', ORIGIN).send({ method: 'ach' }).expect(200);
  const id = start.body.intentId;
  let finish!: (result: EmailResult) => void;
  respond(() => new Promise(resolve => { finish = resolve; }));
  const first = stripe.event('payment_intent.processing', stripe.confirm(id, 'processing'));
  const processing = handleStripeEvent(db, first);
  await vi.waitFor(() => expect(attempts).toHaveLength(1));
  const p = (await db.select().from(payments))[0]!;
  const second = other();
  try {
    expect((await sendReceipt(second, p.id)).state).toBe('sending');
    expect((await paymentDetail(second, p.id)).payment).toMatchObject({ receiptState: 'sending', status: 'pending' });
    respond(async () => accepted);
    const paid = stripe.event('payment_intent.succeeded', stripe.settle(id));
    expect(await handleStripeEvent(second, paid)).toBe('processed');
    expect(await handleStripeEvent(second, paid)).toBe('duplicate');
    expect((await sendReceipt(second, p.id)).state).toBe('sent');
  } finally {
    finish({ ok: false, status: 504 });
    expect(await processing).toBe('processed');
  }
  expect(await handleStripeEvent(db, first)).toBe('duplicate');
  expect(attempts).toMatchObject([
    { key: 'receipt:' + p.id + ':processing', subject: expect.stringMatching(/processing/) },
    { key: 'receipt:' + p.id + ':paid', subject: expect.stringMatching(/^Receipt/) },
  ]);
  expect(await db.select().from(payments)).toMatchObject([{ id: p.id, status: 'succeeded', receiptState: 'sent', amountCents: 24000 }]);
  const admin = await loggedIn(staff.email);
  const token = async (scopes: string[]) => 'Bearer ' + (await admin.post('/api/admin/tokens')
    .send({ name: 'Receipt reader', userId: staff.id, scopes }).expect(201)).body.token;
  const full = await token(['balances:read', 'crm:read']);
  const reduced = await token(['balances:read']);
  const path = '/api/money/payments/' + p.id;
  const tool = '/api/agent/tools/money_payment_get';
  await request(app).get(path).set('Authorization', reduced).expect(403);
  const subjects = [
    (await request(app).get(path).set('Authorization', full).expect(200)).body.payment,
    (await request(app).post(tool).set('Authorization', full).send({ paymentId: p.id }).expect(200)).body.result.payment,
    (await request(app).post('/api/agent/tools/money_payments').set('Authorization', full)
      .send({ invoiceId: invoice.id }).expect(200)).body.result.payments[0],
  ];
  for (const subject of subjects) {
    expect(subject).toMatchObject({ receiptState: 'sent', status: 'succeeded', receiptEmails: [
      { state: 'uncertain', phase: 'processing', startedAt: expect.any(String) },
      { state: 'sent', phase: 'paid', startedAt: expect.any(String) },
    ] });
    expect(JSON.stringify(subject)).not.toMatch(/private-evidence|receiptDetail|providerId|buyer@example|payToken|verifyUrl|Check the email/);
    expect(JSON.stringify(subject)).not.toContain(invoice.payToken);
  }
  expect((await admin.get(path).expect(200)).body.payment.receiptEmails[0].detail).toContain('Check the email provider');
  expect(attempts).toHaveLength(2);
});

it('keeps refusal distinct from unknown delivery, respects the billing switches, recipient and original job', async () => {
  const { attempts, entry, staff, job, respond } = await setup();
  const check = async (reason: RegExp) => {
    const p = await entry();
    expect(await sendReceipt(db, p.id)).toMatchObject({ state: 'held', detail: expect.stringMatching(reason) });
    return p;
  };
  await savePaymentSettings(db, { emailReceipts: false }, staff.id);
  await check(/switched off/);
  await savePaymentSettings(db, { emailReceipts: true }, staff.id);
  vi.stubEnv('OUTBOUND_ENABLED', 'false');
  resetEnvCache();
  await check(/Sending is off/);
  vi.stubEnv('OUTBOUND_ENABLED', 'true');
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubEnv('DELIVERY_BILLING_PILOT', 'different@example.test');
  resetEnvCache();
  await check(/paused/);
  vi.stubEnv('VERCEL_ENV', '');
  resetEnvCache();
  const [other] = await db.insert(customers).values({ displayName: 'Other client' }).returning();
  await db.update(projects).set({ customerId: other!.id }).where(eq(projects.id, job.id));
  await check(/linked job/);
  expect(attempts).toHaveLength(0);
  await db.update(projects).set({ customerId: job.customerId }).where(eq(projects.id, job.id));
  respond(async () => ({ ok: false, status: 422 }));
  const p = await check(/refused.*422/);
  expect((await sendReceipt(db, p.id)).state).toBe('held');
  expect(attempts).toHaveLength(1);
});

it.each([
  ['sent', null, 'recorded'],
  ['held', 'The email service refused it (0).', 'uncertain'],
  ['held', 'The email service refused it (409).', 'uncertain'],
  ['held', 'The email service refused it (422).', 'held'],
] as const)('preserves pre-upgrade state %s %s and never replays the message', async (receiptState, receiptDetail, outcome) => {
  const { attempts, entry } = await setup();
  const p = await entry();
  const [old] = await db.update(payments).set({ receiptState, receiptDetail }).where(eq(payments.id, p.id)).returning();
  expect((await sendReceipt(db, p.id)).state).toBe(outcome);
  expect((await paymentDetail(db, p.id)).payment).toMatchObject({
    receiptState: outcome, receiptEmails: [{ phase: 'earlier', state: outcome, startedAt: null }],
  });
  expect(await db.select().from(payments)).toEqual([old]);
  expect(await db.select().from(paymentReceipts)).toEqual([]);
  expect(attempts).toHaveLength(0);
});

it('preserves an older processing notice when the bank settles after upgrade', async () => {
  const { attempts, entry, invoice } = await setup();
  const stripe = createFakeStripe();
  setPayGateway(stripe);
  const start = await request(app).post('/api/public/pay/' + invoice.payToken + '/intent')
    .set('Host', '127.0.0.1').set('Origin', ORIGIN).send({ method: 'ach' }).expect(200);
  const id = start.body.intentId;
  stripe.confirm(id, 'processing');
  const p = await entry();
  await db.update(payments).set({ providerRef: id, receiptState: 'sent', status: 'pending', providerStatus: 'processing',
    settledAt: null }).where(eq(payments.id, p.id));
  expect((await sendReceipt(db, p.id)).state).toBe('recorded');
  expect(await handleStripeEvent(db, stripe.event('payment_intent.succeeded', stripe.settle(id)))).toBe('processed');
  expect((await sendReceipt(other(), p.id)).state).toBe('sent');
  expect(attempts).toMatchObject([{ key: 'receipt:' + p.id + ':paid' }]);
  expect((await paymentDetail(db, p.id)).payment?.receiptEmails).toMatchObject([
    { phase: 'processing', state: 'recorded', startedAt: null }, { phase: 'paid', state: 'sent' },
  ]);
});

it('adds no reservations or changes to historical payments when upgrading', async () => {
  const source = readFileSync('migrations/0107_payment_receipts.sql', 'utf8').replaceAll('core.', 'pg_temp.');
  await db.transaction(async tx => {
    await tx.execute(sql`create temporary table payments(id uuid primary key, receipt_state text, receipt_detail text, amount_cents integer) on commit drop;
      insert into pg_temp.payments values (gen_random_uuid(),'sent',null,24000),(gen_random_uuid(),'held','The email service refused it (0).',31000)`);
    const before = (await tx.execute(sql`select * from pg_temp.payments order by id`)).rows;
    await tx.execute(sql.raw(source));
    expect((await tx.execute(sql`select * from pg_temp.payment_receipts`)).rows).toEqual([]);
    expect((await tx.execute(sql`select * from pg_temp.payments order by id`)).rows).toEqual(before);
    await tx.execute(sql`drop table pg_temp.payment_receipts`);
  });
});

it('keeps voided payments and canceled invoices out of receipt dispatch across runtimes', async () => {
  const { attempts, entry, invoice } = await setup();
  const canceledPayment = await entry();
  await db.update(payments).set({ voidedAt: new Date() }).where(eq(payments.id, canceledPayment.id));
  expect((await sendReceipt(db, canceledPayment.id)).state).toBe('none');
  expect(await db.select().from(paymentReceipts)).toEqual([]);

  const canceledInvoicePayment = await entry();
  await db.update(invoices).set({ status: 'void', voidedAt: new Date() }).where(eq(invoices.id, invoice.id));
  for (const client of [db, other()]) {
    expect(await sendReceipt(client, canceledInvoicePayment.id)).toMatchObject({ state: 'held', detail: 'This invoice was cancelled.' });
  }
  expect(attempts).toEqual([]);
  expect(await db.select().from(paymentReceipts)).toMatchObject([{ paymentId: canceledInvoicePayment.id, state: 'held', providerId: null }]);
});

it('does not turn a hand-entered payment, verification request, failed payment or refund into an emailed receipt', async () => {
  const { attempts, entry } = await setup();
  const p = await entry();
  for (const fields of [
    { provider: 'manual' },
    { provider: 'stripe', status: 'pending', providerStatus: 'verification_required', settledAt: null },
    { status: 'failed' }, { status: 'disputed' }, { status: 'refunded', refundedCents: p.amountCents },
  ]) {
    await db.update(payments).set(fields).where(eq(payments.id, p.id));
    expect((await sendReceipt(db, p.id)).state).toBe('none');
  }
  expect(attempts).toHaveLength(0);
  expect(await db.select().from(paymentReceipts)).toEqual([]);
});
