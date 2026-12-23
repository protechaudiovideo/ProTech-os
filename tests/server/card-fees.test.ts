// Real database and HTTP handlers. All provider access is intercepted by the in-process fake.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { customers, invoices, payments } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { issue } from '../../server/money/invoices';
import { getPaymentSettings, savePaymentSettings } from '../../server/money/payment-settings';
import { setPayGateway } from '../../server/money/stripe';
import { createFakeStripe } from '../../server/money/stripe-fake';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('No external provider calls in this fixture.'); }));
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('VERCEL_ENV', '');
  vi.stubEnv('STRIPE_PAYMENTS_ENABLED', 'false');
  vi.stubEnv('PAYMENTS_FAKE_STRIPE', '0');
  for (const name of ['STRIPE_SECRET_KEY', 'STRIPE_PUBLISHABLE_KEY', 'STRIPE_TEST_SECRET_KEY', 'STRIPE_TEST_PUBLISHABLE_KEY']) vi.stubEnv(name, '');
  resetEnvCache();
});
afterEach(() => {
  setPayGateway(null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetEnvCache();
});

async function fixture() {
  const fake = createFakeStripe();
  setPayGateway(fake);
  const person = await createUser({ role: 'admin', email: 'office@example.test', name: 'Office' });
  const admin = await loggedIn(person.email);
  const [buyer] = await db.insert(customers).values({ displayName: 'Synthetic home' }).returning();
  const { invoice } = await issue(db, {
    kind: 'other', sourceKey: randomUUID(), jobId: null, customerId: buyer!.id,
    amountCents: 40000, label: 'Installation', dispatch: false,
  });
  const path = '/api/public/pay/' + invoice.payToken;
  const view = async () => (await request(app).get(path).expect(200)).body;
  const intent = async (method: string) => (await request(app).post(path + '/intent')
    .set('Host', '127.0.0.1').set('Origin', 'http://127.0.0.1')
    .send({ method, cardFeeCents: 1200, cardFeePercent: 3, eligible: true, funding: 'credit', amountCents: 42 }).expect(200)).body;
  const settings = async () => (await admin.get('/api/money/payments/settings').expect(200)).body;
  return { admin, person, invoice, path, view, intent, settings, fake };
}

it.each(['test', 'live'] as const)('withholds unverified fees on a %s provider without changing saved controls, amounts or receipts', async mode => {
  const { admin, person, invoice, path, view, intent, settings, fake } = await fixture();
  // Exercise the real-provider mode branches using placeholder key shapes. The gateway stays the fake above.
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_' + mode + '_fixture');
  vi.stubEnv('STRIPE_PUBLISHABLE_KEY', 'pk_' + mode + '_fixture');
  vi.stubEnv('OUTBOUND_ENABLED', mode === 'live' ? 'true' : 'false');
  resetEnvCache();
  const saved = await savePaymentSettings(db, {
    livePayments: mode === 'live', cardFeeEnabled: true, cardFeePercent: 3, terms: 'Private office instructions',
  }, null);
  expect((await view()).pay).toMatchObject({ available: true, fake: false, mode, amountCents: 40000, cardFeeCents: 0, cardFeePercent: 0 });
  const office = await settings();
  expect(office.settings).toEqual(saved);
  expect(office.cardFee).toEqual({ status: 'unverified', customerPercent: 0, simulatedPercent: 0 });
  for (const method of ['card', 'ach']) {
    const start = await intent(method);
    expect(start).toMatchObject({ method, amountCents: 40000, totalCents: 40000, cardFeeCents: 0 });
    expect(fake.intents.get(start.intentId)).toMatchObject({ amount: 40000, metadata: { protech_card_fee_cents: '0' } });
    expect((await intent(method)).intentId).toBe(start.intentId);
  }
  expect(fake.intents.size).toBe(2);
  const token = await admin.post('/api/admin/tokens').send({ name: 'Synthetic settings reader', userId: person.id, scopes: ['balances:read'] }).expect(201);
  const auth = 'Bearer ' + token.body.token;
  const raw = await request(app).get('/api/money/payments/settings').set('Authorization', auth).expect(200);
  const tool = await request(app).post('/api/agent/tools/money_payment_settings').set('Authorization', auth).send({}).expect(200);
  for (const answer of [raw.body, tool.body.result]) {
    expect(answer.cardFee).toEqual({ configured: true, status: 'unverified', appliedToClients: false });
    expect(JSON.stringify(answer)).not.toMatch(/cardFeePercent|simulatedPercent|publishableKey|_fixture|Private office/);
  }
  const { cardFeePercent: _rate, cardFeeEnabled: _enabled, livePayments: _mode, ...editable } = saved;
  await admin.put('/api/money/payments/settings').send(editable).expect(200);
  expect(await getPaymentSettings(db)).toEqual(saved);
  expect((await db.select().from(invoices).where(eq(invoices.id, invoice.id)))[0]).toEqual(invoice);
  expect(await db.select().from(payments)).toHaveLength(0);
  const [historical] = await db.insert(payments).values({
    customerId: invoice.customerId, invoiceId: invoice.id, method: 'card', provider: 'stripe', status: 'succeeded',
    amountCents: 10300, appliedCents: 10000, surchargeCents: 300, feeCents: 310,
  }).returning();
  const receipt = await request(app).get(path + '/receipt/' + historical!.id).expect(200);
  expect(receipt.body.receipt).toMatchObject({ amountCents: 10300, appliedCents: 10000, cardFeeCents: 300 });
  expect((await db.select().from(payments))[0]).toEqual(historical);
  expect(fetch).not.toHaveBeenCalled();
});

it('only simulates configured fees in isolated local credit card examples, never on ACH or a live-enabled account', async () => {
  const { view, settings, intent, fake } = await fixture();
  expect((await settings()).cardFee).toEqual({ status: 'off', customerPercent: 0, simulatedPercent: 0 });
  await savePaymentSettings(db, { cardFeeEnabled: true, cardFeePercent: 3 }, null);
  expect((await settings()).cardFee).toEqual({ status: 'simulation', customerPercent: 0, simulatedPercent: 3 });
  const first = await intent('card');
  expect(first).toMatchObject({ amountCents: 40000, totalCents: 41200, cardFeeCents: 1200 });
  expect(await intent('ach')).toMatchObject({ amountCents: 40000, totalCents: 40000, cardFeeCents: 0 });
  const original = structuredClone(fake.intents.get(first.intentId));
  await savePaymentSettings(db, { livePayments: true }, null);
  expect((await view()).pay).toMatchObject({ amountCents: 40000, cardFeeCents: 0, cardFeePercent: 0 });
  expect((await intent('card')).totalCents).toBe(40000);
  expect(fake.intents.get(first.intentId)).toEqual(original);
  expect(fetch).not.toHaveBeenCalled();
});

it('never uses the isolated example in a deployed or production runtime', async () => {
  const { view, settings } = await fixture();
  await savePaymentSettings(db, { cardFeeEnabled: true, cardFeePercent: 3 }, null);
  for (const [key, value] of [['VERCEL_ENV', 'preview'], ['NODE_ENV', 'production'], ['STRIPE_PAYMENTS_ENABLED', 'true']] as const) {
    vi.stubEnv(key, value);
    resetEnvCache();
    expect((await view()).pay).toMatchObject({ cardFeePercent: 0, cardFeeCents: 0 });
    expect((await settings()).cardFee).toMatchObject({ status: 'unverified', simulatedPercent: 0, customerPercent: 0 });
    vi.stubEnv(key, key === 'NODE_ENV' ? 'test' : '');
    resetEnvCache();
  }
  expect(fetch).not.toHaveBeenCalled();
});
