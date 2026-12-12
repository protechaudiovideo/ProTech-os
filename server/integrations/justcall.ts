// JustCall call and text events → customer timeline (plan 5.12; INTG-010..INTG-014).
// JustCall posts a webhook for each finished call and each text. The phone number is matched to a CRM customer or
// contact with the CRM matcher (normPhone: last 10 digits). A clear match adds a timeline entry; an unknown or
// shared number goes to the CRM review list (one item per number), and once Ben picks the customer there, later
// calls and texts from that number go straight to that customer. Each call or text id is handled once.
// Nothing is sent from here: business texts go out only through Auto SMS (ClickSend, OUTBOUND_ENABLED).
import type { Db } from '../db';
import { importTimeline } from '../crm/admin';
import { matchCustomer, normPhone } from '../crm/matching';
import { claimExternal, finishEvent } from './settings';

export interface JustCallEvent {
  id: string;
  channel: 'call' | 'text';
  direction: 'inbound' | 'outbound' | null;
  missed: boolean;
  contactNumber: string;
  contactName: string | null;
  agentName: string | null;
  durationSeconds: number | null;
  recordingUrl: string | null;
  body: string | null;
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

// Events JustCall sends before a call has finished: the finished-call event carries the full record.
const NOT_FINISHED = /ring|initiat|progress|queued|answered$|updated?$/i;

/**
 * Reads a JustCall webhook body (API v2 `{ type, data: { call_info, … } }` and the older flat v1 shape).
 * Returns null for events that are not a finished call or a text, or that carry no phone number.
 */
export function normalizeJustCall(raw: unknown): JustCallEvent | null {
  const root = obj(raw);
  const type = str(root.type, root.event, root.event_type, root.webhook_event) ?? '';
  if (type && NOT_FINISHED.test(type)) return null;
  const data = Object.keys(obj(root.data)).length ? obj(root.data) : root;
  const callInfo = obj(data.call_info);
  const smsInfo = obj(data.sms_info);
  const durationInfo = obj(data.call_duration);

  const textLike = /sms|text|message|mms/i.test(type) || Object.keys(smsInfo).length > 0 || (!type && str(data.sms_id, data.message_id) !== null);
  const channel: 'call' | 'text' = textLike ? 'text' : 'call';
  const id = str(data.call_sid, data.callsid, data.call_id, data.sms_id, data.message_id, data.id, root.id);
  const contactNumber = str(data.contact_number, data.contact, data.client_number, data.customer_number, data.number);
  if (!id || !contactNumber || !normPhone(contactNumber)) return null;

  const dirRaw = (str(callInfo.direction, smsInfo.direction, data.direction, data.call_direction) ?? (/received|incoming|inbound/i.test(type) ? 'inbound' : /sent|outgoing|outbound/i.test(type) ? 'outbound' : '')).toLowerCase();
  const direction = /^in|incoming|received/.test(dirRaw) ? 'inbound' : /^out|outgoing|sent/.test(dirRaw) ? 'outbound' : null;
  const callType = (str(callInfo.type, data.call_type, data.type) ?? '').toLowerCase();
  const missed = channel === 'call' && (/missed|unanswered|no.?answer|voicemail/.test(callType) || /missed/i.test(type));
  const durationSeconds = channel === 'call' ? parseDuration(durationInfo.total_duration ?? durationInfo.conversation_time ?? data.duration ?? callInfo.duration ?? data.call_duration) : null;
  const recordingUrl = str(callInfo.recording, data.recording_url, data.recording, data.recordingUrl);
  const body = channel === 'text' ? str(smsInfo.body, data.body, data.content, data.text, data.message, data.sms_body) : null;

  const date = str(data.call_date, data.sms_date, data.date);
  const time = str(data.call_time, data.sms_time, data.time);
  const stamp = str(data.datetime, data.created_at, data.timestamp, data.call_datetime) ?? (date ? `${date}${time ? `T${time}` : ''}` : null);
  let occurredAt = stamp ? new Date(/Z|[+-]\d\d:?\d\d$/.test(stamp) || !time ? stamp : `${stamp}Z`) : new Date();
  if (Number.isNaN(occurredAt.getTime())) occurredAt = new Date();

  return {
    id, channel, direction, missed, contactNumber,
    contactName: str(data.contact_name, data.name, data.client_name),
    agentName: str(data.agent_name, data.agent, obj(data.agent).name),
    durationSeconds, recordingUrl: recordingUrl && /^https:\/\//i.test(recordingUrl) ? recordingUrl : null,
    body: body ? body.slice(0, 5000) : null, occurredAt,
  };
}

export function formatPhoneNumber(p: string): string {
  const d = normPhone(p);
  return d && d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p;
}

function durationText(s: number | null): string {
  if (!s) return '';
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return m ? `${m} min${sec ? ` ${sec} s` : ''}` : `${sec} s`;
}

/** The timeline entry for one call or text. */
export function timelineEntry(e: JustCallEvent) {
  const phone = formatPhoneNumber(e.contactNumber);
  if (e.channel === 'text') {
    return { kind: 'text' as const, title: e.direction === 'outbound' ? `Text sent to ${phone}` : `Text from ${phone}`, body: e.body ?? '(no text)' };
  }
  const title = e.missed
    ? `Missed call from ${phone}`
    : `${e.direction === 'outbound' ? 'Outgoing call to' : 'Incoming call from'} ${phone}${e.durationSeconds ? ` (${durationText(e.durationSeconds)})` : ''}`;
  const lines = [e.agentName ? `Answered by ${e.agentName}` : null, e.recordingUrl ? `Recording: ${e.recordingUrl}` : null, 'From JustCall'].filter(Boolean);
  return { kind: 'call' as const, title, body: lines.join('\n') };
}

export type JustCallOutcome = { status: 'filed' | 'review' | 'ignored' | 'duplicate'; customerId?: string | null };

/** Files one JustCall webhook body. Safe to call twice with the same event. */
export async function handleJustCall(db: Db, raw: unknown): Promise<JustCallOutcome> {
  const e = normalizeJustCall(raw);
  if (!e) return { status: 'ignored' };
  const claimed = await claimExternal(db, 'justcall', e.channel, `${e.channel}:${e.id}`);
  if (!claimed) return { status: 'duplicate' };
  try {
    const entry = timelineEntry(e);
    const phone = normPhone(e.contactNumber)!;
    const m = await matchCustomer(db, { phone });
    const event = {
      sourceRef: `justcall:${e.channel}:${e.id}`, kind: entry.kind, occurredAt: e.occurredAt.toISOString(), title: entry.title, body: entry.body,
      customerId: m.status === 'matched' ? m.customerId : undefined,
      match: { phone: e.contactNumber, name: e.contactName },
      group: `phone:${phone}`,
      groupLabel: `Calls and texts with ${formatPhoneNumber(e.contactNumber)}${e.contactName ? ` (${e.contactName} in JustCall)` : ''}`,
    };
    const counts = await importTimeline(db, { source: 'justcall', events: [event] }, null);
    const what = e.channel === 'text' ? 'Text' : e.missed ? 'Missed call' : 'Call';
    if (counts.toReview) {
      await finishEvent(db, claimed.id, { status: 'review', summary: `${what} with an unknown number: waiting on the review list` });
      return { status: 'review' };
    }
    if (counts.skipped) {
      await finishEvent(db, claimed.id, { status: 'ignored', summary: `${what} from a number you marked “not a customer”` });
      return { status: 'ignored' };
    }
    const customerId = m.status === 'matched' ? m.customerId : null;
    await finishEvent(db, claimed.id, { status: 'filed', summary: `${what} added to the customer’s timeline`, customerId });
    return { status: 'filed', customerId };
  } catch (err) {
    await finishEvent(db, claimed.id, { status: 'error', summary: `Could not file: ${err instanceof Error ? err.message.slice(0, 200) : 'unknown error'}` });
    throw err;
  }
}
