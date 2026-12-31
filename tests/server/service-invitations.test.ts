import { randomUUID, createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { auditLog, customers, serviceSites } from '@shared/schema';
import { priorityDocument } from '@shared/service-membership';
import { localDate, addDays } from '../../server/lifecycle/store';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';
import { responseDue } from '../../server/service/operations';
import { app, db, loggedIn, createUser, resetDb, agent } from './helpers';

// Exercise the real signing transaction with synthetic SetupIntent responses. No network or billing.
const stripe = vi.hoisted(() => ({
  create: vi.fn(async () => ({
    id: 'seti_test1',
    customer: 'cus_fixture',
    livemode: false,
    client_secret: 'synthetic',
    status: 'requires_payment_method',
  })),
  retrieve: vi.fn(async () => ({
    object: 'setup_intent',
    status: 'succeeded',
    customer: 'cus_fixture',
    livemode: false,
    usage: 'off_session',
    payment_method: {
      id: 'pm_fixture',
      customer: 'cus_fixture',
      type: 'card',
      livemode: false,
      card: { brand: 'visa', last4: '4242' },
    },
  })),
}));
vi.mock('stripe', async (original) => {
  const real = await original<typeof import('stripe')>();
  return {
    ...real,
    default: class extends real.default {
      constructor(...args: ConstructorParameters<typeof real.default>) {
        super(...args);
        Object.assign(this, {
          accounts: { retrieveCurrent: async () => ({ id: 'acct_fixture' }) },
          customers: { create: async () => ({ id: 'cus_fixture' }) },
          setupIntents: stripe,
        });
      }
    },
  };
});
vi.mock('../../server/service/billing-provider', async (original) => ({
  ...(await original<typeof import('../../server/service/billing-provider')>()),
  serviceWebhookReady: async () => true,
}));
vi.mock('../../server/money/stripe', async (original) => ({
  ...(await original<typeof import('../../server/money/stripe')>()),
  stripeState: async () => ({
    ready: true,
    mode: 'test',
    webhookConfigured: true,
    publishableKey: 'pk_test_simulated',
  }),
}));

const base = '/api/service/contracts/invitations';
const email = 'contact@example.com';
const today = localDate();
const start = addDays(today, 3),
  last = addDays(today, -1);
const settings = { starts: start, tax: 'exempt', priorEnd: last };
const approval = {
  verifiedCredits: true,
  priorStopped: true,
  approved: true,
  evidence: 'Invoices checked, previous billing stopped.',
};
beforeEach(async () => {
  await resetDb();
  vi.stubEnv('APP_URL', 'https://example.test');
  vi.stubEnv('STRIPE_SERVICE_ACCOUNT_ID', 'acct_fixture');
  vi.stubEnv('STRIPE_TEST_SECRET_KEY', 'sk_test_synthetic');
  vi.stubEnv('SERVICE_ENROLLMENT_ENABLED', 'true');
  resetEnvCache();
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function fixture() {
  const owner = await createUser({ role: 'admin', email: 'admin@example.com' });
  const admin = await loggedIn(owner.email);
  const [client] = await db.insert(customers).values({ displayName: 'Casey Cole', email }).returning();
  const [site] = await db
    .insert(serviceSites)
    .values({ customerId: client!.id, name: 'Example Bar', address: '100 Example Lane' })
    .returning();
  const input = {
    requestId: randomUUID(),
    siteId: site!.id,
    theme: 'sports',
    replacesBilling: true,
    billedThrough: last,
    note: 'Private biller history',
  };
  return { admin, input, owner };
}

it('keeps annual drafts out of contracts and delivery. Only authorized financial admins can prepare or inspect', async () => {
  const { admin, input, owner } = await fixture();
  const tech = await createUser({ email: 'worker@e2e.test', role: 'technician' });
  const staff = await loggedIn(tech.email);
  await staff.get(base).expect(403);
  await staff.post(base).send(input).expect(403);
  await admin
    .post(base)
    .send({ ...input, cadence: 'monthly' })
    .expect(400);
  await admin
    .post(base)
    .send({ ...input, amount: 20 })
    .expect(400);
  async function key(scopes: string[]) {
    return (
      await admin.post('/api/admin/tokens').send({ name: 'Membership test', userId: owner.id, scopes }).expect(201)
    ).body.token;
  }
  const api = async (token: string, name: string, args?: object) => {
    const result = (
      await request(app)
        .post('/mcp')
        .set('Authorization', 'Bearer ' + token)
        .set('Accept', 'application/json, text/event-stream')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: args ? 'tools/call' : 'tools/list',
          params: args ? { name, arguments: args } : {},
        })
        .expect(200)
    ).body.result;
    return args
      ? result && !result.isError
        ? JSON.parse(result.content[0].text)
        : null
      : result.tools.map((t: { name: string }) => t.name);
  };
  const tool = 'service_membership_draft',
    list = 'service_membership_list';
  const read = await key(['service:read', 'balances:read']),
    write = await key(['service:write', 'balances:read']);
  const withoutFinance = await api(await key(['service:write']), tool);
  expect(withoutFinance).not.toContain(tool);
  const sample = 'service_membership_test_link';
  expect(withoutFinance).not.toContain(sample);
  expect(await api(read, sample, {})).toBeNull();
  expect(await api(write, sample)).toContain(sample);
  expect(await api(read, list)).toContain(list);
  expect(await api(read, tool, input)).toBeNull();
  expect(await api(write, tool)).toContain(tool);
  expect(await api(write, tool, input)).toMatchObject({
    id: input.requestId,
    contractId: null,
    plan: { amount: 182520, monthly: 16900, cadence: 'annual' },
  });
  const results = await api(read, list, { siteId: input.siteId });
  expect(results).toHaveLength(1);
  expect(JSON.stringify(results)).not.toContain('/service-access/');
  await admin.post(base).send(input).expect(200);
  await admin
    .post(base)
    .send({ ...input, requestId: randomUUID() })
    .expect(409);
  await admin
    .post(base + '/' + input.requestId + '/discard')
    .send({ confirmed: true })
    .expect(200);
  const next = await admin
    .post(base)
    .send({
      ...input,
      requestId: randomUUID(),
      cadence: 'monthly',
      monthlyRequest: 'Client requested monthly by phone',
    })
    .expect(200);
  expect(next.body.plan.amount).toBe(16900);
  expect((await db.execute(sql`select * from core.service_contracts`)).rowCount).toBe(0);
  expect((await db.execute(sql`select * from core.service_access`)).rowCount).toBe(0);
  expect(stripe.create).not.toHaveBeenCalled();
});

it('limits the seven-day synthetic sample to the owner and keeps both URLs out of audit details', async () => {
  const { owner, admin } = await fixture();
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner.id);
  const other = await createUser({ role: 'admin', email: 'second@example.com' });
  const create = '/api/agent/tools/service_membership_test_link';
  const redeem = '/api/service-access/sample/preview';
  const checkoutUrl = 'https://buy.stripe.com/test_AbC123';
  const client = agent();
  await client.post(create).send({}).expect(401);
  await (await loggedIn(other.email)).post(create).send({}).expect(403);
  vi.stubEnv('DATA_ENCRYPTION_KEY', '');
  resetEnvCache();
  await admin.post(create).send({}).expect(409);
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  for (const url of [
    'https://buy.stripe.com/AbC123',
    'https://buy.stripe.com.example.org/test_AbC123',
    'http://buy.stripe.com/test_AbC123',
    checkoutUrl + '?coupon=abc',
    checkoutUrl + '#fragment',
    checkoutUrl + 'a'.repeat(200),
  ]) await admin.post(create).send({ checkoutUrl: url }).expect(400);
  await admin.post(create).send({ checkoutUrl, recipient: email }).expect(400);
  const issuedAt = Date.now();
  const { url, expiresAt } = (await admin.post(create).send({ checkoutUrl }).expect(200)).body.result;
  const link = new URL(url);
  expect(link.origin + link.pathname + link.search).toBe('https://example.test/service-access/sample');
  const token = link.hash.slice(1);
  const lifetime = 7 * 86_400_000;
  expect(Date.parse(expiresAt) - issuedAt).toBeGreaterThanOrEqual(lifetime);
  expect(Date.parse(expiresAt) - Date.now()).toBeLessThanOrEqual(lifetime);
  const redemption = await client.post(redeem).send({ token }).expect(200);
  expect(redemption.headers['cache-control']).toContain('no-store');
  expect(redemption.body).toEqual({ checkoutUrl });
  const plain = (await admin.post(create).send({}).expect(200)).body.result;
  const otherToken = new URL(plain.url).hash.slice(1);
  expect(otherToken).not.toBe(token);
  expect((await client.post(redeem).send({ token: otherToken }).expect(200)).body).toEqual({ checkoutUrl: null });
  await client.get('/api/service-access/sample').expect(404);
  await client.post('/api/service-access/sample/setup').send({ token }).expect(404);
  const payload = { purpose: 'priority-membership-sample-v1', expires: Date.parse(expiresAt), checkoutUrl };
  for (const invalid of [
    {},
    { token, email },
    { token: token + '.ignored' },
    { token: (token.startsWith('A') ? 'B' : 'A') + token.slice(1) },
    { token: seal({ ...payload, purpose: 'another-flow' }) },
    { token: seal({ ...payload, expires: Date.now() - 1 }) },
    { token: seal({ ...payload, checkoutUrl: 'https://buy.stripe.com/live' }) },
    { token: seal({ ...payload, email }) },
  ]) {
    const denied = await client.post(redeem).send(invalid).expect(404);
    expect(denied.body).toEqual({ error: 'Not found.', code: 'not_found' });
  }
  const events = (await db.select().from(auditLog)).filter((row) => row.action.includes('membership.'));
  expect(events).toHaveLength(2);
  expect(events.map((row) => row.after)).toEqual(expect.arrayContaining([
    { sandboxCheckout: true, expiresAt }, { sandboxCheckout: false, expiresAt: plain.expiresAt },
  ]));
  const logs = JSON.stringify(await db.select().from(auditLog));
  for (const secret of [checkoutUrl, token, otherToken, email]) expect(logs).not.toContain(secret);
  for (const table of ['service_access', 'service_contracts', 'service_invitations', 'service_authorizations']) {
    expect((await db.execute(sql`select 1 from core.${sql.identifier(table)}`)).rowCount).toBe(0);
  }
  expect(stripe.create).not.toHaveBeenCalled();
});

it('blocks overlap, stale or changed consent, missing tax, a duplicate issue and changed contact details', async () => {
  const { admin, input } = await fixture();
  await admin.post(base).send(input).expect(200);
  const path = base + '/' + input.requestId;
  for (const invalid of [
    {},
    { ...settings, priorEnd: today },
    { ...settings, priorEnd: addDays(last, -1) },
    { ...settings, starts: last },
    { ...settings, tax: 'inclusive' },
  ]) {
    const review = await admin
      .post(path + '/review')
      .send(invalid)
      .expect(200);
    expect(review.body.blocked.length).toBeGreaterThan(0);
    await admin
      .post(path + '/issue')
      .send({ ...invalid, ...approval, reviewKey: review.body.reviewKey })
      .expect(409);
  }
  const r = (
    await admin
      .post(path + '/review')
      .send(settings)
      .expect(200)
  ).body;
  expect(r.blocked).toEqual([]);
  const payload = { ...settings, ...approval, reviewKey: r.reviewKey };
  await admin
    .post(path + '/issue')
    .send({ ...payload, approved: false })
    .expect(400);
  await admin
    .post(path + '/issue')
    .send({ ...payload, starts: addDays(start, 1) })
    .expect(409);
  await db.execute(sql`update core.customers set email='new@example.com' where email=${email}`);
  await admin
    .post(path + '/issue')
    .send(payload)
    .expect(409);
  await db.execute(sql`update core.customers set email=${email} where email='new@example.com'`);
  vi.stubEnv('SERVICE_ENROLLMENT_ENABLED', 'false');
  await admin
    .post(path + '/issue')
    .send(payload)
    .expect(409);
  vi.stubEnv('SERVICE_ENROLLMENT_ENABLED', 'true');
  const pair = await Promise.all([1, 2].map(() => admin.post(path + '/issue').send(payload)));
  expect(pair.map((r) => r.status).sort()).toEqual([200, 404]);
  expect((await db.execute(sql`select * from core.service_contracts`)).rowCount).toBe(1);
  await admin
    .post(base)
    .send({ ...input, requestId: randomUUID() })
    .expect(200);
  const [fresh] = (await admin.get(base)).body;
  expect((await admin.post(base + '/' + fresh.id + '/review').send(settings)).body.blocked.join(' ')).toMatch(
    /open support agreement/,
  );
});

async function issued() {
  const { admin, input } = await fixture();
  await admin.post(base).send(input).expect(200);
  const path = base + '/' + input.requestId;
  const review = (
    await admin
      .post(path + '/review')
      .send(settings)
      .expect(200)
  ).body;
  const { url, contractId } = (
    await admin
      .post(path + '/issue')
      .send({ ...settings, ...approval, reviewKey: review.reviewKey })
      .expect(200)
  ).body;
  const portal = '/api' + new URL(url).pathname;
  const client = agent();
  const page = (await client.get(portal).expect(200)).body;
  return { admin, input, review, client, portal, page, contractId };
}

it('requires valid separate signature and payment consent, binds version and contact, and never implies paid service', async () => {
  const { admin, input, review, client, portal, page, contractId } = await issued();
  expect(page.firstPaymentConfirmed).toBe(false);
  expect(page.membership).toEqual(review.plan);
  expect(page.benefits).toHaveLength(8);
  expect(page.offer.terms).toContain('every year');
  expect(page.membership.benefits).toHaveLength(8);
  expect(JSON.stringify(page)).not.toContain(input.note);
  expect(JSON.stringify(page)).not.toContain(email);
  const payer = { payer: 'Example Payer', email, consent: true, accept: true, key: page.offer.key };
  for (const bad of [{ email: 'unknown@example.com' }, { key: 'stale' }, { accept: false }])
    await client
      .post(portal + '/setup')
      .send({ ...payer, ...bad })
      .expect(409);
  await client
    .post(portal + '/setup')
    .send({ ...payer, consent: false })
    .expect(400);
  expect(stripe.create).not.toHaveBeenCalled();
  await client
    .post(portal + '/setup')
    .send(payer)
    .expect(200);
  expect(stripe.create).toHaveBeenCalledTimes(1);
  expect((await client.get(portal)).body).toMatchObject({
    membership: { signed: { name: payer.payer, consent: page.offer.terms } },
    acceptance: 'accepted',
    authorization: 'missing',
    coverage: 'pending',
  });
  await client
    .post(portal + '/refresh')
    .send({ id: 'seti_wrong' })
    .expect(404);
  await client
    .post(portal + '/refresh')
    .send({ id: 'seti_test1' })
    .expect(200);
  expect((await client.get(portal)).body).toMatchObject({
    authorization: 'valid', coverage: 'pending', receipts: [], firstPaymentConfirmed: false,
  });
  const [c] = (await db.execute(sql`select * from core.service_contracts where id=${contractId}`)).rows;
  expect(c).toMatchObject({ amount_cents: 182520, cleared: true, stripe_subscription: null });
  expect((await db.execute(sql`select id from core.service_actions where action='accept'`)).rowCount).toBe(1);
  await admin
    .post('/api/service/contracts/' + contractId + '/link')
    .send({ email })
    .expect(200);
  await client.get(portal).expect(404);
});

it('shows paid support only after reconciliation and withdraws confirmation on a return or refund', async () => {
  const { input, client, portal, page, contractId } = await issued();
  await client.post(portal + '/setup')
    .send({ payer: 'Example Payer', email, consent: true, accept: true, key: page.offer.key }).expect(200);
  await client.post(portal + '/refresh').send({ id: 'seti_test1' }).expect(200);
  await db.execute(sql`update core.service_contracts set coverage='active',stripe_subscription='sub_fixture'
    where id=${contractId}`);
  await db.execute(sql`insert into core.service_billing_work(contract_id,livemode,authorized_version,first_due)
    values(${contractId},false,${page.version},${start})`);
  await db.execute(sql`insert into core.service_ledger(invoice_ref,subscription_ref,contract_id,site_id,livemode,
    period_start,period_end,status,gross_cents,discount_cents,tax_cents,due_cents,paid_cents,refund_cents)
    values('in_fixture','sub_fixture',${contractId},${input.siteId},false,${start},${addDays(start,364)},
           'processing',182520,0,0,182520,0,0)`);
  const read = async () => (await client.get(portal).expect(200)).body;
  expect((await read()).firstPaymentConfirmed).toBe(false);
  await db.execute(sql`update core.service_ledger set status='paid',paid_at=now(),paid_cents=due_cents
    where invoice_ref='in_fixture'`);
  await db.execute(sql`update core.service_billing_work set first_paid=first_due where contract_id=${contractId}`);
  const settled = await read();
  expect(settled.firstPaymentConfirmed).toBe(true);
  expect(settled.receipts).toHaveLength(1);
  expect(settled.receipts[0]).not.toHaveProperty('first_payment');
  expect(JSON.stringify(settled)).not.toMatch(/in_fixture|sub_fixture/);
  for (const status of ['credited', 'processing', 'failed', 'disputed', 'returned', 'refunded', 'review']) {
    await db.execute(sql`update core.service_ledger set status=${status} where invoice_ref='in_fixture'`);
    expect((await read()).firstPaymentConfirmed).toBe(false);
  }
  await db.execute(sql`update core.service_ledger set status='paid',subscription_ref='sub_other'
    where invoice_ref='in_fixture'`);
  expect((await read()).firstPaymentConfirmed).toBe(false);
  await db.execute(sql`update core.service_ledger set subscription_ref='sub_fixture',
    period_start=period_start+365,period_end=period_end+365 where invoice_ref='in_fixture'`);
  expect((await read()).firstPaymentConfirmed).toBe(false);
});

it('pins the download to the signed edition and responds across midnight', () => {
  const hash = createHash('sha256').update(readFileSync('client/public/membership/terms-v4.pdf')).digest('hex');
  expect(priorityDocument).toContain(hash);
  const t = new Date('2026-11-01T03:50:00Z');
  expect(
    responseDue(t, {
      responseMinutes: 30,
      staffed: Array.from({ length: 7 }, (_, day) => ({ day, open: 0, close: 24 })),
    })?.getTime(),
  ).toBe(+t + 30 * 60000);
});

it('serves only public support details as a vCard without a client credential', async () => {
  const card = await agent().get('/api/service-access/support.vcf').expect(200);
  expect(card.headers['content-disposition']).toContain('ProTech-24-7-Support.vcf');
  expect(card.headers['content-type']).toMatch(/^text\/vcard/);
  expect(card.text.split('\r\n')).toEqual([
    'BEGIN:VCARD', 'VERSION:3.0', 'N:ProTech 24/7 Support;;;;', 'FN:ProTech 24/7 Support',
    'ORG:ProTech Audio & Video', 'TEL;TYPE=WORK,VOICE,CELL:+12672146664',
    'EMAIL;TYPE=INTERNET,WORK:support@protechaudiovideo.com',
    'NOTE:Call or text any time for help with your ProTech system.', 'END:VCARD', '',
  ]);
});
