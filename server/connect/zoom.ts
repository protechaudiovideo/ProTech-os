import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { Db } from '../db';
import { env } from '../env';
import { sha256 } from '../lib/crypto';
import { ConnectProviderError, requestProvider, requireProvider } from './zoom-fireflies';
import { parseZoomLink, type Room } from './zoom-link';
import { verifyCalendarOccurrence } from './calendar';

// https://developers.zoom.us/docs/internal-apps/s2s-oauth/
// https://developers.zoom.us/docs/api/meetings/
const api = 'https://api.zoom.us/v2';
const id = z.union([z.number().int().positive(), z.string()]).transform(String).pipe(z.string().regex(/^[1-9]\d{8,10}$/));
const meeting = z.object({
  id, host_email: z.string(), type: z.literal(2), pmi: z.union([z.number(), z.string()]).nullish(),
  status: z.enum(['waiting', 'started']).optional(), start_time: z.string().optional(),
  topic: z.string().optional(), join_url: z.string(),
  settings: z.object({
    use_pmi: z.literal(false), waiting_room: z.boolean(), auto_recording: z.string(),
    waiting_room_options: z.object({ who_goes_to_waiting_room: z.string().optional() }).optional(),
    join_before_host: z.boolean().optional(), audio: z.string().optional(),
    auto_start_ai_companion_questions: z.boolean().optional(), auto_start_meeting_summary: z.boolean().optional(),
    encryption_type: z.string().optional(),
  }),
});
// A stable opaque marker for *lookup only* after an interrupted create. No job,
// session ID or participant information is sent in the topic or agenda.
const topicFor = (sessionId: string) => 'ProTech Connect ' + sha256('connect-room:' + sessionId).slice(0, 16);
const unsafe = (uncertain = false) => new ConnectProviderError(
  'Check the Zoom host, one-time room, waiting room and automatic recording settings.', uncertain,
);

function verified(raw: unknown, owner: string, expectedId?: string, creating = false) {
  const parsed = meeting.safeParse(raw);
  if (!parsed.success) throw unsafe(creating);
  const m = parsed.data;
  const address = parseZoomLink(m.join_url);
  if (!address || address.roomId !== m.id || (expectedId && expectedId !== m.id) ||
      m.host_email.toLowerCase() !== owner || String(m.pmi) === m.id) throw unsafe(creating);
  return m;
}

function eligible(m: z.infer<typeof meeting>, creating = false): Room {
  const s = m.settings;
  const admit = s.waiting_room_options?.who_goes_to_waiting_room;
  if (!s.waiting_room || (admit && admit !== 'everyone') || s.join_before_host ||
      s.auto_recording !== 'none' || s.auto_start_ai_companion_questions || s.auto_start_meeting_summary ||
      (s.audio && !['voip', 'both'].includes(s.audio))) throw unsafe(creating);
  return { roomId: m.id, joinUrl: m.join_url, occurrenceId: null };
}

let token: { key: string; value: string; until: number } | undefined;
async function authorize(db: Db, owner: string) {
  const e = env();
  const account = e.ZOOM_ACCOUNT_ID?.trim();
  const client = e.ZOOM_CLIENT_ID?.trim();
  const secret = e.ZOOM_CLIENT_SECRET?.trim();
  if (!account || !client || !secret) throw new ConnectProviderError('Zoom is not connected.');
  const key = sha256(JSON.stringify([account, client, secret]));
  if (token?.key === key && token.until > Date.now()) return token.value;
  const raw = await requestProvider(db, owner, 'oauth', 'https://zoom.us/oauth/token', {
    method: 'POST', headers: {
      Authorization: 'Basic ' + Buffer.from(client + ':' + secret).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ grant_type: 'account_credentials', account_id: account }).toString(),
  }, 200);
  const auth = z.object({ access_token: z.string().min(1), expires_in: z.number().positive() }).safeParse(raw);
  if (!auth.success) throw new ConnectProviderError('Zoom did not confirm the connection.');
  const value = auth.data.access_token;
  if (e.NODE_ENV === 'production') {
    token = { key, value, until: Date.now() + (Math.min(auth.data.expires_in, 3600) - 60) * 1000 };
  }
  return value;
}

async function zoom(db: Db, ownerEmail: string, write: boolean) {
  requireProvider(write);
  const owner = ownerEmail.trim().toLowerCase();
  if (!z.string().email().safeParse(owner).success) throw unsafe();
  const headers = { Authorization: 'Bearer ' + await authorize(db, owner), 'Content-Type': 'application/json' };
  const meetings = api + '/users/' + encodeURIComponent(owner) + '/meetings';
  async function get(roomId: string) {
    if (!id.safeParse(roomId).success) throw unsafe();
    const raw = await requestProvider(db, owner, 'zoom', api + '/meetings/' + roomId, { method: 'GET', headers }, 200);
    return verified(raw, owner, roomId);
  }
  return { owner, headers, meetings, get };
}

export async function createZoom(db: Db, ownerEmail: string, sessionId: string) {
  const { owner, headers, meetings } = await zoom(db, ownerEmail, true);
  const raw = await requestProvider(db, owner, 'create', meetings, {
    method: 'POST', headers,
    body: JSON.stringify({
      topic: topicFor(sessionId), type: 2, duration: 60, default_password: true,
      start_time: new Date(Date.now() + 60_000).toISOString().replace(/\.\d+Z$/, 'Z'),
      settings: {
        use_pmi: false, join_before_host: false, waiting_room: true,
        waiting_room_options: { mode: 'custom', who_goes_to_waiting_room: 'everyone' },
        audio: 'voip', host_video: false, participant_video: false, auto_recording: 'none',
        auto_start_ai_companion_questions: false, auto_start_meeting_summary: false,
        push_change_to_calendar: false, private_meeting: true,
      },
    }),
  }, 201, true);
  // Zoom also returns start_url and host credentials. Return only participant fields.
  const m = verified(raw, owner, undefined, true);
  if (m.topic !== topicFor(sessionId)) throw unsafe(true);
  return eligible(m, true);
}

export async function reconcileZoom(db: Db, ownerEmail: string, sessionId: string): Promise<Room | null> {
  const { headers, meetings, owner, get } = await zoom(db, ownerEmail, false);
  const marker = topicFor(sessionId);
  const expected = z.object({
    meetings: z.array(z.object({ id, topic: z.string().optional() })),
    next_page_token: z.string().nullish(),
  });
  const matches = new Set<string>();
  const seen = new Set<string>();
  let next = '';
  do {
    if (seen.has(next) || seen.size >= 10) throw unsafe(true);
    if (next) await delay(510);
    seen.add(next);
    const params = new URLSearchParams({ type: 'scheduled', page_size: '300' });
    if (next) params.set('next_page_token', next);
    const page = expected.safeParse(await requestProvider(db, owner, 'list', meetings + '?' + params, { method: 'GET', headers }, 200));
    if (!page.success) throw unsafe(true);
    for (const m of page.data.meetings) if (m.topic === marker) matches.add(m.id);
    next = page.data.next_page_token || '';
  } while (next);
  if (!matches.size) return null; // Absence is not authority to automatically create again.
  if (matches.size !== 1) throw unsafe(true);
  const found = await get([...matches][0]!);
  if (found.topic !== marker) throw unsafe(true);
  return eligible(found, true);
}

export async function verifyZoom(
  db: Db, ownerEmail: string, joinUrl: string, occurrenceId?: string | null,
  participants: string[] = [], forRecorder = false,
): Promise<Room> {
  const input = parseZoomLink(joinUrl);
  if (!input) throw new ConnectProviderError('Use an original Zoom participant link for a one-time meeting.');
  const { owner, get } = await zoom(db, ownerEmail, false);
  const m = await get(input.roomId);
  const room = eligible(m);
  // Never supply a missing passcode or replace a private link with another URL.
  if (room.joinUrl !== joinUrl) throw new ConnectProviderError('The original participant link does not match this Zoom room.');
  if (forRecorder && (m.status !== 'started' || m.settings.encryption_type === 'e2ee')) {
    throw new ConnectProviderError('Fireflies needs an active, eligible Zoom call. Keep the room safeguards in place.');
  }
  if (occurrenceId != null) {
    await verifyCalendarOccurrence(db, owner, joinUrl, occurrenceId, participants, m.start_time);
    room.occurrenceId = occurrenceId;
  }
  return room;
}

export async function closeZoom(db: Db, ownerEmail: string, roomId: string, action: 'end' | 'cancel') {
  const { owner, headers, get } = await zoom(db, ownerEmail, true);
  // Reject a changed host, PMI or series before any destructive operation. Ending
  // an active call stays possible even if the waiting room changed mid-call.
  const m = await get(roomId);
  const url = api + '/meetings/' + m.id;
  if (action === 'cancel') {
    if (m.status !== 'waiting') throw new ConnectProviderError('Check the meeting in Zoom. End an active call for everyone first.');
    await requestProvider(db, owner, 'zoom', url + '?schedule_for_reminder=false&cancel_meeting_reminder=false',
      { method: 'DELETE', headers }, 204, true);
  } else {
    await requestProvider(db, owner, 'zoom', url + '/status',
      { method: 'PUT', headers, body: JSON.stringify({ action: 'end' }) }, 204, true);
  }
}
