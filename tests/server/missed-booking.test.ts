import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { calendarBookings, followUps, inquiryFeeds, leadCallOutcomes, smsMessages } from '@shared/schema';
import { easternDate } from '@shared/today';
import { listCalls } from '../../server/crm/call-queue';
import { loadPrincipal } from '../../server/access/permissions';
import { appointmentReview } from '../../server/crm/inquiries/bookings';
import { environment } from '../../server/crm/inquiries/feeds';
import { setCalendarProvider, syncCalendarEvents } from '../../server/autosms/calendar';
import { ensureSeeded, resetAutosmsSeed, updateSettings } from '../../server/autosms/core';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens } from './projects/bot-tools';

const today = easternDate();
const tomorrow = new Date(Date.now() + 86_400_000);
const next = easternDate(tomorrow);
const email = 'retry@example.test';
const phone = '2675550111';

beforeEach(async () => {
  await resetDb();
  resetAutosmsSeed();
});
afterEach(() => setCalendarProvider(null));

async function sales() {
  const owner = await createUser({ role: 'admin', email: 'admin@example.test' });
  const user = await loggedIn(owner.email);
  const lead = (await user.post('/api/crm/leads').send({
    title: 'New installation', newCustomer: { displayName: 'Retry case', email, phone },
  }).expect(201)).body;
  const calls = async (scope = 'today') =>
    (await user.get('/api/crm/calls?scope=' + scope).expect(200)).body;
  const current = async () => (await calls('all')).items[0].call;
  const record = (body: object) => user.post('/api/crm/leads/' + lead.id + '/call').send(body);
  const act = async (outcome: string, retryOn?: string) =>
    (await record({ requestId: randomUUID(), outcome, retryOn, expectedVersion: (await current()).version }).expect(200)).body;
  const hold = () => db.insert(calendarBookings).values({
    customerId: lead.customerId, eventType: 'consultation', status: 'held', title: 'Private visit', description: 'Confidential owner information',
    startsAt: tomorrow, endsAt: new Date(+tomorrow + 3600_000),
  });
  return { owner, user, lead, calls, current, record, act, hold };
}

it('keeps No answer due, checks a new attendee before another dial and restores the same retry on cancellation', async () => {
  const { owner, user, lead, current, calls, act, record } = await sales();
  const { followUpId } = await act('no_answer');
  const { mint } = await botTokens('Sales', 'admin');
  const restricted = await mint(['core:read', 'crm:write']);
  const full = await mint(['core:read', 'crm:write', 'autosms:read', 'proposals:read']);
  const tool = (token: string, name: string, args: object = {}) =>
    request(app).post('/api/agent/tools/' + name).set('Authorization', 'Bearer ' + token).send(args);
  const rpc = async (token: string) => {
    const res = await request(app).post('/mcp').set('Authorization', 'Bearer ' + token)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'crm_calls', arguments: {} } }).expect(200);
    return JSON.parse(res.body.result.content[0].text).items[0].call;
  };
  const previous = await current();
  expect(previous.bookingReview).toBeUndefined();
  expect(await rpc(full)).toMatchObject({ phone, dueOn: today });
  const limited = await rpc(restricted);
  expect(limited).toMatchObject({ bookingReview: appointmentReview, phone: null, dueOn: today });

  await db.insert(inquiryFeeds).values({
    channel: 'website', enabled: true, environment: environment(), configuredBy: owner.id,
  });
  await ensureSeeded(db);
  await updateSettings(db, { calendarSyncEnabled: true, calendarIds: ['sales'], calendarFilters: [], sendMode: 'dry_run' });
  const visit = {
    id: 'external-visit', summary: 'Consultation', description: 'Confidential owner information', status: 'confirmed',
    start: { dateTime: tomorrow.toISOString() }, end: { dateTime: new Date(+tomorrow + 3600_000).toISOString() },
    attendees: [{ email, responseStatus: 'needsAction' }],
  };
  setCalendarProvider(async () => ({
    listCalendars: async () => [{ id: 'sales', summary: 'Sales', primary: true }],
    listEvents: async () => ({ items: [visit] }),
  }));
  await syncCalendarEvents(db);
  const due = await calls();
  expect(due).toMatchObject({ count: 1, callCounts: { dueToday: 1, missingNextStep: 0 } });
  const visible = due.items[0];
  expect(visible.badge).toBe('Due today');
  expect(visible.call.bookingReview).toContain('calendar attendee');
  expect(visible.call.version).not.toBe(previous.version);
  expect(visible.call.reminders).toMatchObject([{ id: followUpId }]);
  expect(visible.call.reminders[0]).not.toHaveProperty('sameDayRetry');
  const card = (await user.get('/api/today').expect(200)).body.cards.find((x: { id: string }) => x.id === 'calls-to-make');
  expect(card.items[0].call.bookingReview).toBe(visible.call.bookingReview);
  expect(await rpc(restricted)).toEqual(limited);
  const checked = await rpc(full);
  expect(checked).toMatchObject({ phone: null, bookingReview: visible.call.bookingReview });
  const cards = (await tool(full, 'core_today', { cards: ['calls-to-make'] }).expect(200)).body.result.cards;
  expect(cards[0].items[0].call).toMatchObject({ phone: null, bookingReview: checked.bookingReview });
  expect(JSON.stringify(cards)).not.toContain(visit.description);
  const action = { requestId: randomUUID(), outcome: 'no_answer', expectedVersion: visible.call.version };
  await record({ ...action, expectedVersion: previous.version }).expect(409);
  await record(action).expect(409);
  for (const [token, version] of [[restricted, limited.version], [full, checked.version]]) {
    await tool(token, 'crm_record_call', { ...action, expectedVersion: version, leadId: lead.id }).expect(409);
  }
  expect(await db.select().from(leadCallOutcomes)).toHaveLength(1);
  visit.status = 'cancelled';
  await syncCalendarEvents(db);
  expect((await current()).bookingReview).toBeUndefined();
  expect(await rpc(full)).toMatchObject({ phone, dueOn: today, reminders: [{ id: followUpId }] });
  expect(await db.select().from(smsMessages)).toHaveLength(0);
});

it('keeps a separate promised call available and ignores future promises when checking an automatic retry', async () => {
  const { lead, act, hold, current, calls } = await sales();
  await act('no_answer');
  await db.insert(followUps).values({ leadId: lead.id, dueOn: next });
  await hold();
  const pending = await current();
  expect(pending.bookingReview).toContain('OS consultation hold');
  await db.insert(followUps).values({ leadId: lead.id, dueOn: today, note: 'No answer' });
  expect((await current()).bookingReview).toBeUndefined();
  expect((await calls()).count).toBe(1);
  expect((await current()).phone).toBe(phone);
});

it.each(['call_later', 'waiting', 'no_answer'])('honors the chosen return date for %s', async (outcome) => {
  const { owner, lead, act, hold } = await sales();
  const due = outcome === 'no_answer' ? next : today;
  await act(outcome, due);
  await hold();
  const principal = (await loadPrincipal(db, owner.id))!;
  const queue = await listCalls(db, principal, { scope: 'today', leadId: lead.id, offset: 0, limit: 1 }, due);
  expect(queue.items[0].call?.bookingReview).toBeUndefined();
  expect(queue.items[0].call).toMatchObject({ phone, dueOn: due });
});

it('recognizes an overdue retry by the Eastern day it was created and preserves a later reschedule', async () => {
  const { owner, lead, act, hold } = await sales();
  const { followUpId } = await act('no_answer');
  await hold();
  const principal = (await loadPrincipal(db, owner.id))!;
  const queue = () => listCalls(db, principal, { scope: 'today', leadId: lead.id, offset: 0, limit: 1 }, next);
  const pastDue = await queue();
  expect(pastDue.callCounts.overdue).toBe(1);
  expect(pastDue.items[0].call?.bookingReview).toContain('OS consultation hold');
  await db.update(followUps).set({ dueOn: next }).where(eq(followUps.id, followUpId));
  const moved = await queue();
  expect(moved.callCounts.dueToday).toBe(1);
  expect(moved.items[0].call?.bookingReview).toBeUndefined();
});
