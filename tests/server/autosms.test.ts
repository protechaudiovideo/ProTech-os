// Auto SMS inside ProTech OS (docs/features/auto-sms.md, SMS-001..067). No real texts: ClickSend is reached only
// through setClickSendFetch (a fake here) and only when OUTBOUND_ENABLED=true and the keys are set; Google Calendar
// is a fake provider. The clock is fixed with setSchedulerClock.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import {
  customers, notifications, smsEvents, smsInboundMessages, smsMessages, smsOptOuts, smsRules, smsSettings, smsTemplates, timelineEvents,
  userPermissionOverrides,
} from '@shared/schema';
import { SMS_MISSING_REFERENCE, SMS_UNCERTAIN } from '@shared/autosms/delivery';
import { formatPhone, zonedMidnight } from '@shared/autosms/format';
import { resetEnvCache } from '../../server/env';
import { normalizePhone, parseEvent, renderTemplate } from '../../server/autosms/parser';
import { setClickSendFetch } from '../../server/autosms/clicksend';
import { setCalendarProvider, type CalendarApi, type GCalEvent } from '../../server/autosms/calendar';
import { resetAutosmsSeed } from '../../server/autosms/core';
import { isInQuietHours, runScheduler, setSchedulerClock } from '../../server/autosms/scheduler';
import { listJobs, runJob } from '../../server/platform/jobs';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const T0 = new Date('2026-12-10T15:00:00Z'); // Thu Dec 10, 10:00 AM Eastern
const HOUR = 3600_000;
const at = (ms: number) => new Date(T0.getTime() + ms);
const SECRET = 'test-webhook-secret-0123456789';

type Sent = { url: string; body: any };
let sent: Sent[] = [];
let clicksendReply: () => { ok: boolean; status?: number; json: any } = () => ({ ok: true, json: { response_code: 'SUCCESS', data: { messages: [{ message_id: `cs-${sent.length}` }] } } });

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetEnvCache();
}
const texting = (on: boolean) =>
  setEnv(on
    ? { OUTBOUND_ENABLED: 'true', CLICKSEND_USERNAME: 'user', CLICKSEND_API_KEY: 'fake-key', CLICKSEND_FROM: '+12155550000' }
    : { OUTBOUND_ENABLED: undefined, CLICKSEND_USERNAME: undefined, CLICKSEND_API_KEY: undefined, CLICKSEND_FROM: undefined });

beforeEach(async () => {
  await resetDb();
  resetAutosmsSeed();
  texting(false);
  setEnv({ AUTOSMS_WEBHOOK_SECRET: SECRET });
  sent = [];
  setClickSendFetch(async (url, init) => {
    sent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    const r = clicksendReply();
    return new Response(JSON.stringify(r.json), { status: r.status ?? (r.ok ? 200 : 400) });
  });
  clicksendReply = () => ({ ok: true, json: { response_code: 'SUCCESS', data: { messages: [{ message_id: `cs-${sent.length}` }] } } });
  setSchedulerClock(() => T0);
  setCalendarProvider(null);
  await createUser({ email: 'admin@example.com', role: 'admin' }); // manage
  await createUser({ email: 'pm@example.com', role: 'project_manager' }); // edit
  await createUser({ email: 'va@example.com', role: 'virtual_assistant' }); // edit
  await createUser({ email: 'tech@example.com', role: 'technician' }); // none
  const viewer = await createUser({ email: 'viewer@example.com', role: 'technician' });
  await db.insert(userPermissionOverrides).values({ userId: viewer.id, module: 'autosms', level: 'view' });
});

afterEach(() => {
  setClickSendFetch(null);
  setSchedulerClock(null);
  setCalendarProvider(null);
  texting(false);
  setEnv({ AUTOSMS_WEBHOOK_SECRET: undefined });
});

const admin = () => loggedIn('admin@example.com');

async function addEvent(a: Awaited<ReturnType<typeof loggedIn>>, title: string, description: string, start: Date, location?: string) {
  const res = await a.post('/api/autosms/events').send({ rawTitle: title, rawDescription: description, rawLocation: location ?? '', eventStart: start.toISOString() });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as typeof smsEvents.$inferSelect;
}

async function setMode(a: Awaited<ReturnType<typeof loggedIn>>, patch: Record<string, unknown>) {
  const res = await a.patch('/api/autosms/settings').send(patch);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

const msgs = () => db.select().from(smsMessages);
const eventRow = async (id: string) => (await db.select().from(smsEvents).where(eq(smsEvents.id, id)))[0]!;

function inbound(body: Record<string, unknown>, secret = SECRET) {
  return request(app).post(`/api/webhooks/autosms/clicksend/${secret}`).send(body);
}

describe('access (SMS-066, A-SMS-01: ProTech OS login and roles)', () => {
  it('needs a login; technicians have no Auto SMS; view reads; edit works events; manage changes settings', async () => {
    expect((await request(app).get('/api/autosms/events')).status).toBe(401);
    const tech = await loggedIn('tech@example.com');
    expect((await tech.get('/api/autosms/events')).status).toBe(403);

    const viewer = await loggedIn('viewer@example.com');
    expect((await viewer.get('/api/autosms/events')).status).toBe(200);
    expect((await viewer.get('/api/autosms/settings')).status).toBe(200);
    expect((await viewer.post('/api/autosms/events').send({ rawTitle: 'x', eventStart: T0.toISOString() })).status).toBe(403);
    expect((await viewer.post('/api/autosms/templates').send({ name: 'x', eventType: 'meeting', body: 'x' })).status).toBe(403);

    for (const email of ['pm@example.com', 'va@example.com']) {
      const a = await loggedIn(email);
      const e = await addEvent(a, 'Jane Doe - Consultation', 'Consultation 215-555-0101', at(48 * HOUR));
      expect((await a.post(`/api/autosms/events/${e.id}/skip`)).status).toBe(200);
      expect((await a.post('/api/autosms/calendar/sync')).status).toBe(409); // allowed, but Calendar is not connected
      expect((await a.post('/api/autosms/opt-outs').send({ phone: '215-555-0199' })).status).toBe(200);
      expect((await a.patch('/api/autosms/settings').send({ companyName: 'X' })).status).toBe(403);
      expect((await a.post('/api/autosms/rules').send({ eventType: 'meeting', offsetHours: 2 })).status).toBe(403);
      expect((await a.post('/api/autosms/test-sms').send({ phone: '2155550100' })).status).toBe(403);
      expect((await a.post('/api/autosms/scheduler/run')).status).toBe(403);
      expect((await a.post('/api/autosms/events/reparse-all')).status).toBe(403);
      const opt = (await a.get('/api/autosms/opt-outs')).body[0];
      expect((await a.delete(`/api/autosms/opt-outs/${opt.id}`)).status).toBe(403);
    }
    const a = await admin();
    expect((await a.patch('/api/autosms/settings').send({ companyName: 'X' })).status).toBe(200);
  });

  it('SMS-064: health check', async () => {
    const a = await admin();
    expect((await a.get('/api/autosms/health')).body).toEqual({ status: 'ok' });
  });
});

describe('seed data (SMS-039..042, SMS-061, A-SMS-15, A-SMS-28)', () => {
  it('a new database gets the app’s settings, templates (exact wording) and rules, without the dead 2 h rule or demo events', async () => {
    const a = await admin();
    const s = (await a.get('/api/autosms/settings')).body;
    expect(s).toMatchObject({
      companyName: 'ProTech Audio & Video', senderName: 'Ben', defaultTimezone: 'America/New_York', globalSendEnabled: false, sendMode: 'dry_run',
      quietHoursStart: 21, quietHoursEnd: 8, syncWindowDays: 14, jobIntervalMinutes: 10, calendarFilters: ['Service Call'], calendarFilterMode: 'include',
    });
    const t = (await a.get('/api/autosms/templates')).body as Array<typeof smsTemplates.$inferSelect>;
    const byName = Object.fromEntries(t.map((x) => [x.name, x]));
    expect(byName['Consultation Confirmation']!.body).toBe('Hi {first_name}, this is {sender_name} from {company_name}. Just confirming your consultation on {date} at {time}. Please reply YES to confirm or NO if you need to reschedule. Thanks!');
    expect(byName['Meeting Confirmation']!.body).toBe('Hi {first_name}, {sender_name} here from {company_name}. Confirming our meeting on {date} at {time}. Reply YES to confirm or NO to reschedule. See you soon!');
    expect(byName['Project Confirmation']!.body).toBe("Hi {first_name}, this is {sender_name} from {company_name}. We're scheduled to begin your project on {date} at {time}. Please reply YES to confirm or NO if you need to reschedule. Looking forward to it!");
    expect(byName['Service Call Confirmation']!.body).toBe("Hi {first_name}, this is {sender_name} from {company_name}. We're scheduled for your service call tomorrow, {date}, between {time_window}. Please reply YES to confirm or NO if you need to reschedule.");
    expect(byName['Confirmation Received']).toMatchObject({ isReplyTemplate: true, replyType: 'yes', priority: 5, body: 'Thanks {first_name}! Your appointment is confirmed. See you on {date} at {time}. - {sender_name}, {company_name}' });
    expect(byName['Reschedule Follow-Up']).toMatchObject({ isReplyTemplate: true, replyType: 'no', priority: 5, body: "Hi {first_name}, thanks for letting us know. We'll reach out shortly to reschedule your appointment. - {sender_name}, {company_name}" });
    expect(t).toHaveLength(6);
    expect(t[0]!.priority).toBe(10);
    // Same priority: in the order they were made, as in the app (side-by-side check, Dec 10).
    expect(t.map((x) => x.name)).toEqual([
      'Consultation Confirmation', 'Meeting Confirmation', 'Project Confirmation', 'Service Call Confirmation',
      'Reschedule Follow-Up', 'Confirmation Received',
    ]);
    const rules = (await a.get('/api/autosms/rules')).body as Array<typeof smsRules.$inferSelect>;
    expect(rules.map((r) => `${r.eventType} ${r.offsetHours}h${r.offsetMinutes}m`)).toEqual(['consultation 24h0m', 'meeting 24h0m', 'project 24h0m', 'service_call 24h0m']);
    expect(await db.select().from(smsEvents)).toHaveLength(0);
  });

  it('SMS-061: the Service Call keyword, template and rule come back at the next start', async () => {
    const a = await admin();
    const rules = (await a.get('/api/autosms/rules')).body as Array<typeof smsRules.$inferSelect>;
    await a.delete(`/api/autosms/rules/${rules.find((r) => r.eventType === 'service_call')!.id}`);
    await a.patch('/api/autosms/settings').send({ calendarFilters: [] });
    expect((await a.get('/api/autosms/rules')).body).toHaveLength(3); // not until the next start
    resetAutosmsSeed(); // a new server instance
    expect((await a.get('/api/autosms/rules')).body).toHaveLength(4);
    expect((await a.get('/api/autosms/settings')).body.calendarFilters).toEqual(['Service Call']);
    expect(await db.select().from(smsSettings)).toHaveLength(1);
  });
});

describe('parser (SMS-012..015, SMS-017) and template tags (SMS-037)', () => {
  it('phone from the description, then the title; normalized to +1', () => {
    expect(parseEvent('Install - John Smith', 'Call (215) 555-1234 first')).toMatchObject({ phone: '(215) 555-1234', phoneNormalized: '+12155551234' });
    expect(parseEvent('John Smith 1-215-555-1234', 'no number here').phoneNormalized).toBe('+12155551234');
    expect(parseEvent('Smith', '555-1234').phoneNormalized).toBeNull();
    expect(normalizePhone('2155551234')).toBe('+12155551234');
    expect(normalizePhone('12155551234')).toBe('+12155551234');
    expect(normalizePhone('442071234567')).toBe('+442071234567');
    expect(normalizePhone('555-1234')).toBeNull();
  });

  it('event type from the description only, in priority order', () => {
    expect(parseEvent('Project meeting', '').eventType).toBe('unknown');
    expect(parseEvent('x', 'Service call - project consult meeting').eventType).toBe('service_call');
    expect(parseEvent('x', 'project consult meeting').eventType).toBe('project');
    expect(parseEvent('x', 'Consult and meeting').eventType).toBe('consultation');
    expect(parseEvent('x', 'consultation').eventType).toBe('consultation');
    expect(parseEvent('x', 'weekly meeting').eventType).toBe('meeting');
  });

  it('name from description lines, then the title; job words rejected; "Last, First" flipped', () => {
    expect(parseEvent('TV Install - Mary Jones', 'Consultation')).toMatchObject({ firstName: 'Mary', lastName: 'Jones', fullName: 'Mary Jones' });
    expect(parseEvent('TV Install - Mary Jones', '<p>Robert Lee</p>\nconsult')).toMatchObject({ fullName: 'Robert Lee' });
    expect(parseEvent('Camera Install', 'Service Call').fullName).toBeNull();
    expect(parseEvent('Ann Marie Van Dyke', '').fullName).toBe('Ann Marie Van Dyke');
    expect(parseEvent('Doe, John', '')).toMatchObject({ firstName: 'John', lastName: 'Doe', fullName: 'John Doe' });
  });

  it('address and notes lines', () => {
    const p = parseEvent('x', 'Address: 12 Oak Street, Bryn Mawr\nNotes: Gate code at the side');
    expect(p.address).toBe('12 Oak Street, Bryn Mawr');
    expect(p.notes).toBe('Gate code at the side');
    expect(parseEvent('x', 'Meet at 45 Main St then go').address).toBe('45 Main St then go');
  });

  it('POST /parse-test returns the parse without saving', async () => {
    const a = await admin();
    const res = await a.post('/api/autosms/parse-test').send({ title: 'Jane Doe', description: 'consultation 215 555 0101' });
    expect(res.body).toMatchObject({ fullName: 'Jane Doe', eventType: 'consultation', phoneNormalized: '+12155550101' });
    expect(await db.select().from(smsEvents)).toHaveLength(0);
  });

  it('every tag, in the app time zone; {timezone} is EST / EDT (A-SMS-17); the date format is unchanged (D-09)', () => {
    const body = Object.keys({
      '{first_name}': 0, '{last_name}': 0, '{full_name}': 0, '{event_type}': 0, '{date}': 0, '{time}': 0, '{time_window}': 0, '{datetime}': 0,
      '{timezone}': 0, '{company_name}': 0, '{sender_name}': 0, '{location}': 0, '{address}': 0, '{notes}': 0,
    }).join('|');
    const out = renderTemplate(body, {
      firstName: 'Jane', lastName: 'Doe', fullName: 'Jane Doe', eventType: 'consultation', eventStart: new Date('2026-12-08T19:30:00Z'), timezone: 'America/New_York',
      companyName: 'ProTech', senderName: 'Ben', location: 'Main', address: '1 Oak St', notes: 'Side door',
    });
    expect(out).toBe('Jane|Doe|Jane Doe|consultation|Tue, Dec 8|2:30 PM|2:30 PM - 3:00 PM|Tue, Dec 8 at 2:30 PM|EST|ProTech|Ben|Main|1 Oak St|Side door');
    expect(renderTemplate('{timezone}', { eventStart: new Date('2026-07-08T19:30:00Z'), timezone: 'America/New_York' })).toBe('EDT');
    expect(renderTemplate('{first_name} {full_name} {event_type} {company_name} {sender_name}', {})).toBe('there there appointment ProTech Audio & Video Ben');
  });

  it('SMS-059: phones show as (XXX) XXX-XXXX', () => {
    expect(formatPhone('+12155551234')).toBe('(215) 555-1234');
    expect(formatPhone('2155551234')).toBe('(215) 555-1234');
    expect(formatPhone('+442071234567')).toBe('+442071234567');
    expect(formatPhone(null)).toBe('');
  });
});

describe('events, stats, preview (SMS-018..026)', () => {
  it('adding an event parses it and sets ready / missing_phone / unknown_type; a bad date is a 400 (A-SMS-19)', async () => {
    const a = await admin();
    expect((await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(48 * HOUR), '1 Oak')).status).toBe('ready');
    expect((await addEvent(a, 'Bob Ray', 'Consultation', at(48 * HOUR))).status).toBe('missing_phone');
    expect((await addEvent(a, 'Bob Ray', 'call 215-555-0102', at(48 * HOUR))).status).toBe('unknown_type');
    const bad = await a.post('/api/autosms/events').send({ rawTitle: 'x', eventStart: 'not a date' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain('Invalid date');
    expect((await a.post('/api/autosms/events').send({ eventStart: T0.toISOString() })).status).toBe(400);
  });

  it('list by timeframe and the four stat counts', async () => {
    const a = await admin();
    const future = await addEvent(a, 'Future One', 'meeting 2155550101', at(5 * HOUR));
    await addEvent(a, 'Past One', 'meeting 2155550102', at(-5 * HOUR));
    const pastSent = await addEvent(a, 'Past Two', 'meeting 2155550103', at(-6 * HOUR));
    await db.update(smsEvents).set({ status: 'confirmed' }).where(eq(smsEvents.id, pastSent.id));
    const pastSkipped = await addEvent(a, 'Past Three', 'meeting 2155550104', at(-7 * HOUR));
    await db.update(smsEvents).set({ status: 'skipped' }).where(eq(smsEvents.id, pastSkipped.id));
    await db.update(smsEvents).set({ status: 'sent' }).where(eq(smsEvents.id, future.id));
    expect((await a.get('/api/autosms/events')).body.map((e: { rawTitle: string }) => e.rawTitle)).toEqual(['Future One']);
    expect((await a.get('/api/autosms/events?timeframe=past')).body.map((e: { rawTitle: string }) => e.rawTitle)).toEqual(['Past One', 'Past Two', 'Past Three']);
    expect((await a.get('/api/autosms/events?timeframe=all')).body).toHaveLength(4);
    expect((await a.get('/api/autosms/stats')).body).toEqual({ upcoming: 1, sent: 0, confirmed: 0, notSent: 2 });
  });

  it('skip and delete (messages go, inbound rows are kept but unlinked)', async () => {
    const a = await admin();
    const e = await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(48 * HOUR));
    // The message must predate the skip. Skipped appointments cannot create texts.
    const sendNow = `/api/autosms/events/${e.id}/send-now`;
    expect((await a.post(sendNow).expect(200)).body.dryRun).toBe(true);
    expect((await a.post(`/api/autosms/events/${e.id}/skip`)).body.status).toBe('skipped');
    expect((await a.post(sendNow).expect(409)).body.code).toBe('excluded_appointment');
    const [m] = await msgs();
    await db.insert(smsInboundMessages).values({ phone: '+12155550101', body: 'YES', matchedEventId: e.id, matchedMessageId: m!.id });
    expect((await a.get(`/api/autosms/messages/event/${e.id}`)).body).toHaveLength(1);
    expect((await a.delete(`/api/autosms/events/${e.id}`)).body).toEqual({ success: true });
    expect(await db.select().from(smsEvents)).toHaveLength(0);
    expect(await msgs()).toHaveLength(0);
    const [inb] = await db.select().from(smsInboundMessages);
    expect(inb).toMatchObject({ matchedEventId: null, matchedMessageId: null });
    expect((await a.post(`/api/autosms/events/${e.id}/skip`)).status).toBe(404);
  });

  it('SMS-021 / A-SMS-12: preview uses the scheduler’s template choice (override → rule → type → Any Type)', async () => {
    const a = await admin();
    const e = await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(48 * HOUR));
    const p1 = (await a.get(`/api/autosms/events/${e.id}/preview`)).body;
    expect(p1).toMatchObject({ to: '+12155550101', from: null, templateName: 'Consultation Confirmation' });
    expect(p1.body).toBe('Hi Jane, this is Ben from ProTech Audio & Video. Just confirming your consultation on Sat, Dec 12 at 10:00 AM. Please reply YES to confirm or NO if you need to reschedule. Thanks!');

    // The rule's own template wins over a higher-priority template of the type.
    const ruleTpl = (await a.post('/api/autosms/templates').send({ name: 'Rule one', eventType: 'consultation', body: 'R {first_name}', priority: 1 })).body;
    await a.post('/api/autosms/templates').send({ name: 'Top priority', eventType: 'consultation', body: 'P {first_name}', priority: 99 });
    const rule = ((await a.get('/api/autosms/rules')).body as Array<typeof smsRules.$inferSelect>).find((r) => r.eventType === 'consultation')!;
    await a.patch(`/api/autosms/rules/${rule.id}`).send({ templateId: ruleTpl.id });
    expect((await a.get(`/api/autosms/events/${e.id}/preview`)).body.templateName).toBe('Rule one');
    // An event override wins over everything.
    const override = (await a.post('/api/autosms/templates').send({ name: 'Override', eventType: 'meeting', body: 'O', priority: 0 })).body;
    await db.update(smsEvents).set({ templateOverrideId: override.id }).where(eq(smsEvents.id, e.id));
    expect((await a.get(`/api/autosms/events/${e.id}/preview`)).body.templateName).toBe('Override');
    // No rule template → type by priority; no type template → "Any Type".
    await db.update(smsEvents).set({ templateOverrideId: null }).where(eq(smsEvents.id, e.id));
    await a.patch(`/api/autosms/rules/${rule.id}`).send({ templateId: 'default' });
    expect((await a.get(`/api/autosms/events/${e.id}/preview`)).body.templateName).toBe('Top priority');
    const m = await addEvent(a, 'Bob Ray', 'meeting 2155550102', at(48 * HOUR));
    await db.update(smsTemplates).set({ isActive: false }).where(eq(smsTemplates.eventType, 'meeting'));
    const none = await a.get(`/api/autosms/events/${m.id}/preview`);
    expect(none.status).toBe(400);
    expect(none.body.error).toBe('No matching template found');
    await a.post('/api/autosms/templates').send({ name: 'Any', eventType: 'unknown', body: 'A {first_name}' });
    expect((await a.get(`/api/autosms/events/${m.id}/preview`)).body).toMatchObject({ templateName: 'Any', body: 'A Bob' });
  });

  it('SMS-016: reparse-all re-runs the parser and keeps an old phone when the new parse finds none', async () => {
    const a = await admin();
    const e = await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(48 * HOUR));
    await db.update(smsEvents).set({ rawDescription: 'project only', fullName: 'X' }).where(eq(smsEvents.id, e.id));
    expect((await a.post('/api/autosms/events/reparse-all')).body).toEqual({ updated: 1 });
    expect(await eventRow(e.id)).toMatchObject({ eventType: 'project', fullName: 'Jane Doe', phoneNormalized: '+12155550101' });
  });
});

describe('Send Now (SMS-022, A-SMS-07, A-SMS-11, A-SMS-14)', () => {
  it('in Dry Run (the default) logs a dry_run text without recording a send time. A second tap does not log twice', async () => {
    const a = await admin();
    const e = await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(48 * HOUR));
    const res = await a.post(`/api/autosms/events/${e.id}/send-now`);
    expect(res.body).toMatchObject({ success: true, dryRun: true });
    expect(res.body.body).toContain('Hi Jane');
    const [m] = await msgs();
    expect(m).toMatchObject({ status: 'dry_run', sentAt: null, sendOffset: 'manual', dedupeKey: `${e.id}:${new Date(e.eventStart).toISOString()}:reminder`, direction: 'outbound' });
    expect((await eventRow(e.id)).status).toBe('scheduled');
    expect((await a.post(`/api/autosms/events/${e.id}/send-now`)).status).toBe(409);
    expect(await msgs()).toHaveLength(1);
    expect(sent).toHaveLength(0);
  });

  it('in Auto mode with ProTech OS texting off the text is held and the event waits as scheduled', async () => {
    const a = await admin();
    await setMode(a, { globalSendEnabled: true, sendMode: 'auto' });
    const e = await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(48 * HOUR));
    const res = await a.post(`/api/autosms/events/${e.id}/send-now`);
    expect(res.body).toMatchObject({ success: false, held: true });
    expect(res.body.error).toContain('OUTBOUND_ENABLED');
    expect((await msgs())[0]).toMatchObject({ status: 'held' });
    expect((await eventRow(e.id)).status).toBe('scheduled');
    expect(sent).toHaveLength(0);

    // Once texting is on, Send Now sends that same held text (no second row).
    texting(true);
    const again = await a.post(`/api/autosms/events/${e.id}/send-now`);
    expect(again.body).toMatchObject({ success: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('https://rest.clicksend.com/v3/sms/send');
    expect(sent[0]!.body).toEqual({ messages: [{ body: expect.stringContaining('Hi Jane'), to: '+12155550101', source: 'ProTech SMS', from: '+12155550000' }] });
    const all = await msgs();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ status: 'sent', providerMessageId: 'cs-1' });
    expect((await eventRow(e.id)).status).toBe('sent');
  });

  it('a ClickSend rejection is saved as failed and the event goes to error', async () => {
    texting(true);
    clicksendReply = () => ({ ok: false, status: 400, json: { response_code: 'BAD', response_msg: 'Invalid recipient' } });
    const a = await admin();
    await setMode(a, { globalSendEnabled: true, sendMode: 'auto' });
    const e = await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(48 * HOUR));
    const res = await a.post(`/api/autosms/events/${e.id}/send-now`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: false, error: 'Invalid recipient' });
    expect((await msgs())[0]).toMatchObject({ status: 'failed', errorDetails: 'Invalid recipient' });
    expect((await eventRow(e.id)).status).toBe('error');
  });

  it('A-SMS-07: an opted-out phone is refused', async () => {
    const a = await admin();
    const e = await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(48 * HOUR));
    await a.post('/api/autosms/opt-outs').send({ phone: '(215) 555-0101' });
    const res = await a.post(`/api/autosms/events/${e.id}/send-now`);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('This phone number is on the opt-out list.');
    expect(await msgs()).toHaveLength(0);
  });

  it('A-SMS-14: Manual Approval queues; Send Now sends the queued text itself', async () => {
    texting(true);
    const a = await admin();
    await setMode(a, { globalSendEnabled: true, sendMode: 'manual_approval' });
    const e = await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(24 * HOUR));
    expect(await runScheduler(db)).toMatchObject({ queued: 1, sent: 0 });
    expect((await msgs())[0]).toMatchObject({ status: 'queued', sendOffset: '24h0m' });
    expect((await eventRow(e.id)).status).toBe('scheduled');
    expect(sent).toHaveLength(0);
    expect((await a.post(`/api/autosms/events/${e.id}/send-now`)).body).toMatchObject({ success: true });
    const all = await msgs();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ status: 'sent', sendOffset: '24h0m' });
    expect(sent).toHaveLength(1);
  });

  it.each(['manual','scheduler'])('claims a saved appointment once with %s in flight against the other sender', async first => {
    texting(true);
    const a = await admin();
    await setMode(a, { globalSendEnabled:true, sendMode:'auto' });
    const event = await addEvent(a, 'Sam Example', 'Consultation 215-555-0101', at(24*HOUR));
    let release!: () => void, entered!: () => void;
    const pause = new Promise<void>(resolve => { release = resolve; });
    const pending = new Promise<void>(resolve => { entered = resolve; });
    let attempts = 0;
    setClickSendFetch(async () => {
      attempts++;
      if (attempts === 1) { entered(); await pause; }
      return Response.json({ response_code:'SUCCESS', data:{ messages:[{ message_id:'private-reference' }] } });
    });
    const manual = () => a.post(`/api/autosms/events/${event.id}/send-now`).then(response => response.status);
    const scheduler = () => runScheduler(db).then(result => result.sent);
    const winner = first === 'manual' ? manual() : scheduler();
    await pending;
    let other;
    try {
      await a.delete(`/api/autosms/events/${event.id}`).expect(409);
      other = first === 'manual' ? await scheduler() : await manual();
    } finally {
      release();
    }
    const won = await winner;
    expect(attempts).toBe(1);
    expect(won).toBe(first === 'manual' ? 200 : 1);
    expect(other).toBe(first === 'manual' ? 0 : 409);
    expect(await msgs()).toMatchObject([{status:'sent'}]);
    expect((await eventRow(event.id)).status).toBe('sent');
  });

  it.each(['timeout','missing receipt','rejected'])('keeps %s distinct, private and blocked after a rule change', async variant => {
    texting(true);
    const a = await admin();
    await setMode(a, {globalSendEnabled:true,sendMode:'auto'});
    const event = await addEvent(a,'Sam Example','Consultation 215-555-0111',at(24*HOUR));
    const eventId = event.id;
    const path = `/api/autosms/events/${eventId}`;
    const sensitive = 'Private provider reference 42 for +12155550111';
    let calls = 0;
    setClickSendFetch(async () => {
      calls++;
      if (variant === 'timeout') throw new Error(sensitive);
      if (variant === 'missing receipt') return Response.json({response_code:'SUCCESS', data:{messages:[{message_id:'  '}]}});
      return Response.json({response_code:'INVALID',response_msg:sensitive},{status:400});
    });
    const deliveryStatus = variant === 'rejected' ? 'failed' : 'unknown';
    const answer = (await a.post(path+'/send-now').expect(200)).body;
    expect(answer.success).toBe(false);
    expect(!!answer.uncertain).toBe(deliveryStatus === 'unknown');
    expect(JSON.stringify(answer)).not.toMatch(/Private|2155550111/);
    expect(await msgs()).toMatchObject([{status:'failed',providerMessageId:null,sentAt:null}]);
    expect((await msgs())[0].errorDetails).not.toMatch(/Private|2155550111/);
    expect((await a.get('/api/autosms/events').expect(200)).body).toMatchObject([{status:'error',deliveryStatus}]);
    const reader = await createUser({email:'operator@example.test',role:'virtual_assistant'});
    const token = (await a.post('/api/admin/tokens').send({name:'SMS monitor',userId:reader.id,scopes:['autosms:read']}).expect(201)).body.token;
    const check = async (name:string,args:object) => {
      const response = await request(app).post('/api/agent/tools/autosms_'+name).set('Authorization','Bearer '+token).send(args).expect(200);
      expect(JSON.stringify(response.body)).not.toMatch(/Private|2155550111|phoneNormalized|providerMessageId|errorDetails|dedupeKey/);
      return response.body.result;
    };
    expect((await check('events',{})).events).toMatchObject([{eventId,deliveryStatus}]);
    expect(await check('event_status',{eventId})).toMatchObject({eventId,deliveryStatus});
    expect((await check('history',{eventId,status:deliveryStatus})).messages).toMatchObject([{eventId,deliveryStatus,sentAt:null}]);
    expect((await check('delivery_check',{eventId})).blockers).toContain(deliveryStatus === 'unknown' ? 'delivery_unknown' : 'previous_failure');
    if (deliveryStatus === 'unknown') await a.delete(path).expect(409);
    await a.post('/api/autosms/rules').send({eventType:'consultation',offsetHours:24,offsetMinutes:0}).expect(200);
    // Even an old event-state reset and legacy key cannot free this occurrence.
    await db.update(smsMessages).set({dedupeKey:`${eventId}:${at(24*HOUR).toISOString()}:manual`});
    await db.update(smsEvents).set({status:'ready'}).where(eq(smsEvents.id,eventId));
    await a.post(path+'/send-now').expect(409);
    expect(await runScheduler(db)).toMatchObject({sent:0});
    expect(calls).toBe(1);
    expect(await msgs()).toHaveLength(1);
  });

  it('reserves one queued reminder across overlapping rules and approves that row once', async () => {
    texting(true);
    const a = await admin();
    await setMode(a, {globalSendEnabled:true,sendMode:'manual_approval'});
    const event = await addEvent(a,'Sam Example','Consultation 215-555-0111',at(24*HOUR));
    await a.post('/api/autosms/rules').send({eventType:'unknown',offsetHours:24,offsetMinutes:0}).expect(200);
    await Promise.all([runScheduler(db),runScheduler(db)]);
    const [queued] = await msgs();
    expect(await msgs()).toMatchObject([{status:'queued'}]);
    const approve = () => a.post(`/api/autosms/events/${event.id}/send-now`);
    const [one,two] = await Promise.all([approve(),approve(),runScheduler(db)]);
    expect([one.status,two.status].sort()).toEqual([200,409]);
    expect(await msgs()).toMatchObject([{id:queued.id,status:'sent'}]);
    expect(sent).toHaveLength(1);
  });

  it('A-SMS-11: two Send Now taps at once send one text', async () => {
    texting(true);
    const a = await admin();
    await setMode(a, { globalSendEnabled: true, sendMode: 'auto' });
    const e = await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(48 * HOUR));
    const [r1, r2] = await Promise.all([a.post(`/api/autosms/events/${e.id}/send-now`), a.post(`/api/autosms/events/${e.id}/send-now`)]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect(sent).toHaveLength(1);
    expect(await msgs()).toHaveLength(1);
  });
});

describe('scheduler (SMS-027..036)', () => {
  it('excludes HBA and virtual appointments even for older events, without blocking an on-site visit', async () => {
    const a = await admin();
    const hba = await addEvent(a, 'HBA board', 'Meeting 215-555-0101', at(24 * HOUR));
    const online = await addEvent(a, 'Lee', 'Consultation 215-555-0102', at(24 * HOUR), 'Zoom');
    const ordinary = await addEvent(a, 'Taylor', 'Meeting 215-555-0103', at(24 * HOUR), '123 Main St');
    expect([hba.status, online.status]).toEqual(['skipped', 'skipped']);
    await db.update(smsEvents).set({ status: 'ready' }).where(eq(smsEvents.id, hba.id));
    await setMode(a, { globalSendEnabled: true, sendMode: 'manual_approval' });
    await runScheduler(db);
    expect((await eventRow(hba.id)).status).toBe('skipped');
    expect((await msgs()).map(m => [m.eventId, m.status])).toEqual([[ordinary.id, 'queued']]);
    expect((await a.post(`/api/autosms/events/${online.id}/send-now`)).status).toBe(409);
    expect(sent).toHaveLength(0);
  });

  async function seededEvent(desc: string, start: Date, title = 'Jane Doe') {
    const a = await admin();
    return addEvent(a, title, desc, start);
  }

  it('sends inside the window only: from one job interval early to one hour late (SMS-030)', async () => {
    const e = await seededEvent('Consultation 215-555-0101', at(24 * HOUR + 11 * 60_000));
    expect(await runScheduler(db)).toMatchObject({ processed: 1, sent: 0 }); // 11 min early
    setSchedulerClock(() => at(60_000));
    expect(await runScheduler(db)).toMatchObject({ dryRun: 1, sent: 0 }); // 10 min early
    expect((await msgs())[0]).toMatchObject({ status: 'dry_run', sendOffset: '24h0m', dedupeKey: `${e.id}:${new Date(e.eventStart).toISOString()}:reminder` });
    expect((await eventRow(e.id)).status).toBe('scheduled');
  });

  it('late by more than an hour: nothing is sent and a "missed" record is kept once (A-SMS-13)', async () => {
    const e = await seededEvent('Consultation 215-555-0101', at(24 * HOUR - 61 * 60_000));
    expect(await runScheduler(db)).toMatchObject({ sent: 0, missed: 1 });
    expect(await runScheduler(db)).toMatchObject({ sent: 0, missed: 0 });
    const all = await msgs();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ status: 'missed', eventId: e.id, sendOffset: '24h0m' });
    expect(all[0]!.dedupeKey).toMatch(/^missed:/);
    expect((await eventRow(e.id)).status).toBe('ready');
  });

  it('SMS-031 / A-SMS-11: two runs inside the window (even at once) send one text', async () => {
    texting(true);
    const a = await admin();
    await setMode(a, { globalSendEnabled: true, sendMode: 'auto' });
    await seededEvent('Consultation 215-555-0101', at(24 * HOUR));
    const [r1, r2] = await Promise.all([runScheduler(db), runScheduler(db)]);
    expect(r1.sent + r2.sent).toBe(1);
    expect((await runScheduler(db)).sent).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it('SMS-034: quiet hours hold texts (9 PM–8 AM Eastern, overnight ranges)', async () => {
    const s = { defaultTimezone: 'America/New_York', quietHoursStart: 21, quietHoursEnd: 8 };
    expect(isInQuietHours(new Date('2026-12-11T02:30:00Z'), s)).toBe(true); // 9:30 PM
    expect(isInQuietHours(new Date('2026-12-11T05:00:00Z'), s)).toBe(true); // midnight
    expect(isInQuietHours(new Date('2026-12-10T13:00:00Z'), s)).toBe(false); // 8 AM
    expect(isInQuietHours(new Date('2026-12-10T12:59:00Z'), s)).toBe(true); // 7:59 AM
    expect(isInQuietHours(new Date('2026-12-10T17:00:00Z'), { ...s, quietHoursStart: 12, quietHoursEnd: 14 })).toBe(true);
    setSchedulerClock(() => new Date('2026-12-11T02:30:00Z'));
    await seededEvent('Consultation 215-555-0101', new Date('2026-12-12T02:30:00Z'));
    expect((await runScheduler(db)).sent).toBe(0);
    expect(await msgs()).toHaveLength(0);
    setSchedulerClock(() => new Date('2026-12-11T13:00:00Z')); // 8 AM: window passed → missed
    expect((await runScheduler(db)).missed).toBe(1);
  });

  it('SMS-029: statuses — skipped, sent, confirmed and opted_out are left; no phone / unknown type / opted-out phones are marked', async () => {
    const a = await admin();
    const noPhone = await addEvent(a, 'A B', 'Consultation', at(24 * HOUR));
    const unknown = await addEvent(a, 'C D', '215-555-0102', at(24 * HOUR));
    const opted = await addEvent(a, 'E F', 'Consultation 215-555-0103', at(24 * HOUR));
    const skipped = await addEvent(a, 'G H', 'Consultation 215-555-0104', at(24 * HOUR));
    await a.post(`/api/autosms/events/${skipped.id}/skip`);
    await db.update(smsEvents).set({ status: 'pending' }).where(eq(smsEvents.id, noPhone.id));
    await db.update(smsEvents).set({ status: 'ready' }).where(eq(smsEvents.id, unknown.id));
    await a.post('/api/autosms/opt-outs').send({ phone: '215.555.0103' });
    const far = await addEvent(a, 'I J', 'Consultation 215-555-0105', at(15 * 24 * HOUR)); // outside the 14-day window
    expect((await runScheduler(db)).processed).toBe(4);
    expect((await eventRow(noPhone.id)).status).toBe('missing_phone');
    expect((await eventRow(unknown.id)).status).toBe('unknown_type');
    expect((await eventRow(opted.id)).status).toBe('opted_out');
    expect((await eventRow(skipped.id)).status).toBe('skipped');
    expect((await eventRow(far.id)).status).toBe('ready');
    expect(await msgs()).toHaveLength(0);
  });

  it('SMS-032: "All Types" rules apply to every type; no active rules = nothing runs', async () => {
    const a = await admin();
    await addEvent(a, 'Jane Doe', 'project 215-555-0101', at(2 * HOUR));
    expect((await runScheduler(db)).sent).toBe(0);
    await a.post('/api/autosms/rules').send({ eventType: 'unknown', offsetHours: 2, offsetMinutes: 0, templateId: 'default' });
    expect(await runScheduler(db)).toMatchObject({ dryRun: 1, sent: 0 });
    expect((await msgs())[0]!.body).toContain('begin your project');
    await db.update(smsRules).set({ isActive: false });
    expect(await runScheduler(db)).toEqual({ processed: 0, sent: 0, dryRun: 0, queued: 0, uncertain: 0, errors: 0, held: 0, missed: 0 });
  });

  it('SMS-033: no template = no text', async () => {
    const a = await admin();
    await addEvent(a, 'Jane Doe', 'meeting 215-555-0101', at(24 * HOUR));
    await db.update(smsTemplates).set({ isActive: false }).where(eq(smsTemplates.eventType, 'meeting'));
    expect((await runScheduler(db)).sent).toBe(0);
    expect(await msgs()).toHaveLength(0);
  });

  it('SMS-035 / SMS-036: each send mode (switch off = dry run; auto sends; failures mark error; held while texting is off)', async () => {
    const a = await admin();
    await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(24 * HOUR));
    await setMode(a, { globalSendEnabled: false, sendMode: 'auto' });
    expect(await runScheduler(db)).toMatchObject({ dryRun: 1, sent: 0 });
    expect((await msgs())[0]!.status).toBe('dry_run');

    await db.delete(smsMessages);
    await db.update(smsEvents).set({ status: 'ready' });
    await setMode(a, { globalSendEnabled: true, sendMode: 'auto' });
    expect(await runScheduler(db)).toMatchObject({ held: 1, sent: 0 });
    expect((await msgs())[0]!.status).toBe('held');
    expect((await db.select().from(smsEvents))[0]!.status).toBe('scheduled');

    await db.delete(smsMessages);
    await db.update(smsEvents).set({ status: 'ready' });
    texting(true);
    clicksendReply = () => ({ ok: false, json: { response_code: 'FAILED', response_msg: 'No credit' } });
    expect(await runScheduler(db)).toMatchObject({ errors: 1 });
    expect((await msgs())[0]).toMatchObject({ status: 'failed', errorDetails: 'No credit' });
    expect((await db.select().from(smsEvents))[0]!.status).toBe('error');

    await db.delete(smsMessages);
    await db.update(smsEvents).set({ status: 'ready' });
    clicksendReply = () => ({ ok: true, json: { response_code: 'SUCCESS', data: { messages: [{ message_id: 'm-1' }] } } });
    expect(await runScheduler(db)).toMatchObject({ sent: 1 });
    expect((await msgs())[0]).toMatchObject({ status: 'sent', providerMessageId: 'm-1', sendOffset: '24h0m' });
    expect((await msgs())[0]!.sentAt).not.toBeNull();
    expect((await msgs())[0]!.scheduledAt!.toISOString()).toBe(T0.toISOString());
  });

  it('keeps an ambiguous provider success out of sent counts and never schedules a second text', async () => {
    const a = await admin();
    await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(24 * HOUR));
    await setMode(a, { globalSendEnabled: true, sendMode: 'auto' });
    texting(true);
    clicksendReply = () => ({ ok: true, json: { response_code: 'SUCCESS', data: { messages: [{ message_id: '   ' }] } } });
    expect(await runScheduler(db)).toMatchObject({ errors: 0, uncertain: 1, sent: 0 });
    expect((await msgs())[0]).toMatchObject({ status: 'failed', providerMessageId: null, errorDetails: expect.stringMatching(/verify/i) });
    await runScheduler(db);
    expect(sent).toHaveLength(1);
    expect(await msgs()).toHaveLength(1);
  });

  it('SMS-057 / A-SMS-16: the job interval setting only widens how early a text may go', async () => {
    const a = await admin();
    await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(24 * HOUR + 14 * 60_000));
    expect((await runScheduler(db)).sent).toBe(0);
    await setMode(a, { jobIntervalMinutes: 15 });
    expect(await runScheduler(db)).toMatchObject({ dryRun: 1, sent: 0 });
  });

  it('A-SMS-15: one text per appointment — a second rule does not fire after a simulation', async () => {
    const a = await admin();
    await a.post('/api/autosms/rules').send({ eventType: 'consultation', offsetHours: 2, offsetMinutes: 0 });
    const e = await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(24 * HOUR));
    expect(await runScheduler(db)).toMatchObject({ dryRun: 1, sent: 0 });
    setSchedulerClock(() => at(22 * HOUR));
    expect((await runScheduler(db)).sent).toBe(0);
    expect((await eventRow(e.id)).status).toBe('scheduled');
  });

  it('SMS-027 / A-SMS-23: the 10-minute job runs the sync (skipped: Calendar not connected) and then the scheduler', async () => {
    const job = listJobs().find((j) => j.name === 'autosms-scheduler')!;
    expect(job.schedule).toBe('*/10 * * * *');
    const a = await admin();
    await a.patch('/api/autosms/settings').send({ calendarSyncEnabled: true, calendarIds: ['primary'] });
    await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(24 * HOUR));
    const r = await runJob(db, 'autosms-scheduler');
    expect(r.status).toBe('ok');
    expect(r.detail).toContain('calendar: 0 new');
    expect(r.detail).toContain('scheduler: 1 event, 0 accepted, 1 simulated');
    // A failing sync does not stop the scheduler.
    setCalendarProvider(async () => { throw new Error('boom'); });
    await db.update(smsEvents).set({ status: 'ready' });
    await db.delete(smsMessages);
    const r2 = await runJob(db, 'autosms-scheduler');
    expect(r2.detail).toContain('calendar sync error: boom');
    expect(r2.detail).toContain('0 accepted, 1 simulated');
    // The cron endpoint needs the cron secret.
    expect((await request(app).get('/api/jobs/autosms-scheduler')).status).toBe(403);
    expect((await request(app).get('/api/jobs/autosms-scheduler').set('Authorization', 'Bearer test-cron-secret-0123456789')).status).toBe(200);
  });

  it('SMS-028: POST /scheduler/run runs it once', async () => {
    const a = await admin();
    await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(24 * HOUR));
    expect((await a.post('/api/autosms/scheduler/run')).body).toEqual({ processed: 1, sent: 0, dryRun: 1, queued: 0, uncertain: 0, errors: 0, held: 0, missed: 0 });
  });
});

describe('inbound replies (SMS-043..048, A-SMS-02, A-SMS-06, A-SMS-20)', () => {
  async function textedEvent(phone = '215-555-0101') {
    const a = await admin();
    const e = await addEvent(a, 'TV Install - Jane Doe', `Consultation ${phone}`, at(24 * HOUR));
    texting(true);
    await setMode(a, { globalSendEnabled: true, sendMode: 'auto' });
    expect(await runScheduler(db)).toMatchObject({ sent: 1 });
    expect(await msgs()).toMatchObject([{ status: 'sent', providerMessageId: 'cs-1' }]);
    // The original invitation was accepted by the fake provider. Simulate replies only.
    texting(false);
    await setMode(a, { globalSendEnabled: false, sendMode: 'dry_run' });
    return { a, e };
  }

  it('the webhook needs the secret; without AUTOSMS_WEBHOOK_SECRET it does not exist', async () => {
    expect((await inbound({ from: '+12155550101', body: 'YES' }, 'wrong-secret-0123456789')).status).toBe(403);
    setEnv({ AUTOSMS_WEBHOOK_SECRET: undefined });
    expect((await inbound({ from: '+12155550101', body: 'YES' })).status).toBe(404);
    setEnv({ AUTOSMS_WEBHOOK_SECRET: SECRET });
    expect((await inbound({ from: '+12155550101' })).status).toBe(400);
    expect((await inbound({ from: '+12155550101', body: 'hi' })).status).toBe(200);
  });

  it('SMS-044: the exact reply words', async () => {
    const { classifyReply } = await import('../../server/autosms/routes');
    for (const w of ['YES', 'y', ' Confirm ', 'CONFIRMED', 'ok', 'Okay']) expect(classifyReply(w)).toBe('yes');
    for (const w of ['NO', 'n', 'Reschedule', 'cancel']) expect(classifyReply(w)).toBe('no');
    for (const w of ['STOP', 'unsubscribe', 'OPTOUT', 'opt-out', 'Opt Out']) expect(classifyReply(w)).toBe('stop');
    for (const w of ['yes please', 'Yes!', 'maybe']) expect(classifyReply(w)).toBe('unknown');
  });

  it('YES confirms, notifies everyone who works in Auto SMS, and sends the YES reply (dry run here)', async () => {
    const { a, e } = await textedEvent();
    // The webhook uses the database clock, dispatch uses the host clock and T0 is only the scheduler clock.
    const [reminder] = await db.update(smsMessages).set({ sentAt: sql`now() - interval '1 minute'` })
      .where(eq(smsMessages.eventId, e.id)).returning();
    const res = await inbound({ from: '+12155550101', body: 'Yes' });
    expect(res.body).toEqual({ success: true });
    expect((await eventRow(e.id)).status).toBe('confirmed');
    const [inb] = await db.select().from(smsInboundMessages);
    expect(inb).toMatchObject({ phone: '+12155550101', replyType: 'yes', matchedEventId: e.id, matchedMessageId: reminder.id, processed: true });
    expect((await a.get('/api/autosms/events').expect(200)).body).toMatchObject([{ id: e.id, status: 'confirmed', replyVerified: true }]);
    expect((await a.get('/api/autosms/stats').expect(200)).body).toMatchObject({ sent: 1, confirmed: 1 });
    const all = await msgs();
    expect(all.map((m) => `${m.direction} ${m.status}`).sort()).toEqual(['inbound delivered', 'outbound dry_run', 'outbound sent']);
    const reply = all.find((m) => m.templateId && m.direction === 'outbound' && !m.dedupeKey)!;
    expect(reply.sentAt).toBeNull();
    expect(reply.body).toBe('Thanks Jane! Your appointment is confirmed. See you on Fri, Dec 11 at 10:00 AM. - Ben, ProTech Audio & Video');
    const notes = await db.select().from(notifications);
    expect(notes).toHaveLength(3); // admin, project manager, virtual assistant (edit or manage); not the technicians
    expect(notes[0]).toMatchObject({ module: 'autosms', title: 'Appointment Confirmed', url: '/auto-sms' });
    expect(notes[0]!.body).toContain('Jane Doe - TV Install - Jane Doe');
    expect(notes[0]!.body).toContain('(215) 555-0101');
    expect(notes[0]!.body).toContain('Reply received: "Yes"');
  });

  it('NO asks to reschedule (amber alert wording) and sends the NO reply; held while texting is off', async () => {
    const { a, e } = await textedEvent();
    await setMode(a, { globalSendEnabled: true, sendMode: 'manual_approval' });
    await inbound({ from: '2155550101', body: 'no' });
    expect((await eventRow(e.id)).status).toBe('reschedule_requested');
    expect((await db.select().from(notifications))[0]!.title).toBe('Appointment Reschedule Requested');
    const reply = (await msgs()).find((m) => m.body.startsWith('Hi Jane, thanks for letting us know'))!;
    expect(reply.status).toBe('held'); // Manual Approval still replies at once (open question 7), but ProTech OS texting is off
  });

  it('STOP opts the phone out; a second STOP is fine (A-SMS-06); unknown replies change nothing', async () => {
    const { e } = await textedEvent();
    await inbound({ from: '+12155550101', body: 'maybe' });
    expect((await eventRow(e.id)).status).toBe('sent');
    expect(await db.select().from(smsInboundMessages)).toMatchObject([{ replyType: 'unknown', matchedEventId: null, matchedMessageId: null }]);
    expect((await inbound({ from: '+12155550101', body: 'STOP' })).status).toBe(200);
    expect((await inbound({ from: '+12155550101', body: 'STOP' })).status).toBe(200);
    expect(await db.select().from(smsOptOuts)).toEqual([expect.objectContaining({ phone: '+12155550101', reason: 'STOP reply' })]);
    expect((await eventRow(e.id)).status).toBe('opted_out');
    expect(await db.select().from(notifications)).toHaveLength(0);
  });

  it('requires an exact original_message_id when provided and never treats the inbound id as the receipt', async () => {
    const { e } = await textedEvent();
    const from = '+12155550101';
    const [reminder] = await msgs();
    const invalid = ['old-replit-receipt', 'CS-1', 'cs-1 ', '', null, ['cs-1']];
    for (const [i, original_message_id] of invalid.entries()) {
      await inbound({ from, body: i % 2 ? 'NO' : 'YES', original_message_id, message_id: i ? `reply-${i}` : 'cs-1' }).expect(200);
    }
    const rows = await db.select().from(smsInboundMessages);
    expect(rows).toHaveLength(invalid.length);
    expect(rows.every(r => r.matchedEventId === null && r.matchedMessageId === null)).toBe(true);
    expect((await eventRow(e.id)).status).toBe('sent');
    expect(await db.select().from(notifications)).toHaveLength(0);
    expect((await msgs()).filter(m => m.direction === 'outbound')).toHaveLength(1);

    await inbound({ from, body: 'NO', original_message_id: 'cs-1', message_id: 'reply-current' }).expect(200);
    expect((await eventRow(e.id)).status).toBe('reschedule_requested');
    expect(await db.select().from(smsInboundMessages).where(eq(smsInboundMessages.messageId, 'reply-current')))
      .toMatchObject([{ matchedEventId: e.id, matchedMessageId: reminder.id }]);
  });

  it('honors STOP with a mismatched original_message_id without changing an unrelated appointment', async () => {
    const { e } = await textedEvent();
    await inbound({ from: '2155550101', body: 'STOP', original_message_id: 'legacy-text' }).expect(200);
    expect(await db.select().from(smsOptOuts)).toMatchObject([{ phone: '+12155550101', reason: 'STOP reply' }]);
    expect(await db.select().from(smsInboundMessages)).toMatchObject([{ replyType: 'stop', matchedEventId: null, matchedMessageId: null }]);
    expect((await eventRow(e.id)).status).toBe('sent');
    expect(await db.select().from(notifications)).toHaveLength(0);
  });

  it('A-SMS-06: a ClickSend retry with the same message id is handled once; form-encoded posts work', async () => {
    await textedEvent();
    const form = () => request(app).post(`/api/webhooks/autosms/clicksend/${SECRET}`).type('form')
      .send({ from: '+12155550101', body: 'YES', message_id: 'abc-1', original_message_id: 'cs-1' });
    expect((await Promise.all([form(), form()])).map(r => r.status)).toEqual([200, 200]);
    expect((await form()).status).toBe(200);
    expect(await db.select().from(smsInboundMessages)).toHaveLength(1);
    expect(await db.select().from(notifications)).toHaveLength(3);
    expect((await msgs()).filter(m => !m.dedupeKey && m.direction === 'outbound')).toHaveLength(1);
  });

  it('a simulation cannot authorize a confirmation or reply after live mode is selected, and STOP still works', async () => {
    const a = await admin();
    const e = await addEvent(a, 'TV Install - Jane Doe', 'Consultation 215-555-0101', at(24 * HOUR));
    await runScheduler(db);
    const before = await eventRow(e.id);
    expect(await msgs()).toMatchObject([{ status: 'dry_run' }]);
    texting(true);
    await setMode(a, { globalSendEnabled: true, sendMode: 'auto' });
    for (const body of ['YES', 'NO', 'STOP']) {
      await inbound({ from: '215-555-0101', body }).expect(200);
    }
    expect(await eventRow(e.id)).toEqual(before);
    expect(await db.select().from(smsOptOuts)).toMatchObject([{ phone: '+12155550101' }]);
    const rows = await db.select().from(smsInboundMessages);
    expect(rows).toHaveLength(3);
    expect(rows.every(r => !r.matchedEventId && !r.matchedMessageId)).toBe(true);
    expect((await msgs()).filter(m => m.direction === 'outbound')).toHaveLength(1);
    expect(await db.select().from(notifications)).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('requires an exact current occurrence, recipient and provider receipt even when the event says sent', async () => {
    const { e } = await textedEvent();
    const [original] = await msgs();
    const phone = original.phone;
    const attempts: Partial<typeof original>[] = [
      { status: 'dry_run' }, { status: 'held' }, { status: 'queued' }, { status: 'sending' }, { status: 'failed' },
      { providerMessageId: ' ' }, { sentAt: null }, { dedupeKey: `${e.id}:${at(12 * HOUR).toISOString()}:reminder` },
    ];
    for (const patch of attempts) {
      await db.update(smsMessages).set({ status: original.status, sentAt: original.sentAt, providerMessageId: original.providerMessageId,
        dedupeKey: original.dedupeKey, ...patch }).where(eq(smsMessages.id, original.id));
      await inbound({ from: phone, body: 'YES' }).expect(200);
    }
    await db.update(smsMessages).set({ dedupeKey: original.dedupeKey }).where(eq(smsMessages.id, original.id));
    await db.update(smsEvents).set({ phoneNormalized: '+12155550199' }).where(eq(smsEvents.id, e.id));
    await inbound({ from: phone, body: 'NO' }).expect(200);
    await db.update(smsEvents).set({ phoneNormalized: phone }).where(eq(smsEvents.id, e.id));
    await db.insert(smsOptOuts).values({ phone });
    await inbound({ from: phone, body: 'YES' }).expect(200);
    const rows = await db.select().from(smsInboundMessages);
    expect(rows).toHaveLength(attempts.length + 2);
    expect(rows.every(r => !r.matchedEventId && !r.matchedMessageId)).toBe(true);
    expect((await eventRow(e.id)).status).toBe('sent');
    expect(await db.select().from(notifications)).toHaveLength(0);
    expect((await msgs()).filter(m => m.direction === 'outbound')).toHaveLength(1);
  });

  it('a second future appointment or uncertain claim cannot redirect a reply to an older reminder', async () => {
    const { a, e } = await textedEvent();
    const other = await addEvent(a, 'Another visit', 'Meeting 215-555-0101', at(36 * HOUR));
    texting(true);
    await setMode(a, { globalSendEnabled: true, sendMode: 'auto' });
    await a.post(`/api/autosms/events/${other.id}/send-now`).expect(200);
    await inbound({ from: '2155550101', body: 'YES' }).expect(200);
    await inbound({ from: '2155550101', body: 'YES', original_message_id: 'cs-1' }).expect(200);
    await db.update(smsMessages).set({ status: 'sending', sentAt: null, providerMessageId: null })
      .where(eq(smsMessages.eventId, other.id));
    await inbound({ from: '2155550101', body: 'NO' }).expect(200);
    expect((await eventRow(e.id)).status).toBe('sent');
    expect((await eventRow(other.id)).status).toBe('sent');
    expect((await db.select().from(smsInboundMessages)).every(r => r.matchedEventId === null)).toBe(true);
    expect(await db.select().from(notifications)).toHaveLength(0);
    expect(sent).toHaveLength(2);
  });

  it('recognizes an exact legacy occurrence with a delivery receipt', async () => {
    const { e } = await textedEvent();
    await db.update(smsMessages).set({ status: 'delivered', dedupeKey: `${e.id}:${at(24 * HOUR).toISOString()}:manual` });
    await inbound({ from: '2155550101', body: 'YES' }).expect(200);
    expect((await eventRow(e.id)).status).toBe('confirmed');
    expect(await db.select().from(notifications)).toHaveLength(3);
  });

  it('A-SMS-20: replies match only appointment texts for events that have not started (not test texts or old events)', async () => {
    const { a, e } = await textedEvent();
    // A test text to the same phone afterwards does not capture the reply.
    texting(true);
    await a.post('/api/autosms/test-sms').send({ phone: '+12155550101' });
    texting(false);
    await inbound({ from: '+12155550101', body: 'YES' });
    expect((await eventRow(e.id)).status).toBe('confirmed');
    // Once the appointment has started, a late YES matches nothing.
    await db.update(smsEvents).set({ status: 'sent' });
    setSchedulerClock(() => at(25 * HOUR));
    await inbound({ from: '+12155550101', body: 'YES' });
    expect((await eventRow(e.id)).status).toBe('sent');
    const last = (await db.select().from(smsInboundMessages)).find((i) => i.matchedEventId === null);
    expect(last).toBeDefined();
  });

  it('Q10: texts to and from a phone that clearly matches one customer go on that customer’s timeline', async () => {
    const [c] = await db.insert(customers).values({ displayName: 'Jane Doe', phone: '(215) 555-0101' }).returning();
    await db.insert(customers).values([{ displayName: 'Twin A', phone: '215-555-0199' }, { displayName: 'Twin B', mobile: '2155550199' }]);
    texting(true);
    const a = await admin();
    await setMode(a, { globalSendEnabled: true, sendMode: 'auto' });
    const e = await addEvent(a, 'TV Install - Jane Doe', 'Consultation 215-555-0101', at(24 * HOUR));
    const other = await addEvent(a, 'Somebody Else', 'Consultation 215-555-0199', at(24 * HOUR));
    await runScheduler(db);
    await inbound({ from: '+12155550101', body: 'YES' });
    const tl = await db.select().from(timelineEvents).where(eq(timelineEvents.customerId, c!.id));
    expect(tl.map((t) => `${t.kind} ${t.module} ${t.title}`).sort()).toEqual([
      'text autosms Text received: TV Install - Jane Doe', 'text autosms Text sent: TV Install - Jane Doe', 'text autosms Text sent: TV Install - Jane Doe',
    ]);
    expect(tl.map((t) => t.body)).toContain('YES');
    // Two customers share the other phone: not matched, so no timeline entry for them.
    expect((await db.select().from(timelineEvents)).filter((t) => t.title.includes('Somebody'))).toHaveLength(0);
    expect(e.id && other.id).toBeTruthy();
    // Dry-run and held texts never reached the client: not on the timeline.
    await db.delete(timelineEvents);
    texting(false);
    await addEvent(a, 'Jane Doe again', 'Consultation 215-555-0101', at(24 * HOUR + 5 * 60_000));
    await runScheduler(db);
    expect(await db.select().from(timelineEvents)).toHaveLength(0);
  });
});

describe('templates, rules, opt-outs, settings (SMS-038, SMS-049, SMS-052, SMS-055, SMS-056, A-SMS-03..05, A-SMS-19)', () => {
  it('template create / edit / delete with checks; a template in use cannot be deleted', async () => {
    const a = await admin();
    expect((await a.post('/api/autosms/templates').send({ name: '', eventType: 'meeting', body: 'x' })).status).toBe(400);
    expect((await a.post('/api/autosms/templates').send({ name: 'x', eventType: 'party', body: 'x' })).status).toBe(400);
    const t = (await a.post('/api/autosms/templates').send({ name: 'Reply maybe', eventType: 'unknown', body: 'Hi', isReplyTemplate: true, replyType: 'unknown', priority: 3 })).body;
    expect(t).toMatchObject({ isActive: true, isReplyTemplate: true, replyType: 'unknown', priority: 3 });
    expect((await a.patch(`/api/autosms/templates/${t.id}`).send({ body: 'Hello', isActive: false })).body).toMatchObject({ body: 'Hello', isActive: false });
    expect((await a.patch('/api/autosms/templates/nope').send({ body: 'x' })).status).toBe(404);
    expect((await a.delete(`/api/autosms/templates/${t.id}`)).body).toEqual({ success: true });
    const used = ((await a.get('/api/autosms/templates')).body as Array<{ name: string; id: string }>).find((x) => x.name === 'Meeting Confirmation')!;
    expect((await a.delete(`/api/autosms/templates/${used.id}`)).status).toBe(409);
  });

  it('rules: "default" stores no template; offsets are checked; edit and delete', async () => {
    const a = await admin();
    const r = (await a.post('/api/autosms/rules').send({ eventType: 'meeting', offsetHours: 2, offsetMinutes: 30, isActive: true, templateId: 'default' })).body;
    expect(r).toMatchObject({ eventType: 'meeting', offsetHours: 2, offsetMinutes: 30, templateId: null });
    expect((await a.post('/api/autosms/rules').send({ eventType: 'meeting', offsetHours: -1 })).status).toBe(400);
    expect((await a.post('/api/autosms/rules').send({ eventType: 'meeting', offsetHours: 1, templateId: 'missing' })).status).toBe(400);
    expect((await a.patch(`/api/autosms/rules/${r.id}`).send({ isActive: false })).body.isActive).toBe(false);
    expect((await a.delete(`/api/autosms/rules/${r.id}`)).body).toEqual({ success: true });
    expect((await a.patch(`/api/autosms/rules/${r.id}`).send({ isActive: true })).status).toBe(404);
  });

  it('A-SMS-05: opt-outs are stored normalized, so a typed number blocks texts; duplicates and bad numbers handled', async () => {
    const a = await admin();
    const o = (await a.post('/api/autosms/opt-outs').send({ phone: '(215) 555-0101' })).body;
    expect(o.phone).toBe('+12155550101');
    expect((await a.post('/api/autosms/opt-outs').send({ phone: '215.555.0101' })).body.id).toBe(o.id);
    expect((await a.post('/api/autosms/opt-outs').send({ phone: '555-01' })).status).toBe(400);
    expect((await a.get('/api/autosms/opt-outs')).body).toHaveLength(1);
    const e = await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(24 * HOUR));
    await runScheduler(db);
    expect((await eventRow(e.id)).status).toBe('opted_out');
    expect((await a.delete(`/api/autosms/opt-outs/${o.id}`)).body).toEqual({ success: true });
    expect((await a.get('/api/autosms/opt-outs')).body).toHaveLength(0);
  });

  it('settings: no ClickSend key anywhere (A-SMS-03/04); bad values are a 400; id and lastSyncAt cannot be set', async () => {
    const a = await admin();
    texting(true);
    const s = (await a.get('/api/autosms/settings')).body;
    expect(JSON.stringify(s)).not.toContain('fake-key');
    expect(s.clicksend).toEqual({ usernameSet: true, apiKeySet: true, fromNumber: '+12155550000' });
    expect(s.outboundEnabled).toBe(true);
    expect(s.webhookConfigured).toBe(true);
    expect('clicksendApiKey' in s).toBe(false);
    expect('slackWebhookUrl' in s).toBe(false);
    expect((await a.patch('/api/autosms/settings').send({ sendMode: 'yolo' })).status).toBe(400);
    expect((await a.patch('/api/autosms/settings').send({ quietHoursStart: 30 })).status).toBe(400);
    const saved = (await a.patch('/api/autosms/settings').send({ ...s, id: 'other', lastSyncAt: '2020-01-01T00:00:00Z', companyName: 'ProTech AV', sendMode: 'manual_approval' })).body;
    expect(saved).toMatchObject({ id: s.id, lastSyncAt: null, companyName: 'ProTech AV', sendMode: 'manual_approval' });
    expect(JSON.stringify(saved)).not.toContain('fake-key');
  });

  it('SMS-053: the test text needs the keys, is held while texting is off, is sent when on, and never to an opted-out number', async () => {
    const a = await admin();
    const none = await a.post('/api/autosms/test-sms').send({ phone: '+12155550101' });
    expect(none.status).toBe(400);
    expect(none.body.error).toContain('CLICKSEND_USERNAME');
    expect((await a.post('/api/autosms/test-sms').send({})).body).toEqual({ success: false, error: 'Phone number is required' });
    setEnv({ CLICKSEND_USERNAME: 'u', CLICKSEND_API_KEY: 'k' });
    const held = (await a.post('/api/autosms/test-sms').send({ phone: '+12155550101' })).body;
    expect(held).toMatchObject({ success: false, held: true });
    expect((await msgs())[0]).toMatchObject({ status: 'held', body: 'Test SMS from ProTech Audio & Video. Your SMS system is working!', eventId: null });
    expect(sent).toHaveLength(0);
    texting(true);
    expect((await a.post('/api/autosms/test-sms').send({ phone: '+12155550101' })).body).toMatchObject({ success: true });
    expect(sent).toHaveLength(1);
    expect((await msgs()).find((m) => m.status === 'sent')!.dedupeKey).toMatch(/^test:\+12155550101:\d+$/);
    await a.post('/api/autosms/opt-outs').send({ phone: '2155550101' });
    expect((await a.post('/api/autosms/test-sms').send({ phone: '+12155550101' })).body.error).toBe('This phone number is on the opt-out list.');
    expect(sent).toHaveLength(1);
  });

  it('SMS-054: validate checks /v3/account with the keys', async () => {
    const a = await admin();
    expect((await a.post('/api/autosms/clicksend/validate')).body).toEqual({ valid: false, error: 'Credentials not configured' });
    setEnv({ CLICKSEND_USERNAME: 'u', CLICKSEND_API_KEY: 'k' });
    expect((await a.post('/api/autosms/clicksend/validate')).body).toEqual({ valid: true });
    expect(sent[0]!.url).toBe('https://rest.clicksend.com/v3/account');
  });

  it('SMS-050: messages newest first', async () => {
    const a = await admin();
    const e1 = await addEvent(a, 'Jane Doe', 'Consultation 215-555-0101', at(24 * HOUR));
    await a.post(`/api/autosms/events/${e1.id}/send-now`);
    await new Promise((r) => setTimeout(r, 5));
    const e2 = await addEvent(a, 'Bob Ray', 'meeting 215-555-0102', at(30 * HOUR));
    await a.post(`/api/autosms/events/${e2.id}/send-now`);
    expect((await a.get('/api/autosms/messages')).body.map((m: { phone: string }) => m.phone)).toEqual(['+12155550102', '+12155550101']);
  });
});

describe('Google Calendar (SMS-001..011, A-SMS-08..10)', () => {
  function fakeCalendar(cals: Record<string, GCalEvent[] | Error>, pageSize = 250) {
    const calls: string[] = [];
    const api: CalendarApi = {
      async listCalendars() {
        return Object.keys(cals).map((id, i) => ({ id, summary: `Cal ${id}`, primary: i === 0 }));
      },
      async listEvents({ calendarId, pageToken, timeMin, timeMax }) {
        calls.push(`${calendarId}:${pageToken ?? ''}`);
        const v = cals[calendarId];
        if (v instanceof Error) throw v;
        const inWindow = (v ?? []).filter((e) => {
          const s = e.start?.dateTime ?? e.start?.date ?? '';
          return s >= timeMin.slice(0, s.length === 10 ? 10 : undefined) && s <= timeMax;
        });
        const startIdx = Number(pageToken ?? 0);
        const items = inWindow.slice(startIdx, startIdx + pageSize);
        const next = startIdx + pageSize < inWindow.length ? String(startIdx + pageSize) : undefined;
        return { items, nextPageToken: next };
      },
    };
    setCalendarProvider(async () => api);
    return calls;
  }
  const ev = (id: string, desc: string, hours: number, extra: Partial<GCalEvent> = {}): GCalEvent => ({
    id, summary: `Appointment - ${id === 'a' ? 'Jane Doe' : 'Bob Ray'}`, description: desc, start: { dateTime: at(hours * HOUR).toISOString() }, end: { dateTime: at((hours + 1) * HOUR).toISOString() }, ...extra,
  });

  it('isolates approved timed visits, skips old windows and freezes on changed wording', async () => {
    const {appointmentRelease} = await import('../../server/autosms/appointments');
    const {integrationSettings} = await import('@shared/schema');
    const owner = await admin();
    const one = ev('a','project 215-555-0101',24);
    fakeCalendar({primary:[one,{...one,id:'copy'},ev('old','project 215-555-0103',23.5),
      ev('day','project 215-555-0102',24,{start:{date:'2026-12-11'}})]});
    await setMode(owner,{calendarSyncEnabled:true,calendarIds:['primary'],calendarFilters:['project'],calendarFilterMode:'include',globalSendEnabled:true,sendMode:'auto'});
    const {vi} = await import('vitest');
    try {
      texting(true);
      for(const [key,value] of Object.entries({VERCEL_ENV:'production',LIVE_DATABASE_URL:process.env.DATABASE_URL,
        PRODUCTION_JOBS_ENABLED:'true',OUTBOUND_ENABLED:'false',AUTOSMS_APPOINTMENTS_FROM:'2026-12-10T14:45:00Z'})) vi.stubEnv(key,value);
      resetEnvCache();
      await db.insert(integrationSettings).values({key:'job:production:autosms-scheduler',enabled:true});
      expect((await runJob(db,'autosms-scheduler')).detail).toContain('Calendar only');
      expect(await msgs()).toHaveLength(0);
      const initial = await appointmentRelease(db,T0);
      expect(initial.blockers).toEqual(['configuration_unapproved']);
      vi.stubEnv('AUTOSMS_APPROVED_CONFIG',initial.fingerprint);
      resetEnvCache();
      expect((await appointmentRelease(db,T0)).active).toBe(true);
      await runJob(db,'autosms-scheduler');
      expect(sent).toHaveLength(1);
      expect(sent[0].body.messages[0].to).toBe('+12155550101');
      expect(await msgs()).toHaveLength(1);
      await runJob(db,'autosms-scheduler');
      await owner.post('/api/autosms/test-sms').send({phone:'+12155550199'}).expect(200);
      expect(sent).toHaveLength(1);
      await db.update(smsTemplates).set({body:'Different'});
      expect((await appointmentRelease(db,T0)).blockers).toContain('configuration_unapproved');
    } finally { vi.unstubAllEnvs(); resetEnvCache(); }
  });

  it('permits only an administrator with an explicit write scope to check setup and sync without sending',async()=>{
    const owner=await admin();
    const user=await createUser({email:'setup-admin@example.com',role:'admin'});
    const key=async(scope:string)=>(await owner.post('/api/admin/tokens').send({userId:user.id,name:'Agent',scopes:[scope]}).expect(201)).body.token;
    const token=await key('autosms:write'), read=await key('autosms:read');
    const call=(tool:string,bearer=token)=>request(app).post('/api/agent/tools/autosms_'+tool).set('Authorization','Bearer '+bearer).send({});
    fakeCalendar({primary:[ev('one','project 215-555-0101',24)]});
    await setMode(owner,{calendarIds:['primary'],calendarFilters:['project']});
    for(const tool of ['calendar_refresh','check_setup','calendar_schedule']) await call(tool,read).expect(403);
    const {vi}=await import('vitest');
    try {
      for(const [key,value] of Object.entries({VERCEL_ENV:'production',LIVE_DATABASE_URL:process.env.DATABASE_URL,
        PRODUCTION_JOBS_ENABLED:'true',OUTBOUND_ENABLED:'false'})) vi.stubEnv(key,value);
      resetEnvCache();
      const enable=()=>request(app).post('/api/agent/tools/autosms_calendar_schedule')
        .set('Authorization','Bearer '+token).send({enabled:true});
      expect((await enable().expect(200)).body.result).toMatchObject({enabled:true,runCount:0});
      vi.stubEnv('OUTBOUND_ENABLED','true'); resetEnvCache();
      await enable().expect(400);
    } finally { vi.unstubAllEnvs(); resetEnvCache(); }
    expect((await call('calendar_refresh').expect(200)).body.result.created).toBe(1);
    const result=(await call('check_setup').expect(200)).body.result;
    expect(result).toMatchObject({accountValid:null,optOutCount:0,active:false});
    expect(JSON.stringify(result)).not.toMatch(/21555501|test-webhook-secret|fake-key/);
    expect(await msgs()).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('not connected: the status says so, Sync Now and the calendar list answer 409, nothing crashes', async () => {
    const a = await admin();
    const st = (await a.get('/api/autosms/calendar/status')).body;
    // D-44: Auto SMS uses the one calendar connected in Admin → Integrations.
    expect(st).toMatchObject({ connected: false, message: 'Google Calendar is not connected. An admin connects it in Admin → Integrations.', account: null, managedIn: '/admin/integrations?section=google_calendar', syncEnabled: false, selectedCalendars: [], lastSyncAt: null });
    const sync = await a.post('/api/autosms/calendar/sync');
    expect(sync.status).toBe(409);
    expect(sync.body.error).toBe('Google Calendar is not connected');
    expect((await a.get('/api/autosms/calendar/list')).status).toBe(409);
  });

  it('SMS-001/002/003/010/011: pulls selected calendars within the window, follows paging, records the sync time', async () => {
    const calls = fakeCalendar({ primary: [ev('a', 'Consultation 215-555-0101', 30), ev('b', 'meeting 215-555-0102', 40), ev('far', 'meeting', 20 * 24)], work: [] }, 1);
    const a = await admin();
    expect((await a.get('/api/autosms/calendar/status')).body.connected).toBe(true);
    expect((await a.get('/api/autosms/calendar/list')).body).toEqual([{ id: 'primary', summary: 'Cal primary', primary: true }, { id: 'work', summary: 'Cal work', primary: false }]);
    // Auto-sync off: the job does not call Calendar; Sync Now does.
    await a.patch('/api/autosms/settings').send({ calendarIds: ['primary'], calendarFilters: [] });
    await runJob(db, 'autosms-scheduler');
    expect(calls).toHaveLength(0);
    const r = (await a.post('/api/autosms/calendar/sync')).body;
    expect(r).toEqual({ created: 2, updated: 0, deleted: 0, total: 2, skippedByFilter: 0 });
    expect(calls).toEqual(['primary:', 'primary:1']);
    const rows = await db.select().from(smsEvents);
    expect(rows.map((e) => `${e.calendarEventId} ${e.calendarId} ${e.status} ${e.eventType} ${e.fullName}`).sort()).toEqual([
      'a primary ready consultation Jane Doe', 'b primary ready meeting Bob Ray',
    ]);
    expect((await a.get('/api/autosms/calendar/status')).body.lastSyncAt).not.toBeNull();
    // SMS-003: a 21-day window brings in the far event.
    await a.patch('/api/autosms/settings').send({ syncWindowDays: 21, calendarSyncEnabled: true });
    expect((await runJob(db, 'autosms-scheduler')).detail).toContain('calendar: 1 new');
  });

  it('SMS-004/005: include and exclude keyword filters on the description; "service call" always matches', async () => {
    fakeCalendar({ primary: [ev('a', 'Consultation 215-555-0101', 30), ev('b', 'Service call - TV 215-555-0102', 40), ev('c', 'Dentist', 50, { summary: 'Consultation Dentist' })] });
    const a = await admin();
    await a.patch('/api/autosms/settings').send({ calendarIds: ['primary'], calendarFilters: ['CONSULTATION'], calendarFilterMode: 'include' });
    expect((await a.post('/api/autosms/calendar/sync')).body).toMatchObject({ created: 2, skippedByFilter: 1 });
    await db.delete(smsEvents);
    await a.patch('/api/autosms/settings').send({ calendarFilterMode: 'exclude' });
    expect((await a.post('/api/autosms/calendar/sync')).body).toMatchObject({ created: 1, skippedByFilter: 2 });
    expect((await db.select().from(smsEvents))[0]!.calendarEventId).toBe('c');
  });

  it('SMS-006/007/008: changes update the row; a moved test event gets a separate simulation; statuses are recomputed', async () => {
    const list = [ev('a', 'Consultation 215-555-0101', 24), ev('b', 'meeting', 30)];
    fakeCalendar({ primary: list });
    const a = await admin();
    await a.patch('/api/autosms/settings').send({ calendarIds: ['primary'], calendarFilters: [], calendarSyncEnabled: true });
    expect((await a.post('/api/autosms/scheduler/run')).body).toMatchObject({ dryRun: 1, sent: 0 });
    const [ea] = await db.select().from(smsEvents).where(eq(smsEvents.calendarEventId, 'a'));
    expect(ea!.status).toBe('scheduled');
    const [eb] = await db.select().from(smsEvents).where(eq(smsEvents.calendarEventId, 'b'));
    expect(eb!.status).toBe('missing_phone');
    list[0] = ev('a', 'Consultation 215-555-0101', 48);
    list[1] = ev('b', 'meeting 215-555-0109', 30);
    expect((await a.post('/api/autosms/calendar/sync')).body).toMatchObject({ updated: 2, created: 0 });
    expect(await eventRow(ea!.id)).toMatchObject({ status: 'ready' });
    expect(await eventRow(eb!.id)).toMatchObject({ status: 'ready', phoneNormalized: '+12155550109' });
    setSchedulerClock(() => at(24 * HOUR));
    expect((await a.post('/api/autosms/scheduler/run')).body).toMatchObject({ dryRun: 1, sent: 0 }); // the new time has its own dedupe key
  });

  it('rechecks opt-out and appointment identity after calendar verification and before the claim', async () => {
    texting(true);
    const a = await admin();
    const invite = ev('a','Consultation 215-555-0101',24);
    fakeCalendar({primary:[invite]});
    await setMode(a,{calendarFilters:[],calendarSyncEnabled:true,globalSendEnabled:true,sendMode:'manual_approval'});
    await a.post('/api/autosms/scheduler/run').expect(200);
    const [queued] = await msgs();
    const eventId = queued.eventId!;
    let change: 'optout'|'time' = 'optout';
    setCalendarProvider(async () => ({
      async listCalendars() { return [{id:'primary',summary:'Primary',primary:true}]; },
      async listEvents() {
        if (change === 'optout') await db.insert(smsOptOuts).values({phone:queued.phone});
        else await db.update(smsEvents).set({eventStart:at(48*HOUR)}).where(eq(smsEvents.id,eventId));
        return {items:[invite]};
      },
    }));
    const url = `/api/autosms/events/${eventId}/send-now`;
    await a.post(url).expect(409);
    expect(await db.select().from(smsOptOuts)).toHaveLength(1);
    await db.delete(smsOptOuts);
    change = 'time';
    await a.post(url).expect(409);
    expect((await eventRow(eventId)).eventStart).toEqual(at(48*HOUR));
    expect(await msgs()).toEqual([queued]);
    expect(sent).toHaveLength(0);
  });

  it('allows a genuinely rebooked time without accepting a late receipt for the previous occurrence', async () => {
    texting(true);
    const a = await admin();
    const list = [ev('a','Consultation 215-555-0101',24)];
    fakeCalendar({primary:list});
    await setMode(a,{calendarFilters:[],calendarSyncEnabled:true,globalSendEnabled:true,sendMode:'auto'});
    await a.post('/api/autosms/calendar/sync').expect(200);
    const [event] = await db.select().from(smsEvents);
    const url = `/api/autosms/events/${event.id}/send-now`;
    let calls = 0;
    setClickSendFetch(async () => {
      calls++;
      if (calls === 1) {
        list[0] = ev('a','Consultation 215-555-0101',48);
        await a.post('/api/autosms/calendar/sync').expect(200);
      }
      return Response.json({response_code:'SUCCESS',data:{messages:[{message_id:'private-id-'+calls}]}});
    });
    await a.post(url).expect(200);
    expect((await eventRow(event.id))).toMatchObject({status:'ready',eventStart:at(48*HOUR)});
    expect((await a.get('/api/autosms/events')).body).toMatchObject([{deliveryStatus:null}]);
    await a.post(url).send({expectedStart:event.eventStart,expectedUpdatedAt:event.updatedAt}).expect(409);
    expect(calls).toBe(1);
    await a.post(url).send({expectedStart:at(48*HOUR)}).expect(200);
    await a.post(url).expect(409);
    expect(calls).toBe(2);
    expect(new Set((await msgs()).map(m => m.dedupeKey)).size).toBe(2);
  });

  it('a conference added after queueing blocks approval and auto-replies, even if a filter now hides the invite', async () => {
    const invite = ev('a', 'Meeting 215-555-0101', 24);
    fakeCalendar({ primary: [invite] });
    const a = await admin();
    await setMode(a, { calendarFilters: ['meeting'], calendarSyncEnabled: true, globalSendEnabled: true, sendMode: 'manual_approval' });
    expect((await a.post('/api/autosms/scheduler/run')).body).toMatchObject({ queued: 1, sent: 0 });
    const [queued] = await msgs();
    expect(queued?.status).toBe('queued');
    invite.description = 'Schedule updated';
    invite.conferenceData = { entryPoints: [{ entryPointType: 'video', uri: 'https://example.invalid/conf' }] };
    await a.post('/api/autosms/calendar/sync');
    const id = queued!.eventId!;
    expect((await eventRow(id)).status).toBe('skipped');
    expect((await a.post(`/api/autosms/events/${id}/send-now`)).status).toBe(409);
    await inbound({ from: '+12155550101', body: 'YES' });
    expect((await eventRow(id)).status).toBe('skipped');
    expect((await msgs()).filter(m => m.direction === 'outbound')).toEqual([queued]);
    expect(sent).toHaveLength(0);
  });

  it('an approved calendar reminder cannot be sent again by a second tap', async () => {
    texting(true);
    fakeCalendar({ primary: [ev('a', 'Meeting 215-555-0101', 24)] });
    const a = await admin();
    await setMode(a, { calendarSyncEnabled: true, calendarFilters: [], globalSendEnabled: true, sendMode: 'manual_approval' });
    expect((await a.post('/api/autosms/scheduler/run')).body).toMatchObject({ queued: 1, sent: 0 });
    const [queued] = await msgs();
    const url = `/api/autosms/events/${queued!.eventId}/send-now`;
    expect((await a.post(url)).body.success).toBe(true);
    expect((await a.post(url)).status).toBe(409);
    expect(sent).toHaveLength(1);
    expect(await msgs()).toHaveLength(1);
  });

  it('between syncs, rechecks before approval and leaves replies to queued texts unmatched', async () => {
    const invite = ev('a', 'Meeting 215-555-0101', 24);
    const calls = fakeCalendar({ primary: [invite] });
    const a = await admin();
    await setMode(a, { calendarSyncEnabled: true, calendarFilters: [], globalSendEnabled: true, sendMode: 'manual_approval' });
    expect((await a.post('/api/autosms/scheduler/run')).body).toMatchObject({ queued: 1, sent: 0 });
    const [queued] = await msgs();
    invite.hangoutLink = 'https://meet.google.com/example';
    expect((await a.post(`/api/autosms/events/${queued!.eventId}/send-now`)).status).toBe(409);
    await inbound({ from: '+12155550101', body: 'YES' });
    expect(calls).toHaveLength(2); // The queued reminder was never submitted. No reply check is needed.
    expect(await db.select().from(smsInboundMessages)).toMatchObject([{ matchedEventId: null, matchedMessageId: null }]);
    expect(await db.select().from(notifications)).toHaveLength(0);
    expect((await msgs()).filter(m => m.direction === 'outbound')).toEqual([queued]);
    expect(sent).toHaveLength(0);
  });

  it('checks the current calendar before confirming, alerting or replying to an accepted reminder', async () => {
    const invite = ev('a', 'Meeting 215-555-0101', 24);
    const cals: Record<string, GCalEvent[] | Error> = { primary: [invite] };
    fakeCalendar(cals);
    const a = await admin();
    texting(true);
    await setMode(a, { calendarSyncEnabled: true, calendarFilters: [], globalSendEnabled: true, sendMode: 'auto' });
    expect((await a.post('/api/autosms/scheduler/run')).body.sent).toBe(1);
    const [original] = await msgs();
    expect(original).toMatchObject({ status: 'sent', providerMessageId: 'cs-1' });
    const id = original.eventId!;
    for (const update of [
      [{ ...invite, hangoutLink: 'https://meet.google.com/example' }], [{ ...invite, status: 'cancelled' }],
      [ev('a', 'Meeting 215-555-0101', 48)], [], new Error('Calendar unavailable'),
    ]) {
      cals.primary = update;
      await inbound({ from: original.phone, body: 'YES' }).expect(200);
      expect((await eventRow(id)).status).toBe('sent');
    }
    expect((await db.select().from(smsInboundMessages)).every(r => !r.matchedEventId && !r.matchedMessageId)).toBe(true);
    expect(await db.select().from(notifications)).toHaveLength(0);
    expect(sent).toHaveLength(1);
    cals.primary = [invite];
    await inbound({ from: original.phone, body: 'YES', message_id: 'actual-reply' }).expect(200);
    expect((await eventRow(id)).status).toBe('confirmed');
    expect(await db.select().from(notifications)).toHaveLength(3);
    expect(sent).toHaveLength(2);
  });

  it('rechecks local changes under lock after verifying the calendar, and STOP needs no remote lookup', async () => {
    const invite = ev('a', 'Consultation 215-555-0101', 24);
    fakeCalendar({ primary: [invite] });
    const a = await admin();
    texting(true);
    await setMode(a, { calendarSyncEnabled: true, calendarFilters: [], globalSendEnabled: true, sendMode: 'auto' });
    expect((await a.post('/api/autosms/scheduler/run')).body.sent).toBe(1);
    const [original] = await msgs();
    const id = original.eventId!;
    let reads = 0;
    setCalendarProvider(async () => ({
      async listCalendars() { return [{ id: 'primary', summary: 'Primary', primary: true }]; },
      async listEvents() {
        if (++reads === 1) await db.insert(smsOptOuts).values({ phone: original.phone });
        else await db.update(smsEvents).set({ eventStart: at(48 * HOUR) }).where(eq(smsEvents.id, id));
        return { items: [invite] };
      },
    }));
    await inbound({ from: original.phone, body: 'YES' }).expect(200);
    expect(await db.select().from(smsOptOuts)).toHaveLength(1);
    await db.delete(smsOptOuts);
    await inbound({ from: original.phone, body: 'NO' }).expect(200);
    expect((await eventRow(id)).eventStart).toEqual(at(48 * HOUR));
    await inbound({ from: original.phone, body: 'STOP' }).expect(200);
    expect(reads).toBe(2);
    expect(await db.select().from(smsOptOuts)).toMatchObject([{ phone: original.phone }]);
    expect((await eventRow(id)).status).toBe('sent');
    expect((await db.select().from(smsInboundMessages)).every(r => !r.matchedEventId && !r.matchedMessageId)).toBe(true);
    expect(await db.select().from(notifications)).toHaveLength(0);
    expect(sent).toHaveLength(1);
  });

  it('SMS-009 / A-SMS-08 / A-SMS-09: removed events are deleted unless texted, started, or their calendar failed to load', async () => {
    const cals: Record<string, GCalEvent[] | Error> = {
      primary: [ev('a', 'Consultation 215-555-0101', 30), ev('b', 'meeting 215-555-0102', 40)],
      work: [ev('w', 'meeting 215-555-0103', 50)],
    };
    fakeCalendar(cals);
    const a = await admin();
    await a.patch('/api/autosms/settings').send({ calendarIds: ['primary', 'work'], calendarFilters: [] });
    await a.post('/api/autosms/calendar/sync');
    const manual = await addEvent(a, 'Hand made', 'meeting 2155550104', at(30 * HOUR));
    const [eb] = await db.select().from(smsEvents).where(eq(smsEvents.calendarEventId, 'b'));
    await db.update(smsEvents).set({ status: 'sent' }).where(eq(smsEvents.id, eb!.id));
    // b (sent) and a vanish from primary; work fails to load this time.
    cals.primary = [];
    cals.work = new Error('Google 500');
    expect((await a.post('/api/autosms/calendar/sync')).body).toMatchObject({ deleted: 0, partial: true });
    expect((await db.select().from(smsEvents)).map(e => e.calendarEventId ?? 'manual').sort()).toEqual(['a', 'b', 'manual', 'w']);
    cals.work = [ev('w', 'meeting 215-555-0103', 50)];
    expect((await a.post('/api/autosms/calendar/sync')).body.deleted).toBe(1);
    const ids = (await db.select().from(smsEvents)).map((e) => e.calendarEventId ?? 'manual').sort();
    expect(ids).toEqual(['b', 'manual', 'w']);
    expect(manual.id).toBeTruthy();
    // An event that has already started is kept even though Google no longer returns it.
    cals.work = [];
    setSchedulerClock(() => at(51 * HOUR));
    expect((await a.post('/api/autosms/calendar/sync')).body.deleted).toBe(0);
    expect((await db.select().from(smsEvents)).map((e) => e.calendarEventId ?? 'manual').sort()).toEqual(['b', 'manual', 'w']);
  });

  it('A-SMS-10: an all-day event starts at midnight Eastern on its own day', async () => {
    fakeCalendar({ primary: [{ id: 'd', summary: 'Install - Jane Doe', description: 'project 215-555-0101', start: { date: '2026-12-12' }, end: { date: '2026-12-13' } }] });
    const a = await admin();
    await a.patch('/api/autosms/settings').send({ calendarIds: ['primary'], calendarFilters: [] });
    await a.post('/api/autosms/calendar/sync');
    const [row] = await db.select().from(smsEvents);
    expect(row!.eventStart.toISOString()).toBe('2026-12-12T05:00:00.000Z');
    expect(row!.eventEnd!.toISOString()).toBe('2026-12-13T05:00:00.000Z');
    expect(zonedMidnight('2026-07-04', 'America/New_York').toISOString()).toBe('2026-07-04T04:00:00.000Z');
    const preview = (await a.get(`/api/autosms/events/${row!.id}/preview`)).body.body;
    expect(preview).toContain('Sat, Dec 12 at 12:00 AM');
  });
});

describe('scheduled job registration', () => {
  it('autosms-scheduler has the Vercel cron every 10 minutes', async () => {
    const { readFileSync } = await import('node:fs');
    const crons: Array<{ path: string; schedule: string }> = JSON.parse(readFileSync('vercel.json', 'utf8')).crons;
    expect(crons).toContainEqual({ path: '/api/jobs/autosms-scheduler', schedule: '*/10 * * * *' });
  });
});

describe('Auto SMS read-only agent diagnostics', () => {
  async function historyReader(owner: Awaited<ReturnType<typeof admin>>) {
    const reader = await createUser({ email:'history-reader@example.test', role:'virtual_assistant' });
    const token = (await owner.post('/api/admin/tokens').send({name:'Read SMS history',userId:reader.id,scopes:['autosms:read']}).expect(201)).body.token;
    return async (tool: string, args: object) => {
      const res = await request(app).post('/api/agent/tools/autosms_' + tool)
        .set('Authorization', 'Bearer ' + token).send(args).expect(200);
      expect(JSON.stringify(res.body)).not.toMatch(/21555501|fixture-reference|private-text|providerMessageId|dedupeKey|matchedMessageId|matchedEventId/);
      return res.body.result;
    };
  }

  it('distinguishes historic simulations, current receipts, confirmation and missing proof without altering history', async () => {
    const owner = await admin();
    const e = await addEvent(owner, 'Example Project', 'Consultation 215-555-0111', at(24 * HOUR));
    const eventId = e.id;
    const read = await historyReader(owner);
    const stats = async (sent: number, confirmed = 0) => {
      const actual = (await owner.get('/api/autosms/stats').expect(200)).body;
      expect(actual).toEqual({ upcoming:1, sent, confirmed, notSent:0 });
      expect((await read('status',{})).stats).toEqual(actual);
    };
    const prefix = eventId + ':' + at(24 * HOUR).toISOString() + ':';
    const base = { eventId, phone:'+12155550111', direction:'outbound' as const, body:'private-text' };
    await db.update(smsEvents).set({status:'sent'}).where(eq(smsEvents.id,eventId));
    await stats(0);
    expect(await read('event_status',{eventId})).toMatchObject({submitted:false,displayStatus:'unverified'});
    await db.insert(smsMessages).values({...base,status:'dry_run',dedupeKey:prefix+'manual',sentAt:T0});
    const [snapshot] = await msgs();
    await stats(0);
    expect((await read('events',{status:'sent'})).events).toMatchObject([{eventId,status:'sent',submitted:false,displayStatus:'dry_run'}]);
    expect((await read('delivery_check',{eventId})).blockers).toContain('simulation_recorded');
    expect((await read('history',{eventId})).messages).toMatchObject([{status:'dry_run',sentAt:null}]);
    for (const path of ['/api/autosms/messages','/api/autosms/messages/event/'+eventId]) {
      expect((await owner.get(path).expect(200)).body).toMatchObject([{status:'dry_run',sentAt:null}]);
    }
    expect((await msgs())[0]).toEqual(snapshot);
    expect(snapshot!.sentAt).toEqual(T0);
    await db.update(smsEvents).set({status:'confirmed'}).where(eq(smsEvents.id,eventId));
    expect(await read('event_status',{eventId})).toMatchObject({displayStatus:'check_reply'});
    await stats(0);
    const [receipt] = await db.insert(smsMessages).values({...base,status:'sent',dedupeKey:prefix+'reminder',sentAt:T0}).returning();
    await stats(0);
    expect((await read('history',{eventId,status:'unknown'})).messages).toMatchObject([{id:receipt!.id,deliveryStatus:'unknown'}]);
    expect((await read('history',{eventId,status:'sent'})).messages).toHaveLength(0);
    await db.update(smsMessages).set({providerMessageId:'fixture-reference'}).where(eq(smsMessages.id,receipt!.id));
    await stats(1,0);
    const unverified = { eventId, status:'confirmed', submitted:true, replyVerified:false, displayStatus:'check_reply' };
    expect(await read('event_status',{eventId})).toMatchObject({...unverified,deliveryStatus:'sent'});
    expect((await owner.get('/api/autosms/events').expect(200)).body).toMatchObject([{id:eventId,status:'confirmed',replyVerified:false}]);
    await db.update(smsMessages).set({status:'delivered'}).where(eq(smsMessages.id,receipt!.id));
    expect((await read('events',{})).events).toMatchObject([{...unverified,deliveryStatus:'delivered'}]);
    await stats(1,0);
    await db.update(smsEvents).set({phoneNormalized:'+12155550199'}).where(eq(smsEvents.id,eventId));
    await stats(0);
    expect(await read('event_status',{eventId})).toMatchObject({submitted:false,deliveryStatus:'unknown'});
    await db.update(smsEvents).set({eventStart:at(26 * HOUR),phoneNormalized:base.phone}).where(eq(smsEvents.id,eventId));
    await stats(0);
    expect(await read('event_status',{eventId})).toMatchObject({submitted:false,deliveryStatus:null});
    const [rejected] = await db.insert(smsMessages).values([
      { ...base, status:'failed' },
      { ...base, status:'failed', errorDetails:SMS_UNCERTAIN },
      { ...base, status:'failed', errorDetails:SMS_MISSING_REFERENCE },
      { ...base, status:'sent', sentAt:T0, providerMessageId:' \t' },
    ]).returning();
    expect((await read('history',{eventId,status:'failed',limit:1}))).toMatchObject({
      messages:[{id:rejected!.id,deliveryStatus:'failed'}],nextOffset:null,
    });
    expect((await read('history',{eventId,status:'unknown'})).messages)
      .toMatchObject(Array(3).fill({deliveryStatus:'unknown'}));
    expect((await read('history',{eventId,status:'sent'})).messages).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('verifies only the latest unambiguous processed reply for this recipient, event and accepted reminder', async () => {
    const owner = await admin();
    const read = await historyReader(owner);
    const phone = '+12155550111';
    const [event, other] = await db.insert(smsEvents).values([
      { rawTitle: 'Visit', eventStart: at(24 * HOUR), phoneNormalized: phone, status: 'confirmed' },
      { rawTitle: 'Another visit', eventStart: at(48 * HOUR), phoneNormalized: phone },
    ]).returning();
    const eventId = event.id;
    const outbound = { eventId, phone, direction: 'outbound', status: 'sent', sentAt: T0, body: 'private-text' } as const;
    const [current, previous] = await db.insert(smsMessages).values([
      { ...outbound, dedupeKey: eventId + ':' + event.eventStart.toISOString() + ':reminder', providerMessageId: 'fixture-reference-current' },
      { ...outbound, dedupeKey: eventId + ':' + at(12 * HOUR).toISOString() + ':manual', providerMessageId: 'fixture-reference-previous' },
    ]).returning();
    const yes = { phone, body: 'private-text', replyType: 'yes', processed: true, createdAt: T0,
      matchedEventId: eventId, matchedMessageId: current.id } as const;
    const verify = async (status: 'confirmed' | 'reschedule_requested', replyVerified: boolean) => {
      const expected = { eventId, status, submitted: true, replyVerified, displayStatus: replyVerified ? status : 'check_reply' };
      expect(await read('event_status', { eventId })).toMatchObject(expected);
      expect((await read('events', { status })).events).toMatchObject([expected]);
      const rows = (await owner.get('/api/autosms/events').expect(200)).body;
      expect(rows).toContainEqual(expect.objectContaining({ id: eventId, status, replyVerified }));
      expect(JSON.stringify(rows)).not.toMatch(/private-text|fixture-reference|matchedMessageId|matchedEventId/);
      expect((await read('status', {})).stats).toMatchObject({ sent: 1, confirmed: status === 'confirmed' && replyVerified ? 1 : 0 });
    };
    await db.insert(smsInboundMessages).values([
      { ...yes, matchedEventId: other.id }, { ...yes, matchedMessageId: previous.id }, { ...yes, phone: '+12155550199' },
      { ...yes, processed: false }, { ...yes, createdAt: at(-1) },
    ]);
    await verify('confirmed', false);
    await db.insert(smsInboundMessages).values({ ...yes, messageId: 'fixture-reference-inbound' });
    await verify('confirmed', true); // Equality at the provider acceptance timestamp is valid.
    await db.insert(smsInboundMessages).values({ ...yes, replyType: 'no', createdAt: at(1000) });
    await verify('confirmed', false);
    await db.update(smsEvents).set({ status: 'reschedule_requested' }).where(eq(smsEvents.id, eventId));
    await verify('reschedule_requested', true);
    await db.insert(smsInboundMessages).values({ ...yes, createdAt: at(1000) });
    const before = await db.select().from(smsInboundMessages).orderBy(smsInboundMessages.id);
    await verify('reschedule_requested', false);
    expect((await eventRow(eventId)).status).toBe('reschedule_requested');
    // A tie cannot prove either stored flag, regardless of row order.
    await db.update(smsEvents).set({ status: 'confirmed' }).where(eq(smsEvents.id, eventId));
    await verify('confirmed', false);
    expect(await db.select().from(smsInboundMessages).orderBy(smsInboundMessages.id)).toEqual(before);
    expect((await eventRow(eventId)).status).toBe('confirmed');
    expect(await msgs()).toHaveLength(2);
    expect(await db.select().from(notifications)).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it.each(['manual','reminder'])('keeps the simulation for %s through a mode change and after the deadline', async (suffix) => {
    const owner = await admin();
    const visit = await addEvent(owner,'Event','Consultation 215-555-0178',at(24*HOUR));
    expect(await runScheduler(db)).toMatchObject({sent:0,queued:0,dryRun:1});
    const [original] = await msgs();
    expect(original).toMatchObject({status:'dry_run',sentAt:null,providerMessageId:null});
    if (suffix === 'manual') await db.update(smsMessages).set({
      dedupeKey:visit.id+':'+at(24*HOUR).toISOString()+':manual',
    }).where(eq(smsMessages.id,original!.id));
    texting(true);
    await setMode(owner,{globalSendEnabled:true,sendMode:'auto'});
    for(const ms of [5*60_000,61*60_000]) {
      setSchedulerClock(() => at(ms));
      expect(await runScheduler(db)).toMatchObject({sent:0,errors:0,held:0,queued:0,missed:0,uncertain:0,dryRun:0});
      await owner.post('/api/autosms/events/'+visit.id+'/send-now').expect(409);
    }
    expect(await msgs()).toMatchObject([{id:original!.id,status:'dry_run',sentAt:null}]);
    expect((await eventRow(visit.id)).status).toBe('scheduled');
    expect(sent).toHaveLength(0);
  });

  it('uses saved data with no seeding, sends or sync and keeps phone numbers, invitation text and credentials private', async () => {
    const owner = await admin();
    const reader = await createUser({ email: 'reader-sms@example.com', role: 'virtual_assistant' });
    const denied = await createUser({ email: 'no-sms@example.com', role: 'technician' });
    const key = async (userId: string, scope: string) => (await owner.post('/api/admin/tokens')
      .send({ name: 'SMS fixture', userId, scopes: [scope] }).expect(201)).body.token;
    const token = await key(reader.id, 'autosms:read');
    const noRole = await key(denied.id, 'autosms:read');
    const noScope = await key(reader.id, 'crm:read');
    const call = (tool: string, args: object, bearer = token) => request(app).post('/api/agent/tools/autosms_' + tool)
      .set('Authorization', 'Bearer ' + bearer).send(args);
    texting(true);
    setCalendarProvider(async () => null);
    expect((await call('status', {}).expect(200)).body.result.settings).toBeNull();
    expect(await db.select().from(smsSettings)).toHaveLength(0);
    await db.insert(smsSettings).values({ calendarIds: ['private@example.com'], senderName: 'hidden sender', companyName: 'hidden company' });
    const [tpl] = await db.insert(smsTemplates).values({
      name: 'Private template name', eventType: 'meeting', body: 'Hi {first_name}, see you on {date} at {time}. {notes} {address} {location} {sender_name}',
    }).returning();
    const phone = '+12155550100';
    const [event, other] = await db.insert(smsEvents).values([
      { rawTitle: 'Private title', rawDescription: 'Private invitation', fullName: 'Jane Jones', eventType: 'meeting', eventStart: at(HOUR),
        phone, phoneNormalized: phone, notes: 'Private notes', address: 'Private home', rawLocation: 'Private location', status: 'ready' },
      { rawTitle: 'HBA virtual meeting', eventType: 'meeting', eventStart: at(2 * HOUR), status: 'skipped' },
    ]).returning();
    await db.insert(smsOptOuts).values({ phone, reason: 'Private reason' });
    const { id: eventId } = event!;
    await db.insert(smsMessages).values({ eventId, phone, direction: 'outbound', status: 'held', body: 'Private message',
      providerMessageId: 'Private provider', errorDetails: 'Private error', dedupeKey: 'Private ' + phone });
    const before = await msgs();
    const snapshot = async (tool: string, args: object) => {
      const { body } = await call(tool, args).expect(200);
      expect(JSON.stringify(body)).not.toMatch(/215555|private|hidden sender|fake-key|test-webhook-secret|phoneNormalized|apiKey|fromNumber/i);
      return body.result;
    };
    expect((await snapshot('status', {})).providerConfigured).toBe(true);
    expect((await snapshot('events', { limit: 1 })).nextOffset).toBe(1);
    expect((await snapshot('events', { q: 'jones' })).events).toMatchObject([{ eventId, name: 'Jane Jones' }]);
    expect(await snapshot('event_status', { eventId })).toMatchObject({ optedOut: true, excluded: false });
    expect(await snapshot('event_status', { eventId: other!.id })).toMatchObject({ optedOut: null, excluded: true });
    expect((await snapshot('history', { eventId, status: 'held' })).messages).toMatchObject([{ eventId, status: 'held' }]);
    expect((await snapshot('delivery_check', { eventId })).blockers).toContain('opted_out');
    await call('delivery_check', { eventId, send: true }).expect(400);
    const preview = await snapshot('preview', { eventId });
    expect(preview.body).toContain('Hi [first name], see you on');
    expect(preview.body).toContain('[notes]');
    await db.update(smsTemplates).set({ body: 'Call (215) 555-0100' }).where(eq(smsTemplates.id, tpl!.id));
    expect(await snapshot('preview', { eventId })).toMatchObject({ body: null, withheld: true });
    for (const tool of ['events', 'event_status', 'preview', 'history', 'status']) {
      await call(tool, {}, noRole).expect(403);
      await call(tool, {}, noScope).expect(403);
    }
    await call('preview', { eventId, send: true }).expect(400);
    await call('event_status', { eventId, replyVerified: true }).expect(400);
    await call('events', { replyVerified: true }).expect(400);
    await call('history', { from: at(HOUR).toISOString(), until: T0.toISOString() }).expect(400);
    await call('event_status', { eventId: 'missing' }).expect(404);
    expect(await msgs()).toEqual(before);
    expect((await eventRow(eventId)).status).toBe('ready');
    expect(sent).toHaveLength(0);
  });
});
