import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { auditLog, calendarBookings, consultationUpdates, customers, leadCallOutcomes, leads, notifications, projects, properties } from '@shared/schema';
import { consultations } from '@shared/schema/consultations';
import { easternDate, type TodayCard } from '@shared/today';
import type { Visit, VisitChange } from '@shared/visits';
import { visitRecovery } from '../../server/crm/visits';
import { setProposalsContext } from '../../server/proposals';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens, listTools } from './projects/bot-tools';

const day = (offset: number) => easternDate(new Date(Date.now() + offset * 864e5));
let admin: Awaited<ReturnType<typeof loggedIn>>;
let ownerId: string;
let customerId: string;
let leadId: string;
let opportunityId: string;
let url: string;
let bookingId: string;
beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
  const owner = await createUser({ role: 'admin', email: 'visits@example.test' });
  ownerId = owner.id;
  admin = await loggedIn(owner.email);
  const created = (await admin.post('/api/crm/leads').send({
    title: 'Guest room audio', newCustomer: { displayName: 'Visit fixture' },
  }).expect(201)).body;
  leadId = created.id;
  customerId = created.customerId;
  const [item] = (await admin.get('/api/crm/calls').expect(200)).body.items;
  bookingId = randomUUID();
  opportunityId = (await admin.post(`/api/crm/leads/${leadId}/call`).send({
    requestId: bookingId, expectedVersion: item.call.version, outcome: 'booked',
  }).expect(200)).body.opportunityId;
  url = '/api/crm/visits/' + opportunityId;
});
afterEach(() => vi.unstubAllEnvs());

const get = async () => (await admin.get(url).expect(200)).body as Visit;
const input = async (action: VisitChange, fields = {}) => ({
  action, requestId: randomUUID(), expectedVersion: (await get()).version, ...fields,
});
async function record(action: VisitChange, fields = {}, status = 200) {
  return admin.post(url).send(await input(action, fields)).expect(status);
}
const today = async () => (await admin.get('/api/today').expect(200)).body.cards.find((c: TodayCard) => c.id === 'visit-reviews');
const ws = async () => (await admin.get('/api/proposals/workspace').expect(200)).body;
const command = async (command: object) => (await admin.post('/api/proposals/workspace')
  .send({ command, revision: (await ws()).revision }).expect(200)).body.selectedId as string;
const backdate = (action: VisitChange, days: number) => db.update(consultationUpdates)
  .set({ createdAt: new Date(Date.now() - days * 864e5) }).where(eq(consultationUpdates.action, action));
const tool = (token: string, name: string, args: object) =>
  request(app).post('/api/agent/tools/' + name).set('Authorization', 'Bearer ' + token).send(args);

it('resolves an unknown site through acceptance, rejecting unrelated or frozen properties and stale writes', async () => {
  const [other] = await db.insert(customers).values({ displayName: 'Other contact' }).returning();
  const [billing, site, wrong] = await db.insert(properties).values([
    { customerId, address1: '1 Billing Lane', isBilling: true }, { customerId, address1: '84 Fixture Road' },
    { customerId: other.id, address1: 'Unrelated private address' },
  ]).returning();
  expect((await get()).sites.map(s => s.id)).toEqual([billing.id, site.id]);
  expect((await ws()).opportunities[0].siteAddress).toBe('');
  await record('site', { propertyId: wrong.id }, 400);
  const body = await input('site', { propertyId: site.id });
  const writes = await Promise.all([admin.post(url).send(body), admin.post(url).send(body)]);
  expect(writes.map(r => r.body.replayed).sort()).toEqual([false, true]);
  await admin.post(url).send({ ...body, propertyId: billing.id }).expect(409);
  await admin.post(url).send({ ...body, requestId: randomUUID() }).expect(409);
  expect(await db.select().from(consultationUpdates)).toHaveLength(1);
  expect(await db.select().from(leadCallOutcomes)).toMatchObject([{ propertyId: null }]);
  expect(await db.select().from(leads)).toMatchObject([{ propertyId: site.id }]);
  expect((await ws()).opportunities[0].siteAddress).toBe(site.address1);
  await admin.patch('/api/crm/leads/' + leadId).send({ propertyId: billing.id }).expect(409);
  await admin.patch('/api/crm/leads/' + leadId).send({ propertyId: null }).expect(409);
  const quoteId = await command({ type: 'quote.create', opportunityId });
  await command({ type: 'quote.save', quoteId, patch: { lines: [{ id: 'device', name: 'Audio', quantity: 1, priceCents: 99_000 }] } });
  const review = (await admin.get('/api/proposals/proposals?quoteId=' + quoteId).expect(200)).body.current;
  expect(review.document.preparedFor.address).toBe(site.address1);
  const publication = (await admin.post('/api/proposals/proposals')
    .send({ quoteId, expectedFingerprint: review.fingerprint, action: 'present' }).expect(201)).body.publication;
  await record('site', { propertyId: billing.id }, 409);
  await admin.post('/api/proposals/proposals/' + publication.id + '/accept').send({
    expectedFingerprint: review.fingerprint, approverName: 'Test client', acknowledgeOffline: true, note: 'Confirmed in person',
  }).expect(200);
  expect(await db.select().from(projects)).toMatchObject([{ leadId, propertyId: site.id }]);
  expect((await get()).actions).toEqual([]);
  expect(JSON.stringify(await db.select().from(auditLog).where(eq(auditLog.action, 'lead.consultation_updated')))).not.toContain(site.address1);
});

it('distinguishes a reported visit, an OS hold and a synced calendar appointment and never schedules or sends', async () => {
  const [other] = await db.insert(customers).values({ displayName: 'Other contact' }).returning();
  const future = new Date(Date.now() + 10 * 864e5);
  const base = { title: 'Private event', description: 'secret body', startsAt: future, endsAt: new Date(+future + 3600000), customerId, eventType: 'consultation' };
  const [held, wrong] = await db.insert(calendarBookings).values([base, { ...base, customerId: other.id }, { ...base, eventType: 'service_call' }]).returning();
  await record('date', { visitOn: day(8) });
  expect(await get()).toMatchObject({ visitOn: day(8), calendarStatus: null, appointments: [{ id: held.id }] });
  await record('missed', {}, 409);
  await record('calendar', { calendarBookingId: wrong.id }, 400);
  await record('calendar', { calendarBookingId: held.id });
  expect(await get()).toMatchObject({ visitOn: day(10), calendarStatus: 'held', calendarId: held.id });
  await db.update(calendarBookings).set({ status: 'synced', startsAt: new Date(+future + 864e5) }).where(eq(calendarBookings.id, held.id));
  expect(await get()).toMatchObject({ visitOn: day(11), calendarStatus: 'synced' });
  expect((await ws()).opportunities).toMatchObject([{ targetDate: '', visitOn: day(11), visitResult: 'booked' }]);
  await db.update(calendarBookings).set({ status: 'cancelled' }).where(eq(calendarBookings.id, held.id));
  expect(await get()).toMatchObject({ calendarStatus: 'cancelled', appointments: [] });
  await record('cancelled');
  expect((await get()).recovery?.status).toBe('waiting');
  await record('date', { visitOn: day(-1) }, 400);
  await record('date', { visitOn: day(13) });
  expect(await get()).toMatchObject({ calendarStatus: null, recovery: null, result: 'booked' });
  expect(await db.select().from(calendarBookings)).toHaveLength(3);
  expect(await db.select().from(notifications)).toHaveLength(0);
  expect(JSON.stringify(await get())).not.toContain('secret body');
});

it('reuses a consultation only when exact, unlinked and idle, without inferring a visit or exposing a transcript', async () => {
  const [other] = await db.insert(customers).values({ displayName: 'Other contact' }).returning();
  const base = { source: 'paste' as const, customerId, transcript: 'private mock conversation', title: 'Room planning' };
  const otherOpportunity = await command({ type: 'opportunity.create', name: 'Other work', clientId: (await ws()).clients[0].id });
  const existingQuote = await command({ type: 'quote.create', opportunityId: otherOpportunity });
  const [available, wrong, existing] = await db.insert(consultations).values([
    base, { ...base, customerId: other.id }, { ...base, opportunityId }, { ...base, opportunityId: otherOpportunity },
    { ...base, status: 'drafting' }, { ...base, quoteId: existingQuote },
  ]).returning();
  const visit = await get();
  expect(visit.recordings.map(r => r.id).sort()).toEqual([available.id, existing.id].sort());
  expect(JSON.stringify(visit)).not.toContain(base.transcript);
  await record('recording', { consultationId: wrong.id }, 400);
  await record('recording', { consultationId: available.id });
  expect((await get()).recordings.every(r => r.linked)).toBe(true);
  expect(await db.select().from(consultations).where(eq(consultations.id, available.id))).toMatchObject([{ opportunityId, quoteId: null, status: 'received' }]);
  expect((await get()).result).toBe('booked');
  await record('completed');
  expect(await get()).toMatchObject({ result: 'completed', recovery: null });
  await record('missed', {}, 409);
});

it('keeps a missed visit open, offers one owner draft at a time and asks before another week', async () => {
  await record('missed');
  expect((await ws()).opportunities).toMatchObject([{ visitResult: 'missed', stage: 'discovery' }]);
  expect((await admin.get('/api/crm/calls')).body.items).toEqual([]);
  expect(await today()).toBeUndefined();
  await backdate('missed', 2);
  expect((await get()).recovery).toMatchObject({ status: 'draft', dueOn: day(0), draft: expect.stringContaining('consultation') });
  expect(await today()).toMatchObject({ count: 1, items: [{ href: '/proposals/opportunities?focus=' + opportunityId }] });
  expect(JSON.stringify(await today())).not.toContain('would you like');
  await record('reviewed');
  expect((await get()).recovery).toMatchObject({ status: 'waiting', dueOn: day(2) });
  await record('reviewed', {}, 409);
  await backdate('missed', 7);
  await backdate('reviewed', 1);
  expect((await get()).recovery).toEqual({ status: 'decide', dueOn: day(0) });
  await record('continue');
  expect((await get()).recovery).toEqual({ status: 'waiting', dueOn: day(2) });
  await record('stop');
  expect(await get()).toMatchObject({ result: 'stop', recovery: null });
  expect(await today()).toBeUndefined();
  expect(await db.select().from(leads)).toMatchObject([{ status: 'open' }]);
  expect(await db.select().from(notifications)).toHaveLength(0);
});

it('measures two-day reviews across daylight saving changes with no automatic catch-up drafts', () => {
  const state = { closed: false, result: 'cancelled' as const, started: '2026-03-07', checkBooking: false };
  expect(visitRecovery({ ...state, reviewed: null }, '2026-03-08', true)?.status).toBe('waiting');
  expect(visitRecovery({ ...state, reviewed: null }, '2026-03-09', true)?.status).toBe('draft');
  expect(visitRecovery({ ...state, reviewed: '2026-03-09' }, '2026-03-11', false)).toEqual({ status: 'draft', dueOn: '2026-03-11' });
  expect(visitRecovery({ ...state, reviewed: '2026-03-11' }, '2026-03-13', true)?.status).toBe('draft');
  expect(visitRecovery({ ...state, reviewed: '2026-03-13' }, '2026-03-14', true)?.status).toBe('decide');
  expect(visitRecovery({ ...state, reviewed: null }, '2026-04-21', true)?.status).toBe('decide');
  const drafts = ['2026-03-09', '2026-03-11', '2026-03-13'].map(date =>
    visitRecovery({ ...state, reviewed: null }, date, true));
  expect(drafts.map(d => d?.dueOn)).toEqual(['2026-03-09', '2026-03-11', '2026-03-13']);
  expect(new Set(drafts.map(d => d?.draft)).size).toBe(3);
});

it('stops on an exact later inbound, while a missed call and unrelated work never count as a reply', async () => {
  await record('cancelled');
  await backdate('cancelled', 3);
  const [other] = await db.insert(leads).values({ customerId, title: 'Other lead' }).returning();
  const inbound = (id: string, type: string) => db.execute(sql`
    insert into core.sales_inquiries (channel,origin,source_id,source_key,received_at,facts,state,reason,customer_id,lead_id)
    values (${type},'staff','synthetic',${randomUUID()},now(),'{}','lead','fixture',${customerId},${id})`);
  await inbound(other.id, 'email');
  await inbound(leadId, 'missed_call');
  expect((await get()).recovery?.status).toBe('draft');
  await inbound(leadId, 'text');
  expect(await get()).toMatchObject({ result: 'replied', recovery: null });
  expect(await today()).toBeUndefined();
});

it('pauses for a possible replacement booking and stops when the appointment is linked or the opportunity closes', async () => {
  await record('missed');
  await backdate('missed', 3);
  const [event] = await db.insert(calendarBookings).values({
    title: 'Fixture', description: 'Synthetic', status: 'synced', startsAt: new Date(Date.now() + 864e5),
    endsAt: new Date(Date.now() + 2 * 864e5), customerId, eventType: 'consultation',
  }).returning();
  expect((await get()).recovery).toEqual({ status: 'check', dueOn: day(0) });
  await record('calendar', { calendarBookingId: event.id });
  expect((await get()).recovery).toBeNull();
  await record('cancelled');
  await backdate('cancelled', 4);
  await command({ type: 'opportunity.stage', opportunityId, stage: 'lost' });
  expect((await get()).recovery).toBeNull();
  expect(await today()).toBeUndefined();
});

it('scopes reads and writes to editors with both grants, hiding private drafts and all review decisions from agents', async () => {
  vi.stubEnv('PROTECH_OWNER_USER_ID', ownerId);
  const { mint } = await botTokens('Visit agent', 'admin');
  const partial = await mint(['crm:write']);
  const reader = await mint(['crm:read', 'proposals:read']);
  const writer = await mint(['crm:write', 'proposals:write']);
  expect((await listTools(partial)).map(t => t.name)).not.toContain('crm_visit');
  expect((await listTools(reader)).map(t => t.name)).toContain('crm_visit');
  expect((await listTools(reader)).map(t => t.name)).not.toContain('crm_update_visit');
  expect((await listTools(writer)).map(t => t.name)).toContain('crm_update_visit');
  await tool(partial, 'crm_visit', { opportunityId }).expect(403);
  const args = { opportunityId, ...await input('missed') };
  await tool(writer, 'crm_update_visit', { ...args, send: true }).expect(400);
  await tool(reader, 'crm_update_visit', args).expect(403);
  await tool(writer, 'crm_update_visit', args).expect(200);
  await backdate('missed', 4);
  const visible = (await tool(reader, 'crm_visit', { opportunityId }).expect(200)).body.result;
  expect(visible.recovery).toMatchObject({ status: 'draft' });
  expect(visible.recovery).not.toHaveProperty('draft');
  await tool(writer, 'crm_update_visit', { ...args, action: 'stop' }).expect(400);
  const other = await loggedIn((await createUser({ role: 'admin', email: 'other-admin@example.test' })).email);
  expect((await other.get(url)).body.recovery).not.toHaveProperty('draft');
  await other.post(url).send(await input('reviewed')).expect(403);
  const pm = await loggedIn((await createUser({ role: 'project_manager', email: 'pm@example.test' })).email);
  expect([403, 404]).toContain((await pm.get(url)).status);
  const tech = await loggedIn((await createUser({ role: 'technician', email: 'tech@example.test' })).email);
  await tech.get(url).expect(403);
  await record('replied');
  expect(await get()).toMatchObject({ result: 'replied', recovery: null });
});
