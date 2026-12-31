import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { customers, serviceSites } from '@shared/schema';
import { priorityDocument } from '@shared/service-membership';
import { localDate, addDays } from '../../server/lifecycle/store';
import { resetEnvCache } from '../../server/env';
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
  expect(await api(await key(['service:write']), tool)).not.toContain(tool);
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

it('requires valid separate signature and payment consent, binds version and contact, and never implies paid service', async () => {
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
  expect((await client.get(portal)).body).toMatchObject({ authorization: 'valid', coverage: 'pending', receipts: [] });
  const [c] = (await db.execute(sql`select * from core.service_contracts where id=${contractId}`)).rows;
  expect(c).toMatchObject({ amount_cents: 182520, cleared: true, stripe_subscription: null });
  expect((await db.execute(sql`select id from core.service_actions where action='accept'`)).rowCount).toBe(1);
  await admin
    .post('/api/service/contracts/' + contractId + '/link')
    .send({ email })
    .expect(200);
  await client.get(portal).expect(404);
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
