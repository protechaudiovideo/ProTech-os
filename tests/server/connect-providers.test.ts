// Run the actual adapters over private in-process transports. Every network
// attempt outside the three fixtures fails, even with requests enabled here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { googleCalendarConnection } from '@shared/schema';
import { getDb } from '../../server/db';
import { connectProviders, parseZoomLink, setConnectProviders } from '../../server/connect/providers';
import { setConnectFetch } from '../../server/connect/zoom-fireflies';
import { resetEnvCache } from '../../server/env';
import { setCalendarFetch } from '../../server/integrations/calendar';
import { FIREFLIES_API } from '../../server/integrations/fireflies';
import { setIntegrationSetting } from '../../server/integrations/settings';
import { seal } from '../../server/lib/seal';

const db = getDb();
const host = 'ben@connect.example';
const guest = 'mike@connect.example';
const session = '12345678-1234-4567-89ab-1234567890aa';
const roomId = '81234567891';
const link = 'https://us02web.zoom.us/j/' + roomId + '?pwd=fixture';
const occurrence = 'fixture-event-1';
const room = { roomId, joinUrl: link, occurrenceId: null };
const start = '2026-12-31T14:00:00Z';
const settings = {
  use_pmi: false, waiting_room: true, auto_recording: 'none', audio: 'voip',
  join_before_host: false, waiting_room_options: { who_goes_to_waiting_room: 'everyone' },
};
const meeting = {
  id: Number(roomId), host_email: host, type: 2, topic: 'Owner only', status: 'started',
  start_time: start, join_url: link, settings, start_url: 'https://zoom.us/s/123456789?zak=private',
  dynamic_host_key: 'private', password: 'private',
};
const active = { id: 'sample-1', meeting_link: link, organizer_email: host, state: 'active' };
const appointment = {
  id: occurrence, status: 'confirmed', organizer: { email: host }, start: { dateTime: start },
  attendees: [{ email: guest }, { email: 'fred@fireflies.ai' }],
  conferenceData: { entryPoints: [{ uri: link, entryPointType: 'video' }] },
};
const tokenUrl = 'https://zoom.us/oauth/token';
const zoomApi = 'https://api.zoom.us/v2';
const endpoint = zoomApi + '/meetings/' + roomId;
const meetings = zoomApi + '/users/' + encodeURIComponent(host) + '/meetings';
const auth = () => Response.json({ access_token: 'zoom-secret-test', expires_in: 3600 });
const inspect = (rooms: unknown[] = [], email = host) => Response.json({ data: { user: { email }, active_meetings: rooms } });
const transport = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const network = vi.fn(async () => { throw new Error('Provider network is disabled in tests'); });

beforeEach(async () => {
  vi.stubGlobal('fetch', network.mockClear());
  for (const [key, value] of Object.entries({
    ZOOM_ACCOUNT_ID: 'sample-account', ZOOM_CLIENT_ID: 'sample-client', ZOOM_CLIENT_SECRET: 'sample-secret',
    FIREFLIES_API_KEY: 'fireflies-test', FIREFLIES_WEBHOOK_SECRET: 'connect-webhook-test-0123456789',
    DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
    CONNECT_TEST_PROVIDERS: undefined, VERCEL_ENV: undefined, OUTBOUND_ENABLED: 'true',
  })) vi.stubEnv(key, value);
  resetEnvCache();
  setConnectFetch(transport.mockReset());
  setCalendarFetch(network);
  await db.execute(sql`truncate core.connect_provider_limits, core.google_calendar_connection`);
  await setIntegrationSetting(db, 'fireflies', { enabled: true }, null);
});

afterEach(() => {
  setConnectFetch(null);
  setConnectProviders(null);
  setCalendarFetch(null);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
  expect(network).not.toHaveBeenCalled();
});

function respond(...replies: Response[]) {
  for (const response of replies) transport.mockResolvedValueOnce(response);
}

describe('Participant link syntax', () => {
  it('keeps supported participant credentials only for the validated join operation', () => {
    expect(parseZoomLink(link)).toEqual({ roomId, joinUrl: link });
    for (const path of [
      'https://zoom.us/j/123456789', 'https://acme.zoom.us/j/12345678901?pwd=Bdz-J04.x_0',
    ]) expect(parseZoomLink(path)?.joinUrl).toBe(path);
  });

  it('rejects host credentials, encoded paths, redirects, embedded logins and arbitrary origins before any request', async () => {
    const bad = [
      'http://zoom.us/j/123456789', 'https://zoom.us.example/j/123456789', 'https://zoom.us@elsewhere.com/j/123456789',
      'https://other@zoom.us/j/123456789', 'https://zoom.us:8080/j/123456789', 'https://zoom.us/%2e%2e/j/123456789',
      'https://zoom.us/j/12345678', 'https://zoom.us/j/123456789012', 'https://zoom.us/s/123456789?zak=secret',
      'https://zoom.us/my/person', 'https://zoom.us/w/123456789?tk=private', 'https://zoom.us/j/123456789?pwd=%26zak%3dprivate',
      link + '&omn=12345678', link + '&pwd=other', link + '&zak=secret', link + '#private', link + '%0a', link + '&next=https://elsewhere.com',
    ];
    for (const url of bad) {
      expect(parseZoomLink(url)).toBeNull();
      await expect(connectProviders(db).verify(host, url)).rejects.toThrow('participant link');
    }
    expect(transport).not.toHaveBeenCalled();
  });
});

describe('Isolated provider boundaries', () => {
  it('never falls back to a live request in tests, fixtures, preview or when writes are held', async () => {
    const providers = connectProviders(db);
    setConnectFetch(null);
    await expect(providers.create(host, session)).rejects.toThrow('disabled');
    setConnectFetch(transport);
    vi.stubEnv('VERCEL_ENV', 'preview');
    resetEnvCache();
    await expect(providers.verify(host, link)).rejects.toThrow('disabled');
    vi.stubEnv('VERCEL_ENV', undefined);
    vi.stubEnv('OUTBOUND_ENABLED', 'false');
    resetEnvCache();
    await expect(providers.create(host, session)).rejects.toThrow('disabled');
    await expect(providers.invite(host, link)).rejects.toThrow('disabled');
    await expect(providers.cancel(host, roomId)).rejects.toThrow('disabled');
    vi.stubEnv('CONNECT_TEST_PROVIDERS', '1');
    vi.stubEnv('DATABASE_URL', 'postgres://localhost/connect_test');
    resetEnvCache();
    const simulated = connectProviders(db);
    const a = await simulated.create(host, session);
    expect(a).toEqual(await simulated.create(host, session));
    expect(a.roomId).not.toEqual((await simulated.create(host, 'another-session')).roomId);
    expect(await simulated.verify(host, link, occurrence)).toEqual({ ...room, occurrenceId: occurrence });
    expect(await simulated.invite(host, link)).toBe('requested');
    expect(await simulated.check(host, link)).toBe('absent');
    vi.stubEnv('OUTBOUND_ENABLED', 'true');
    resetEnvCache();
    expect(() => connectProviders(db)).toThrow('isolated');
    await expect(providers.create(host, session)).rejects.toThrow('disabled');
    expect(transport).not.toHaveBeenCalled();
  });
});

describe('Zoom rooms', () => {
  it('requests a one-time private meeting without sending invites, and discards start credentials', async () => {
    respond(auth());
    transport.mockImplementationOnce(async (_, init) =>
      Response.json({ ...meeting, topic: JSON.parse(String(init.body)).topic }, { status: 201 }));
    expect(await connectProviders(db).create(host, session)).toEqual(room);
    const [[url, oauth], [target, post]] = transport.mock.calls;
    expect(url).toBe(tokenUrl);
    expect(oauth).toMatchObject({ method: 'POST', body: 'grant_type=account_credentials&account_id=sample-account',
      redirect: 'error', cache: 'no-store', headers: { Authorization: 'Basic ' + Buffer.from('sample-client:sample-secret').toString('base64') } });
    expect(target).toBe(meetings);
    expect(post).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store', headers: { Authorization: 'Bearer zoom-secret-test' } });
    const body = JSON.parse(String(post.body));
    expect(body).toMatchObject({
      topic: expect.stringMatching(/^ProTech Connect [\da-f]{16}$/), type: 2, default_password: true,
      settings: { ...settings, private_meeting: true, push_change_to_calendar: false, host_video: false,
        participant_video: false, auto_start_meeting_summary: false, auto_start_ai_companion_questions: false },
    });
    expect(body.settings.meeting_invitees).toBeUndefined();
    expect(post.body).not.toContain(session);
  });

  it('reconciles a timed-out create by marker and owner without repeating the POST', async () => {
    const provider = connectProviders(db);
    respond(auth());
    transport.mockRejectedValueOnce(new Error(meeting.start_url));
    const attempt = provider.create(host, session);
    await expect(attempt).rejects.toMatchObject({ uncertain: true });
    await expect(attempt).rejects.not.toThrow('private');
    const topic = JSON.parse(String(transport.mock.calls[1]![1].body)).topic;
    respond(auth(), Response.json({ meetings: [{ id: 911111111, topic: 'Other' }], next_page_token: 'page2' }),
      Response.json({ meetings: [{ id: roomId, topic }] }), Response.json({ ...meeting, topic }));
    expect(await provider.reconcile(host, session)).toEqual(room);
    expect(transport.mock.calls.filter(([url]) => url === meetings)).toHaveLength(1);
    expect(transport.mock.calls[4]![0]).toContain('next_page_token=page2');
    expect(transport.mock.calls[5]![0]).toBe(endpoint);
  });

  it('withholds an ambiguous result and suppresses provider response content', async () => {
    respond(auth(), Response.json({ ...meeting, settings: { ...settings, use_pmi: true } }, { status: 201 }));
    await expect(connectProviders(db).create(host, session)).rejects.toMatchObject({ uncertain: true });
    const topic = JSON.parse(String(transport.mock.calls[1]![1].body)).topic;
    respond(auth(), Response.json({ meetings: [{ id: roomId, topic }, { id: '987654321', topic }] }));
    await expect(connectProviders(db).reconcile(host, session)).rejects.toMatchObject({ uncertain: true });
    respond(auth(), new Response(meeting.start_url, { status: 403 }));
    await expect(connectProviders(db).verify(host, link)).rejects.not.toThrow('private');
  });

  it.each([
    { host_email: guest }, { id: 123456789 }, { join_url: link + '&zak=host' }, { type: 3 }, { type: 8 },
    { pmi: roomId }, { settings: { ...settings, use_pmi: true } }, { settings: { ...settings, auto_recording: 'cloud' } },
    { settings: { ...settings, waiting_room: false } }, { settings: { ...settings, auto_start_meeting_summary: true } },
    { settings: { ...settings, join_before_host: true } }, { settings: { ...settings, audio: 'telephony' } },
    { settings: { ...settings, waiting_room_options: { who_goes_to_waiting_room: 'users_not_in_account' } } },
  ])('denies an unsafe or mismatched room %#', async override => {
    respond(auth(), Response.json({ ...meeting, ...override }));
    await expect(connectProviders(db).verify(host, link)).rejects.toThrow('Zoom');
    expect(transport.mock.calls.map(([url]) => url)).toEqual([tokenUrl, endpoint]);
  });

  it('verifies one-time links against the provider instead of visiting the supplied URL or disclosing a new passcode', async () => {
    respond(auth(), Response.json(meeting), auth(), Response.json(meeting));
    expect(await connectProviders(db).verify(host, link)).toEqual(room);
    await expect(connectProviders(db).verify(host, link.split('?')[0]!)).rejects.toThrow('original participant link');
    expect(transport.mock.calls.map(([url]) => url)).toEqual([tokenUrl, endpoint, tokenUrl, endpoint]);
  });

  it('verifies the host before closing and disables cancellation emails', async () => {
    respond(auth(), Response.json(meeting), new Response(null, { status: 204 }),
      auth(), Response.json({ ...meeting, status: 'waiting' }), new Response(null, { status: 204 }));
    const provider = connectProviders(db);
    await provider.end(host, roomId);
    await provider.cancel(host, roomId);
    expect(transport.mock.calls[2]).toMatchObject([endpoint + '/status', { method: 'PUT', body: '{"action":"end"}' }]);
    expect(transport.mock.calls[5]).toMatchObject([endpoint + '?schedule_for_reminder=false&cancel_meeting_reminder=false', { method: 'DELETE' }]);
  });

  it('does not delete active, reassigned or recurring meetings', async () => {
    for (const m of [meeting, { ...meeting, host_email: guest, status: 'waiting' }, { ...meeting, type: 8, status: 'waiting' }]) {
      respond(auth(), Response.json(m));
      await expect(connectProviders(db).cancel(host, roomId)).rejects.toThrow('Zoom');
    }
    expect(transport.mock.calls.some(([, init]) => init.method === 'DELETE')).toBe(false);
  });
});

describe('Original Calendar invitations', () => {
  beforeEach(async () => {
    await db.insert(googleCalendarConnection).values({
      id: 'default', googleEmail: host, scopes: 'https://www.googleapis.com/auth/calendar.readonly',
      calendarIds: ['selected'], calendars: [{ id: 'selected', summary: 'Work', primary: true, accessRole: 'owner' },
        { id: 'hidden', summary: 'Family', primary: false, accessRole: 'owner' }],
      sealedTokens: seal({ accessToken: 'fixture', refreshToken: 'offline', accessExpiresAt: Date.now() + 3600_000 }),
    });
  });

  it('checks only selected calendars, expanded pages, organizer and the exact original occurrence without a write', async () => {
    const read = vi.fn(async (_path: string, _init?: RequestInit) => Response.json({ items: [appointment] }));
    read.mockResolvedValueOnce(Response.json({ items: [], nextPageToken: 'next' }));
    setCalendarFetch(read);
    respond(auth(), Response.json(meeting));
    expect(await connectProviders(db).verify(host, link, occurrence, [guest])).toEqual({ ...room, occurrenceId: occurrence });
    expect(read).toHaveBeenCalledTimes(2);
    for (const [path, init] of read.mock.calls) {
      expect(init?.method).toBe('GET');
      expect(path).toContain('/calendars/selected/events?');
      expect(path).toContain('singleEvents=true');
      expect(path).not.toContain(link);
    }
    expect(read.mock.calls[1]![0]).toContain('pageToken=next');
  });

  it.each([
    { id: 'different-event', recurringEventId: occurrence }, { recurrence: ['RRULE:FREQ=WEEKLY'] }, { status: 'cancelled' },
    { attendeesOmitted: true }, { organizer: { email: guest } }, { attendees: [{ email: 'stranger@connect.example' }] },
    { conferenceData: undefined, location: 'https://zoom.us/j/987654321' }, { start: { dateTime: '2026-12-30T14:00:00Z' } },
  ])('holds an unverified invitation %#', async patch => {
    setCalendarFetch(async () => Response.json({ items: [{ ...appointment, ...patch }] }));
    respond(auth(), Response.json(meeting));
    await expect(connectProviders(db).verify(host, link, occurrence, [guest])).rejects.toThrow('invitation');
  });
});

describe('Fireflies live recorder', () => {
  it('checks the owner and existing recorders, and treats a successful invitation as a request only', async () => {
    respond(auth(), Response.json(meeting), inspect(), Response.json({ data: { addToLiveMeeting: { success: true } } }));
    expect(await connectProviders(db).invite(host, link)).toBe('requested');
    const calls = transport.mock.calls.slice(2);
    expect(calls.map(([url]) => url)).toEqual([FIREFLIES_API, FIREFLIES_API]);
    expect(JSON.parse(String(calls[0]![1].body)).query).toMatch(/user \{ email \}.*active_meetings/s);
    expect(JSON.parse(String(calls[1]![1].body))).toMatchObject({
      query: expect.stringContaining('addToLiveMeeting'), variables: { link },
    });
    expect(calls[1]![1]).toMatchObject({ redirect: 'error', cache: 'no-store', headers: { Authorization: 'Bearer fireflies-test' } });
    expect(calls[1]![1].body).not.toContain('fireflies-test');
  });

  it('checks the latest consent after preflight and never sends if a participant withdraws', async () => {
    respond(auth(), Response.json(meeting), inspect());
    const beforeSend = vi.fn(async () => { throw new Error('private session changed'); });
    await expect(connectProviders(db).invite(host, link, beforeSend)).rejects.toMatchObject({ uncertain: false });
    expect(beforeSend).toHaveBeenCalledTimes(1);
    expect(beforeSend.mock.invocationCallOrder[0]).toBeGreaterThan(transport.mock.invocationCallOrder[2]!);
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it('blocks a second invitation even when the first recorder is paused', async () => {
    respond(auth(), Response.json(meeting), inspect([{ ...active, state: 'paused', meeting_link: link.split('?')[0] }]));
    expect(await connectProviders(db).invite(host, link)).toBe('present');
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it('separates an absent bot from a confirmed request and an attempted pause from host confirmation', async () => {
    respond(inspect(), inspect([active]), inspect([active]),
      Response.json({ data: { updateMeetingState: { success: true, action: 'pause_recording' } } }));
    const provider = connectProviders(db);
    expect(await provider.check(host, link)).toBe('absent');
    expect(await provider.check(host, link)).toBe('present');
    expect(await provider.pause!(host, link)).toBe('requested');
    expect(JSON.parse(String(transport.mock.calls[3]![1].body)).variables.input).toEqual({
      meeting_id: active.id, action: 'pause_recording',
    });
  });

  it('never invites on disconnected Fireflies, failed preflight or changed Zoom policy', async () => {
    await setIntegrationSetting(db, 'fireflies', { enabled: false }, null);
    await expect(connectProviders(db).check(host, link)).rejects.toThrow('disconnected');
    await setIntegrationSetting(db, 'fireflies', { enabled: true }, null);
    for (const m of [{ ...meeting, status: 'waiting' }, { ...meeting, settings: { ...settings, encryption_type: 'e2ee' } }]) {
      respond(auth(), Response.json(m));
      await expect(connectProviders(db).invite(host, link)).rejects.toThrow('active');
    }
    respond(auth(), Response.json(meeting), inspect([], guest));
    await expect(connectProviders(db).invite(host, link)).rejects.toThrow('account owner');
    respond(auth(), Response.json(meeting), inspect([active, active]));
    await expect(connectProviders(db).invite(host, link)).rejects.toThrow('single');
    expect(transport.mock.calls.some(([, req]) => String(req.body).includes('addToLiveMeeting'))).toBe(false);
  });

  it('fails closed on partial results and never echoes provider data', async () => {
    respond(auth(), Response.json(meeting), inspect(), Response.json({
      data: { addToLiveMeeting: { success: true } }, errors: [{ message: meeting.start_url }],
    }));
    const pending = connectProviders(db).invite(host, link);
    await expect(pending).rejects.toMatchObject({ uncertain: true });
    await expect(pending).rejects.not.toThrow('private');
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it('enforces the shared invitation budget across services and omits owner data from that table', async () => {
    for (let i = 0; i < 3; i++) {
      respond(auth(), Response.json(meeting), inspect(), Response.json({ data: { addToLiveMeeting: { success: true } } }));
      expect(await connectProviders(db).invite(host, link)).toBe('requested');
    }
    respond(auth(), Response.json(meeting), inspect());
    await expect(connectProviders(db).invite(host, link)).rejects.toMatchObject({ status: 429 });
    expect(transport.mock.calls.filter(([, req]) => String(req.body).includes('addToLiveMeeting'))).toHaveLength(3);
    const limits = await db.execute(sql`select * from core.connect_provider_limits`);
    expect(JSON.stringify(limits.rows)).not.toContain(host);
    expect(JSON.stringify(limits.rows)).not.toContain(roomId);
  });

  it.each([429, 200])('persists provider cooldown after HTTP %i without automatically retrying', async status => {
    const limited = Response.json({ errors: [{ extensions: { code: 'too_many_requests' } }] },
      { status, headers: { 'Retry-After': '120' } });
    respond(inspect(), limited);
    expect(await connectProviders(db).check(host, link)).toBe('absent');
    await expect(connectProviders(db).check(host, link)).rejects.toMatchObject({ status: 429 });
    await expect(connectProviders(db).check(host, link)).rejects.toMatchObject({ status: 429 });
    expect(transport).toHaveBeenCalledTimes(2);
    const next = await db.execute(sql`select 1 from core.connect_provider_limits where blocked_until > now() + interval '90 seconds'`);
    expect(next.rows).toHaveLength(1);
  });
});
