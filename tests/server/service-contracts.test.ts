import { beforeEach, afterEach, it, expect } from 'vitest';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { customers, serviceSites } from '@shared/schema';
import { followUp, responseDue } from '../../server/service/operations';
import { localDate, addDays } from '../../server/lifecycle/store';
import { app, db, loggedIn, createUser, resetDb } from './helpers';

const route = '/api/service/contracts',
  today = localDate();
beforeEach(async () => {
  await resetDb();
  process.env.SERVICE_ENROLLMENT_ENABLED = 'true';
});
afterEach(() => {
  delete process.env.SERVICE_ENROLLMENT_ENABLED;
});
async function fixture() {
  const owner = await createUser({ email: 'owner@example.com', role: 'admin' }),
    tech = await createUser({ email: 'tech@example.com', role: 'technician' });
  const a = await loggedIn(owner.email),
    t = await loggedIn(tech.email);
  const [client] = await db
    .insert(customers)
    .values({ displayName: 'Example property group', number: 'C-500' })
    .returning();
  const [one, two] = await db
    .insert(serviceSites)
    .values(['West', 'East'].map((name) => ({ name, address: '100 ' + name, customerId: client.id })))
    .returning();
  const input = {
    siteId: one.id,
    sourceRef: 'synthetic-1',
    family: 'support',
    tier: 'priority',
    amountCents: 182520,
    cadence: 'annual',
    billingOwner: 'manual',
    accepted: true,
    covered: true,
    starts: today,
    ends: addDays(today, 365),
    terms: {
      document: 'Signed sample',
      signer: 'Test signer',
      benefits: ['Remote help'],
      renewal: 'fixed',
      noticeDays: 0,
      cancellation: 'Term end',
      reviewsPerYear: 1,
    },
    reason: 'Verified synthetic coverage',
  };
  return { a, t, one, two, input, tech, owner, client };
}
it('keeps service periods site and family scoped, protects versions, deduplicates transition links and forbids activation', async () => {
  const { a, t, one, two, input } = await fixture();
  const preview = await a
    .post(route + '/preview')
    .send(input)
    .expect(200);
  expect(preview.body.chargeToday).toBe(0);
  expect((await a.get(route)).body.contracts).toHaveLength(0);
  const first = (await a.post(route).send(input).expect(200)).body.id;
  await a
    .post(route)
    .send({ ...input, sourceRef: 'overlap' })
    .expect(409);
  await a
    .post(route)
    .send({ ...input, siteId: two.id, sourceRef: 'east' })
    .expect(200);
  for (const [n, s] of [one, two].entries())
    await a
      .post(route)
      .send({
        ...input,
        siteId: s.id,
        sourceRef: 'alarm-' + n,
        cadence: 'quarterly',
        family: 'monitoring',
        tier: 'intrusion',
        amountCents: 15000 + 300 * n,
      })
      .expect(200);
  const record = (await t.get(route + '/' + first).expect(200)).body;
  expect(record.contract.amount_cents).toBeUndefined();
  expect(record.actions).toBeUndefined();
  expect(record.contract.instructions.benefits).toEqual(['Remote help']);
  await t.post(route).send(input).expect(403);
  await t.get(route + '/ledger.csv').expect(403);
  await expect(db.execute(sql`update core.service_contracts set amount_cents=0 where id=${first}`)).rejects.toThrow();
  await expect(db.execute(sql`delete from core.service_versions where contract_id=${first}`)).rejects.toThrow();
  delete process.env.SERVICE_ENROLLMENT_ENABLED;
  const external = {
    ...input,
    transition: true,
    accepted: false,
    covered: false,
    crmNumber: 'C-500',
    billingOwner: 'external',
    sourceRef: 'dtools:S-100',
    creditCents: 350,
  };
  await a
    .post(route)
    .send({ ...external, crmNumber: 'wrong' })
    .expect(400);
  await a
    .post(route)
    .send({ ...external, accepted: true })
    .expect(400);
  await a
    .post(route)
    .send({ ...external, billingOwner: 'stripe' })
    .expect(400);
  const r = (await a.post(route).send(external).expect(200)).body;
  expect((await a.post(route).send(external)).body).toMatchObject({ existing: true, id: r.id });
  expect((await a.get(route + '/' + r.id)).body.contract).toMatchObject({
    credit_cents: 350,
    collection: 'hold',
    coverage: 'pending',
    authorization: 'missing',
  });
});
it('shows exact changes, rejects stale edits, creates a single onboarding case and review, never sends drafts', async () => {
  const { a, input } = await fixture();
  const id = (await a.post(route).send(input).expect(200)).body.id;
  const url = route + '/' + id;
  const get = async () => (await a.get(url).expect(200)).body;
  const x = {
    action: 'handoff',
    expected: (await get()).contract.stamp,
    reason: 'Confirmed',
    handoff: {
      contact: 'Resident',
      documentation: 'File ref',
      network: 'Network doc',
      responsibilities: 'Staff',
      punchList: 'Finish visit',
    },
  };
  await a
    .post(url + '/apply')
    .send(x)
    .expect(200);
  await a
    .post(url + '/apply')
    .send(x)
    .expect(409);
  await a
    .post(url + '/apply')
    .send({ ...x, expected: (await get()).contract.stamp })
    .expect(200);
  await followUp(db);
  await followUp(db);
  const r = await get();
  expect(r.reviews).toHaveLength(1);
  expect(r.tickets).toHaveLength(1);
  const extend = { action: 'extend', reason: 'Goodwill', effective: addDays(today, 370), expected: r.contract.stamp };
  await a
    .post(url + '/preview')
    .send(extend)
    .expect(200);
  expect((await get()).contract.ends).toBe(input.ends);
  await a
    .post(url + '/apply')
    .send(extend)
    .expect(200);
  const next = (await get()).contract;
  expect(next.free_until).toBe(extend.effective);
  expect(next.paid_through).toBeNull();
  const cancel = { action: 'cancel', reason: 'Client request', expected: next.stamp };
  expect(
    (
      await a
        .post(url + '/apply')
        .send(cancel)
        .expect(200)
    ).body.effective,
  ).toBe(addDays(extend.effective, 1));
  for (let i = 0; i < 2; i++)
    await a
      .post(url + '/draft')
      .send({ kind: 'cancellation' })
      .expect(200);
  expect((await get()).drafts).toHaveLength(1);
});
it('limits MCP discovery, denies financial writes and records an idempotent private reply', async () => {
  const { a, input, owner, tech, one } = await fixture();
  const id = (await a.post(route).send(input).expect(200)).body.id;
  const ticket = (await a.post('/api/service/tickets').send({ siteId: one.id, title: 'Music issue' }).expect(201)).body;
  const token = async (userId: string, scopes: string[]) =>
    (await a.post('/api/admin/tokens').send({ name: 'Contract test', userId, scopes }).expect(201)).body.token;
  const rw = await token(tech.id, ['service:write']),
    ro = await token(owner.id, ['service:read', 'balances:read']);
  async function rpc(k: string, method: string, params: object = {}) {
    return (
      await request(app)
        .post('/mcp')
        .set('Authorization', 'Bearer ' + k)
        .set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', id: 1, method, params })
    ).body.result;
  }
  const names = async (k: string) => (await rpc(k, 'tools/list')).tools.map((x: { name: string }) => x.name);
  expect(await names(rw)).not.toContain('service_provider_status');
  expect(await names(ro)).toContain('service_contract_preview');
  const contractPreview = (await rpc(ro, 'tools/list')).tools.find((tool: { name: string }) => tool.name === 'service_contract_preview');
  expect(contractPreview.inputSchema.properties.taxRateId).toBeDefined();
  const call = async (k: string, name: string, args: object) => {
    const r = await rpc(k, 'tools/call', { name, arguments: args });
    return r && !r.isError ? JSON.parse(r.content[0].text) : null;
  };
  expect(await call(rw, 'service_provider_status', {})).toBeNull();
  expect(await call(ro, 'service_billing_status', {})).toMatchObject({ stripePaymentsEnabled: false, outboundEnabled: false });
  expect(await call(ro, 'service_provider_status', {})).toMatchObject({
    stripePaymentsEnabled: false, outboundEnabled: false, schedule: { name: 'service-reconcile', runCount: 0 },
  });
  expect((await call(rw, 'service_contract_get', { id })).contract.amount_cents).toBeUndefined();
  const payload = { ticketId: ticket.id, sourceRef: 'msg-1', channel: 'text', body: 'Returning call' };
  expect(await call(ro, 'service_interaction', payload)).toBeNull();
  expect(await call(rw, 'service_interaction', { ...payload, visible: true })).toBeNull();
  expect(await call(rw, 'service_interaction', payload)).toMatchObject({ duplicate: false });
  expect(await call(rw, 'service_interaction', payload)).toMatchObject({ duplicate: true });
  expect((await call(rw, 'service_commitments', { ticketId: ticket.id })).thread).toHaveLength(1);
  expect(
    (
      await call(ro, 'service_contract_preview', {
        id,
        action: 'hold',
        reason: 'review',
        expected: (await a.get(route + '/' + id)).body.contract.stamp,
      })
    ).chargeToday,
  ).toBe(0);
  await request(app)
    .post(route + '/' + id + '/apply')
    .set('Authorization', 'Bearer ' + ro)
    .send({ action: 'hold', reason: 'denied', expected: 'stale' })
    .expect(403);
});
it('computes staffed time across a weekend and the DST change without promising unstaffed time', () => {
  const when = new Date('2026-03-06T21:45Z');
  expect(responseDue(when, { responseMinutes: 30 })).toBeNull();
  expect(
    responseDue(when, {
      staffed: [
        { day: 5, open: 9, close: 17 },
        { day: 1, open: 9, close: 17 },
      ],
      responseMinutes: 30,
    })?.toISOString(),
  ).toBe('2026-03-09T13:15:00.000Z');
});
it('schedules a replacement without moving a paid anniversary, copying a mandate or billing a credit twice', async () => {
  const { a, input } = await fixture();
  const x = {
    ...input,
    sourceRef: 'onevision:synthetic',
    crmNumber: 'C-500',
    transition: true,
    covered: false,
    accepted: false,
    billingOwner: 'external',
    creditCents: 6300,
    paidThrough: input.ends,
  };
  const prior = (await a.post(route).send(x).expect(200)).body.id;
  const target = route + '/' + prior;
  const body = {
    action: 'replace',
    expected: (await a.get(target)).body.contract.stamp,
    price: 182520,
    reason: 'Cutoff confirmed and credit verified',
    tier: 'priority',
    cadence: 'annual',
    terms: { ...input.terms, renewal: 'automatic' },
    priorEnd: input.ends,
    verifiedCredits: true,
    priorStopped: true,
  };
  await a
    .post(target + '/apply')
    .send({ ...body, effective: input.ends })
    .expect(409);
  const successor = { ...body, effective: addDays(input.ends, 1) };
  expect(
    (
      await a
        .post(target + '/preview')
        .send(successor)
        .expect(200)
    ).body.amount,
  ).toBe(176220);
  await a
    .post(target + '/apply')
    .send(successor)
    .expect(200);
  await a
    .post(target + '/apply')
    .send(successor)
    .expect(409);
  const rows = (await a.get(route)).body.contracts;
  expect(rows).toHaveLength(2);
  expect(rows[1]).toMatchObject({
    billing_owner: 'stripe',
    acceptance: 'pending',
    collection: 'hold',
    authorization: 'missing',
    credit_cents: 6300,
    starts: successor.effective,
    cleared: false,
  });
});
it('expires complimentary coverage with no automatic conversion, avoids monitoring-only labor and escalates safety to humans', async () => {
  const { a, input, one, two, client } = await fixture();
  await a
    .post(route)
    .send({ ...input, billingOwner: 'complimentary', amountCents: 0, freeUntil: input.ends })
    .expect(200);
  await a
    .post(route)
    .send({
      ...input,
      siteId: two.id,
      sourceRef: 'monitor',
      family: 'monitoring',
      tier: 'intrusion',
      cadence: 'quarterly',
      amountCents: 15000,
    })
    .expect(200);
  const multiple = (
    await a.post('/api/service/tickets').send({ customerId: client.id, title: 'System trouble' }).expect(201)
  ).body;
  expect(multiple.siteId).toBeNull();
  expect(multiple.coverage).toBe('review');
  const alarm = (
    await a
      .post('/api/service/tickets')
      .send({ siteId: two.id, title: 'Smoke detector report', channel: 'monitoring' })
      .expect(201)
  ).body;
  expect(alarm).toMatchObject({ priority: 'urgent', coverage: 'review', plan: null });
  expect((await a.get(route + '/work/' + alarm.id)).body.items[0].commitment.safety).toBe(true);
  await a.post('/api/service/tickets').send({ siteId: one.id, title: 'password: secret' }).expect(400);
  await followUp(db, addDays(input.ends, -7));
  await followUp(db, addDays(input.ends, 1));
  expect((await a.get(route + '?siteId=' + one.id)).body.contracts[0]).toMatchObject({
    coverage: 'pending',
    collection: 'hold',
    authorization: 'missing',
  });
  expect((await db.execute(sql`select * from core.service_ledger`)).rowCount).toBe(0);
});

it('keeps a finance-approved inclusive rate outside accepted terms and locks it at activation', async () => {
  const { a, t, input } = await fixture();
  const { id } = (await a.post(route).send({ ...input, billingOwner: 'stripe' }).expect(200)).body;
  const path = route + '/' + id;
  const read = async () => (await a.get(path).expect(200)).body.contract;
  const before = await read();
  const decision = {
    action: 'clear', reason: 'Finance review of signed inclusive price', expected: before.stamp,
    priorStopped: true, verifiedCredits: true, tax: 'verified', taxRateId: 'txr_Inclusive',
  };
  await t.post(path + '/apply').send(decision).expect(403);
  await a.post(path + '/apply').send({ ...decision, taxRateId: undefined }).expect(409);
  await a.post(path + '/apply').send({ ...decision, taxRateId: 'invalid' }).expect(400);
  await a.post(path + '/apply').send({ ...decision, tax: 'exempt' }).expect(400);
  const preview = await a.post(path + '/preview').send(decision).expect(200);
  expect(preview.body.impact).toContain('txr_Inclusive');
  expect(preview.body.chargeToday).toBe(0);
  expect((await read()).cleared).toBe(false);
  await a.post(path + '/apply').send(decision).expect(200);
  const after = await read();
  expect(after).toMatchObject({
    version: before.version, terms: before.terms, amount_cents: before.amount_cents, tax_status: 'verified',
    cleared: true, clearance_evidence: { version: before.version, taxRateId: decision.taxRateId },
  });
  expect(after.terms).toEqual(before.terms);
  await a.post(path + '/apply').send(decision).expect(409);
  await db.execute(sql`insert into core.service_billing_work(contract_id,activation_key,attempted_at)
    values(${id},'reserved',now())`);
  for (const change of [{ taxRateId: 'txr_Changed' }, { tax: 'exempt', taxRateId: undefined }])
    await a.post(path + '/apply').send({ ...decision, ...change, expected: after.stamp }).expect(409);
  expect((await read()).clearance_evidence).toEqual(after.clearance_evidence);
});
