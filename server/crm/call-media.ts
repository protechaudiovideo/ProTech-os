import { and, eq, sql } from 'drizzle-orm';
import type { Response } from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { customers, integrationEvents as claims, integrationSettings, timelineEvents as events } from '@shared/schema';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { callTranscript, hasCallNumber } from '../integrations/justcall';
import { HttpError, notFound } from '../lib/http';
import { timelineVisibility } from './timeline';
import { visibleCustomer } from './visible';

const api = 'https://api.justcall.io/v2.1/';
const credentials = () => process.env.JUSTCALL_API_KEY && process.env.JUSTCALL_API_SECRET
  ? process.env.JUSTCALL_API_KEY + ':' + process.env.JUSTCALL_API_SECRET : null;

// Only trusted JustCall recording endpoints. Revalidate every redirect and never
// attach account credentials to a URL from an event, note, or Location header.
function allowed(raw: unknown, redirect = false) {
  if (typeof raw !== 'string' || raw.length > 8192) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    const { hostname, pathname } = url;
    if ((hostname === 'callingservice.justcall.io' && pathname === '/api/create_s3presigned_url.php') ||
        (hostname === 'bifrost.justcall.io' && pathname === '/voice-tools-calling/v1/recording/get-presigned-url') ||
        hostname === 'recordings.justcall.io' ||
        (redirect && /^(?:[a-z0-9.-]+\.)?s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/.test(hostname))) return url.href;
  } catch { /* malformed legacy recording */ }
  return null;
}

export const claimMatch = and(eq(claims.integration, 'justcall'), eq(claims.kind, 'call'),
  eq(events.module, 'import:justcall'), sql`${claims.externalId} = substr(${events.sourceRef}, 10)`);
export const mediaFields = {
  recording: sql<string | null>`${claims.data}->>'recordingUrl'`,
  transcribed: sql<boolean>`coalesce(length(${claims.data}->>'transcript') > 0, false)`,
  claimed: claims.id,
  connected: sql<boolean>`exists (select 1 from ${integrationSettings} where ${integrationSettings.key} = 'justcall' and ${integrationSettings.enabled})`,
};

type Row = { id: string; module: string | null; kind: string; sourceRef: string | null; body: string | null;
  recording: string | null; transcribed: boolean; claimed: string | null; connected: boolean };
const providerId = (row: Row) => row.module === 'import:justcall' && row.kind === 'call'
  ? row.sourceRef?.match(/^justcall:call:([A-Za-z0-9_-]{1,160})$/)?.[1] : null;
const recording = (row: Row) => allowed(row.recording) ?? allowed(row.body?.match(/^Recording: (\S+)/im)?.[1]);
const voicemail = (row: Row) => row.body?.match(/(?:^|\n)Voicemail transcript: ([\s\S]*?)(?=\n(?:JustCall AI summary|Call notes|Recording):|$)/i)?.[1] || null;

export function preview<T extends Row>(row: T) {
  const { recording: _recording, transcribed, claimed, connected, ...event } = row;
  if (!providerId(row)) return event;
  const body = row.body?.replace(/^Recording: .*\n?/gim, '').replace(/(?:^|\n)Voicemail transcript: [\s\S]*?(?=\n(?:JustCall AI summary|Call notes):|$)/i, '') ?? null;
  return { ...event, body, call: { hasRecording: !!recording(row), hasTranscript: transcribed || !!voicemail(row),
    canLookup: connected && !!claimed && !!credentials() } };
}

async function provider(path: string, auth: string) {
  const result = await fetch(api + path, { headers: { Authorization: auth, Accept: 'application/json' },
    redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (result.status === 404) return null;
  if (!result.ok) throw new Error();
  const json = await result.json();
  return json.data ?? json;
}

// Match at least one identifier already known for this claim. Reject any
// conflicting evidence, including a different number in a partial response.
function matchesCall(info: { id?: unknown; call_sid?: unknown; contact_number?: unknown },
    sid: string | null, numeric: string | null, title: string) {
  const sameSid = !!sid && info.call_sid === sid;
  const sameId = !!numeric && (typeof info.id === 'string' || Number.isSafeInteger(info.id)) && String(info.id) === numeric;
  if (sid && info.call_sid != null && !sameSid) return false;
  if (numeric && info.id != null && !sameId) return false;
  return (sameSid || sameId) && (info.contact_number == null || hasCallNumber(title, info.contact_number));
}

const unavailable = () => new HttpError(502, 'JustCall is unavailable. Try again later.');
async function load(db: Db, p: Principal | null, customerId: string, eventId: string, audio: boolean) {
  const [row] = await db.select({ ...mediaFields, id: events.id, kind: events.kind, module: events.module,
    sourceRef: events.sourceRef, title: events.title, body: events.body,
    numericId: sql<string | null>`${claims.data}->>'numericId'`,
    transcript: sql<string | null>`${claims.data}->>'transcript'` })
    .from(events).innerJoin(customers, eq(customers.id, events.customerId)).leftJoin(claims, claimMatch)
    .where(and(eq(events.customerId, customerId), eq(events.id, eventId), visibleCustomer(), timelineVisibility(p)));
  const id = row && providerId(row);
  if (!row || !id) throw notFound();
  let url = recording(row);
  let transcript = row.transcript || voicemail(row);
  const auth = row.claimed && credentials();
  let download: string | null = null;
  if (auth && (!url || (!audio && !transcript)) && row.connected) {
    try {
      let numeric = row.numericId ?? (/^\d{1,20}$/.test(id) ? id : null);
      let sid = id === numeric ? null : id;
      if (!numeric || !url) {
        const info = await provider('calls/' + id, auth);
        if (info) {
          if (!info.contact_number || !matchesCall(info, sid, numeric, row.title)) return { transcript, url, download, auth };
          if (typeof info.id === 'string' || Number.isSafeInteger(info.id)) numeric ??= String(info.id);
          if (typeof info.call_sid === 'string') sid ??= info.call_sid;
          url = allowed(info.call_info?.recording) ?? url;
          transcript ||= callTranscript(info.call_info?.voicemail_transcription);
          if (!url && info.call_info?.recording && numeric && /^\d{1,20}$/.test(numeric)) download = api + 'calls/' + numeric + '/recording/download';
        }
      }
      if (!audio && !transcript && numeric && /^\d{1,20}$/.test(numeric)) {
        const ai = await provider('calls_ai/' + numeric + '?fetch_transcription=true&fetch_summary=false&fetch_ai_insights=false', auth);
        if (ai && matchesCall(ai, sid, numeric, row.title))
          transcript = callTranscript(ai.call_transcription);
      }
    } catch {
      if (audio || (!transcript && !url && !download)) throw unavailable();
    }
  }
  return { transcript, url, download, auth };
}

export async function callDetail(db: Db, p: Principal | null, customerId: string, eventId: string) {
  const { transcript, url, download } = await load(db, p, customerId, eventId, false);
  return { transcript, recordingUrl: url || download ? `/api/crm/customers/${customerId}/calls/${eventId}/audio` : null };
}

export async function callAudio(db: Db, p: Principal | null, customerId: string, eventId: string, range: string | undefined, res: Response) {
  const { url, download, auth } = await load(db, p, customerId, eventId, true);
  let target = url ?? download;
  if (!target) throw notFound();
  if (range && !/^bytes=(?:\d{1,15}-\d{0,15}|-\d{1,15})$/.test(range)) throw new HttpError(416, 'Invalid audio range.');
  const signal = AbortSignal.timeout(120000);
  try {
    for (let hop = 0; hop <= 3; hop++) {
      const response = await fetch(target, { redirect: 'manual', signal, headers: { 'Accept-Encoding': 'identity',
        ...(range && { Range: range }), ...(hop === 0 && download && auth && { Authorization: auth }) } });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        target = allowed(response.headers.get('location'), true);
        if (!target) break;
        continue;
      }
      const mime = response.headers.get('content-type')?.split(';')[0]?.toLowerCase();
      if (![200, 206].includes(response.status) || !response.body || !mime ||
          !/^(audio\/(mpeg|mp3|mp4|wav|x-wav|ogg|webm|aac)|application\/octet-stream)$/.test(mime)) {
        await response.body?.cancel();
        if (response.status === 416) { res.sendStatus(416); return; }
        break;
      }
      res.status(response.status).set('Content-Type', mime.startsWith('audio/') ? mime : 'audio/mpeg')
        .set('X-Content-Type-Options', 'nosniff').set('Cross-Origin-Resource-Policy', 'same-origin');
      for (const key of ['content-range', 'content-length', 'accept-ranges']) {
        const value = response.headers.get(key);
        if (value && !response.headers.get('content-encoding')) res.set(key, value);
      }
      await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), res);
      return;
    }
  } catch { if (res.headersSent || res.destroyed) return; }
  throw unavailable();
}
