import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import {
  auditLog,
  customers,
  leads,
  projects,
  properties,
  salesInquiries,
  serviceTickets,
  timelineEvents,
} from '@shared/schema';
import { callSources } from '../../server/crm/intake-sources';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens, listTools } from './projects/bot-tools';

beforeEach(resetDb);
const api = '/api/crm/inquiries';
const email = 'taylor@fixture.test',
  phone = '(267) 555-0100';
const receivedAt = new Date(Date.now() - 3_600_000).toISOString();
const form = {
  channel: 'website',
  sourceId: 'web-01',
  receivedAt,
  facts: {
    name: 'Taylor Reed',
    phone,
    email,
    address1: '10 Sample Road',
    city: 'Fixture Town',
    work: 'Network and lights',
    message: 'Private project notes',
    plansAttached: true,
    referral: 'Builder',
  },
};
async function admin() {
  await createUser({ email: 'owner@fixture.test', role: 'admin' });
  return loggedIn('owner@fixture.test');
}
const tool = (token: string, name: string, args: object = {}) =>
  request(app)
    .post('/api/agent/tools/crm_' + name)
    .set('Authorization', 'Bearer ' + token)
    .send(args);

it('keeps one callback for concurrent deliveries, saves original facts and never claims a manual entry proves a connection', async () => {
  const a = await admin();
  const capture = () => a.post(api).send(form);
  const [one, two] = await Promise.all([capture(), capture()]);
  expect([one.status, two.status].sort()).toEqual([200, 201]);
  expect(one.body.id).toEqual(two.body.id);
  expect(one.body.state).toBe('lead');
  await a
    .post(api)
    .send({ ...form, facts: { ...form.facts, phone: '2675550102' } })
    .expect(409);
  const [mail, call, text] = await Promise.all([
    a
      .post(api)
      .send({
        channel: 'email',
        sourceId: 'mail1',
        receivedAt,
        facts: { email: email.toUpperCase(), message: 'Following up on my form.' },
      })
      .expect(201),
    a
      .post(api)
      .send({ channel: 'missed_call', sourceId: 'ca1', receivedAt, facts: { phone: '+12675550100' } })
      .expect(201),
    a
      .post(api)
      .send({
        channel: 'text',
        sourceId: 'sms1',
        receivedAt,
        facts: { phone: '267.555.0100', message: 'Could you call?' },
      })
      .expect(201),
  ]);
  for (const response of [mail, call, text]) expect(response.body.leadId).toEqual(one.body.leadId);
  const [lead] = await db.select().from(leads);
  expect(lead).toMatchObject({
    id: one.body.leadId,
    estimatedValueCents: null,
    ownerUserId: null,
    createdAt: new Date(receivedAt),
  });
  expect(lead.notes).toContain('Builder');
  expect(lead.propertyId).toBeTruthy();
  expect(await db.select().from(customers)).toMatchObject([{ source: 'lead' }]);
  expect(await db.select().from(salesInquiries)).toHaveLength(4);
  expect(await db.select().from(leads)).toHaveLength(1);
  expect(JSON.stringify(await db.select().from(timelineEvents))).not.toContain('Private project');
  const sources = await callSources(db, [lead.id]);
  expect(sources.get(lead.id)).toHaveLength(4);
  expect(sources.get(lead.id)?.every((link) => link.href.startsWith('/pipeline?inquiry='))).toBe(true);
  expect((await a.get(api + '/' + one.body.id)).body).toMatchObject({
    origin: 'staff',
    facts: form.facts,
    related: expect.any(Array),
  });
  expect((await a.get(api + '?state=all&limit=1&offset=1')).body.total).toBe(4);
  const status = (await a.get(api + '/status')).body;
  expect(status.reviewCount).toBe(0);
  expect(status.sources.every((s: { status: string }) => s.status === 'off')).toBe(true);
});

it('reconciles an earlier missed call, separates projects at the same address and queues an ambiguous call', async () => {
  const a = await admin();
  const missed = { channel: 'missed_call', sourceId: 'ca2', receivedAt, facts: { phone } };
  const first = (await a.post(api).send(missed).expect(201)).body;
  expect(first.state).toBe('review');
  const initial = (
    await a
      .post(api)
      .send({ ...form, facts: { ...form.facts, projectRef: 'job1' } })
      .expect(201)
  ).body;
  expect((await a.get(api + '/' + first.id)).body.leadId).toBe(initial.leadId);
  const other = (
    await a
      .post(api)
      .send({ ...form, sourceId: 'web-02', facts: { ...form.facts, projectRef: 'job2' } })
      .expect(201)
  ).body;
  expect(other.leadId).toBeTruthy();
  expect(other.leadId).not.toBe(initial.leadId);
  const last = (await a.post(api).send({ ...missed, sourceId: 'ca3' })).body;
  expect(last.state).toBe('review');
  const detail = (await a.get(api + '/' + last.id)).body;
  const resolve = {
    version: detail.version,
    decision: 'attach',
    customerId: initial.customerId,
    leadId: initial.leadId,
  };
  await a
    .post(api + '/' + last.id + '/review')
    .send({ ...resolve, leadId: randomUUID() })
    .expect(400);
  await db.update(leads).set({ title: 'Changed' }).where(eq(leads.id, initial.leadId));
  await a
    .post(api + '/' + last.id + '/review')
    .send(resolve)
    .expect(409);
  const current = (await a.get(api + '/' + last.id)).body;
  const decide = () => a.post(api + '/' + last.id + '/review').send({ ...resolve, version: current.version });
  expect((await Promise.all([decide(), decide()])).map((r) => r.status).sort()).toEqual([200, 409]);
  expect((await a.get(api + '/' + last.id)).body.leadId).toBe(initial.leadId);
});

it('blocks mismatched identifiers and a wrong job at another property, keeping a known service request out of sales', async () => {
  const a = await admin();
  const [client, other] = await db
    .insert(customers)
    .values([
      { displayName: 'Known Client', email },
      { displayName: 'Other Client', phone },
    ])
    .returning();
  const [home, office] = await db
    .insert(properties)
    .values(['10 Sample Rd', '20 Sample Rd'].map((address1) => ({ address1, customerId: client.id })))
    .returning();
  const [lead] = await db
    .insert(leads)
    .values({ customerId: client.id, propertyId: office.id, title: 'Office' })
    .returning();
  const shared = (await a.post(api).send(form)).body;
  expect(shared.state).toBe('review');
  const detail = (await a.get(api + '/' + shared.id)).body;
  expect(detail.candidates.map((c: { id: string }) => c.id).sort()).toEqual([client.id, other.id].sort());
  await a
    .post(api + '/' + shared.id + '/review')
    .send({ version: detail.version, decision: 'attach', customerId: client.id, leadId: lead.id })
    .expect(400);
  const ambiguous = (
    await a.post(api).send({
      channel: 'email',
      sourceId: 'two-sites',
      receivedAt,
      facts: { email, message: 'Please repair the amplifier.' },
    })
  ).body;
  expect(ambiguous.state).toBe('review');
  const service = {
    channel: 'email',
    sourceId: 'support',
    receivedAt,
    facts: { email, address1: home.address1, message: 'The amplifier stopped working.' },
  };
  const send = () => a.post(api).send(service);
  const result = (await send().expect(201)).body;
  expect(result.state).toBe('service');
  expect((await send().expect(200)).body.ticketId).toBe(result.ticketId);
  expect(await db.select().from(serviceTickets)).toMatchObject([{ customerId: client.id, id: result.ticketId }]);
  expect(await db.select().from(leads)).toHaveLength(1);
  expect((await db.select().from(customers).where(eq(customers.id, client.id)))[0].source).toBeNull();
  expect(JSON.stringify(await db.select().from(timelineEvents))).not.toContain('The amplifier stopped working.');
});

it('enforces CRM edit, read and write scopes and separate service authority over MCP, REST and direct routes', async () => {
  const { mint } = await botTokens('Authorized fixture', 'project_manager');
  const read = await mint(['crm:read']),
    write = await mint(['crm:write']),
    combined = await mint(['crm:write', 'service:write']);
  const field = await (await botTokens('Field fixture', 'technician')).mint(['crm:write']);
  const names = async (token: string) => (await listTools(token)).map((t) => t.name);
  expect(await names(read)).toEqual(
    expect.arrayContaining(['crm_inquiry_status', 'crm_list_inquiries', 'crm_get_inquiry']),
  );
  expect(await names(read)).not.toContain('crm_capture_inquiry');
  expect(await names(field)).not.toContain('crm_list_inquiries');
  expect(await names(write)).toEqual(expect.arrayContaining(['crm_capture_inquiry', 'crm_review_inquiry']));
  await request(app)
    .get(api)
    .set('Authorization', 'Bearer ' + field)
    .expect(403);
  await tool(field, 'list_inquiries').expect(403);
  await tool(read, 'capture_inquiry', form).expect(403);
  await tool(write, 'capture_inquiry', { ...form, facts: { ...form.facts, automaticRejection: true } }).expect(400);
  await tool(write, 'capture_inquiry', { ...form, facts: { message: 'password: private' } }).expect(400);
  const [client] = await db.insert(customers).values({ displayName: 'Client', phone }).returning();
  const captured = (
    await tool(write, 'capture_inquiry', {
      channel: 'text',
      sourceId: 'text1',
      receivedAt,
      facts: { phone, message: 'Private service request' },
    }).expect(200)
  ).body.result;
  expect(captured.state).toBe('review');
  const detail = (await tool(read, 'get_inquiry', { inquiryId: captured.id })).body.result;
  const route = { decision: 'service', customerId: client.id, inquiryId: captured.id, version: detail.version };
  await tool(write, 'review_inquiry', route).expect(403);
  const result = (await tool(combined, 'review_inquiry', route).expect(200)).body.result;
  expect(result.ticketId).toBeTruthy();
  expect((await tool(read, 'get_inquiry', { inquiryId: captured.id })).body.result.ticketId).toBeNull();
  expect((await tool(read, 'list_inquiries', { state: 'all', sourceId: 'text1' })).body.result.items[0].state).toBe(
    'service',
  );
  expect(JSON.stringify(await db.select().from(auditLog))).not.toContain('Private service request');
});

it('requires review of changed contact details, competing scopes and an unqualified second address', async () => {
  const a = await admin();
  const [person] = await db.insert(customers).values({ email, phone, displayName: 'Taylor Reed' }).returning();
  await db.insert(leads).values({ customerId: person.id, title: 'Home theater' });
  for (const [sourceId, facts] of [
    ['phone-changed', { email, phone: '2675550103' }],
    ['email-changed', { email: 'changed@client.test', phone }],
    ['separate-work', { email, work: 'New outdoor network' }],
    ['second-site', { email, message: 'Please call about my other house.' }],
    ['mixed', { email, message: 'Can you quote a new home? I also need a repair.' }],
  ] as const) {
    const result = (await a.post(api).send({ channel: 'email', sourceId, receivedAt, facts }).expect(201)).body;
    expect(result.state).toBe('review');
    expect(result.leadId).toBeNull();
  }
  expect(await db.select().from(leads)).toHaveLength(1);
  expect(await db.select().from(serviceTickets)).toHaveLength(0);
  expect(await db.select().from(customers)).toMatchObject([{ phone, email }]);
});

it('does not treat an assigned client help request as a sales follow-up or lose the estimate on a real second lead', async () => {
  const a = await admin();
  const [person] = await db.insert(customers).values({ email, phone, displayName: 'Taylor Reed' }).returning();
  const [lead] = await db.insert(leads).values({ customerId: person.id, title: 'Kitchen' }).returning();
  const help = (
    await a
      .post(api)
      .send({ channel: 'text', sourceId: 'support-now', receivedAt, facts: { phone, message: 'Our network is down.' } })
      .expect(201)
  ).body;
  expect(help.state).toBe('service');
  const work = (
    await a
      .post(api)
      .send({
        channel: 'website',
        sourceId: 'other-job',
        receivedAt,
        facts: { email, intent: 'unknown', work: 'New office', estimatedValueCents: 123400 },
      })
      .expect(201)
  ).body;
  expect(work.state).toBe('review');
  const detail = (await a.get(api + '/' + work.id)).body;
  const created = (
    await a
      .post(api + '/' + work.id + '/review')
      .send({ version: detail.version, decision: 'new_lead', customerId: person.id })
      .expect(200)
  ).body;
  expect(created.leadId).not.toBe(lead.id);
  expect(await db.select().from(leads).where(eq(leads.id, created.leadId))).toMatchObject([
    { estimatedValueCents: 123400 },
  ]);
  expect(await db.select().from(customers)).toHaveLength(1);
});

it('shows active job context and links an existing project update only after confirming its owner and property', async () => {
  const a = await admin();
  const [person] = await db.insert(customers).values({ email, phone, displayName: 'Taylor Reed' }).returning();
  const [property] = await db
    .insert(properties)
    .values({ customerId: person.id, address1: '10 Sample Road' })
    .returning();
  const [job] = await db
    .insert(projects)
    .values({ customerId: person.id, propertyId: property.id, name: 'Theater fit-out', number: 'P-101' })
    .returning();
  const result = (
    await a
      .post(api)
      .send({
        channel: 'email',
        sourceId: 'active',
        receivedAt,
        facts: { email, projectRef: 'P-101', address1: '10 Sample Road', message: 'New drawings for the contractor.' },
      })
      .expect(201)
  ).body;
  expect(result.state).toBe('review');
  const detail = (await a.get(api + '/' + result.id)).body;
  expect(detail.candidates[0].projects).toMatchObject([{ id: job.id, number: 'P-101' }]);
  const decision = { decision: 'project', customerId: person.id, projectId: job.id, version: detail.version };
  await a
    .post(api + '/' + detail.id + '/review')
    .send({ ...decision, projectId: randomUUID() })
    .expect(400);
  await a
    .post(api + '/' + detail.id + '/review')
    .send(decision)
    .expect(200);
  expect((await a.get(api + '?state=all&projectId=' + job.id)).body.items).toMatchObject([
    { state: 'project', projectId: job.id },
  ]);
  expect(await db.select().from(timelineEvents)).toMatchObject([
    { customerId: person.id, projectId: job.id, body: null },
  ]);
  expect(await db.select().from(leads)).toHaveLength(0);
});

it('carries one callback and all three originals through Today, invalidates stale decisions and clears the booked inquiry', async () => {
  const a = await admin();
  const leadId = (await a.post(api).send(form).expect(201)).body.leadId;
  const queue = async () => (await a.get('/api/crm/calls').expect(200)).body;
  const [first] = (await queue()).items;
  expect(first.call.sources).toHaveLength(1);
  const path = '/api/crm/leads/' + leadId + '/call';
  await a.post(api).send({ channel:'email', sourceId:'message2', receivedAt, facts:{email,message:'Same work.'} }).expect(201);
  await a.post(api).send({ channel:'missed_call', sourceId:'call2', receivedAt, facts:{phone} }).expect(201);
  await a.post(path).send({ requestId:randomUUID(), expectedVersion:first.call.version, outcome:'pass' }).expect(409);
  const next = (await a.get('/api/today').expect(200)).body.cards.find((c:{id:string})=>c.id==='calls-to-make');
  expect(next.count).toBe(1);
  expect(next.items[0].call.sources).toHaveLength(3);
  expect(new Set(next.items[0].call.sources.map((s:{href:string})=>s.href)).size).toBe(3);
  await a.post(path).send({ requestId:randomUUID(), expectedVersion:next.items[0].call.version, outcome:'no_answer' }).expect(200);
  const stillDue = await queue();
  expect(stillDue.count).toBe(1);
  expect(stillDue.items[0].call.lastOutcome.outcome).toBe('no_answer');
  await a.post(path).send({ requestId:randomUUID(), expectedVersion:stillDue.items[0].call.version, outcome:'booked' }).expect(200);
  expect((await queue()).count).toBe(0);
  expect(await db.select().from(leads)).toHaveLength(1);
  expect(await db.select().from(salesInquiries)).toHaveLength(3);
});

it('can match a named form after a nameless email and a preceding missed call without replacing client data', async () => {
  const a = await admin();
  const call = (
    await a.post(api).send({ channel: 'missed_call', sourceId: 'first-call', receivedAt, facts: { phone } }).expect(201)
  ).body;
  const initial = (
    await a
      .post(api)
      .send({
        channel: 'email',
        sourceId: 'first-email',
        receivedAt,
        facts: { email, message: 'Consultation request' },
      })
      .expect(201)
  ).body;
  const website = (
    await a
      .post(api)
      .send({ channel: 'website', sourceId: 'late-form', receivedAt, facts: { email, phone, name: 'Taylor Reed' } })
      .expect(201)
  ).body;
  expect(website.leadId).toBe(initial.leadId);
  expect((await a.get(api + '/' + call.id)).body.leadId).toBe(initial.leadId);
  expect(await db.select().from(customers)).toMatchObject([
    { displayName: 'Taylor Reed', phone, email, source: 'lead' },
  ]);
  expect(await db.select().from(leads)).toHaveLength(1);
});
