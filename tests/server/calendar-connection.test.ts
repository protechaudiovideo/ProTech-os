// The one admin Google Calendar connection (D-44; docs/features/integrations.md INTG-045..INTG-054): the OAuth state
// (a calendar connect is never a sign-in), sealed tokens, refresh, the calendar picker, disconnect, the service-account
// fallback, every module reading through the calendar service (Auto SMS, Time Clock, Projects, the slot check), and no
// writes even with OUTBOUND_ENABLED. Google is a fake: nothing here reaches it.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { calendarBookings, googleCalendarConnection, integrationEvents, oauthStates, sessions, smsEvents } from '@shared/schema';
import { ptoRequests } from '@shared/schema/timeclock';
import { resetEnvCache } from '../../server/env';
import { seal, unseal } from '../../server/lib/seal';
import { setTokenExchange } from '../../server/auth/google';
import {
  CalendarWriteBlocked, calendarSource, createEvent, listEvents, listEventsPage, setCalendarFetch, updateEvent, writeBlockedReason,
} from '../../server/integrations/calendar';
import { busyBetween } from '../../server/integrations/google-calendar';
import { setIntegrationSetting } from '../../server/integrations/settings';
import { setClickSendFetch } from '../../server/autosms/clicksend';
import { setCalendarProvider } from '../../server/autosms/calendar';
import { resetAutosmsSeed } from '../../server/autosms/core';
import { resetTimeclockApp } from '../../server/timeclock';
import { runCalendarDigest } from '../../server/timeclock/jobs';
import { sentForTests } from '../../server/timeclock/notifications';
import { resetProjectsApp } from '../../server/projects';
import { runJob } from '../../server/platform/jobs';
import { agent, app, createUser, db, loggedIn, resetDb } from './helpers';

const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const BEN = 'ben@protech.example';
const VITAL = 'vital@group.calendar.google.com';
const FAMILY = 'family@group.calendar.google.com';
const BASE = '/api/admin/integrations/google-calendar';
const ENV_KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'DATA_ENCRYPTION_KEY', 'GOOGLE_CALENDAR_CREDENTIALS', 'GOOGLE_CALENDAR_IDS', 'OUTBOUND_ENABLED', 'APP_URL', 'VERCEL', 'VERCEL_ENV'];

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetEnvCache();
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ET = (day: number, hour: number, minute = 0) => new Date(Date.UTC(2026, 11, day, hour + 5, minute));
const ev = (id: string, summary: string, start: Date, hours = 1, extra: Record<string, unknown> = {}) => ({
  id, summary, start: { dateTime: start.toISOString() }, end: { dateTime: new Date(start.getTime() + hours * 3600_000).toISOString() }, ...extra,
});

// ---------- Fake Google ----------
interface Call { url: string; method: string; body: string; auth: string | null }
let calls: Call[] = [];
let g: {
  scope: string;
  calendars: Array<{ id: string; summary: string; primary?: boolean; accessRole: string }>;
  events: Record<string, Array<ReturnType<typeof ev>>>;
  refreshFails: boolean;
  api401Once: boolean;
  failedId?: string;
  repeatPage?: boolean;
  paginate?: boolean;
  accessN: number;
};
const SCOPES = 'https://www.googleapis.com/auth/calendar.readonly';

function fakeGoogle() {
  g = {
    scope: SCOPES,
    calendars: [
      { id: BEN, summary: 'ProTech - Audio & Video', primary: true, accessRole: 'owner' },
      { id: VITAL, summary: 'Vital Jobs', accessRole: 'writer' },
      { id: FAMILY, summary: 'Family', accessRole: 'reader' },
    ],
    events: {}, refreshFails: false, api401Once: false, accessN: 1,
  };
  setCalendarFetch(async (url, init) => {
    const method = init?.method ?? 'GET';
    const body = String(init?.body ?? '');
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? null;
    calls.push({ url, method, body, auth });
    const u = new URL(url);
    if (u.origin + u.pathname === 'https://oauth2.googleapis.com/token') {
      const p = new URLSearchParams(body);
      if (p.get('grant_type') === 'authorization_code') {
        return json({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, scope: g.scope, token_type: 'Bearer' });
      }
      if (p.get('grant_type') === 'refresh_token') {
        if (g.refreshFails) return json({ error: 'invalid_grant' }, 400);
        g.accessN += 1;
        return json({ access_token: `access-${g.accessN}`, expires_in: 3600 });
      }
      if (p.get('grant_type')?.includes('jwt-bearer')) return json({ access_token: 'sa-access', expires_in: 3600 });
    }
    if (u.origin === 'https://www.googleapis.com' && u.pathname.startsWith('/calendar/v3/')) {
      if (g.api401Once && method === 'GET') {
        g.api401Once = false;
        return json({ error: 'expired' }, 401);
      }
      const path = u.pathname.slice('/calendar/v3'.length);
      if (path === '/calendars/primary') return json({ id: BEN });
      if (path === '/users/me/calendarList') {
        if (g.paginate && !u.searchParams.has('pageToken')) return json({ items: g.calendars.slice(0, 1), nextPageToken: 'second' });
        return json({ items: g.paginate ? g.calendars.slice(1) : g.calendars });
      }
      const m = /^\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(path);
      if (m) {
        if (decodeURIComponent(m[1]!) === g.failedId) return json({ error: 'private-provider-error' }, 403);
        if (u.searchParams.get('fields') === 'kind') return json({ kind: 'calendar#events' });
        const min = u.searchParams.get('timeMin');
        const max = u.searchParams.get('timeMax');
        const q = u.searchParams.get('q')?.toLowerCase();
        const items = (g.events[decodeURIComponent(m[1]!)] ?? []).filter((e) => {
          const s = e.start.dateTime;
          if (min && s < min) return false;
          if (max && s >= max) return false;
          return !q || `${e.summary} ${(e as { description?: string }).description ?? ''}`.toLowerCase().includes(q);
        });
        if (g.repeatPage || (g.paginate && !u.searchParams.has('pageToken'))) return json({ items: items.slice(0, 1), nextPageToken: 'another' });
        return json({ items: g.paginate ? items.slice(1) : items });
      }
    }
    throw new Error(`unexpected network call to ${url}`);
  });
}

let loginExchanges = 0;
beforeAll(() => {
  // The login flow's own token exchange: a calendar connect must never reach it.
  setTokenExchange(async () => {
    loginExchanges += 1;
    return { error: 'not used in this test' };
  });
});
afterAll(() => {
  setCalendarFetch(null);
  setEnv(Object.fromEntries(ENV_KEYS.map((k) => [k, undefined])));
});

beforeEach(async () => {
  await resetDb();
  resetAutosmsSeed();
  resetTimeclockApp();
  resetProjectsApp();
  setEnv({
    ...Object.fromEntries(ENV_KEYS.map((k) => [k, undefined])),
    GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: 'test-client-secret',
    // A throwaway key made for this run only.
    DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  });
  calls = [];
  loginExchanges = 0;
  sentForTests.length = 0;
  fakeGoogle();
  setCalendarProvider(null);
  setClickSendFetch(async (url) => { throw new Error(`no text may be sent in this test (${url})`); });
});
afterEach(() => {
  setClickSendFetch(null);
});

async function admin() {
  await createUser({ email: 'admin@example.com', role: 'admin', name: 'Ben Admin' });
  return loggedIn('admin@example.com');
}

/** Presses Connect, then comes back from (fake) Google with the state it was given. */
async function connect(a: Awaited<ReturnType<typeof loggedIn>>) {
  const start = await a.get(`${BASE}/connect`);
  expect(start.status).toBe(302);
  const url = new URL(start.headers.location!);
  const cb = await a.get(`/api/auth/google/callback?code=cal-code&state=${url.searchParams.get('state')}`);
  return { start, url, cb };
}

const googleCalls = (part: string) => calls.filter((c) => c.url.includes(part));

describe('Connect Google Calendar (INTG-045, INTG-046)', () => {
  it('sends the admin to Google for offline calendar access on the already-registered redirect address', async () => {
    const a = await admin();
    const { url, cb } = await connect(a);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(url.searchParams.get('redirect_uri')).toMatch(/\/api\/auth\/google\/callback$/);
    expect(url.searchParams.get('scope')).toBe(SCOPES);
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');

    expect(cb.status).toBe(302);
    expect(cb.headers.location).toBe('/admin/integrations?section=google_calendar&calendar=connected');
    const exchange = new URLSearchParams(googleCalls('oauth2.googleapis.com/token')[0]!.body);
    expect(exchange.get('grant_type')).toBe('authorization_code');
    expect(exchange.get('code')).toBe('cal-code');
    expect(exchange.get('code_verifier')).toBeTruthy();
    expect(exchange.get('redirect_uri')).toBe(url.searchParams.get('redirect_uri'));

    const status = (await a.get(`${BASE}/connection`)).body;
    expect(status).toMatchObject({ connected: true, email: BEN, connectedByName: 'Ben Admin', calendarIds: [], defaultCalendarId: null, canWrite: false, lastSyncAt: null, lastError: null });
    expect(status.calendars.map((c: { summary: string; selected: boolean }) => `${c.summary}:${c.selected}`)).toEqual(['ProTech - Audio & Video:false', 'Family:false', 'Vital Jobs:false']);
    expect(await calendarSource(db)).toBeNull();
    expect((await a.post(`${BASE}/check`)).status).toBe(400);
    expect(googleCalls('/events')).toHaveLength(0);
    // OAuth consent is separate from selecting calendars.
    const card = (await a.get('/api/admin/integrations')).body.items.find((i: { key: string }) => i.key === 'google_calendar');
    expect(card.status).toMatchObject({ state: 'connected', via: 'oauth' });
    expect(card.status.label).toContain(`Connected as ${BEN}`);
    expect(card.connection.connected).toBe(true);
    expect((await db.select().from(integrationEvents)).map((e) => e.kind)).toContain('connected');
  });

  it('rejects an insufficient grant and leaves the prior selection intact', async () => {
    const a = await admin();
    await connect(a);
    await a.put(`${BASE}/calendars`).send({ calendarIds: [VITAL] });
    g.scope = 'openid email';
    expect((await connect(a)).cb.headers.location).toContain('calendar_error=scope_missing');
    expect((await a.get(`${BASE}/connection`)).body.calendarIds).toEqual([VITAL]);
    g.calendars = g.calendars.filter((c) => c.id !== VITAL);
    const refreshed = await a.post(`${BASE}/calendars/refresh`);
    expect(refreshed.body).toMatchObject({ calendarIds: [], defaultCalendarId: null });
    expect(await calendarSource(db)).toBeNull();
    const result = await a.post('/api/integrations/calendar/check').send({ start: ET(14, 8).toISOString(), end: ET(14, 18).toISOString() });
    expect(result.body.slot).toMatchObject({ complete: false, free: false });
  });

  it('a calendar connect is never a sign-in, and a sign-in state is never a calendar connect', async () => {
    const a = await admin();
    const sessionsBefore = (await db.select().from(sessions)).length;
    const me = (await a.get('/api/auth/me')).body;
    const { cb } = await connect(a);
    expect(cb.headers.location).toBe('/admin/integrations?section=google_calendar&calendar=connected');
    expect(loginExchanges).toBe(0); // the sign-in code path never ran
    expect((await db.select().from(sessions)).length).toBe(sessionsBefore); // no new session
    expect((await a.get('/api/auth/me')).body.id).toBe(me.id); // still the same person, same session

    // Someone not signed in who holds a calendar state gets nothing: not signed in, nothing stored.
    await db.delete(googleCalendarConnection);
    const start = await a.get(`${BASE}/connect`);
    const state = new URL(start.headers.location!).searchParams.get('state');
    const stranger = agent();
    const res = await stranger.get(`/api/auth/google/callback?code=cal-code&state=${state}`);
    expect(res.headers.location).toBe('/admin/integrations?section=google_calendar&calendar_error=signed_out');
    expect((await stranger.get('/api/auth/me')).status).toBe(401);
    expect(await db.select().from(googleCalendarConnection)).toHaveLength(0);
    // The state was used up.
    expect((await a.get(`/api/auth/google/callback?code=cal-code&state=${state}`)).headers.location).toBe('/login?error=google_expired');

    // A sign-in state is handled as a sign-in only: no calendar tokens are fetched or stored.
    const before = calls.length;
    const login = agent();
    const ls = await login.get('/api/auth/google/start');
    const loginState = new URL(ls.headers.location!).searchParams.get('state');
    expect((await db.select().from(oauthStates)).find((s) => s.purpose === 'login')).toBeTruthy();
    const lr = await login.get(`/api/auth/google/callback?code=abc&state=${loginState}`);
    expect(lr.headers.location).toBe('/login?error=google_failed');
    expect(loginExchanges).toBe(1);
    expect(calls.length).toBe(before);
    expect(await db.select().from(googleCalendarConnection)).toHaveLength(0);
  });

  it('only the admin who pressed Connect can finish it; others are refused; Google’s “cancel” is reported', async () => {
    const a = await admin();
    await createUser({ email: 'admin2@example.com', role: 'admin' });
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const pm = await loggedIn('pm@example.com');
    expect((await pm.get(`${BASE}/connect`)).status).toBe(403);
    expect((await pm.get(`${BASE}/connection`)).status).toBe(403);
    expect((await pm.post(`${BASE}/check`)).status).toBe(403);
    expect((await request(app).get(`${BASE}/connect`)).status).toBe(401);

    const start = await a.get(`${BASE}/connect`);
    const state = new URL(start.headers.location!).searchParams.get('state')!;
    const [row] = await db.select().from(oauthStates);
    expect(row).toMatchObject({ purpose: 'calendar_connect' });
    const other = await loggedIn('admin2@example.com');
    expect((await other.get(`/api/auth/google/callback?code=x&state=${state}`)).headers.location).toBe('/admin/integrations?section=google_calendar&calendar_error=not_admin');

    const again = await a.get(`${BASE}/connect`);
    const s2 = new URL(again.headers.location!).searchParams.get('state')!;
    expect((await a.get(`/api/auth/google/callback?error=access_denied&state=${s2}`)).headers.location).toBe('/admin/integrations?section=google_calendar&calendar_error=cancelled');
    expect(await db.select().from(googleCalendarConnection)).toHaveLength(0);

    // Without the Google OAuth client nothing starts.
    setEnv({ GOOGLE_CLIENT_SECRET: undefined });
    expect((await a.get(`${BASE}/connect`)).headers.location).toBe('/admin/integrations?section=google_calendar&calendar_error=not_configured');
    expect((await a.get(`${BASE}/connection`)).body).toMatchObject({ ready: false, missing: ['GOOGLE_CLIENT_SECRET'] });
  });
});

describe('Tokens at rest and refresh (INTG-046)', () => {
  it('seals the tokens with DATA_ENCRYPTION_KEY; they never appear in a response', async () => {
    const a = await admin();
    await connect(a);
    const [row] = await db.select().from(googleCalendarConnection);
    expect(row!.sealedTokens).not.toContain('refresh-1');
    expect(row!.sealedTokens).not.toContain('access-1');
    expect(unseal<{ refreshToken: string; accessToken: string }>(row!.sealedTokens, { refreshToken: '', accessToken: '' })).toMatchObject({ refreshToken: 'refresh-1', accessToken: 'access-1' });
    for (const url of [`${BASE}/connection`, '/api/admin/integrations']) {
      const text = JSON.stringify((await a.get(url)).body);
      expect(text).not.toContain('refresh-1');
      expect(text).not.toContain('access-1');
    }
  });

  it('refreshes an expired access token, retries once after a 401, and records a refused refresh as the last error', async () => {
    const a = await admin();
    await connect(a);
    await a.put(`${BASE}/calendars`).send({ calendarIds: [BEN] });
    g.events[BEN] = [ev('e1', 'Consultation - Kim Park', ET(14, 10))];
    const expire = async () => {
      const [row] = await db.select().from(googleCalendarConnection);
      const t = unseal<{ accessToken: string; refreshToken: string; accessExpiresAt: number }>(row!.sealedTokens, null as never);
      await db.update(googleCalendarConnection).set({ sealedTokens: seal({ ...t, accessExpiresAt: Date.now() - 1000 }) });
    };
    await expire();
    calls = [];
    const events = await listEvents(db, { timeMin: ET(14, 0), timeMax: ET(15, 0) });
    expect(events.map((e) => e.title)).toEqual(['Consultation - Kim Park']);
    const refresh = new URLSearchParams(googleCalls('oauth2.googleapis.com/token')[0]!.body);
    expect(Object.fromEntries(refresh)).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: CLIENT_ID, client_secret: 'test-client-secret' });
    expect(googleCalls('/events')[0]!.auth).toBe('Bearer access-2');
    const [row] = await db.select().from(googleCalendarConnection);
    expect(unseal<{ accessToken: string; refreshToken: string }>(row!.sealedTokens, null as never)).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-1' });
    expect(row!.lastSyncAt).not.toBeNull();

    // Google stops accepting the access token early: one refresh, one retry.
    g.api401Once = true;
    calls = [];
    await listEvents(db, { timeMin: ET(14, 0), timeMax: ET(15, 0) });
    expect(googleCalls('/events').map((c) => c.auth)).toEqual(['Bearer access-2', 'Bearer access-3']);

    // Ben removed ProTech OS from his Google account: the card says to connect again; the slot check falls back.
    await expire();
    g.refreshFails = true;
    await expect(listEvents(db, { timeMin: ET(14, 0), timeMax: ET(15, 0) })).rejects.toThrow(/connects Google Calendar again/);
    const st = (await a.get(`${BASE}/connection`)).body;
    expect(st.lastError).toMatch(/connects Google Calendar again/);
    const busy = await busyBetween(db, ET(14, 0), ET(15, 0));
    expect(busy.source).toBe('protech_os');
    expect(busy.note).toMatch(/could not be read/);
  });
});

describe('The calendar picker (INTG-047)', () => {
  it('ticks which calendars ProTech OS reads, with a default; only ticked calendars are ever read', async () => {
    const a = await admin();
    await connect(a);
    expect((await a.put(`${BASE}/calendars`).send({ calendarIds: [] })).status).toBe(400);
    expect((await a.put(`${BASE}/calendars`).send({ calendarIds: ['someone-else@group'] })).body.code).toBe('unknown_calendar');
    expect((await a.put(`${BASE}/calendars`).send({ calendarIds: [BEN], defaultCalendarId: VITAL })).body.code).toBe('bad_default');
    const saved = await a.put(`${BASE}/calendars`).send({ calendarIds: [BEN, VITAL], defaultCalendarId: VITAL });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ calendarIds: [BEN, VITAL], defaultCalendarId: VITAL });
    expect((await calendarSource(db))).toMatchObject({ kind: 'oauth', calendarIds: [BEN, VITAL], defaultCalendarId: VITAL });

    g.events = { [BEN]: [ev('b1', 'Ben busy', ET(14, 9))], [VITAL]: [ev('v1', 'Vital job', ET(14, 11))], [FAMILY]: [ev('f1', 'Family dinner', ET(14, 18))] };
    calls = [];
    const events = await listEvents(db, { timeMin: ET(14, 0), timeMax: ET(15, 0) });
    expect(events.map((e) => `${e.calendarName}: ${e.title}`)).toEqual(['ProTech - Audio & Video: Ben busy', 'Vital Jobs: Vital job']);
    expect(googleCalls(encodeURIComponent(FAMILY))).toHaveLength(0);
    await expect(listEventsPage(db, { calendarId: FAMILY, timeMin: ET(14, 0).toISOString(), timeMax: ET(15, 0).toISOString() })).rejects.toThrow(/not ticked/);

    // Refresh list: a calendar that is gone from the account drops off, and the default moves.
    g.calendars = g.calendars.filter((c) => c.id !== VITAL);
    const refreshed = await a.post(`${BASE}/calendars/refresh`);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body).toMatchObject({ calendarIds: [BEN], defaultCalendarId: BEN });
    expect(refreshed.body.calendars).toHaveLength(2);
  });
});

describe('Disconnect (INTG-048)', () => {
  it('forgets the encrypted credentials locally without revoking other Google grants', async () => {
    const a = await admin();
    await connect(a);
    calls = [];
    const res = await a.delete(`${BASE}/connection`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ revoked: false, email: BEN, status: { connected: false } });
    expect(calls).toHaveLength(0);
    expect(await db.select().from(googleCalendarConnection)).toHaveLength(0);
    expect(await calendarSource(db)).toBeNull();
  });
});

describe('Testing shared access', () => {
  it('checks only selected calendars and requests no event details, even when paginated or refreshed', async () => {
    const a = await admin();
    g.paginate = true;
    await connect(a);
    expect((await a.put(`${BASE}/calendars`).send({ calendarIds: [VITAL, BEN] })).status).toBe(200);
    await connect(a);
    g.api401Once = true;
    expect((await a.post(`${BASE}/calendars/refresh`)).body.lastSyncAt).toBeNull();
    expect((await a.post(`${BASE}/check`)).body).toEqual({ ok: true, calendarsChecked: 2 });
    expect(googleCalls('/events')).toHaveLength(2);
    expect(googleCalls('/events').every((c) => c.method === 'GET' && new URL(c.url).searchParams.get('fields') === 'kind')).toBe(true);
    expect(googleCalls(encodeURIComponent(FAMILY))).toHaveLength(0);
    expect((await a.get(`${BASE}/connection`)).body.lastSyncAt).toBeTruthy();
    g.events[BEN] = [ev('one', 'First', ET(14, 9)), ev('two', 'Second', ET(14, 10))];
    const range = { timeMin: ET(14, 0), timeMax: ET(15, 0) };
    expect((await listEvents(db, range)).map((e) => e.title)).toEqual(['First', 'Second']);
    g.repeatPage = true;
    await expect(listEvents(db, range)).rejects.toThrow(/repeated/);
  });

  it('fails closed on a partial read and never includes private results in a failed check', async () => {
    const a = await admin();
    await connect(a);
    await a.put(`${BASE}/calendars`).send({ calendarIds: [BEN, VITAL] });
    g.failedId = VITAL;
    g.events[BEN] = [ev('private', 'Sensitive personal event', ET(14, 10))];
    const failed = await a.post(`${BASE}/check`);
    expect(failed.status).toBe(502);
    expect(failed.text).not.toContain('private-provider-error');
    const res = await a.post('/api/integrations/calendar/check').send({ start: ET(14, 8).toISOString(), end: ET(14, 18).toISOString() });
    expect(res.body.slot).toMatchObject({ source: 'protech_os', complete: false, free: false, calendars: [] });
    expect(res.text).not.toContain('Sensitive personal event');
    expect((await a.get(`${BASE}/connection`)).body.lastError).toContain('403');
    await listEventsPage(db, { calendarId: BEN, timeMin: ET(14, 0).toISOString(), timeMax: ET(15, 0).toISOString() });
    expect((await a.get(`${BASE}/connection`)).body.lastError).toContain('403');
    g.failedId = undefined;
    expect((await a.post(`${BASE}/check`)).status).toBe(200);
    expect((await a.get(`${BASE}/connection`)).body.lastError).toBeNull();
  });
});

describe('The service account stays as a fallback (INTG-052)', () => {
  it('reads through the service account (switch on) only while no admin connection exists; the connection wins', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    setEnv({ GOOGLE_CALENDAR_CREDENTIALS: JSON.stringify({ client_email: 'os@project.iam.gserviceaccount.com', private_key: privateKey }), GOOGLE_CALENDAR_IDS: 'jobs@group' });
    g.events = { 'jobs@group': [ev('j1', 'SA job', ET(14, 9))], [BEN]: [ev('b1', 'Ben busy', ET(14, 13))] };
    expect(await calendarSource(db)).toBeNull(); // switch off: as before, nothing is read
    await setIntegrationSetting(db, 'google_calendar', { enabled: true }, null);
    expect(await calendarSource(db)).toMatchObject({ kind: 'service_account', calendarIds: ['jobs@group'] });
    let busy = await busyBetween(db, ET(14, 0), ET(15, 0));
    expect(busy.source).toBe('google');
    expect(busy.events.map((e) => e.title)).toEqual(['SA job']);
    expect(googleCalls('oauth2.googleapis.com/token').some((c) => c.body.includes('jwt-bearer'))).toBe(true);

    const a = await admin();
    setEnv({ VERCEL_ENV: 'preview' });
    expect(await calendarSource(db)).toBeNull();
    await connect(a);
    expect(await calendarSource(db)).toBeNull();
    await a.put(`${BASE}/calendars`).send({ calendarIds: [BEN] });
    calls = [];
    busy = await busyBetween(db, ET(14, 0), ET(15, 0));
    expect(busy.events.map((e) => e.title)).toEqual(['Ben busy']);
    expect(googleCalls('/events').every((c) => c.auth === 'Bearer access-1')).toBe(true);

    // Reading Ben's calendar does not need the switch; the service account's does.
    await setIntegrationSetting(db, 'google_calendar', { enabled: false }, null);
    expect((await busyBetween(db, ET(14, 0), ET(15, 0))).source).toBe('google');
  });
});

describe('Writes stay off regardless of the switch and OUTBOUND_ENABLED (INTG-054)', () => {
  const good = {
    title: 'Security Install (UniFi) - Ari Shahdadi', description: 'Project\nAri Shahdadi\n(610) 555-0142',
    location: '43 Blue Stone Dr, Chadds Ford, PA 19317', start: ET(14, 8).toISOString(), end: ET(14, 18).toISOString(),
  };
  const body = { summary: 'x', start: { dateTime: ET(15, 8).toISOString() }, end: { dateTime: ET(15, 9).toISOString() } };
  const writes = () => calls.filter((c) => c.method !== 'GET' && c.url.includes('/calendar/v3/'));

  it('holds bookings and refuses both create and update even with old grants and switches enabled', async () => {
    const a = await admin();
    g.scope += ' https://www.googleapis.com/auth/calendar.events';
    await connect(a);
    await a.put(`${BASE}/calendars`).send({ calendarIds: [BEN] });
    await setIntegrationSetting(db, 'google_calendar', { enabled: true }, null);
    setEnv({ OUTBOUND_ENABLED: 'true' });
    expect(await writeBlockedReason(db)).toContain('read-only');
    expect((await a.get(`${BASE}/connection`)).body.canWrite).toBe(false);
    await expect(createEvent(db, { body })).rejects.toBeInstanceOf(CalendarWriteBlocked);
    await expect(updateEvent(db, { body, eventId: 'existing' })).rejects.toBeInstanceOf(CalendarWriteBlocked);
    const held = await a.post('/api/integrations/calendar/bookings').send(good);
    expect(held.status).toBe(201);
    expect(held.body).toMatchObject({ sent: false, booking: { status: 'held', calendarId: BEN } });
    expect((await db.select().from(calendarBookings))[0]!.googleEventId).toBeNull();
    expect(writes()).toHaveLength(0);
  });
});

describe('Every module reads through the service (INTG-051, INTG-053)', () => {
  it('Auto SMS: the 10-minute job reads the connected calendars (its ticks among them); texting stays off', async () => {
    const a = await admin();
    await connect(a);
    await a.put(`${BASE}/calendars`).send({ calendarIds: [BEN, VITAL] });
    g.events = {
      [BEN]: [ev('a1', 'Appointment - Jane Doe', new Date(Date.now() + 30 * 3600_000), 1, { description: 'Consultation 215-555-0101' })],
      [VITAL]: [ev('a2', 'Appointment - Bob Ray', new Date(Date.now() + 40 * 3600_000), 1, { description: 'Service call 215-555-0102' })],
      [FAMILY]: [ev('a3', 'Dinner', new Date(Date.now() + 50 * 3600_000), 1, { description: 'Consultation 215-555-0103' })],
    };
    const status = (await a.get('/api/autosms/calendar/status')).body;
    expect(status).toMatchObject({ connected: true, account: BEN, managedIn: '/admin/integrations?section=google_calendar' });
    expect((await a.get('/api/autosms/calendar/list')).body).toEqual([
      { id: BEN, summary: 'ProTech - Audio & Video', primary: true }, { id: VITAL, summary: 'Vital Jobs', primary: false },
    ]);
    // None ticked on Auto SMS's own tab: it reads every calendar ProTech OS reads.
    expect((await a.patch('/api/autosms/settings').send({ calendarSyncEnabled: true, calendarIds: [], calendarFilters: [] })).status).toBe(200);
    calls = [];
    const run = await runJob(db, 'autosms-scheduler');
    expect(run.detail).toContain('calendar: 2 new');
    const rows = await db.select().from(smsEvents);
    expect(rows.map((r) => `${r.calendarEventId}@${r.calendarId}`).sort()).toEqual([`a1@${BEN}`, `a2@${VITAL}`]);
    expect(googleCalls('/events').every((c) => c.auth === 'Bearer access-1')).toBe(true);
    expect(googleCalls(encodeURIComponent(FAMILY))).toHaveLength(0);
    // Its own tick narrows it; a calendar not ticked in Admin → Integrations is never read.
    await db.delete(smsEvents);
    await a.patch('/api/autosms/settings').send({ calendarIds: [VITAL, FAMILY] });
    calls = [];
    expect((await a.post('/api/autosms/calendar/sync')).body).toMatchObject({ created: 1 });
    expect(googleCalls('/events').map((c) => decodeURIComponent(new URL(c.url).pathname.split('/')[4]!))).toEqual([VITAL]);
  });

  it('Time Clock: only admins see approved leave, even without Google and across a DST change', async () => {
    const a = await admin();
    await createUser({ email: 'crew@example.com', name: 'Jamie Crew', role: 'technician' });
    const tech = await loggedIn('crew@example.com');
    const userId = (await tech.get('/api/timeclock/auth/me')).body.id;
    const url = '/api/timeclock/calendar/leave?weekStart=2026-11-01';
    expect((await tech.get(url)).status).toBe(403);
    expect((await a.get('/api/timeclock/calendar/leave?weekStart=2026-11-31')).status).toBe(400);
    const item = { userId, minutes: 480, status: 'approved', notes: 'Private note', reviewNote: 'Private review' };
    const [sick, pto] = await db.insert(ptoRequests).values([
      { ...item, leaveType: 'sick', date: '2026-11-01' },
      { ...item, leaveType: 'pto', date: '2026-11-07' },
      { ...item, date: '2026-10-31' },
      { ...item, date: '2026-11-02', status: 'pending' },
      { ...item, date: '2026-11-03', status: 'rejected' },
      { ...item, date: '2026-11-08' },
    ]).returning();
    const week = await a.get(url);
    expect(week.status).toBe(200);
    expect(week.body).toEqual([
      { id: `leave-${sick.id}`, title: 'Sick day · Jamie Crew', start: '2026-11-01', end: '2026-11-02', allDay: true, calendarName: 'Timeclock' },
      { id: `leave-${pto.id}`, title: 'PTO · Jamie Crew', start: '2026-11-07', end: '2026-11-08', allDay: true, calendarName: 'Timeclock' },
    ]);
    expect((await a.put('/api/timeclock/pto/allowances').send({ userId, year: 2026, hours: 8, leaveType: 'sick' })).status).toBe(200);
    expect((await a.patch(`/api/timeclock/pto/${sick.id}`).send({ status: 'cancelled' })).status).toBe(200);
    expect((await a.get(url)).body).toEqual([week.body[1]]);
    expect(googleCalls('/events')).toHaveLength(0);
  });

  it('Time Clock: the 7 AM digest and the Calendar page read today’s events, filtered as in the app', async () => {
    const a = await admin();
    expect((await a.get('/api/timeclock/calendar/status')).body.connected).toBe(false);
    await connect(a);
    await a.put(`${BASE}/calendars`).send({ calendarIds: [BEN, VITAL] });
    await a.put('/api/timeclock/settings/excluded-emails').send({ emails: ['crew@outside.example'] });
    g.events = {
      [BEN]: [
        ev('t1', 'Consultation - Kim Park', ET(7, 10), 1, { location: '12 Oak Lane, Bryn Mawr' }),
        ev('t2', 'Install - Lee Ray', ET(7, 8), 8),
        ev('t3', 'Team sync', ET(7, 14), 1, { attendees: [{ email: BEN }, { email: 'mike@protech.example' }] }),
        ev('t4', 'Service call - Sam', ET(7, 15), 1, { attendees: [{ email: 'crew@outside.example' }] }),
        ev('t5', 'Tomorrow thing', ET(8, 10)),
      ],
      [VITAL]: [ev('t6', 'Vital walkthrough', ET(7, 12))],
    };
    const st = (await a.get('/api/timeclock/calendar/status')).body;
    expect(st).toMatchObject({ connected: true, email: BEN, canView: true, managedIn: '/admin/integrations?section=google_calendar' });

    expect(await runCalendarDigest(new Date('2026-12-07T12:00:00Z'))).toBe('Digest sent: 2 events.');
    const digest = sentForTests.find((n) => n.kind === 'calendar-digest')!;
    expect(digest.title).toContain('Schedule & Availability');
    expect(digest.body).toContain('Consultation - Kim Park');
    expect(digest.body).toContain('Vital walkthrough');
    for (const gone of ['Install', 'Team sync', 'Service call - Sam', 'Tomorrow thing']) expect(digest.body).not.toContain(gone);

    const sent = await a.post('/api/timeclock/admin/calendar-digest');
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ sent: true });

    const week = await a.get(`/api/timeclock/calendar/events?weekStart=${encodeURIComponent(ET(6, 0).toISOString())}`);
    expect(week.status).toBe(200);
    expect(week.body.map((e: { title: string }) => e.title)).toContain('Tomorrow thing');
    expect(week.body.find((e: { title: string }) => e.title === 'Consultation - Kim Park')).toMatchObject({ calendarName: 'ProTech - Audio & Video', location: '12 Oak Lane, Bryn Mawr', allDay: false });
  });

  it('Projects: “Get Client Info from Calendar” searches the connected calendars', async () => {
    const a = await admin();
    await connect(a);
    await a.put(`${BASE}/calendars`).send({ calendarIds: [BEN] });
    g.events = { [BEN]: [ev('p1', 'Consultation - Jordan Smith', new Date(Date.now() - 5 * 24 * 3600_000), 1, { description: 'Jordan Smith\n(610) 555-0101\njordan@example.invalid\n12 Oak Lane, Bryn Mawr' })] };
    const job = await a.post('/api/projects/projects').send({ name: 'Smith theater', clientName: 'Jordan Smith' });
    expect(job.status).toBe(201);
    calls = [];
    const res = await a.post(`/api/projects/projects/${job.body.id}/sync-calendar`).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ found: true, eventTitle: 'Consultation - Jordan Smith', project: { clientPhone: '(610) 555-0101', clientEmail: 'jordan@example.invalid' } });
    expect(new URL(googleCalls('/events')[0]!.url).searchParams.get('q')).toBe('Jordan Smith');
  });

  it('The calendar check (calendar_check_slot) reads the connected calendars', async () => {
    const a = await admin();
    await connect(a);
    await a.put(`${BASE}/calendars`).send({ calendarIds: [BEN] });
    g.events = { [BEN]: [ev('c1', 'Mike dentist', ET(16, 9))] };
    const res = await a.post('/api/integrations/calendar/check').send({ start: ET(16, 8).toISOString(), end: ET(16, 18).toISOString() });
    expect(res.body.slot).toMatchObject({ source: 'google', free: false, calendars: [BEN] });
    expect(res.body.slot.conflicts[0]).toMatchObject({ title: 'Mike dentist', calendarId: BEN });
  });
});
