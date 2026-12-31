import { randomUUID, createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { auditLog, customers, serviceSites } from '@shared/schema';
import { previousPriorityDocument, priorityDocument41, priorityDocument, priorityEditions } from '@shared/service-membership';
import { localDate, addDays } from '../../server/lifecycle/store';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';
import { setEmailSender, type EmailSender } from '../../server/platform/email';
import { sendMembershipConfirmation } from '../../server/service/membership-delivery';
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
  setEmailSender(undefined);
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
  const [single] = await api(read, list, { id: input.requestId });
  expect(single.emailPreview.subject).toContain('Priority Support');
  expect(single.emailPreview.text).toContain('Review my support plan');
  for (const preview of [single.emailPreview, single.confirmationPreview]) {
    expect(preview.text).toContain('Thanks,\nBen');
    expect(preview.text).not.toMatch(/Longjohn|System Designer|398-3756/);
  }
  expect(single.emailPreview.text).not.toMatch(/\$|delay|Private biller history|service-access/);
  expect(single.termsDocument).toEqual(priorityDocument);
  expect(single.upgradeRequests).toEqual([]);
  expect(single.comparison).toMatchObject([
    { tier: 'priority', amount: 182520, firstResponseMinutes: 30, urgentAppointmentDays: 5 },
    { tier: 'proactive', amount: 268920, firstResponseMinutes: 30, urgentAppointmentDays: 3 },
    { tier: 'signature', amount: 528120, firstResponseMinutes: 10, urgentAppointmentDays: 1 },
  ]);
  expect(single.confirmationPreview.subject).toBe('ProTech 24/7 Support Confirmation');
  expect(single.confirmationPreview.text).toContain('Preview only');
  expect(single.confirmationPreview.text).toContain('24/7 remote support');
  expect(single.confirmationPreview.text).not.toContain('Private biller history');
  const results = await api(read, list, { siteId: input.siteId });
  expect(results).toHaveLength(1);
  expect(results[0]).not.toHaveProperty('emailPreview');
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
  ])
    await admin.post(create).send({ checkoutUrl: url }).expect(400);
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
  expect(events.map((row) => row.after)).toEqual(
    expect.arrayContaining([
      { sandboxCheckout: true, expiresAt },
      { sandboxCheckout: false, expiresAt: plain.expiresAt },
    ]),
  );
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
    authorization: 'valid',
    coverage: 'pending',
    receipts: [],
    firstPaymentConfirmed: false,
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
  await client
    .post(portal + '/setup')
    .send({ payer: 'Example Payer', email, consent: true, accept: true, key: page.offer.key })
    .expect(200);
  await client
    .post(portal + '/refresh')
    .send({ id: 'seti_test1' })
    .expect(200);
  await db.execute(sql`update core.service_contracts set coverage='active',stripe_subscription='sub_fixture'
    where id=${contractId}`);
  await db.execute(sql`insert into core.service_billing_work(contract_id,livemode,authorized_version,first_due)
    values(${contractId},false,${page.version},${start})`);
  await db.execute(sql`insert into core.service_ledger(invoice_ref,subscription_ref,contract_id,site_id,livemode,
    period_start,period_end,status,gross_cents,discount_cents,tax_cents,due_cents,paid_cents,refund_cents)
    values('in_fixture','sub_fixture',${contractId},${input.siteId},false,${start},${addDays(start, 364)},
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
  for (const [version, document] of [['4.0', previousPriorityDocument], ['4.1', priorityDocument41], ['4.2', priorityDocument]] as const) {
    const file = readFileSync('client/public' + priorityEditions[version].pdf);
    expect(document).toContain(createHash('sha256').update(file).digest('hex'));
  }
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
    'BEGIN:VCARD',
    'VERSION:3.0',
    'N:ProTech 24/7 Support;;;;',
    'FN:ProTech 24/7 Support',
    'ORG:ProTech Audio & Video',
    'TEL;TYPE=WORK,VOICE,CELL:+12672146664',
    'EMAIL;TYPE=INTERNET,WORK:support@protechaudiovideo.com',
    'NOTE:Call or text any time for help with your ProTech system.',
    'END:VCARD',
    '',
  ]);
});

// Exercise the signing flow with a fake sender, simulated SetupIntent and synthetic payment evidence.
async function confirmationFixture() {
  const send = vi.fn<EmailSender['send']>().mockResolvedValue({ ok: true, status: 200, id: 'mail_fixture' });
  setEmailSender({ send, status: async () => ({ ok: false }) });
  vi.stubEnv('VERCEL_ENV', undefined);
  vi.stubEnv('RESEND_API_KEY', undefined);
  vi.stubEnv('SERVICE_MEMBERSHIP_CONFIRMATIONS_ENABLED', 'true');
  resetEnvCache();
  const { admin, client, portal, page, contractId } = await issued();
  const deliver = () => sendMembershipConfirmation(db, contractId);
  const record = async () =>
    (
      await db.execute(sql`select version,recipient,livemode,state,invoice_ref,provider_ref
      from core.service_membership_confirmations
      where contract_id=${contractId}`)
    ).rows;

  expect(await record()).toHaveLength(0);
  await client
    .post(portal + '/setup')
    .send({ payer: 'Example Payer', email, consent: true, accept: true, key: page.offer.key })
    .expect(200);
  await client
    .post(portal + '/refresh')
    .send({ id: 'seti_test1' })
    .expect(200);
  expect(await record()).toMatchObject([
    { version: page.version, recipient: email, livemode: false, state: 'waiting' },
  ]);
  await deliver();
  expect(send).not.toHaveBeenCalled();

  const contract = await db.execute(sql`update core.service_contracts c set coverage='active',collection='paid',
    stripe_customer=a.customer_ref,stripe_subscription='sub_fixture',paid_through=(c.starts+interval '1 year')::date-1
    from core.service_authorizations a where c.id=${contractId} and a.contract_id=c.id and a.version=c.version
    and a.verified_at is not null and a.revoked_at is null and c."authorization"='valid' and c.cancellation='none'`);
  expect(contract.rowCount).toBe(1);
  await db.execute(sql`insert into core.service_billing_work(contract_id,livemode,authorized_version,first_due,
    first_paid,stripe_account,target_customer,state)
    select id,false,version,starts,starts,'acct_fixture',stripe_customer,'managed'
    from core.service_contracts where id=${contractId}`);
  const invoice = (renewal = false) => {
    const ref = renewal ? 'renewal' : 'fixture';
    const period = renewal ? sql`(starts+interval '1 year')::date` : sql`starts`;
    return db.execute(sql`insert into core.service_ledger(invoice_ref,subscription_ref,intent_ref,charge_ref,
      contract_id,site_id,livemode,period_start,period_end,status,gross_cents,discount_cents,tax_cents,
      due_cents,paid_cents,refund_cents,paid_at)
      select ${'in_' + ref},stripe_subscription,${'pi_' + ref},${'ch_' + ref},id,site_id,false,
      ${period},(${period}+interval '1 year')::date-1,'paid',amount_cents,0,0,amount_cents,amount_cents,0,now()
      from core.service_contracts where id=${contractId}`);
  };
  await invoice();
  return { admin, contractId, deliver, invoice, record, send };
}

it('delivers one welcome and PDF receipt for the first payment across races, link changes and renewal', async () => {
  const { admin, contractId, deliver, invoice, record, send } = await confirmationFixture();
  await Promise.all([deliver(), deliver()]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(await record()).toMatchObject([{ state: 'sent', invoice_ref: 'in_fixture', provider_ref: 'mail_fixture' }]);
  const status = await admin.post('/api/agent/tools/service_billing_status').send({}).expect(200);
  expect(status.body.result.confirmations).toMatchObject({ enabled: true, counts: [{ state: 'sent', count: 1 }] });
  const evidence = await admin.post('/api/agent/tools/service_contract_list').send({ id: contractId }).expect(200);
  expect(evidence.body.result[0].confirmation.state).toBe('sent');
  expect(evidence.body.result[0].confirmation).not.toHaveProperty('recipient');
  const [message, key] = send.mock.calls[0]!;
  expect(key).toBeTruthy();
  expect(message).toMatchObject({ to: email, subject: 'ProTech 24/7 Support Confirmation' });
  for (const body of [message.text, message.html]) {
    expect(body).toContain('Example Bar');
    expect(body).toContain('(267) 214-6664');
    expect(body).toContain('https://example.test/api/service-access/support.vcf');
    expect(body).toContain('PDF receipt');
    expect(body).toContain('Thanks,');
    expect(body).not.toMatch(/Longjohn|System Designer|398-3756/);
    expect(body).not.toMatch(/Private biller history|Preview only|sub_fixture|cus_fixture|seti_test1/);
  }
  expect(message.attachments).toHaveLength(1);
  const attachment = message.attachments![0]!;
  expect(attachment.filename).toMatch(/\.pdf$/i);
  const receipt = await PDFDocument.load(Buffer.from(attachment.content, 'base64'));
  expect(receipt.getPageCount()).toBe(1);
  expect(receipt.getTitle()).toBe('Priority Support receipt');
  await admin
    .post('/api/service/contracts/' + contractId + '/link')
    .send({ email })
    .expect(200);
  await deliver();
  await invoice(true);
  await deliver();
  expect(send).toHaveBeenCalledTimes(1);
  expect(await record()).toMatchObject([{ state: 'sent', invoice_ref: 'in_fixture', provider_ref: 'mail_fixture' }]);
});

it.each([
  ['processing payment', sql`update core.service_ledger set status='processing',paid_at=null`],
  ['partial payment', sql`update core.service_ledger set paid_cents=due_cents-1`],
  ['refunded payment', sql`update core.service_ledger set refund_cents=paid_cents`],
  ['unrelated subscription', sql`update core.service_ledger set subscription_ref='sub_other'`],
  ['unrelated payer', sql`update core.service_billing_work set target_customer='cus_other'`],
  ['mismatched Stripe mode', sql`update core.service_ledger set livemode=true`],
  ['mismatched Stripe account', sql`update core.service_billing_work set stripe_account='acct_other'`],
  ['mismatched agreement version', sql`update core.service_billing_work set authorized_version=authorized_version+1`],
  ['revoked authorization', sql`update core.service_authorizations set revoked_at=now()`],
  ['changed contact', sql`update core.customers set email='other@example.test' where email=${email}`],
] as const)('withholds the membership confirmation for a %s', async (_, change) => {
  const { deliver, send } = await confirmationFixture();
  expect((await db.execute(change)).rowCount).toBe(1);
  await deliver();
  expect(send).not.toHaveBeenCalled();
});

it('respects the confirmation switch even with a paid invoice and an available sender', async () => {
  const { deliver, send } = await confirmationFixture();
  vi.stubEnv('SERVICE_MEMBERSHIP_CONFIRMATIONS_ENABLED', 'false');
  resetEnvCache();
  await deliver();
  expect(send).not.toHaveBeenCalled();
});

it('holds an ambiguous provider result for review without retrying the welcome or receipt', async () => {
  const { deliver, record, send } = await confirmationFixture();
  send.mockResolvedValueOnce({ ok: true, status: 202 });
  await deliver();
  expect(await record()).toMatchObject([{ state: 'uncertain', invoice_ref: 'in_fixture', provider_ref: null }]);
  await deliver();
  expect(send).toHaveBeenCalledTimes(1);
  expect(await record()).toMatchObject([{ state: 'uncertain' }]);
});

it('emails only Ben once per eligible higher tier and leaves the unsigned offer intact', async () => {
  const { client, portal, page, contractId } = await issued();
  const path = portal + '/upgrade-request';
  const send = vi.fn<EmailSender['send']>().mockResolvedValue({ ok: true, status: 200, id: 'quote_test' });
  setEmailSender({ send, status: async () => ({ ok: false }) });
  for (const body of [
    { tier: 'priority' },
    { tier: 'essentials_plus' },
    { tier: 'signature', to: 'other@example.com' },
  ])
    await client.post(path).send(body).expect(400);
  await client.post('/api/service-access/sample/upgrade-request').send({ tier: 'signature' }).expect(404);
  expect(send).not.toHaveBeenCalled();
  const results = await Promise.all([1, 2].map(() => client.post(path).send({ tier: 'signature' })));
  expect(results.some((r) => r.status === 200)).toBe(true);
  await client.post(path).send({ tier: 'signature' }).expect(200, { status: 'sent' });
  expect(send).toHaveBeenCalledTimes(1);
  const [message, key] = send.mock.calls[0]!;
  expect(message.to).toBe('ben@protechaudiovideo.com');
  expect(message.subject).toContain('Signature');
  expect(key).toContain(contractId);
  for (const part of [message.text, message.html]) {
    for (const detail of ['Casey Cole', 'Example Bar', '100 Example Lane', email]) expect(part).toContain(detail);
    expect(part).not.toContain(portal.split('/').at(-1)!);
    expect(part).not.toContain('Private biller history');
  }
  await client.post(path).send({ tier: 'proactive' }).expect(200, { status: 'sent' });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]![1]).not.toBe(key);
  expect((await client.get(portal).expect(200)).body).toEqual(page);
  expect(stripe.create).not.toHaveBeenCalled();
  const { upgradeRequests } = await import('../../server/service/membership-upgrades');
  const [row] = (
    await db.execute(
      sql`select ${upgradeRequests} as quotes from core.service_invitations where contract_id=${contractId}`,
    )
  ).rows;
  expect(row!.quotes).toMatchObject([
    { tier: 'proactive', state: 'sent' },
    { tier: 'signature', state: 'sent' },
  ]);
});

it('holds disabled mail, never replays uncertain sends, and rejects expired, signed or stale offers', async () => {
  const { client, portal, contractId } = await issued();
  const path = portal + '/upgrade-request';
  const body = { tier: 'signature' };
  const send = vi.fn<EmailSender['send']>().mockRejectedValue(new Error('Private provider diagnostic'));
  await client.post(path).send({ tier: 'proactive' }).expect(409);
  setEmailSender({ send, status: async () => ({ ok: false }) });
  await client.post(path).send({ tier: 'proactive' }).expect(409);
  expect(send).not.toHaveBeenCalled();
  for (let i = 0; i < 2; i++) {
    const result = await client.post(path).send(body).expect(409);
    expect(result.text).not.toContain('Private provider diagnostic');
  }
  expect(send).toHaveBeenCalledTimes(1);
  await db.execute(sql`update core.customers set email='changed@example.com' where email=${email}`);
  await client.post(path).send(body).expect(404);
  await db.execute(sql`update core.customers set email=${email} where email='changed@example.com'`);
  await db.execute(sql`update core.service_contracts set acceptance='accepted' where id=${contractId}`);
  await client.post(path).send(body).expect(404);
  await db.execute(
    sql`update core.service_access set expires_at=now()-interval '1 hour' where contract_id=${contractId}`,
  );
  await client.post(path).send(body).expect(404);
  expect(send).toHaveBeenCalledTimes(1);
});

it('keeps owner upgrade notices separate from general outbound and restricts recipient and environment', async () => {
  const { membershipUpgradeSender, emailSender } = await import('../../server/platform/email');
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('LIVE_DATABASE_URL', 'postgres://local.test/fixture');
  vi.stubEnv('APP_URL', 'https://os.protechaudiovideo.com');
  vi.stubEnv('RESEND_API_KEY', 'fixture-only');
  vi.stubEnv('OUTBOUND_ENABLED', 'false');
  vi.stubEnv('SERVICE_MEMBERSHIP_UPGRADE_NOTICES', 'false');
  resetEnvCache();
  expect(membershipUpgradeSender()).toBeNull();
  vi.stubEnv('SERVICE_MEMBERSHIP_UPGRADE_NOTICES', 'true');
  resetEnvCache();
  expect(emailSender()).toBeNull();
  const notice = membershipUpgradeSender();
  expect(notice).not.toBeNull();
  const mock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network'));
  try {
    const message = { from: 'office@example.test', to: 'client@example.test', subject: '', text: '', html: '' };
    expect(() => notice!.send(message, 'membership-upgrade-test')).toThrow('Invalid upgrade notice');
    expect(mock).not.toHaveBeenCalled();
  } finally {
    mock.mockRestore();
  }
  vi.stubEnv('VERCEL_ENV', 'preview');
  resetEnvCache();
  expect(membershipUpgradeSender()).toBeNull();
});

it.each([
  ['4.0', previousPriorityDocument],
  ['4.1', priorityDocument41],
])('keeps edition %s for older offers and signed agreements', async (version, document) => {
  const { admin, client, contractId, page } = await issued();
  expect(page.membership.termsVersion).toBe('4.2');
  await db.execute(sql`update core.service_contracts
    set version=version+1, terms=jsonb_set(terms #- '{membership,termsVersion}', '{document}', to_jsonb(${document}::text))
    where id=${contractId}`);
  const link = await admin.post('/api/service/contracts/' + contractId + '/link').send({ email }).expect(200);
  const portal = '/api' + new URL(link.body.url).pathname;
  const old = (await client.get(portal).expect(200)).body;
  expect(old.membership.termsVersion).toBe(version);
  expect(old.offer.key).not.toBe(page.offer.key);
  await client.post(portal + '/setup')
    .send({ payer: 'Example Payer', email, consent: true, accept: true, key: old.offer.key })
    .expect(200);
  expect((await client.get(portal).expect(200)).body.membership.termsVersion).toBe(version);
});
