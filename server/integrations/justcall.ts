// Inbound call history only. JustCall sends a full call object again once AI data is ready.
// https://developer.justcall.io/docs/call-events
import { and, eq, sql } from 'drizzle-orm';
import { integrationEvents, matchReviews, timelineEvents } from '@shared/schema';
import type { Db } from '../db';
import { importTimeline } from '../crm/admin';
import { matchCustomer, normPhone } from '../crm/matching';
import { claimExternal, finishEvent } from './settings';

export interface JustCallEvent {
  id: string;
  transcript: string | null;
  numericId: string | null;
  updateOnly: boolean;
  channel: 'call';
  voicemail: boolean;
  direction: 'inbound' | 'outbound' | null;
  missed: boolean;
  contactNumber: string;
  contactName: string | null;
  agentName: string | null;
  durationSeconds: number | null;
  recordingUrl: string | null;
  summary: string | null;
  notes: string | null;
  voicemailText: string | null;
  occurredAt: Date;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const str = (...vals: unknown[]): string | null => {
  for (const v of vals) {
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return null;
};

/** "00:04:05", "245" or 245 → seconds. */
export function parseDuration(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0, Math.round(v));
  if (typeof v !== 'string' || !v.trim()) return null;
  const s = v.trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s));
  const parts = s.split(':').map(Number);
  if (parts.length >= 2 && parts.every((n) => Number.isFinite(n))) return parts.reduce((acc, n) => acc * 60 + n, 0);
  return null;
}

export function callTranscript(value: unknown): string | null {
  const text = Array.isArray(value) ? value.map(turn => {
    const { sentence, text, speaker_name, speaker_id } = obj(turn);
    const line = str(sentence, text, turn);
    const speaker = str(speaker_name) ?? (str(speaker_id) ? `Speaker ${speaker_id}` : null);
    return line && speaker ? `${speaker}: ${line}` : line;
  }).filter(Boolean).join('\n') : str(value);
  return text?.replaceAll('\0', '').slice(0, 500_000) || null;
}

const CALL_EVENTS = new Set(['call.updated', 'call.completed', 'call.missed', 'call.voicemail', 'jc.call_ai_generated']);

// Existing timeline imports can fall back to receipt time. Future-only
// inquiry capture must reject events without a reliable provider timestamp.
export function callTimestamp(data:Obj) {
  const date = str(data.call_date, data.date);
  const time = str(data.call_time, data.time);
  const stamp = str(data.datetime, data.created_at, data.timestamp, data.call_datetime) ?? (date ? `${date}${time ? `T${time}` : ''}` : null);
  const occurredAt = stamp ? new Date(/Z|[+-]\d\d:?\d\d$/.test(stamp) || !time ? stamp : `${stamp}Z`) : null;
  return occurredAt && Number.isFinite(+occurredAt) ? occurredAt : null;
}

export function normalizeJustCall(raw: unknown): JustCallEvent | null {
  const root = obj(raw);
  const data = Object.keys(obj(root.data)).length ? obj(root.data) : root;
  const type = str(root.type, root.event, root.event_type, root.webhook_event)?.toLowerCase();
  // Fail closed for new event types. Older flat calls must have a call-specific ID.
  if (type && !CALL_EVENTS.has(type)) return null;
  for (const source of [root, data]) {
    if (['sms_info', 'sms_id', 'sms_body', 'message_id', 'mms_id'].some(k => k in source)) return null;
    if ([source.event, source.type, source.event_type, source.webhook_event].some(v => /sms|mms|message|text/i.test(String(v)))) return null;
  }
  const callInfo = obj(data.call_info);
  const durationInfo = obj(data.call_duration);
  const id = str(data.call_sid, data.callsid, data.call_id, type ? data.id : null);
  const contactNumber = str(data.contact_number, data.contact, data.client_number, data.customer_number, data.number);
  if (!id || id.length > 160 || !contactNumber || contactNumber.length > 40 || !normPhone(contactNumber)) return null;
  const dir = str(callInfo.direction, data.direction, data.call_direction) ?? '';
  const direction = /^(in|received)/i.test(dir) ? 'inbound' : /^(out|sent)/i.test(dir) ? 'outbound' : null;
  const callType = str(callInfo.type, data.call_type, data.type) ?? '';
  const voicemail = type === 'call.voicemail' || /voicemail/i.test(callType);
  const missed = voicemail || type === 'call.missed' || /missed|unanswered|no.?answer/i.test(callType);
  const durationSeconds = parseDuration(durationInfo.total_duration ?? durationInfo.conversation_time ?? data.duration ?? callInfo.duration ?? data.call_duration);
  const recordingUrl = str(callInfo.recording, data.recording_url, data.recording, data.recordingUrl);
  const summary = str(obj(data.justcall_ai).call_summary)?.slice(0, 12000) ?? null;
  const ai = obj(data.justcall_ai);
  const transcript = callTranscript(ai.call_transcription) ?? callTranscript(ai.transcript) ?? callTranscript(data.call_transcription);
  if (type === 'jc.call_ai_generated' && !summary && !transcript) return null;
  const numericId = str(data.id, data.call_id);

  const occurredAt = callTimestamp(data) ?? new Date();

  return {
    id, transcript, numericId: numericId && /^\d{1,20}$/.test(numericId) ? numericId : null, updateOnly: type === 'call.updated', channel: 'call', direction, missed, voicemail, contactNumber,
    contactName: str(data.contact_name, data.name, data.client_name),
    agentName: str(data.agent_name, data.agent, obj(data.agent).name),
    durationSeconds, recordingUrl: recordingUrl && /^https:\/\//i.test(recordingUrl) && !/\s/.test(recordingUrl) && recordingUrl.length <= 8192 ? recordingUrl : null,
    summary, occurredAt,
    notes: str(callInfo.notes)?.slice(0, 4000) ?? null,
    voicemailText: voicemail ? str(callInfo.voicemail_transcription)?.slice(0, 8000) ?? null : null,
  };
}

export function formatPhoneNumber(p: string): string {
  const d = normPhone(p);
  return d && d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p;
}

// Match a complete number in the generated call title. A short number or
// a matching substring in a different customer's number isn't corroboration.
export function hasCallNumber(title: string, value: unknown) {
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  const raw = String(value);
  if (!normPhone(raw)) return false;
  const number = formatPhoneNumber(raw);
  const labeled = title.match(/\b(?:from|to|with) (.*)$/i)?.[1];
  return labeled === number || !!labeled?.startsWith(number + ' (');
}

function durationText(s: number | null): string {
  if (!s) return '';
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return m ? `${m} min${sec ? ` ${sec} s` : ''}` : `${sec} s`;
}

// Use provider-supplied text only. Do not forward customer audio or infer a
// proposal from a routine phone call. Keep transcripts out of general previews.
function extraLines(e: JustCallEvent, existing = '') {
  const lines: string[] = [];
  if (e.notes && !existing.includes('Call notes:')) lines.push(`Call notes: ${e.notes}`);
  if (e.voicemailText && !existing.includes('Voicemail transcript:')) lines.push(`Voicemail transcript: ${e.voicemailText}`);
  if (e.summary && !existing.includes('JustCall AI summary:')) lines.push(`JustCall AI summary:\n${e.summary}`);
  return lines;
}

export function timelineEntry(e: JustCallEvent) {
  const phone = formatPhoneNumber(e.contactNumber);
  const title = e.direction === 'outbound' && e.missed ? `Outgoing call to ${phone} (no answer)` : e.voicemail ? `Voicemail from ${phone}` : e.missed
    ? `Missed call from ${phone}`
    : `${e.direction === 'outbound' ? 'Outgoing call to' : 'Incoming call from'} ${phone}${e.durationSeconds ? ` (${durationText(e.durationSeconds)})` : ''}`;
  const lines = [e.agentName ? `Agent: ${e.agentName.slice(0, 180)}` : null, 'From JustCall', ...extraLines(e)].filter(Boolean);
  return { kind: 'call' as const, title, body: lines.join('\n') };
}

export type JustCallOutcome = { status: 'filed' | 'review' | 'ignored' | 'duplicate'; customerId?: string | null };

// An AI report or voicemail can arrive before or after call.completed. Enrich the
// original entry only when the phone and call ID agree. Never move a filed record.
async function enrich(db: Db, e: JustCallEvent, sourceRef: string): Promise<JustCallOutcome> {
  const [claim] = await db.select({id: integrationEvents.id, data: integrationEvents.data}).from(integrationEvents)
    .where(and(eq(integrationEvents.integration, 'justcall'), eq(integrationEvents.externalId, 'call:' + e.id))).for('update');
  if (!claim) return { status: 'ignored' };
  const previous = obj(claim.data);
  // A repeated SID with a different provider ID is not proof of this
  // call. Don't attach its summary, voicemail, recording or transcript.
  if (previous.numericId && e.numericId && String(previous.numericId) !== e.numericId) return { status: 'ignored' };
  const data = media(e, previous);
  const changed = JSON.stringify(previous) !== JSON.stringify(data);
  const save = async () => {
    if (changed) await db.update(integrationEvents).set({data}).where(eq(integrationEvents.id, claim.id));
  };
  const duplicate = { status: 'duplicate' } as const;
  const merge = (old: { title: string; body: string | null }) => {
    if (!hasCallNumber(old.title, e.contactNumber)) return null;
    const body = old.body ?? '';
    const additions = extraLines(e, body);
    const title = e.voicemail || (e.direction === 'outbound' && (e.missed || old.title.startsWith('Incoming call'))) ? timelineEntry(e).title : old.title;
    return changed || additions.length || title !== old.title ? { title, body: [body, ...additions].join('\n') } : null;
  };
  const [existing] = await db.select().from(timelineEvents).where(and(eq(timelineEvents.module, 'import:justcall'),
    eq(timelineEvents.sourceRef, sourceRef))).for('update');
  if (existing) {
    const change = merge(existing);
    if (!change) return duplicate;
    await save();
    await db.update(timelineEvents).set(change).where(eq(timelineEvents.id, existing.id));
    return { status: 'filed', customerId: existing.customerId };
  }
  const [review] = await db.select().from(matchReviews).where(and(eq(matchReviews.source, 'import:justcall'),
    eq(matchReviews.sourceRef, `phone:${normPhone(e.contactNumber)}`), eq(matchReviews.status, 'pending'))).for('update');
  const payload = review?.payload as {events?: {sourceRef:string;title:string;body:string|null}[]} | null;
  const item = payload?.events?.find(event => event.sourceRef === sourceRef);
  if (!review || !item) return duplicate;
  const change = merge(item);
  if (!change) return duplicate;
  await save();
  Object.assign(item, change);
  await db.update(matchReviews).set({payload}).where(eq(matchReviews.id, review.id));
  return { status: 'review' };
}

// Private data travels with the provider claim through matching and review.
// A retry can fill missing fields without erasing a later AI report.
function media(e: JustCallEvent, previous: Obj = {}) {
  return { ...previous,
    ...(e.numericId && !previous.numericId && { numericId: e.numericId }),
    // No provider revision is supplied. Accept new text or an exact
    // continuation, never a stale prefix or an unrelated replacement.
    ...(e.transcript && (typeof previous.transcript !== 'string' || e.transcript.startsWith(previous.transcript))
      && { transcript: e.transcript }),
    ...(e.recordingUrl && (!previous.recordingUrl || e.updateOnly) && { recordingUrl: e.recordingUrl }),
  };
}

export async function handleJustCall(db: Db, raw: unknown): Promise<JustCallOutcome> {
  const e = normalizeJustCall(raw);
  if (!e) return { status: 'ignored' };
  // Transactional claim rolls back on failure, so a retry can file the call.
  // Serialize by number to avoid losing concurrent additions to a shared review.
  return db.transaction(async (tx): Promise<JustCallOutcome> => {
    const phone = normPhone(e.contactNumber)!;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('justcall'), hashtext(${phone}))`);
    const sourceRef = `justcall:call:${e.id}`;
    if (e.updateOnly) return enrich(tx, e, sourceRef);
    const claimed = await claimExternal(tx, 'justcall', 'call', `call:${e.id}`);
    if (!claimed) return enrich(tx, e, sourceRef);
    const entry = timelineEntry(e);
    const m = await matchCustomer(tx, { phone });
    const event = {
      sourceRef, kind: entry.kind, occurredAt: e.occurredAt.toISOString(), title: entry.title, body: entry.body,
      customerId: m.status === 'matched' ? m.customerId : undefined,
      match: { phone: e.contactNumber, name: e.contactName },
      group: `phone:${phone}`,
      groupLabel: `Calls with ${formatPhoneNumber(e.contactNumber)}${e.contactName ? ` (${e.contactName} in JustCall)` : ''}`,
    };
    const counts = await importTimeline(tx, { source: 'justcall', events: [event] }, null);
    const what = e.direction === 'outbound' ? 'Outgoing call' : e.voicemail ? 'Voicemail' : e.missed ? 'Missed call' : 'Call';
    if (counts.toReview) {
      await finishEvent(tx, claimed.id, { data: media(e), status: 'review', summary: `${what} with an unknown number: waiting on the review list` });
      return { status: 'review' };
    }
    if (counts.skipped) {
      await finishEvent(tx, claimed.id, { status: 'ignored', summary: `${what} from a number you marked “not a customer”` });
      return { status: 'ignored' };
    }
    const customerId = m.status === 'matched' ? m.customerId : null;
    await finishEvent(tx, claimed.id, { data: media(e), status: 'filed', summary: `${what} added to the customer’s timeline`, customerId });
    return { status: 'filed', customerId };
  });
}
