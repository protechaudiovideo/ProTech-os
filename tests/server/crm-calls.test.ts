import { randomUUID } from 'node:crypto';
import { eq, isNull, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { auditLog, customers, followUps, leadCallOutcomes, leads, notifications, projects, properties, timelineEvents } from '@shared/schema';
import { easternDate, type TodayCard, type TodayCardItem } from '@shared/today';
import { dialNumber } from '../../server/crm/call-queue';
import { matchCustomer } from '../../server/crm/matching';
import { remindFollowUps } from '../../server/crm/pipeline';
import { linkBookedLead } from '../../server/proposals/os/booked-site';
import { setProposalsContext } from '../../server/proposals';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens, listTools } from './projects/bot-tools';

const today = easternDate();
const next = easternDate(new Date(Date.now() + 7 * 864e5));
const past = easternDate(new Date(Date.now() - 7 * 864e5));
let admin: Awaited<ReturnType<typeof loggedIn>>;
let adminId: string;
afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
  const owner = await createUser({ role: 'admin', email: 'sales@example.test' });
  adminId = owner.id;
  admin = await loggedIn(owner.email);
});

const getCalls = async (params = '') => (await admin.get('/api/crm/calls' + params).expect(200)).body.items as TodayCardItem[];
const create = async (title = 'Lighting', extra = {}) => (await admin.post('/api/crm/leads').send({
  title, newCustomer: { displayName: 'Sales fixture' }, ...extra,
}).expect(201)).body as typeof leads.$inferSelect;
const review = async (id: string) => ({
  requestId: randomUUID(),
  expectedVersion: (await getCalls('?leadId=' + id))[0].call!.version,
});
const record = (id: string, body: object) => admin.post(`/api/crm/leads/${id}/call`).send(body);
const tool = (token: string, name: string, args: object = {}) =>
  request(app).post('/api/agent/tools/' + name).set('Authorization', 'Bearer ' + token).send(args);

it('lists overdue, due and unscheduled leads once each, then ranks known scope while retaining unknowns', async () => {
  const late = await create('Promised call', { followUp: { dueOn: past, note: 'After lunch' } });
  await db.insert(followUps).values({ leadId: late.id, dueOn: today });
  const due = await create('Due', { ownerUserId: null, followUp: { dueOn: today } });
  const unknown = await create('Check coverage', { ownerUserId: null, newCustomer: { displayName: 'Unassigned', phone: '(215) 555-0100' } });
  const priority = await create('New home network and lighting', { source: 'Builder referral', notes: 'Plans requested. Drywall next week.' });
  const future = await create('Future', { followUp: { dueOn: next } });
  const done = await create('Completed reminder', { stage: 'discovery_call' });
  await db.insert(followUps).values({ leadId: done.id, dueOn: past, doneAt: new Date() });
  await create('Visited', { stage: 'site_consultation' });
  const lost = await create('Passed', { followUp: { dueOn: past } });
  await admin.patch('/api/crm/leads/' + lost.id).send({ status: 'lost' }).expect(200);
  const all = await getCalls();
  expect(all.map(row => row.id)).toEqual([late.id, due.id, priority.id, unknown.id, done.id]);
  expect(all[0].call!.reminders).toHaveLength(2);
  expect(all[2].call!.reasons.join(' ')).toContain('plans');
  expect(all[3]).toMatchObject({ subtitle: expect.stringContaining('Check last contact'), call: { owner: null, phone: '2155550100' } });
  expect((await getCalls('?scope=scheduled')).map(i => i.id)).toEqual([future.id]);
  expect((await getCalls('?limit=2&offset=2')).map(i => i.id)).toEqual([priority.id, unknown.id]);
  const card = (await admin.get('/api/today').expect(200)).body.cards.find((c: TodayCard) => c.id === 'calls-to-make');
  expect(card).toMatchObject({ count: 5, callCounts: { overdue: 1, dueToday: 1, unassigned: 2, missingNextStep: 3 } });
  expect(card.items.map((i: TodayCardItem) => i.id)).toEqual(all.slice(0, 4).map(i => i.id));
  expect(dialNumber('101*123#')).toBeNull();
  expect(dialNumber('+1 (215) 555-0110 ext 32')).toBe('+12155550110');
});

it('records a no-answer once under concurrent retries, stays due, and holds a retry until its Eastern date', async () => {
  const lead = await create('Return call', { ownerUserId: null, followUp: { dueOn: past } });
  const input = { ...await review(lead.id), outcome: 'no_answer', note: 'Left a voicemail' };
  const results = await Promise.all([record(lead.id, input), record(lead.id, input)]);
  expect(results.map(r => r.status)).toEqual([200, 200]);
  expect(results.map(r => r.body.replayed).sort()).toEqual([false, true]);
  const [item] = await getCalls();
  expect(item).toMatchObject({ id: lead.id, call: { lastOutcome: { outcome: 'no_answer' }, dueOn: today } });
  expect((await db.select().from(followUps).where(isNull(followUps.doneAt)))).toMatchObject([{ leadId: lead.id, assigneeUserId: adminId }]);
  expect(await db.select().from(timelineEvents).where(eq(timelineEvents.module, 'crm.calls'))).toMatchObject([{ kind: 'lead', actorUserId: adminId }]);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'lead.call_recorded'))).toHaveLength(1);
  await record(lead.id, { ...input, outcome: 'booked' }).expect(409);
  await record(lead.id, { ...input, requestId: randomUUID() }).expect(409);
  const later = { ...await review(lead.id), outcome: 'call_later' };
  await record(lead.id, later).expect(400);
  await record(lead.id, { ...later, retryOn: past }).expect(400);
  await record(lead.id, { ...later, retryOn: '2027-02-29' }).expect(400);
  await record(lead.id, { ...later, retryOn: next }).expect(200);
  expect(await getCalls()).toHaveLength(0);
  expect(await getCalls('?scope=scheduled')).toMatchObject([{ id: lead.id, call: { dueOn: next } }]);
  expect(await remindFollowUps(db, today)).toBe(0);
  expect(await remindFollowUps(db, next)).toBe(1);
  expect(await remindFollowUps(db, next)).toBe(0);
});

it('rejects changes after a reminder edit and preserves a different future task when waiting for a reply', async () => {
  const lead = await create('Next steps', { followUp: { dueOn: today } });
  const stale = await review(lead.id);
  const [follow] = await db.select().from(followUps);
  await admin.patch('/api/crm/follow-ups/' + follow.id).send({ note: 'Ask about access' }).expect(200);
  await record(lead.id, { ...stale, outcome: 'pass' }).expect(409);
  await db.insert(followUps).values({ leadId: lead.id, dueOn: next, note: 'Review plans' });
  await record(lead.id, { ...await review(lead.id), outcome: 'waiting', retryOn: next }).expect(200);
  expect(await getCalls()).toHaveLength(0);
  expect((await getCalls('?scope=all'))[0].call!.reminders).toHaveLength(2);
  expect(await db.select().from(leads)).toMatchObject([{ status: 'open' }]);
  expect(await db.select().from(notifications)).toHaveLength(0);
});

it('keeps a lead searchable but outside Clients until acceptance and keeps a returning client on a new inquiry', async () => {
  const lead = await create('Living room', { newCustomer: { displayName: 'Sales fixture', email: 'inquiry@example.test' } });
  const regular = (await admin.post('/api/crm/customers').send({ displayName: 'Existing client' }).expect(201)).body;
  await admin.post('/api/crm/leads').send({ customerId: regular.id, title: 'Another home' }).expect(201);
  const directory = async () => (await admin.get('/api/crm/customers?alphabet=1').expect(200)).body;
  expect((await directory()).items).toMatchObject([{ id: regular.id }]);
  expect((await admin.get('/api/crm/customers?q=Sales').expect(200)).body.items).toMatchObject([{ id: lead.customerId, isClient: false }]);
  expect((await admin.get('/api/crm/customers?directory=all&alphabet=1').expect(200)).body.total).toBe(2);
  expect(await matchCustomer(db, { email: 'inquiry@example.test' })).toMatchObject({ status: 'matched', customerId: lead.customerId });
  await admin.post('/api/crm/leads').send({ newCustomer: { displayName: 'Another name', email: 'INQUIRY@example.test' }, title: 'Duplicate' }).expect(409);
  const booking = { ...await review(lead.id), outcome: 'booked', visitOn: next };
  const [a, b] = await Promise.all([record(lead.id, booking), record(lead.id, booking)]);
  expect(a.status, a.text).toBe(200);
  expect(b.status, b.text).toBe(200);
  expect(a.body.opportunityId).toEqual(b.body.opportunityId);
  expect(await getCalls()).toHaveLength(1);
  expect((await directory()).items).toHaveLength(1);
  const workspace = (await admin.get('/api/proposals/workspace').expect(200)).body;
  expect(workspace.clients).toHaveLength(1);
  expect(workspace.opportunities).toMatchObject([{ id: a.body.opportunityId, name: lead.title, stage: 'discovery', targetDate: '', visitOn: next, siteAddress: '' }]);
  expect(workspace.quotes).toHaveLength(0);
  const quote = (await admin.post('/api/proposals/workspace').send({
    command: { type: 'quote.create', opportunityId: a.body.opportunityId }, revision: workspace.revision,
  }).expect(200)).body.selectedId;
  expect((await directory()).total).toBe(1);
  await db.execute(sql`update proposals.quotes set status='accepted' where id=${quote}`);
  expect((await directory()).items).toMatchObject([{ id: regular.id }, { id: lead.customerId, isClient: true }]);
  expect(await db.select().from(customers)).toHaveLength(2);
  expect(await db.select().from(projects)).toHaveLength(0);
});

it('creates distinct opportunities for separate inquiries and preserves one linked contact across properties', async () => {
  const [customer, other] = await db.insert(customers).values([{ displayName: 'Site fixture' }, { displayName: 'Other' }]).returning();
  const [a, b] = await db.insert(properties).values(['1 Main St', '2 Spring St'].map(address1 => ({ customerId: customer.id, address1 }))).returning();
  await admin.post('/api/crm/leads').send({ title: 'Mismatched site', customerId: other.id, propertyId: a.id }).expect(400);
  for (const propertyId of [a.id, b.id, b.id]) {
    const lead = (await admin.post('/api/crm/leads').send({ title: 'Coverage', customerId: customer.id, propertyId }).expect(201)).body;
    await record(lead.id, { ...await review(lead.id), outcome: 'booked' }).expect(200);
  }
  const ws = (await admin.get('/api/proposals/workspace').expect(200)).body;
  expect(ws.clients).toHaveLength(1);
  expect(ws.opportunities).toHaveLength(3);
  expect(ws.opportunities.filter((x: { siteAddress: string }) => x.siteAddress === b.address1)).toHaveLength(2);
  expect(await getCalls()).toEqual([]);
});

it('keeps Pass a deliberate owner choice, and hides removed records and unassigned contacts from other staff', async () => {
  const unassigned = await create('Unassigned', { ownerUserId: null });
  const pm = await createUser({ role: 'project_manager', email: 'pm@example.test' });
  const tech = await createUser({ role: 'technician', email: 'tech@example.test' });
  const mine = await create('Assigned', { ownerUserId: pm.id, followUp: { dueOn: today } });
  const staff = await loggedIn(pm.email);
  expect((await staff.get('/api/crm/calls').expect(200)).body.items).toMatchObject([{ id: mine.id }]);
  await (await loggedIn(tech.email)).get('/api/crm/calls').expect(403);
  const decision = { ...await review(mine.id), outcome: 'pass' };
  await staff.post(`/api/crm/leads/${mine.id}/call`).send(decision).expect(403);
  await record(mine.id, decision).expect(200);
  expect(await db.select().from(leads).where(eq(leads.id, mine.id))).toMatchObject([{ status: 'lost' }]);
  await db.update(customers).set({ removedAt: new Date() }).where(eq(customers.id, unassigned.customerId!));
  expect(await getCalls()).toHaveLength(0);
  expect(await db.select().from(notifications)).toHaveLength(0);
  expect(await remindFollowUps(db)).toBe(0);
});

it('enforces discovery and scope across MCP, Today and the action API, with booking and strict input checks', async () => {
  const { mint } = await botTokens('Sales fixture', 'admin');
  const reader = await mint(['core:read', 'crm:read']);
  const writer = await mint(['crm:write']);
  const both = await mint(['crm:write', 'proposals:write']);
  const tech = await (await botTokens('Field fixture', 'technician')).mint(['core:read', 'crm:write']);
  expect((await listTools(reader)).map(t => t.name)).toContain('crm_calls');
  expect((await listTools(reader)).map(t => t.name)).not.toContain('crm_record_call');
  expect((await listTools(both)).map(t => t.name)).toContain('crm_record_call');
  expect((await listTools(tech)).map(t => t.name)).not.toContain('crm_calls');
  const lead = (await tool(writer, 'crm_create_lead', { title: 'Fixture lead', newCustomer: { displayName: 'Sales fixture' }, ownerUserId: null }).expect(200)).body.result;
  const args = { cards: ['calls-to-make'] };
  await tool(tech, 'core_today', args).expect(403);
  await tool(await mint(['core:read']), 'core_today', args).expect(403);
  const calls = (await tool(reader, 'core_today', args).expect(200)).body.result;
  expect(calls.cards[0].items).toMatchObject([{ id: lead.id, call: { owner: null, allowedOutcomes: [] } }]);
  const booking = { leadId: lead.id, requestId: randomUUID(), outcome: 'booked', expectedVersion: calls.cards[0].items[0].call.version };
  await tool(reader, 'crm_record_call', booking).expect(403);
  await tool(writer, 'crm_record_call', booking).expect(403);
  await tool(both, 'crm_record_call', { ...booking, send: true }).expect(400);
  await tool(both, 'crm_record_call', { ...booking, outcome: 'pass' }).expect(400);
  expect((await tool(reader, 'crm_search_customers', { query: 'Sales', directory: 'clients' })).body.result).toEqual([]);
  expect((await tool(reader, 'crm_search_customers', { query: 'Sales' })).body.result).toMatchObject([{ id: lead.customerId, isClient: false }]);
  await tool(both, 'crm_record_call', booking).expect(200);
  expect((await tool(reader, 'crm_calls').expect(200)).body.result.items).toEqual([]);
  expect(await db.select().from(leadCallOutcomes)).toHaveLength(1);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'lead.call_recorded'))).toMatchObject([{ actorKind: 'bot' }]);
});

it('fails closed for Pass with multiple administrators and only accepts the configured human owner', async () => {
  const lead = await create();
  const other = await createUser({ role: 'admin', email: 'another@example.test' });
  const second = await loggedIn(other.email);
  const decision = { ...await review(lead.id), outcome: 'pass' };
  expect((await getCalls())[0].call!.allowedOutcomes).not.toContain('pass');
  await record(lead.id, decision).expect(403);
  vi.stubEnv('PROTECH_OWNER_USER_ID', adminId);
  expect((await getCalls())[0].call!.allowedOutcomes).toContain('pass');
  await second.post(`/api/crm/leads/${lead.id}/call`).send(decision).expect(403);
  await record(lead.id, decision).expect(200);
});

it('preserves imported customers with no jobs and reuses an explicitly linked active opportunity on a re-opened inquiry', async () => {
  const [imported] = await db.insert(customers).values({ displayName: 'Imported contact', source: 'dtools', dtoolsId: 'test-1' }).returning();
  const lead = (await admin.post('/api/crm/leads').send({ customerId: imported.id, title: 'Site work' }).expect(201)).body;
  const first = (await record(lead.id, { ...await review(lead.id), outcome: 'booked' }).expect(200)).body;
  await admin.patch('/api/crm/leads/' + lead.id).send({ stage: 'lead' }).expect(200);
  const repeat = { ...await review(lead.id), outcome: 'booked' };
  expect((await getCalls('?leadId=' + lead.id))[0].call!.bookingReview).toBe('Check open opportunity');
  await record(lead.id, repeat).expect(409);
  const repeated = (await record(lead.id, { ...repeat, bookingReviewed: true }).expect(200)).body;
  expect(repeated.opportunityId).toBe(first.opportunityId);
  expect((await admin.get('/api/proposals/workspace').expect(200)).body.opportunities).toHaveLength(1);
  expect((await admin.get('/api/crm/customers').expect(200)).body.items).toMatchObject([{ id: imported.id, isClient: true }]);
});

it('refuses concurrent contact duplicates even when the same phone is formatted differently', async () => {
  const results = await Promise.all(['(215) 555-0155', '+1 215 555 0155'].map(phone => admin.post('/api/crm/leads').send({
    title: 'Sales intake', newCustomer: { displayName: 'Repeat call', phone },
  })));
  expect(results.map(r => r.status).sort()).toEqual([201, 409]);
  expect(await db.select().from(customers)).toHaveLength(1);
  expect(await getCalls()).toHaveLength(1);
});

it('reuses an older direct lead to job to opportunity link, never silently reopens won or lost work', async () => {
  const lead = await create('Earlier job');
  const visit = (await record(lead.id, { ...await review(lead.id), outcome: 'booked' }).expect(200)).body;
  const [job] = await db.insert(projects).values({ name: lead.title, customerId: lead.customerId, leadId: lead.id }).returning();
  // Reconstruct a legacy job link with no call receipts.
  await db.delete(leadCallOutcomes);
  await db.execute(sql`update proposals.opportunities set core_project_id=${job.id} where id=${visit.opportunityId}`);
  await admin.patch('/api/crm/leads/' + lead.id).send({ stage: 'lead' }).expect(200);
  const repeat = { ...await review(lead.id), outcome: 'booked' };
  expect((await getCalls('?leadId=' + lead.id))[0].call!.bookingReview).toBe('Check open opportunity');
  await record(lead.id, repeat).expect(409);
  const repeated = (await record(lead.id, { ...repeat, bookingReviewed: true }).expect(200)).body;
  expect(repeated.opportunityId).toBe(visit.opportunityId);
  await admin.patch('/api/crm/leads/' + lead.id).send({ stage: 'lead' }).expect(200);
  await db.execute(sql`update proposals.opportunities set stage='lost' where id=${visit.opportunityId}`);
  await record(lead.id, { ...await review(lead.id), outcome: 'booked' }).expect(409);
  expect((await admin.get('/api/proposals/workspace').expect(200)).body.opportunities).toHaveLength(1);
  expect(await getCalls()).toMatchObject([{ id: lead.id }]);
});

it('prevents Pipeline and agent rejection of inquiries while allowing client-confirmed later declines', async () => {
  const lead = await create('Open inquiry');
  const pm = await createUser({ role: 'project_manager', email: 'pm@example.test' });
  const staff = await loggedIn(pm.email);
  const { mint } = await botTokens('CRM fixture', 'admin');
  const token = await mint(['crm:write']);
  vi.stubEnv('PROTECH_OWNER_USER_ID', adminId);
  const path = '/api/crm/leads/' + lead.id;
  expect((await staff.get('/api/crm/leads').expect(200)).body).toMatchObject([{ id: lead.id, lossChoice: null }]);
  expect((await admin.get('/api/crm/leads').expect(200)).body).toMatchObject([{ id: lead.id, lossChoice: 'lost' }]);
  expect((await staff.get('/api/crm/customers/' + lead.customerId).expect(200)).body.leads).toMatchObject([{ id: lead.id, lossChoice: null }]);
  await staff.patch(path).send({ status: 'lost' }).expect(403);
  await staff.patch(path).send({ status: 'lost', stage: 'proposal', clientDeclined: true, closedReason: 'Pass' }).expect(403);
  await tool(token, 'crm_move_lead', { leadId: lead.id, status: 'lost' }).expect(400);
  await tool(token, 'crm_move_lead', { leadId: lead.id, status: 'lost', clientDeclined: true }).expect(400);
  expect(await getCalls()).toMatchObject([{ id: lead.id }]);
  await staff.patch(path).send({ stage: 'discovery_call' }).expect(200);
  await tool(token, 'crm_move_lead', { leadId: lead.id, stage: 'proposal' }).expect(200);
  expect((await staff.get('/api/crm/leads').expect(200)).body).toMatchObject([{ id: lead.id, lossChoice: 'client_declined' }]);
  await staff.patch(path).send({ status: 'lost', closedReason: 'Pass' }).expect(403);
  await staff.patch(path).send({ status: 'lost', clientDeclined: true }).expect(400);
  await staff.patch(path).send({ status: 'lost', clientDeclined: true, closedReason: 'Client confirmed by phone' }).expect(200);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'lead.updated'))).toMatchObject([
    { actorUserId: pm.id }, { actorKind: 'bot' }, { actorUserId: pm.id, after: { clientDeclined: true } },
  ]);
  expect(await db.select().from(timelineEvents).where(eq(timelineEvents.title, lead.title + ': client declined')))
    .toMatchObject([{ actorUserId: pm.id, body: 'Client confirmed by phone' }]);
});

it('carries one booked site through review, acceptance and handoff without affecting the other work at this address', async () => {
  const [contact] = await db.insert(customers).values({ displayName: 'Two properties', source: 'lead' }).returning();
  const [first, second] = await db.insert(properties).values([
    { customerId: contact.id, address1: '1 First Road', isBilling: true },
    { customerId: contact.id, address1: '2 Second Road', city: 'Testville', state: 'PA', postalCode: '19000' },
  ]).returning();
  const inquire = async (propertyId?: string) => (await admin.post('/api/crm/leads').send({
    title: 'Room audio', customerId: contact.id, propertyId,
  }).expect(201)).body.id as string;
  const book = async (id: string) => (await record(id, { ...await review(id), outcome: 'booked' }).expect(200)).body.opportunityId as string;
  const firstLead = await inquire(first.id);
  const firstOpp = await book(firstLead);
  const secondLead = await inquire(second.id);
  const secondOpp = await book(secondLead);
  const thirdLead = await inquire(second.id);
  const unknownOpp = await book(await inquire());
  const secondAddress = '2 Second Road, Testville, PA 19000';

  const workspace = async () => (await admin.get('/api/proposals/workspace').expect(200)).body;
  const command = async (command: object, status = 200) => (await admin.post('/api/proposals/workspace')
    .send({ command, revision: (await workspace()).revision }).expect(status)).body.selectedId as string;
  const ws = await workspace();
  expect(ws.clients).toMatchObject([{ address: first.address1 }]);
  expect(ws.opportunities).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: firstOpp, siteAddress: first.address1 }),
    expect.objectContaining({ id: secondOpp, siteAddress: secondAddress }),
    expect.objectContaining({ id: unknownOpp, siteAddress: '' }),
  ]));
  const { mint } = await botTokens('Review', 'admin');
  vi.stubEnv('PROTECH_OWNER_USER_ID', adminId);
  const scoped = await mint(['crm:read', 'proposals:read']);
  const proposalsOnly = await mint(['proposals:read']);
  const links = (await tool(scoped, 'proposals_workspace').expect(200)).body.result.opportunities;
  expect(links).toContainEqual(expect.objectContaining({ id: secondOpp, siteAddress: secondAddress }));
  const focused = (await tool(scoped, 'proposals_workspace', { opportunityId: secondOpp }).expect(200)).body.result;
  expect(focused.clients).toMatchObject([{ customerId: contact.id }]);
  expect(focused.opportunities).toMatchObject([{ id: secondOpp, siteAddress: secondAddress }]);
  const restricted = (await tool(proposalsOnly, 'proposals_workspace', { opportunityId: secondOpp }).expect(200)).body.result;
  expect(restricted.opportunities[0]).not.toHaveProperty('siteAddress');
  expect(restricted.clients[0]).not.toHaveProperty('customerId');
  const other = await command({ type: 'client.save', client: { name: 'Other client' } });
  await command({ type: 'opportunity.update', opportunityId: secondOpp, clientId: other }, 409);
  const quoteId = await command({ type: 'quote.create', opportunityId: secondOpp });
  await command({ type: 'quote.save', quoteId, patch: { lines: [
    { id: 'speaker', name: 'Ceiling speaker', quantity: 2, priceCents: 40000, location: 'Den' },
  ] } });
  const reviewQuote = async () => (await admin.get('/api/proposals/proposals?quoteId=' + quoteId).expect(200)).body.current;
  const current = await reviewQuote();
  expect(current.document.preparedFor.address).toBe(secondAddress);
  const published = (await admin.post('/api/proposals/proposals')
    .send({ quoteId, expectedFingerprint: current.fingerprint, action: 'present' }).expect(201)).body.publication;
  expect((await admin.get('/api/crm/customers?q=Two&directory=clients').expect(200)).body.items).toHaveLength(0);
  await admin.post('/api/proposals/proposals/' + published.id + '/accept').send({
    expectedFingerprint: current.fingerprint, approverName: 'Test client', acknowledgeOffline: true, note: 'Confirmed in person',
  }).expect(200);
  const [handoff] = (await db.execute(sql`select * from proposals.job_handoffs where quote_id=${quoteId}`)).rows;
  expect(handoff).toBeTruthy();
  expect(await db.select().from(projects)).toMatchObject([{
    id: handoff.core_project_id, customerId: contact.id, propertyId: second.id, leadId: secondLead,
  }]);
  expect((await db.execute(sql`select site_address from projects.projects where id=${handoff.materials_project_id}`)).rows)
    .toMatchObject([{ site_address: secondAddress }]);
  expect((await workspace()).projects).toMatchObject([{ accepted: { client: { address: secondAddress } } }]);
  expect((await admin.get('/api/crm/customers?q=Two&directory=clients').expect(200)).body.items)
    .toMatchObject([{ id: contact.id }]);
  expect((await tool(scoped, 'crm_get_customer', { customerId: contact.id }).expect(200)).body.result.projects)
    .toMatchObject([{ leadId: secondLead, propertyId: second.id }]);
  expect(await db.select().from(leads).where(eq(leads.id, secondLead))).toMatchObject([{ status: 'won', stage: 'project' }]);
  expect(await db.select().from(leads).where(eq(leads.id, firstLead))).toMatchObject([{ status: 'open', stage: 'site_consultation' }]);
  expect(await getCalls()).toMatchObject([{ id: thirdLead }]);
  await admin.post('/api/proposals/os/projects/' + handoff.project_id + '/handoff').send({}).expect(200);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'lead.booking_linked'))).toHaveLength(1);
  expect(await db.select().from(timelineEvents).where(eq(timelineEvents.sourceRef, 'accepted:' + handoff.project_id))).toHaveLength(1);
  await db.update(properties).set({ address1: 'Address edited later' }).where(eq(properties.id, second.id));
  expect((await workspace()).projects[0].accepted.client.address).toBe(secondAddress);
});

it('protects an existing conflicting job and a signed site that differs from an edited CRM property', async () => {
  const lead = await create('Existing job');
  const [site, other] = await db.insert(properties).values(['One Street', 'Other Street']
    .map(address1 => ({ customerId: lead.customerId!, address1 }))).returning();
  await admin.patch('/api/crm/leads/' + lead.id).send({ propertyId: site.id }).expect(200);
  const { opportunityId } = (await record(lead.id, { ...await review(lead.id), outcome: 'booked' }).expect(200)).body;
  const [job] = await db.insert(projects).values({ name: lead.title, customerId: lead.customerId, propertyId: other.id }).returning();
  const link = { tenantId: 'protech', projectId: 'proposal_job', jobId: job.id, opportunityId, customerId: lead.customerId, signedAddress: site.address1 };
  expect(await db.transaction(tx => linkBookedLead(tx, link))).toBe('conflict');
  expect(await db.select().from(projects)).toMatchObject([{ propertyId: other.id, leadId: null }]);
  await db.update(projects).set({ propertyId: null }).where(eq(projects.id, job.id));
  await db.update(properties).set({ address1: 'Changed after signature' }).where(eq(properties.id, site.id));
  expect(await db.transaction(tx => linkBookedLead(tx, link))).toBe('conflict');
  expect(await db.select().from(projects)).toMatchObject([{ propertyId: null, leadId: null }]);
  expect(await db.select().from(leads)).toMatchObject([{ status: 'open', stage: 'site_consultation' }]);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'lead.booking_conflict'))).toHaveLength(2);
});

it('keeps addresses, secrets and private conversation out of call, reminder and lead audits', async () => {
  const { mint } = await botTokens('Audit fixture', 'admin');
  const token = await mint(['crm:write', 'proposals:write']);
  const privateText = '201 Private Lane · fixture-access-code';
  const lead = (await tool(token, 'crm_create_lead', {
    title: privateText, source: 'private-referrer', notes: privateText,
    newCustomer: { displayName: 'Private name', email: 'private@example.test', phone: '2155550108' },
  }).expect(200)).body.result;
  const path = '/api/crm/leads/' + lead.id;
  await admin.patch(path).send({ notes: privateText + ' edited' }).expect(200);
  const follow = (await admin.post(path + '/follow-ups').send({ dueOn: today, note: privateText }).expect(201)).body;
  await admin.patch('/api/crm/follow-ups/' + follow.id).send({ note: privateText + ' edited' }).expect(200);
  await tool(token, 'crm_record_call', {
    ...await review(lead.id), leadId: lead.id, outcome: 'booked', note: privateText,
  }).expect(200);
  const entries = await db.select().from(auditLog).where(eq(auditLog.module, 'crm'));
  expect(entries.map(r => r.action)).toEqual(expect.arrayContaining([
    'lead.created', 'lead.updated', 'follow_up.created', 'follow_up.updated', 'lead.call_recorded', 'tool.crm_create_lead', 'tool.crm_record_call',
  ]));
  for (const value of ['Private Lane', 'fixture-access-code', 'private-referrer', 'Private name', 'private@example.test', '2155550108']) {
    expect(JSON.stringify(entries)).not.toContain(value);
  }
  expect(await db.select().from(leadCallOutcomes)).toMatchObject([{ note: privateText }]);
});

it('lets the caller pick an exact site, rejects other customers and separates a visit date from a decision or calendar booking', async () => {
  const lead = await create('New visit');
  const other = await create('Separate client');
  const [a, b, foreign] = await db.insert(properties).values([
    { customerId: lead.customerId!, address1: 'Billing Street', isBilling: true },
    { customerId: lead.customerId!, address1: 'Second Street' },
    { customerId: other.customerId!, address1: 'Foreign Street' },
  ]).returning();
  const [item] = await getCalls('?leadId=' + lead.id);
  expect(item.call?.propertyId).toBeNull();
  expect(item.call?.sites.map(s => s.id)).toEqual([a.id, b.id]);
  const booking = { ...await review(lead.id), outcome: 'booked', visitOn: next };
  await record(lead.id, { ...booking, propertyId: foreign.id }).expect(400);
  await record(lead.id, { ...booking, propertyId: b.id, outcome: 'no_answer' }).expect(400);
  const result = (await record(lead.id, { ...booking, propertyId: b.id }).expect(200)).body;
  expect(result.propertyId).toBe(b.id);
  expect(await db.select().from(leads).where(eq(leads.id, lead.id))).toMatchObject([{ propertyId: b.id }]);
  expect((await admin.get('/api/proposals/workspace').expect(200)).body.opportunities).toMatchObject([{
    id: result.opportunityId, siteAddress: b.address1, targetDate: '', visitOn: next,
  }]);
  expect((await db.execute(sql`select id from core.calendar_bookings`)).rows).toHaveLength(0);
});

it('requires a review of existing work and an explicit opportunity choice while preserving promised calls', async () => {
  const lead = await create('Potential duplicate', { newCustomer: { displayName: 'Review', phone: '2155550183' } });
  const first = await record(lead.id, { ...await review(lead.id), outcome: 'booked' }).expect(200);
  const ws = (await admin.get('/api/proposals/workspace').expect(200)).body;
  const existing = (await admin.post('/api/proposals/workspace').send({
    revision: ws.revision, command: { type: 'opportunity.create', clientId: ws.clients[0].id, name: 'Other request' },
  }).expect(200)).body.selectedId;
  const add = async (followUp?: object) => (await admin.post('/api/crm/leads').send({
    title: 'New request', customerId: lead.customerId, followUp,
  }).expect(201)).body.id as string;
  const uncertain = await add();
  const due = await add({ dueOn: today });
  const { mint } = await botTokens('Review', 'admin');
  vi.stubEnv('PROTECH_OWNER_USER_ID', adminId);
  const both = await mint(['crm:write', 'proposals:write']);
  const requests = (await tool(both, 'crm_calls').expect(200)).body.result.items;
  expect(requests).toMatchObject([
    { id: due, call: { phone: '2155550183' } },
    { id: uncertain, call: { phone: null, bookingReview: expect.stringContaining('Check'), opportunities: [{ id: existing }] } },
  ]);
  expect(requests[0].call.bookingReview).toBeUndefined();
  const choose = { ...await review(uncertain), outcome: 'booked' };
  await record(uncertain, { ...choose, opportunityId: existing }).expect(409);
  await record(uncertain, { ...choose, bookingReviewed: true }).expect(400);
  await record(uncertain, { ...choose, bookingReviewed: true, opportunityId: first.body.opportunityId }).expect(409);
  const separate = await record(due, { ...await review(due), outcome: 'booked', newOpportunity: true }).expect(200);
  expect(separate.body.opportunityId).not.toBe(existing);
  const attached = await record(uncertain, { ...choose, bookingReviewed: true, opportunityId: existing }).expect(200);
  expect(attached.body.opportunityId).toBe(existing);
  expect((await admin.get('/api/proposals/workspace').expect(200)).body.opportunities).toHaveLength(3);
  expect(await getCalls()).toHaveLength(0);
});
