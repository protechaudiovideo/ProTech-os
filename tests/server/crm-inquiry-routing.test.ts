import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import {
  auditLog,
  contacts,
  customers,
  leads,
  properties,
  salesInquiries,
  serviceSites,
  serviceTickets,
  timelineEvents,
} from '@shared/schema';
import type { InquiryChannel, InquiryFacts } from '@shared/inquiries';
import { setProposalsContext } from '../../server/proposals';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens } from './projects/bot-tools';

const api = '/api/crm/inquiries';
const email = 'synthetic@fixture.test';
const phone = '2675550181';
const client = { displayName: 'Case Fixture', email, phone };
const receivedAt = new Date(Date.now() - 60_000).toISOString();
let admin: Awaited<ReturnType<typeof loggedIn>>;
beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
  const owner = await createUser({ role: 'admin', email: 'inbox@fixture.test' });
  admin = await loggedIn(owner.email);
});
const receive = async (channel: InquiryChannel, facts: InquiryFacts, at = receivedAt) =>
  (await admin.post(api).send({ channel, sourceId: randomUUID(), receivedAt: at, facts }).expect(201)).body;
const detail = async (id: string, extra?: string) =>
  (await admin.get(api + '/' + id + (extra ? '?customerId=' + extra : '')).expect(200)).body;
const tool = async (token: string, name: string, body: object) =>
  (
    await request(app)
      .post('/api/agent/tools/crm_' + name)
      .set('Authorization', 'Bearer ' + token)
      .send(body)
      .expect(200)
  ).body.result;

it('uses accepted-client status even when the original source is still lead and keeps a prospect out of automatic service', async () => {
  const initial = await receive('website', { name: client.displayName, phone, email, message: 'Lighting quote' });
  expect((await receive('text', { phone, message: 'Our TV is broken.' })).state).toBe('review');
  const [call] = (await admin.get('/api/crm/calls').expect(200)).body.items;
  const booked = (
    await admin
      .post('/api/crm/leads/' + initial.leadId + '/call')
      .send({ requestId: randomUUID(), expectedVersion: call.call.version, outcome: 'booked' })
      .expect(200)
  ).body;
  const workspace = (await admin.get('/api/proposals/workspace').expect(200)).body;
  const quote = (
    await admin
      .post('/api/proposals/workspace')
      .send({
        command: { type: 'quote.create', opportunityId: booked.opportunityId },
        revision: workspace.revision,
      })
      .expect(200)
  ).body.selectedId;
  await db.execute(sql`update proposals.quotes set status='accepted' where id=${quote}`);
  const service = await receive('text', { phone, message: 'Our TV is broken.' });
  expect(service).toMatchObject({ state: 'service', customerId: initial.customerId, leadId: null });
  expect(await db.select().from(customers)).toMatchObject([{ id: initial.customerId, source: 'lead' }]);
  expect(await db.select().from(serviceTickets)).toMatchObject([
    { id: service.ticketId, customerId: initial.customerId },
  ]);
  expect((await admin.get('/api/crm/calls')).body.count).toBe(0);
});

it('routes installed faults, holds uncertain or mixed help and preserves a client’s new work as sales', async () => {
  const [known] = await db.insert(customers).values(client).returning();
  const work = await receive('website', { email, message: 'I need help with a new lighting project and an estimate.' });
  expect(work).toMatchObject({ state: 'lead', customerId: known.id });
  for (const message of ['Our TV is broken and Wi-Fi keeps dropping.', 'The system keeps cutting out.']) {
    const support = await receive('website', { email, message });
    expect(support).toMatchObject({ state: 'service', leadId: null, customerId: known.id });
  }
  for (const message of ['I need help.', 'Help with Wi-Fi', 'My TV is broken. Can I get a quote for new speakers?']) {
    const uncertain = await receive('text', { message, phone });
    expect(uncertain).toMatchObject({ state: 'review', leadId: null, ticketId: null });
  }
  expect(await db.select().from(serviceTickets)).toHaveLength(2);
  expect(await db.select().from(leads)).toMatchObject([{ id: work.leadId, customerId: known.id }]);
});

it('groups matching fresh support originals on one open ticket, with separate device, old and resolved cases kept apart', async () => {
  await db.insert(customers).values(client);
  const issue = 'The den amplifier stopped working.';
  const [mail, text] = await Promise.all([
    receive('email', { email, message: 'Service request\n\n' + issue }),
    receive('text', { phone, message: 'THE DEN AMPLIFIER STOPPED WORKING!' }),
  ]);
  expect(mail.state).toBe('service');
  expect(mail.ticketId).toBeTruthy();
  expect(text.ticketId).toBe(mail.ticketId);
  expect((await detail(mail.id)).related).toHaveLength(2);
  expect(await db.select().from(serviceTickets)).toHaveLength(1);
  expect(await db.select().from(timelineEvents)).toHaveLength(1);
  expect(JSON.stringify(await db.select().from(auditLog))).not.toContain(issue);
  const other = await receive('text', { phone, message: 'The patio camera is offline.' });
  expect(other.ticketId).not.toBe(mail.ticketId);
  const older = await receive('text', { phone, message: issue }, new Date(Date.now() - 5 * 86_400_000).toISOString());
  expect(older.ticketId).not.toBe(mail.ticketId);
  await db
    .update(serviceTickets)
    .set({ status: 'resolved', resolvedAt: new Date() })
    .where(eq(serviceTickets.id, mail.ticketId));
  const reopened = await receive('missed_call', { phone, message: issue });
  expect(reopened.ticketId).not.toBe(mail.ticketId);
  expect(await db.select().from(serviceTickets)).toHaveLength(4);
});

it('respects service scope on repeats and never links across clients even for the same fault', async () => {
  const [known, other] = await db
    .insert(customers)
    .values([client, { displayName: 'Other Fixture', phone: '2675550182' }])
    .returning();
  const { mint } = await botTokens('Fixture PM', 'project_manager');
  const crm = await mint(['crm:write']);
  const both = await mint(['crm:write', 'service:write']);
  const issue = 'The living room TV is broken.';
  const original = await receive('email', { email, message: issue });
  const separate = await receive('text', { phone: other.phone!, message: issue });
  expect(separate.ticketId).not.toBe(original.ticketId);
  const repeated = await tool(crm, 'capture_inquiry', {
    channel: 'text',
    sourceId: 'same',
    receivedAt,
    facts: { phone, message: issue },
  });
  expect(repeated).toMatchObject({ state: 'review', ticketId: null });
  const choices = await detail(repeated.id, other.id);
  await admin
    .post(api + '/' + repeated.id + '/review')
    .send({ decision: 'service', customerId: other.id, version: choices.version })
    .expect(400);
  const current = await tool(both, 'get_inquiry', { inquiryId: repeated.id });
  const linked = await tool(both, 'review_inquiry', {
    inquiryId: repeated.id,
    version: current.version,
    decision: 'service',
    customerId: known.id,
  });
  expect(linked.ticketId).toBe(original.ticketId);
  expect(await tool(crm, 'get_inquiry', { inquiryId: original.id })).toMatchObject({ ticketId: null, related: [] });
  expect((await tool(both, 'get_inquiry', { inquiryId: original.id })).related).toHaveLength(2);
  expect(await db.select().from(serviceTickets)).toHaveLength(2);
});

it('separates identical issues at different service sites, holds uncertain identities and rejects an incompatible ZIP', async () => {
  const [known] = await db.insert(customers).values(client).returning();
  const [home, office] = await db
    .insert(properties)
    .values([
      { customerId: known.id, address1: '1 Sample Street', postalCode: '19003' },
      { customerId: known.id, address1: '2 Sample Street', postalCode: '19004' },
    ])
    .returning();
  const sites = await db
    .insert(serviceSites)
    .values(
      [home, office].map((p) => ({
        customerId: known.id,
        name: p.address1!,
        propertyId: p.id,
      })),
    )
    .returning();
  await db.insert(contacts).values({ customerId: known.id, name: 'Team Fixture', email: 'team@fixture.test' });
  const message = 'The TV is broken.';
  const first = await receive('text', { phone, address1: '1 Sample St', message });
  const other = await receive('email', {
    name: 'Team Fixture',
    email: 'team@fixture.test',
    address1: office.address1!,
    message,
  });
  expect(first.ticketId).toBeTruthy();
  expect(other.ticketId).toBeTruthy();
  expect(first.ticketId).not.toBe(other.ticketId);
  expect((await receive('email', { email, address1: home.address1!, message })).ticketId).toBe(first.ticketId);
  const wrongName = await receive('website', { name: 'Unknown Fixture', email, address1: office.address1!, message });
  expect(wrongName.state).toBe('review');
  const unclear = await receive('website', { email, postalCode: '19003', message });
  expect(unclear.state).toBe('review');
  const path = api + '/' + unclear.id + '/review';
  const decision = { version: (await detail(unclear.id)).version, decision: 'service', customerId: known.id };
  await admin
    .post(path)
    .send({ ...decision, propertyId: office.id })
    .expect(400);
  expect(
    (
      await admin
        .post(path)
        .send({ ...decision, propertyId: home.id })
        .expect(200)
    ).body.ticketId,
  ).toBe(first.ticketId);
  expect((await db.select().from(serviceTickets)).map((t) => t.siteId).sort()).toEqual(sites.map((s) => s.id).sort());
  expect(await db.select().from(leads)).toHaveLength(0);
});

it('compares the actual written site and scope while preserving one callback for corroborating messages', async () => {
  const inquiry = { email, phone, postalCode: '19003', message: 'Lighting quote for 10 Sample Road.' };
  const form = await receive('website', inquiry);
  const repeat = await receive('website', inquiry);
  const mail = await receive('email', { email, message: 'Following up about lighting at 10 Sample Rd.' });
  const missed = await receive('missed_call', { phone });
  for (const item of [repeat, mail, missed]) expect(item.leadId).toBe(form.leadId);
  const conflicts = [
    await receive('website', { ...inquiry, message: 'Lighting quote for 20 Sample Road.' }),
    await receive('email', { email, message: 'Lighting at 20 Sample Road.' }),
    await receive('email', { email, message: 'An estimate for a theater at 10 Sample Rd.' }),
    await receive('website', { ...inquiry, message: 'Outdoor lighting at the pavilion.' }),
    await receive('text', { phone, message: 'Can you quote a network?' }),
  ];
  for (const item of conflicts) expect(item).toMatchObject({ state: 'review', leadId: null });
  expect((await detail(form.id)).related).toHaveLength(4);
  expect(await db.select().from(salesInquiries)).toHaveLength(9);
  expect((await admin.get('/api/crm/calls')).body.count).toBe(1);
  expect(await db.select().from(leads)).toHaveLength(1);
});
