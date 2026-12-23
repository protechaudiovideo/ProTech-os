import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import {
  calendarBookings,
  customers,
  inquiryFeeds,
  inquiryVisitLinks,
  leads,
  projects,
  properties,
  smsEvents,
  smsMessages,
} from '@shared/schema';
import { consultations } from '@shared/schema/consultations';
import { loadPrincipal } from '../../server/access/permissions';
import { setCalendarProvider, syncCalendarEvents, type GCalEvent } from '../../server/autosms/calendar';
import { ensureSeeded, resetAutosmsSeed, updateSettings } from '../../server/autosms/core';
import { appointmentChecks } from '../../server/crm/inquiries/bookings';
import { environment } from '../../server/crm/inquiries/feeds';
import { listCalls } from '../../server/crm/call-queue';
import { setProposalsContext } from '../../server/proposals';
import { createUser, db, loggedIn, resetDb } from './helpers';

const api = '/api/crm/inquiries';
const email = 'guest@fixture.test',
  phone = '2675550123';
const receivedAt = new Date(Date.now() - 60_000).toISOString();
const startsAt = new Date(Date.now() + 86_400_000);
const endsAt = new Date(+startsAt + 3600_000);
const input = {
  sourceId: 'booking-01',
  receivedAt,
  channel: 'website',
  facts: { phone, email, message: 'Please call about lighting.' },
};
beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
  resetAutosmsSeed();
});
afterEach(() => {
  setCalendarProvider(null);
  vi.restoreAllMocks();
});

async function admin() {
  const owner = await createUser({ role: 'admin', email: 'admin@fixture.test' });
  const person = (await loadPrincipal(db, owner.id))!;
  const account = await loggedIn(owner.email);
  return { owner, person, account };
}

it('keeps OS-only holds out of the call queue, checks property links, and never equates a hold or cancelled booking with a visit', async () => {
  const { person, account } = await admin();
  const [client] = await db.insert(customers).values({ email, phone, displayName: 'Fixture' }).returning();
  const [site, other] = await db
    .insert(properties)
    .values(['1 Example Rd', '2 Example Rd'].map((address1) => ({ address1, customerId: client.id })))
    .returning();
  const [job] = await db
    .insert(projects)
    .values({ customerId: client.id, propertyId: site.id, name: 'Office', status: 'completed' })
    .returning();
  const [booking] = await db
    .insert(calendarBookings)
    .values({
      eventType: 'consultation',
      startsAt,
      endsAt,
      title: 'Private visit',
      description: 'Confidential calendar detail',
      customerId: client.id,
      projectId: job.id,
      status: 'held',
    })
    .returning();
  const subjects = [site, other].map((s) => ({
    id: s.id,
    propertyId: s.id,
    customerId: client.id,
    createdAt: receivedAt,
  }));
  const checks = await appointmentChecks(db, person, subjects);
  expect(checks.size).toBe(1);
  expect(checks.get(site.id)).toContain('OS consultation hold');
  const saved = (
    await account
      .post(api)
      .send({ ...input, facts: { ...input.facts, address1: site.address1 } })
      .expect(201)
  ).body;
  expect(saved.state).toBe('review');
  expect(await db.select().from(leads)).toHaveLength(0);
  const item = (await account.get(api + '/' + saved.id)).body;
  expect(item.appointmentCheck).toContain('OS consultation hold');
  expect(JSON.stringify(item)).not.toContain('Confidential calendar detail');
  await db.update(calendarBookings).set({ status: 'cancelled' }).where(eq(calendarBookings.id, booking.id));
  expect((await appointmentChecks(db, person, subjects)).size).toBe(0);
  await account
    .post(api + '/' + saved.id + '/review')
    .send({ decision: 'new_lead', version: item.version, customerId: client.id, propertyId: site.id })
    .expect(409);
});

it('matches the selected consultation attendee after a complete authorized sync without additional reads or copying guests', async () => {
  const { owner, person, account } = await admin();
  await ensureSeeded(db);
  await updateSettings(db, {
    calendarSyncEnabled: true,
    calendarIds: ['selected'],
    calendarFilters: [],
    sendMode: 'dry_run',
  });
  const visit: GCalEvent = {
    id: 'visit',
    summary: 'Consultation · Fixture',
    description: 'Confirm the visit',
    start: { dateTime: startsAt.toISOString() },
    end: { dateTime: endsAt.toISOString() },
    status: 'confirmed',
    attendees: [
      { email: email.toUpperCase(), responseStatus: 'accepted' },
      { email: 'unrelated@fixture.test' },
      { email: 'declined@fixture.test', responseStatus: 'declined' },
    ],
  };
  const list = vi.fn(async () => ({ items: [visit] }));
  setCalendarProvider(async () => ({
    listCalendars: async () => [{ id: 'selected', summary: 'Work', primary: true }],
    listEvents: list,
  }));
  const saved = (await account.post(api).send(input).expect(201)).body;
  const [declined] = await db
    .insert(customers)
    .values({ displayName: 'Declined', email: 'declined@fixture.test' })
    .returning();
  const leads = [
    { id: saved.leadId, customerId: saved.customerId, propertyId: null, createdAt: receivedAt },
    { id: declined.id, customerId: declined.id, propertyId: null, createdAt: receivedAt },
  ];
  await syncCalendarEvents(db);
  expect(await db.select().from(inquiryVisitLinks)).toHaveLength(0);
  expect((await appointmentChecks(db, person, leads)).size).toBe(0);
  await db
    .insert(inquiryFeeds)
    .values({
      channel: 'missed_call',
      enabled: true,
      label: '2675550111',
      environment: environment(),
      configuredBy: owner.id,
    });
  await syncCalendarEvents(db);
  const links = await db.select().from(inquiryVisitLinks);
  expect(links).toMatchObject([{ customerId: saved.customerId }]);
  expect(JSON.stringify(links)).not.toContain('@');
  const checks = await appointmentChecks(db, person, leads);
  expect(checks.get(saved.leadId)).toContain('calendar attendee');
  const pendingCall = async () => (await listCalls(db, person, {
    leadId: saved.leadId, scope: 'today', offset: 0, limit: 10,
  })).items[0]?.call;
  const guarded = await pendingCall();
  expect(guarded?.bookingReview).toContain('calendar attendee');
  expect(guarded?.sources?.[0]?.href).toBe('/pipeline?inquiry=' + saved.id);
  expect(checks.has(declined.id)).toBe(false);
  const limited = await appointmentChecks(db, { ...person, via: 'token', scopes: ['crm:read'] }, leads);
  expect(limited.size).toBe(0);
  expect((await account.get(api + '/' + saved.id)).body.appointmentCheck).toContain('calendar attendee');
  expect(list).toHaveBeenCalledTimes(2);
  expect(await db.select().from(smsMessages)).toHaveLength(0);
  visit.status = 'cancelled';
  await syncCalendarEvents(db);
  expect((await pendingCall())?.version).not.toBe(guarded?.version);
  expect((await pendingCall())?.bookingReview).toBeUndefined();
  expect(await db.select().from(inquiryVisitLinks)).toHaveLength(0);
  expect((await appointmentChecks(db, person, leads)).size).toBe(0);
});

it('uses exact synced contact evidence before scheduling a new callback, never a name alone, and keeps real help requests in service', async () => {
  const { person, account } = await admin();
  await ensureSeeded(db);
  await updateSettings(db, { lastSyncAt: new Date(), calendarIds: ['work'] });
  await db
    .insert(smsEvents)
    .values({
      calendarId: 'work',
      calendarEventId: 'appointment',
      eventType: 'consultation',
      eventStart: startsAt,
      fullName: 'Taylor Sample',
      rawTitle: 'Consultation Taylor Sample',
      phoneNormalized: '+1' + phone,
      rawDescription: 'Private details',
    });
  const first = (await account.post(api).send(input).expect(201)).body;
  expect(first.state).toBe('review');
  expect((await account.get(api + '/' + first.id)).body.appointmentCheck).toContain('synced consultation');
  const second = (
    await account
      .post(api)
      .send({ ...input, sourceId: 'same-name-only', facts: { name: 'Taylor Sample', email: 'different@example.test' } })
      .expect(201)
  ).body;
  expect(second.state).toBe('lead');
  expect((await account.get(api + '/' + second.id)).body.appointmentCheck).toBeNull();
  await db.insert(customers).values({ displayName: 'Existing client', email, phone });
  const help = (
    await account
      .post(api)
      .send({ ...input, sourceId: 'help', facts: { phone, message: 'Our network is down.' } })
      .expect(201)
  ).body;
  expect(help.state).toBe('service');
  expect((await appointmentChecks(db, person, [])).size).toBe(0);
});

it('limits proposal signals to authorized, explicitly linked customers without showing transcripts or private titles', async () => {
  const { person } = await admin();
  const [client] = await db.insert(customers).values({ email, displayName: 'Fixture' }).returning();
  const [record] = await db
    .insert(consultations)
    .values({
      source: 'paste',
      title: 'Private title',
      customerId: client.id,
      recordedAt: new Date(),
      transcript: 'Private notes',
    })
    .returning();
  const subjects = [{ id: client.id, customerId: client.id, propertyId: null, createdAt: receivedAt }];
  expect((await appointmentChecks(db, person, subjects)).get(client.id)).toContain('consultation recording');
  expect((await appointmentChecks(db, { ...person, via: 'token', scopes: ['crm:read'] }, subjects)).size).toBe(0);
  await db.update(consultations).set({ customerId: null }).where(eq(consultations.id, record.id));
  await db.execute(sql`insert into proposals.tenants(id,name,revision,company,company_rev,sample_data,created_at,updated_at)
    values('protech','Test',0,'{}',0,0,'now','now')`);
  await db.execute(sql`insert into proposals.clients(id,name,tenant_id,customer_id,rev,created_at,updated_at)
    values('client','Private client','protech',${client.id},0,'now','now')`);
  await db.execute(sql`insert into proposals.opportunities(id,name,tenant_id,client_id,stage,rev,created_at,updated_at)
    values('opp','Private offer','protech','client','discovery',0,'now','now')`);
  expect((await appointmentChecks(db, person, subjects)).get(client.id)).toBe('Check open opportunity');
});

async function twoProperties() {
  const { person, account } = await admin();
  const [client] = await db.insert(customers).values({ email, phone, displayName: 'Two sites' }).returning();
  const [a, b] = await db.insert(properties).values(
    ['10 First Lane', '20 Second Road'].map(address1 => ({ customerId: client.id, address1 })),
  ).returning();
  const add = async (propertyId?: string) => (await account.post('/api/crm/leads').send({
    customerId: client.id, propertyId, title: 'Office lighting',
  }).expect(201)).body.id as string;
  const original = await add(a.id);
  const list = () => listCalls(db, person, { scope: 'today', offset: 0, limit: 20 });
  const expectedVersion = (await list()).items[0].call!.version;
  const { opportunityId } = (await account.post(`/api/crm/leads/${original}/call`).send({
    requestId: randomUUID(), outcome: 'booked', expectedVersion,
  }).expect(200)).body;
  const update = async (fields: object) => {
    const path = '/api/crm/visits/' + opportunityId;
    const version = (await account.get(path).expect(200)).body.version;
    await account.post(path).send({ requestId: randomUUID(), expectedVersion: version, ...fields }).expect(200);
  };
  const subjects = [a, b].map(site => ({
    id: site.id, inquiryId: randomUUID(), customerId: client.id, propertyId: site.id, createdAt: receivedAt,
  }));
  return { person, account, client, a, b, opportunityId, original, list, add, subjects, update };
}

it('keeps separate leads callable at either property but asks about the exact booked site on a new inbound', async () => {
  const { person, client, a, b, original, list, add, subjects } = await twoProperties();
  const sameProperty = await add(a.id);
  const otherProperty = await add(b.id);
  const calls = (await list()).items;
  expect(calls.map(i => i.id).sort()).toEqual([sameProperty, otherProperty].sort());
  for (const row of calls) {
    expect(row.call?.bookingReview).toBeUndefined();
    expect(row.call?.phone).toBe(phone);
  }
  const checks = await appointmentChecks(db, person, [
    ...subjects,
    { id: original, customerId: client.id, propertyId: a.id, createdAt: receivedAt },
  ]);
  expect(checks.get(original)).toBe('Check open opportunity');
  expect(checks.get(a.id)).toBe('Check open opportunity');
  expect(checks.has(b.id)).toBe(false);
  expect(await db.select().from(projects)).toHaveLength(0);
});

it('uses the corrected booked property for linked visits and recordings before there is a project', async () => {
  const { person, client, a, b, opportunityId, subjects, update, list, add } = await twoProperties();
  await update({ action: 'site', propertyId: b.id });
  const checks = () => appointmentChecks(db, person, subjects);
  expect([...(await checks())]).toEqual([[b.id, 'Check open opportunity']]);
  await db.insert(consultations).values({
    customerId: client.id, opportunityId, source: 'paste', title: 'Private', recordedAt: new Date(),
  });
  expect((await checks()).get(b.id)).toContain('consultation recording');
  expect((await checks()).has(a.id)).toBe(false);
  const [calendar] = await db.insert(calendarBookings).values({
    customerId: client.id, eventType: 'consultation', title: 'Private event', description: 'Private',
    startsAt, endsAt, status: 'synced',
  }).returning();
  await update({ action: 'calendar', calendarBookingId: calendar.id });
  const linked = await checks();
  expect(linked.get(b.id)).toContain('OS consultation booking');
  expect(linked.has(a.id)).toBe(false);
  const lead = await add(a.id);
  expect((await list()).items).toMatchObject([{ id: lead, call: { phone } }]);
  expect((await list()).items[0].call?.bookingReview).toBeUndefined();
});

it('never offers an unrelated project as a booking candidate when both properties are known', async () => {
  const { account, client, a, b, add, list } = await twoProperties();
  const ws = (await account.get('/api/proposals/workspace').expect(200)).body;
  const older = (await account.post('/api/proposals/workspace').send({
    revision: ws.revision, command: { type: 'opportunity.create', clientId: ws.clients[0].id, name: 'Earlier project' },
  }).expect(200)).body.selectedId;
  const [job] = await db.insert(projects).values({
    customerId: client.id, propertyId: a.id, name: 'Earlier project',
  }).returning();
  await db.execute(sql`update proposals.opportunities set core_project_id=${job.id} where id=${older}`);
  const same = await add(a.id);
  const different = await add(b.id);
  const unknown = await add();
  const calls = (await list()).items;
  for (const id of [same, unknown]) {
    const candidate = calls.find(i => i.id === id)?.call;
    expect(candidate?.opportunities).toMatchObject([{ id: older }]);
    expect(candidate?.bookingReview).toContain('Check');
  }
  const other = calls.find(i => i.id === different)?.call;
  expect(other?.opportunities).toEqual([]);
  expect(other?.bookingReview).toBeUndefined();
});
