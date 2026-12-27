// Communications integrations (docs/features/integrations.md, INTG-001..INTG-044). No real network calls: JustCall and
// Fireflies post to the app with supertest, Fireflies / Google Calendar / Slack are reached only through fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { calendarBookings, contacts, customers, inboxItems, integrationEvents, matchReviews, meetingNotes, smsEvents, timelineEvents } from '@shared/schema';
import { validateCalendarEvent } from '@shared/integrations/calendar-rules';
import { resetEnvCache } from '../../server/env';
import { normalizeJustCall } from '../../server/integrations/justcall';
import { parseActionItems, setFirefliesFetch } from '../../server/integrations/fireflies';
import { setGoogleCalendarFetch } from '../../server/integrations/google-calendar';
import { notifySlack, setSlackFetch, slackText } from '../../server/integrations/slack';
import { setIntegrationSetting } from '../../server/integrations/settings';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens } from './projects/bot-tools';

const JC_SECRET = 'justcall-test-secret-0123456789';
const FF_SECRET = 'fireflies-test-secret-0123456789';

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetEnvCache();
}
const ALL_KEYS = ['JUSTCALL_WEBHOOK_SECRET', 'FIREFLIES_WEBHOOK_SECRET', 'FIREFLIES_API_KEY', 'GOOGLE_CALENDAR_CREDENTIALS', 'GOOGLE_CALENDAR_IDS', 'SLACK_BOT_TOKEN', 'OUTBOUND_ENABLED'];

type Call = { url: string; init?: RequestInit };
let calls: Call[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(async () => {
  await resetDb();
  setEnv(Object.fromEntries(ALL_KEYS.map((k) => [k, undefined])));
  calls = [];
  const fail = async (url: string) => {
    throw new Error(`unexpected network call to ${url}`);
  };
  setFirefliesFetch(fail);
  setGoogleCalendarFetch(fail);
  setSlackFetch(fail);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setFirefliesFetch(null);
  setGoogleCalendarFetch(null);
  setSlackFetch(null);
  setEnv(Object.fromEntries(ALL_KEYS.map((k) => [k, undefined])));
});

async function customer(name: string, extra: Partial<typeof customers.$inferInsert> = {}) {
  const [c] = await db.insert(customers).values({ displayName: name, ...extra }).returning();
  return c!;
}
const timeline = (customerId: string) => db.select().from(timelineEvents).where(eq(timelineEvents.customerId, customerId));

describe('Integrations admin page API', () => {
  it('lists each connection as off until its keys are added; the switch is stored and defaults off (INTG-001..INTG-003)', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const admin = await loggedIn('admin@example.com');
    const list = (await admin.get('/api/admin/integrations')).body.items as Array<{ key: string; enabled: boolean; status: { state: string; label: string } }>;
    expect(list.map((i) => i.key)).toEqual(['justcall', 'fireflies', 'google_calendar', 'slack', 'plaud']); // wave 4B added the Plaud recorder card
    expect(list.every((i) => !i.enabled)).toBe(true);
    expect(list.find((i) => i.key === 'justcall')!.status.label).toBe('Off — add JUSTCALL_WEBHOOK_SECRET in settings to turn on');
    expect(list.find((i) => i.key === 'fireflies')!.status.label).toBe('Off — add FIREFLIES_WEBHOOK_SECRET and FIREFLIES_API_KEY in settings to turn on');

    setEnv({ SLACK_BOT_TOKEN: 'xoxb-fake' });
    let slack = (await admin.get('/api/admin/integrations')).body.items.find((i: { key: string }) => i.key === 'slack');
    expect(slack.status.state).toBe('off');
    const patched = await admin.patch('/api/admin/integrations/slack').send({ enabled: true, channels: { order_shipped: '#orders' } });
    expect(patched.status).toBe(200);
    expect(patched.body.status.label).toBe('Connected');
    expect(patched.body.status.sendingHeld).toBe(true); // OUTBOUND_ENABLED is off
    slack = (await admin.get('/api/admin/integrations')).body.items.find((i: { key: string }) => i.key === 'slack');
    expect(slack.config.channels.order_shipped).toBe('#orders');
    expect(JSON.stringify((await admin.get('/api/admin/integrations')).body)).not.toContain('xoxb-fake');
  });

  it('legacy keys do not control the work calendar; only admins reach the page', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    setEnv({ GOOGLE_CALENDAR_CREDENTIALS: 'not json', GOOGLE_CALENDAR_IDS: 'a@group.calendar.google.com' });
    const admin = await loggedIn('admin@example.com');
    const g = (await admin.get('/api/admin/integrations')).body.items.find((i: { key: string }) => i.key === 'google_calendar');
    expect(g.status.missing).not.toContain('GOOGLE_CALENDAR_CREDENTIALS');
    expect(g.sends).toBe(false);
    expect((await admin.patch('/api/admin/integrations/google_calendar').send({ enabled: true })).status).toBe(400);
    const pm = await loggedIn('pm@example.com');
    expect((await pm.get('/api/admin/integrations')).status).toBe(403);
    expect((await pm.patch('/api/admin/integrations/justcall').send({ enabled: true })).status).toBe(403);
    expect((await admin.patch('/api/admin/integrations/justcall').send({ channels: { order_shipped: '#x' } })).status).toBe(400);
  });
});

describe('JustCall webhook', () => {
  const post = (body: object, secret = JC_SECRET) => request(app).post(`/api/webhooks/justcall/${secret}`).send(body);
  const call = (over: Record<string, unknown> = {}) => ({
    type: 'call.completed',
    data: { call_sid: 'CA1', contact_number: '+1 (267) 555-0100', contact_name: 'Jane', agent_name: 'Ben', call_date: '2026-12-10', call_time: '15:04:00',
      call_info: { direction: 'Incoming', type: 'answered', recording: 'https://recordings.justcall.io/abc.mp3' }, call_duration: { total_duration: 245 }, ...over },
  });

  it('needs the secret, and does nothing while switched off (INTG-010)', async () => {
    expect((await post(call())).status).toBe(404); // no JUSTCALL_WEBHOOK_SECRET: the endpoint does not exist
    setEnv({ JUSTCALL_WEBHOOK_SECRET: JC_SECRET });
    expect((await post(call(), 'wrong-secret-0123456789abc')).status).toBe(403);
    const off = await post(call());
    expect(off.body).toEqual({ ok: true, ignored: 'switched_off' });
    expect(await db.select().from(timelineEvents)).toHaveLength(0);
  });

  it('adds a call to the customer whose contact has that number, once (INTG-011, INTG-012)', async () => {
    setEnv({ JUSTCALL_WEBHOOK_SECRET: JC_SECRET });
    await setIntegrationSetting(db, 'justcall', { enabled: true }, null);
    const c = await customer('Jane Doe');
    await db.insert(contacts).values({ customerId: c.id, name: 'Jane Doe', mobile: '267.555.0100' });
    expect((await post(call())).body.status).toBe('filed');
    expect((await post(call())).body.status).toBe('duplicate');
    const tl = await timeline(c.id);
    expect(tl).toHaveLength(1);
    expect(tl[0]!.kind).toBe('call');
    expect(tl[0]!.title).toBe('Incoming call from (267) 555-0100 (4 min 5 s)');
    expect(tl[0]!.body).not.toContain('https://recordings.justcall.io/abc.mp3');
    expect(tl[0]!.occurredAt.toISOString()).toBe('2026-12-10T15:04:00.000Z');

    const report = { ...call({ justcall_ai: { call_summary: 'Confirm site visit.', transcript: 'Private transcript' } }), type: 'jc.call_ai_generated' };
    expect((await post(report)).body.status).toBe('filed');
    expect((await post(report)).body.status).toBe('duplicate');
    const updated = await timeline(c.id);
    expect(updated).toHaveLength(1);
    expect(updated[0]!.body).toContain('JustCall AI summary:\nConfirm site visit.');
    expect(updated[0]!.body).not.toContain('Private transcript');
    expect(JSON.stringify(await db.select().from(integrationEvents))).not.toContain('Confirm site visit.');
  });

  it('serves only matched calls, merges speaker turns once, and protects ranged audio playback', async () => {
    setEnv({ JUSTCALL_WEBHOOK_SECRET: JC_SECRET });
    await setIntegrationSetting(db, 'justcall', { enabled: true }, null);
    const c = await customer('Jane Doe');
    await db.insert(contacts).values({ customerId: c.id, name: 'Jane Doe', mobile: '267.555.0100' });
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const admin = await loggedIn('admin@example.com');
    expect((await post(call())).body.status).toBe('filed');
    const changed = { ...call({ call_info: { recording: 'https://recordings.justcall.io/late.mp3' } }), type: 'call.updated' };
    expect((await post(changed)).body.status).toBe('filed');
    expect((await post(changed)).body.status).toBe('duplicate');
    const data = { call_info: {}, justcall_ai: { call_transcription: [{ speaker_name: 'Jane', sentence: 'Hi.' }, { speaker_id: 0, sentence: 'Hello!' }] } };
    const report = { ...call(data), type: 'jc.call_ai_generated' };
    expect((await post(report)).body.status).toBe('filed');
    expect((await post(report)).body.status).toBe('duplicate');
    expect((await post({ ...call({ ...data, contact_number: '6105550199' }), type: 'jc.call_ai_generated' })).body.status).toBe('duplicate');
    const base = '/api/crm/customers/' + c.id;
    const list = (await admin.get(base + '/timeline?kind=call').expect(200)).body.items;
    expect(list).toHaveLength(1);
    expect(list[0].call).toMatchObject({ hasTranscript: true, hasRecording: true });
    expect(JSON.stringify(list)).not.toMatch(/Hello!|abc.mp3/);
    const path = base + '/calls/' + list[0].id;
    await request(app).get(path).expect(401);
    await admin.get(path.replace(c.id, (await customer('Other')).id)).expect(404);
    const detail = (await admin.get(path).expect(200)).body;
    expect(detail).toEqual({ transcript: 'Jane: Hi.\nSpeaker 0: Hello!', recordingUrl: path + '/audio' });
    const fetch = vi.fn().mockResolvedValueOnce(new Response('abc', { status: 206, headers: {
      'content-type': 'audio/mpeg', 'content-range': 'bytes 0-2/99',
    } })).mockResolvedValueOnce(Response.redirect('https://127.0.0.1/private'));
    vi.stubGlobal('fetch', fetch);
    await admin.get(path + '/audio').set('Range','bytes=0-2').expect(206).expect('Content-Range', 'bytes 0-2/99');
    expect(fetch.mock.calls[0]![0]).toBe('https://recordings.justcall.io/late.mp3');
    expect(fetch.mock.calls[0]![1].headers).toEqual({ Range: 'bytes=0-2', 'Accept-Encoding': 'identity' });
    await admin.get(path + '/audio').expect(502);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps the accepted JustCall evidence across late replays and rejects conflicting IDs', async () => {
    setEnv({ JUSTCALL_WEBHOOK_SECRET: JC_SECRET });
    await setIntegrationSetting(db, 'justcall', { enabled: true }, null);
    const c = await customer('Fixture', { mobile: '2675550100' });
    const original = call({ id: 355, call_transcription: 'First turn' });
    const report = { ...call({ id: 355, justcall_ai: { transcript: 'First turn\nSecond turn' } }), type: 'jc.call_ai_generated' };
    const corrected = { ...call({ id: 355, call_info: { recording: 'https://recordings.justcall.io/corrected.mp3' } }), type: 'call.updated' };
    expect((await post(original)).body.status).toBe('filed');
    expect((await post(report)).body.status).toBe('filed');
    expect((await post(corrected)).body.status).toBe('filed');
    for (const stale of [original, report, call({ id:355, call_transcription:'Contradictory text' })]) {
      expect((await post(stale)).body.status).toBe('duplicate');
    }
    const conflict = call({ id: 356, justcall_ai: { transcript:'Other call', call_summary:'Unrelated details' } });
    expect((await post(conflict)).body.status).toBe('ignored');
    expect(await db.select().from(integrationEvents)).toMatchObject([{ data: {
      numericId:'355', transcript:'First turn\nSecond turn', recordingUrl:'https://recordings.justcall.io/corrected.mp3',
    } }]);
    const filed = await timeline(c.id);
    expect(filed).toHaveLength(1);
    expect(JSON.stringify(filed)).not.toMatch(/Other call|Unrelated details|First turn|corrected.mp3/);
    const reader = await (await botTokens()).mint(['crm:read']);
    const result = await request(app).post('/api/agent/tools/crm_call_detail').set('Authorization', 'Bearer ' + reader)
      .send({ customerId:c.id, eventId:filed[0]!.id }).expect(200);
    expect(result.body.result).toEqual({ transcript:'First turn\nSecond turn', hasRecording:true });
  });

  it('requires matching JustCall identifiers on live lookups and never files an unverified transcript', async () => {
    setEnv({ JUSTCALL_WEBHOOK_SECRET: JC_SECRET });
    await setIntegrationSetting(db, 'justcall', { enabled: true }, null);
    const c = await customer('Fixture', { mobile: '2675550100' });
    await createUser({ email: 'calls@example.com', role: 'admin' });
    const admin = await loggedIn('calls@example.com');
    await post(call({ id:355 }));
    const [event] = await timeline(c.id);
    const path = '/api/crm/customers/' + c.id + '/calls/' + event!.id;
    vi.stubEnv('JUSTCALL_API_KEY', 'key').stubEnv('JUSTCALL_API_SECRET', 'secret');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const identifiers of [{}, { id:356 }, { id:355, call_sid:'different' }, { id:355, contact_number:'6105550199' }, { id:355, contact_number:'555-0100' }]) {
      fetch.mockResolvedValueOnce(json({data:{ ...identifiers, call_transcription:'Wrong recording' }}));
      expect((await admin.get(path).expect(200)).body.transcript).toBeNull();
    }
    for (const identifiers of [{ id:355 }, { call_sid:'CA1' }]) {
      fetch.mockResolvedValueOnce(json({data:{ ...identifiers, call_transcription:'Correct recording' }}));
      expect((await admin.get(path).expect(200)).body.transcript).toBe('Correct recording');
    }
    expect(JSON.stringify(await db.select().from(integrationEvents))).not.toMatch(/Wrong recording|Correct recording/);
    await db.update(integrationEvents).set({ data:{ numericId:'355' } });
    fetch.mockResolvedValueOnce(json({data:{ id:356, call_sid:'CA1', contact_number:'2675550100',
      call_info:{ recording:'https://recordings.justcall.io/other.mp3', voicemail_transcription:'Other voicemail' } }}));
    expect((await admin.get(path).expect(200)).body).toEqual({ transcript:null, recordingUrl:null });
    expect(fetch).toHaveBeenCalledTimes(8);
  });

  it('uses verified call IDs to retrieve real transcription and keeps outgoing misses outbound', async () => {
    setEnv({ JUSTCALL_WEBHOOK_SECRET: JC_SECRET });
    await setIntegrationSetting(db, 'justcall', { enabled: true }, null);
    const c = await customer('Jane Doe');
    await db.insert(contacts).values({ customerId: c.id, name: 'Jane Doe', mobile: '267.555.0100' });
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const admin = await loggedIn('admin@example.com');
    await post(call({ id: 355, call_info: { direction: 'Outgoing', type: 'unanswered' } }));
    const [event] = await timeline(c.id);
    expect(event!.title).toBe('Outgoing call to (267) 555-0100 (no answer)');
    const path = '/api/crm/customers/' + c.id + '/calls/' + event!.id;
    await db.update(timelineEvents).set({ body: 'From JustCall\nRecording: https://recordings.justcall.io/old.mp3' });
    vi.stubEnv('JUSTCALL_API_KEY', 'key').stubEnv('JUSTCALL_API_SECRET', 'secret');
    const fetch = vi.fn().mockResolvedValueOnce(json({ data: { id: 355, call_sid: 'CA1', call_transcription: [{ sentence: 'Actual text' }] } }));
    vi.stubGlobal('fetch', fetch);
    expect((await admin.get(path).expect(200)).body).toEqual({ transcript: 'Actual text', recordingUrl: path + '/audio' });
    expect(fetch.mock.calls[0]![0]).toContain('/v2.1/calls_ai/355?fetch_transcription=true');
    expect(fetch.mock.calls[0]![1].headers.Authorization).toBe('key:secret');
  });

  it('ignores SMS, other unrelated events and unfinished calls before claiming an ID', async () => {
    setEnv({ JUSTCALL_WEBHOOK_SECRET: JC_SECRET });
    await setIntegrationSetting(db, 'justcall', { enabled: true }, null);
    for (const type of ['sms.received', 'sms.sent', 'call.incoming', 'call.answered', 'call.enters_queue', 'call.updated', 'unknown']) {
      expect((await post({ ...call(), type })).body.status).toBe('ignored');
    }
    expect((await post(call({ sms_info: { body: 'Private text' } }))).body.status).toBe('ignored');
    expect((await post({ id:'SM9', contact_number:'2675550100', body:'Private' })).body.status).toBe('ignored');
    expect(await db.select().from(integrationEvents)).toHaveLength(0);
    expect(await db.select().from(matchReviews)).toHaveLength(0);
    expect(await db.select().from(timelineEvents)).toHaveLength(0);
  });

  it('keeps a single voicemail and summary in review even when reports arrive first', async () => {
    setEnv({ JUSTCALL_WEBHOOK_SECRET: JC_SECRET });
    await setIntegrationSetting(db, 'justcall', { enabled: true }, null);
    const report = { ...call({ justcall_ai: { call_summary: 'Callback requested' }, call_info: {} }), type: 'jc.call_ai_generated' };
    expect((await post(report)).body.status).toBe('review');
    const voicemail = { ...call({ call_info: {
      type: 'voicemail', recording: 'https://recordings.justcall.io/abc.mp3',
      voicemail_transcription: 'Please call back', notes: 'Ask for Jane',
    } }), type: 'call.voicemail' };
    expect((await post(voicemail)).body.status).toBe('review');
    expect((await post(call())).body.status).toBe('duplicate');
    const [row] = await db.select().from(matchReviews);
    expect(row!.payload).toMatchObject({ events: [{ title:'Voicemail from (267) 555-0100', body:expect.stringContaining('Callback requested') }] });
    expect(JSON.stringify(row!.payload)).not.toContain('https://recordings.justcall.io/abc.mp3');
    expect(JSON.stringify(row!.payload)).toContain('Voicemail transcript: Please call back');
    expect(JSON.stringify(row!.payload)).toContain('Call notes: Ask for Jane');
  });

  it('accepts URL validation without filing, retries failures and deduplicates concurrent callbacks', async () => {
    setEnv({ JUSTCALL_WEBHOOK_SECRET: JC_SECRET });
    await setIntegrationSetting(db, 'justcall', { enabled: true }, null);
    const probe = await post({ webhook_url: 'https://example.invalid/webhook', type: 'call.completed' });
    expect(probe.status).toBe(200);
    expect(probe.body.status).toBe('ignored');
    await db.insert(integrationEvents).values({
      integration: 'justcall', kind: 'call', externalId: 'call:CA1', status: 'error', summary: 'Prior failure',
    });
    const results = await Promise.all([post(call()), post(call()), post(call({ call_sid: 'CA2' }))]);
    expect(results.map(r => r.body.status).sort()).toEqual(['duplicate', 'review', 'review']);
    expect(await db.select().from(integrationEvents)).toHaveLength(2);
    const [row] = await db.select().from(matchReviews);
    expect((row!.payload as { events: unknown[] }).events).toHaveLength(2);
  });

  it('sends unknown numbers to the review list, one item per number; once resolved, later calls go straight there (INTG-013)', async () => {
    setEnv({ JUSTCALL_WEBHOOK_SECRET: JC_SECRET });
    await setIntegrationSetting(db, 'justcall', { enabled: true }, null);
    await createUser({ email: 'admin@example.com', role: 'admin' });
    expect((await post(call({ call_sid: 'CA2', contact_number: '6105550199' }))).body.status).toBe('review');
    expect((await post(call({ call_sid: 'CA3', contact_number: '+16105550199', call_info: { type: 'missed', direction: 'Incoming' } }))).body.status).toBe('review');
    const reviews = await db.select().from(matchReviews);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]!.source).toBe('import:justcall');
    expect((reviews[0]!.payload as { events: unknown[] }).events).toHaveLength(2);

    const c = await customer('New Client');
    const admin = await loggedIn('admin@example.com');
    expect((await admin.post(`/api/crm/reviews/${reviews[0]!.id}/resolve`).send({ customerId: c.id })).status).toBe(200);
    expect((await timeline(c.id)).map((e) => e.title).sort()).toEqual(['Incoming call from (610) 555-0199 (4 min 5 s)', 'Missed call from (610) 555-0199']);
    expect((await post(call({ call_sid: 'CA4', contact_number: '610-555-0199' }))).body.status).toBe('filed');
    expect(await timeline(c.id)).toHaveLength(3);
  });

  it('reads the older flat payload and ignores calls that have not finished', () => {
    const flat = normalizeJustCall({ data: { callsid: 'x1', contact_number: '2155550123', direction: 'Outgoing', duration: '00:02:10', recording_url: 'https://r.example/x.mp3' } });
    expect(flat).toMatchObject({ channel: 'call', direction: 'outbound', durationSeconds: 130, recordingUrl: 'https://r.example/x.mp3' });
    expect(normalizeJustCall({ type: 'call.ringing', data: { call_sid: 'x', contact_number: '2155550123' } })).toBeNull();
    expect(normalizeJustCall({ type: 'call.completed', data: { call_sid: 'x' } })).toBeNull();
    expect(normalizeJustCall({ data: { callsid: 'x', contact_number: '2155550123', recording_url: 'http://insecure/x.mp3' } })!.recordingUrl).toBeNull();
  });
});

describe('Fireflies webhook', () => {
  const transcript = (over: Record<string, unknown> = {}) => ({
    data: {
      transcript: {
        id: 'M1', title: 'Theater design review', date: Date.parse('2026-12-09T18:00:00Z'), duration: 42.4, transcript_url: 'https://app.fireflies.ai/view/M1',
        organizer_email: 'ben@protechaudiovideo.com', participants: ['ben@protechaudiovideo.com', 'pat@client.com'],
        meeting_attendees: [{ displayName: 'Ben', email: 'ben@protechaudiovideo.com' }, { displayName: 'Pat Client', email: 'Pat@Client.com' }],
        summary: { overview: 'Walked through the theater layout.', action_items: '**Ben**\nSend the revised proposal (12:31)\n- Order sample panels\n\n**Pat Client**\nConfirm the wall color' },
        ...over,
      },
    },
  });
  const useFireflies = (reply: () => Response) => setFirefliesFetch(async (url, init) => {
    calls.push({ url, init });
    return reply();
  });

  it('files the meeting note on the attendee’s customer with action items, once per meeting (INTG-020..INTG-023)', async () => {
    setEnv({ FIREFLIES_WEBHOOK_SECRET: FF_SECRET, FIREFLIES_API_KEY: 'ff-fake-key' });
    await setIntegrationSetting(db, 'fireflies', { enabled: true }, null);
    const c = await customer('Pat Client', { email: 'pat@client.com' });
    useFireflies(() => json(transcript()));
    const body = { meetingId: 'M1', eventType: 'Transcription completed' };
    const first = await request(app).post(`/api/webhooks/fireflies/${FF_SECRET}`).send(body);
    expect(first.body).toEqual({ ok: true, status: 'filed' });
    expect((await request(app).post(`/api/webhooks/fireflies/${FF_SECRET}`).send(body)).body.status).toBe('duplicate');
    expect(calls).toHaveLength(1);
    expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBe('Bearer ff-fake-key');
    expect(JSON.parse(String(calls[0]!.init!.body)).variables).toEqual({ id: 'M1' });

    const [note] = await db.select().from(meetingNotes);
    expect(note!.customerId).toBe(c.id);
    expect(note!.actionItems).toEqual(['Ben: Send the revised proposal', 'Ben: Order sample panels', 'Pat Client: Confirm the wall color']);
    expect(note!.actionItemsHandedAt).not.toBeNull();
    const items = await db.select().from(inboxItems);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({customerId:c.id,source:'meeting-flow',status:'answered',data:{phase:'queued',meetingId:'M1'}});
    expect(items[0]!.evidenceUrl).toBe('https://app.fireflies.ai/view/M1');
    const tl = await timeline(c.id);
    expect(tl).toHaveLength(1);
    expect(tl[0]!.title).toBe('Meeting notes: Theater design review');
    expect(tl[0]!.body).toContain('- Pat Client: Confirm the wall color');
    expect(note!.timelineEventId).toBe(tl[0]!.id);
  });

  it('accepts the signed (x-hub-signature) form and rejects a bad signature (INTG-024)', async () => {
    setEnv({ FIREFLIES_WEBHOOK_SECRET: FF_SECRET, FIREFLIES_API_KEY: 'ff-fake-key' });
    await setIntegrationSetting(db, 'fireflies', { enabled: true }, null);
    useFireflies(() => json(transcript()));
    const raw = JSON.stringify({ meetingId: 'M1', eventType: 'Transcription completed' });
    const sig = createHmac('sha256', FF_SECRET).update(raw).digest('hex');
    const bad = await request(app).post('/api/webhooks/fireflies').set('Content-Type', 'application/json').set('x-hub-signature', 'abc').send(raw);
    expect(bad.status).toBe(403);
    const ok = await request(app).post('/api/webhooks/fireflies').set('Content-Type', 'application/json').set('x-hub-signature', sig).send(raw);
    expect(ok.body.status).toBe('review'); // no customer has pat@client.com here
    expect((await db.select().from(matchReviews))[0]!.source).toBe('import:fireflies');
  });

  it('a failed Fireflies read is retried by the next webhook (INTG-025)', async () => {
    setEnv({ FIREFLIES_WEBHOOK_SECRET: FF_SECRET, FIREFLIES_API_KEY: 'ff-fake-key' });
    await setIntegrationSetting(db, 'fireflies', { enabled: true }, null);
    await customer('Pat Client', { email: 'pat@client.com' });
    let fail = true;
    useFireflies(() => (fail ? json({ errors: [{ message: 'rate limited' }] }) : json(transcript())));
    const body = { meetingId: 'M1', eventType: 'Transcription completed' };
    expect((await request(app).post(`/api/webhooks/fireflies/${FF_SECRET}`).send(body)).status).toBe(500);
    const [ev] = await db.select().from(integrationEvents).where(eq(integrationEvents.externalId, 'M1'));
    expect(ev!.status).toBe('error');
    fail = false;
    expect((await request(app).post(`/api/webhooks/fireflies/${FF_SECRET}`).send(body)).body.status).toBe('filed');
    expect(await db.select().from(meetingNotes)).toHaveLength(1);
  });

  it('parses action items without owners', () => {
    expect(parseActionItems('1. Call the electrician\n2) Order rack')).toEqual(['Call the electrician', 'Order rack']);
    expect(parseActionItems(null)).toEqual([]);
  });
});

// Monday Dec 14 2026; Eastern is UTC-5 in December.
const ET = (day: number, hour: number, minute = 0) => new Date(Date.UTC(2026, 11, day, hour + 5, minute));
const good = {
  title: 'Security Install (UniFi) - Ari Shahdadi',
  description: 'Project\nAri Shahdadi\n(610) 555-0142',
  location: '43 Blue Stone Dr, Chadds Ford, PA 19317',
  start: ET(14, 8), end: ET(14, 18),
};

describe('calendar rules (validateCalendarEvent, INTG-030..INTG-035)', () => {
  it('passes a correct install day and sets the Project colour', () => {
    const r = validateCalendarEvent(good);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.eventType).toBe('project');
    expect(r.colorId).toBe('5');
  });

  it('blocks Friday installs, bad titles, wrong descriptions and addresses without ZIP', () => {
    const codes = (over: object) => validateCalendarEvent({ ...good, ...over }).errors.map((e) => e.code);
    expect(codes({ start: ET(18, 8), end: ET(18, 18) })).toEqual(['project_days']);
    expect(codes({ start: ET(17, 8), end: ET(18, 18) })).toEqual(['project_days']); // Thu into Fri
    expect(codes({ title: 'Ari Shahdadi install' })).toEqual(['title_format']);
    expect(codes({ title: 'Project - Ari Shahdadi' })).toEqual(['title_generic']);
    expect(codes({ title: 'Install (home theater) - Ari Shahdadi' })).toEqual(['title_topic_case']);
    expect(codes({ description: 'Project\nAri Shahdadi' })).toEqual(['description_lines']);
    expect(codes({ description: 'Project\nAri Shahdadi\nari@example.com' })).toEqual(['description_phone', 'description_email']);
    expect(codes({ description: 'Hello\nAri Shahdadi\n6105550142' })).toContain('description_type');
    expect(codes({ location: '43 Blue Stone Dr' })).toEqual(['location_full_address']);
    expect(codes({ location: '43 Blue Stone Dr, Chadds Ford, PA' })).toEqual(['location_full_address']);
  });

  it('warns for non-10-hour install days, service calls off Friday and long consultations', () => {
    const warn = (over: object) => validateCalendarEvent({ ...good, ...over }).warnings.map((w) => w.code);
    expect(warn({ end: ET(14, 17) })).toEqual(['project_hours']);
    expect(warn({ title: 'Service Call (Wi-Fi) - Ari Shahdadi', description: 'Service Call\nAri Shahdadi\n6105550142', start: ET(15, 9), end: ET(15, 11) })).toEqual(['service_friday']);
    expect(warn({ title: 'Service Call (Wi-Fi) - Ari Shahdadi', description: 'Service Call\nAri Shahdadi\n6105550142', start: ET(18, 9), end: ET(18, 11) })).toEqual([]);
    expect(warn({ title: 'Consultation (Home Theater) - Ari Shahdadi', description: 'Consultation\nAri Shahdadi\n6105550142', start: ET(15, 9), end: ET(15, 11) }))
      .toEqual(['consultation_length', 'consultation_time']);
    expect(validateCalendarEvent({ ...good, title: 'Proposal Review (Theater) - Ari Shahdadi', description: 'Meeting\nAri Shahdadi\n6105550142', location: 'Zoom', start: ET(15, 11), end: ET(15, 12) }).ok).toBe(true);
  });

  it('reports overlaps with any listed calendar', () => {
    const r = validateCalendarEvent(good, [{ title: 'Other job', start: ET(14, 17), end: ET(14, 19), calendarId: 'mike' }, { title: 'Later', start: ET(14, 18), end: ET(14, 19) }]);
    expect(r.ok).toBe(false);
    expect(r.conflicts.map((c) => c.title)).toEqual(['Other job']);
  });
});

describe('Google Calendar slot check and bookings', () => {
  it('checks a slot from ProTech OS data without Google, also as the calendar_check_slot tool (INTG-036, INTG-037)', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const bot = await createUser({ email: 'grok@example.com', role: 'virtual_assistant', name: 'GrokBot' });
    await db.insert(smsEvents).values({ calendarEventId: 'g1', calendarId: 'jobs', rawTitle: 'Service Call (TV) - Sam Lee', eventStart: ET(14, 12), eventEnd: ET(14, 13), status: 'ready' });
    const admin = await loggedIn('admin@example.com');
    const res = await admin.post('/api/integrations/calendar/check').send({ start: ET(14, 8).toISOString(), end: ET(14, 18).toISOString(), title: good.title, description: good.description, location: good.location });
    expect(res.status).toBe(200);
    expect(res.body.slot).toMatchObject({ source: 'protech_os', free: false });
    expect(res.body.slot.conflicts[0].title).toBe('Service Call (TV) - Sam Lee');
    expect(res.body.rules.errors.map((e: { code: string }) => e.code)).toEqual(['overlap']);

    const { token } = (await admin.post('/api/admin/tokens').send({ name: 'GrokBot', userId: bot.id, scopes: ['crm:read'] })).body;
    const tool = await request(app).post('/api/agent/tools/calendar_check_slot').set('Authorization', `Bearer ${token}`).send({ start: ET(15, 8).toISOString(), end: ET(15, 18).toISOString() });
    expect(tool.status).toBe(200);
    expect(tool.body.result.slot.free).toBe(true);
    expect(tool.body.result.rules).toBeNull();
  });

  it('holds bookings in ProTech OS while the switch or sending is off, and blocks rule errors (INTG-038)', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const pm = await loggedIn('pm@example.com');
    const made = await pm.post('/api/integrations/calendar/bookings').send({ ...good, start: good.start.toISOString(), end: good.end.toISOString() });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ sent: false, booking: { status: 'held', eventType: 'project' } });
    expect(made.body.heldReason).toContain('read-only');
    const clash = await pm.post('/api/integrations/calendar/bookings').send({ ...good, title: 'Audio Install (Sonos) - Kim Park', start: ET(14, 9).toISOString(), end: ET(14, 19).toISOString() });
    expect(clash.status).toBe(400);
    expect(clash.body.check.conflicts[0].title).toBe(good.title);
    // Moving the booking itself is not a conflict with itself.
    const moved = await pm.patch(`/api/integrations/calendar/bookings/${made.body.booking.id}`).send({ ...good, start: ET(14, 7).toISOString(), end: ET(14, 17).toISOString() });
    expect(moved.status).toBe(200);
  });

  it('keeps bookings local even with old write switches on (INTG-039)', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    setEnv({ GOOGLE_CALENDAR_CREDENTIALS: JSON.stringify({ client_email: 'os@project.iam.gserviceaccount.com', private_key: privateKey }), GOOGLE_CALENDAR_IDS: 'jobs@group, mike@group' });
    await setIntegrationSetting(db, 'google_calendar', { enabled: true }, null);
    setGoogleCalendarFetch(async (url, init) => {
      calls.push({ url, init });
      if (url.includes('oauth2')) return json({ access_token: 'fake-access', expires_in: 3600 });
      if (url.includes('/events?') && (init?.method ?? 'GET') === 'GET') {
        return json({ items: url.includes('mike') ? [{ id: 'busy1', summary: 'Mike dentist', start: { dateTime: ET(16, 9).toISOString() }, end: { dateTime: ET(16, 10).toISOString() } }] : [] });
      }
      return json({ id: 'gev-1' });
    });
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const pm = await loggedIn('pm@example.com');

    const held = await pm.post('/api/integrations/calendar/bookings').send({ ...good, start: good.start.toISOString(), end: good.end.toISOString() });
    expect(held.body.heldReason).toContain('read-only');
    expect(calls.some((c) => c.init?.method === 'POST' && c.url.includes('/events'))).toBe(false);

    setEnv({ OUTBOUND_ENABLED: 'true' });
    const busy = await pm.post('/api/integrations/calendar/check').send({ start: ET(16, 8).toISOString(), end: ET(16, 18).toISOString() });
    expect(busy.body.slot).toMatchObject({ source: 'google', free: false });
    expect(busy.body.slot.conflicts[0].title).toBe('Busy');
    expect(JSON.stringify(busy.body)).not.toContain('Mike dentist');

    const sent = await pm.post('/api/integrations/calendar/bookings').send({ ...good, title: 'Audio Install (Sonos) - Kim Park', description: 'Project\nKim Park\n6105550100', start: ET(15, 8).toISOString(), end: ET(15, 18).toISOString() });
    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({ sent: false, booking: { status: 'held', googleEventId: null } });
    expect(calls.some(c => c.url.includes('/events') && (c.init?.method ?? 'GET') !== 'GET')).toBe(false);
    const [row] = await db.select().from(calendarBookings).where(eq(calendarBookings.id, sent.body.booking.id));
    expect(row!.status).toBe('held');
  });
});

describe('Slack notifications (notifySlack)', () => {
  it('stays off without the token, switch or channel; holds while sending is off; sends with everything on (INTG-040..INTG-043)', async () => {
    expect((await notifySlack(db, 'order_shipped', { orderLabel: 'Snap One 1234' })).status).toBe('off');
    setEnv({ SLACK_BOT_TOKEN: 'xoxb-fake-token' });
    expect((await notifySlack(db, 'order_shipped', {})).status).toBe('off'); // switch off
    await setIntegrationSetting(db, 'slack', { enabled: true, config: { channels: { order_shipped: '#orders' } } }, null);
    expect((await notifySlack(db, 'payment_received', { amountCents: 100 })).status).toBe('no_channel');
    expect((await notifySlack(db, 'order_shipped', { orderLabel: 'Snap One 1234', customerName: 'Pat Client' })).status).toBe('held');

    setEnv({ OUTBOUND_ENABLED: 'true' });
    setSlackFetch(async (url, init) => {
      calls.push({ url, init });
      return json({ ok: true });
    });
    const sent = await notifySlack(db, 'order_shipped', { orderLabel: 'Snap One 1234', customerName: 'Pat Client', carrier: 'UPS', trackingNumber: '1Z999', dedupeKey: 'o1' });
    expect(sent).toEqual({ status: 'sent', channel: '#orders' });
    expect(calls[0]!.url).toBe('https://slack.com/api/chat.postMessage');
    expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBe('Bearer xoxb-fake-token');
    expect(JSON.parse(String(calls[0]!.init!.body))).toMatchObject({ channel: '#orders' });
    expect((await notifySlack(db, 'order_shipped', { dedupeKey: 'o1' })).status).toBe('duplicate');
    const events = await db.select().from(integrationEvents).where(eq(integrationEvents.integration, 'slack'));
    expect(events.map((e) => e.status).sort()).toEqual(['held', 'sent']);
    expect(JSON.stringify(events)).not.toContain('xoxb');
  });

  it('records Slack errors without throwing, and formats messages plainly', async () => {
    setEnv({ SLACK_BOT_TOKEN: 'xoxb-fake-token', OUTBOUND_ENABLED: 'true' });
    await setIntegrationSetting(db, 'slack', { enabled: true, config: { channels: { change_order_waiting: '#pm' } } }, null);
    setSlackFetch(async () => json({ ok: false, error: 'channel_not_found' }));
    expect(await notifySlack(db, 'change_order_waiting', { customerName: 'A' })).toMatchObject({ status: 'error', error: 'channel_not_found' });
    setSlackFetch(async () => { throw new Error('network down'); });
    expect((await notifySlack(db, 'change_order_waiting', {})).status).toBe('error');
    expect(slackText('payment_received', { amountCents: 1234567, customerName: 'Smith <Residence>', invoiceNumber: 'INV-140' }))
      .toBe('*:moneybag: Payment received: $12,345.67*\nSmith &lt;Residence&gt;\nInvoice INV-140');
  });
});
