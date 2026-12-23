// Only the existing authenticated JustCall webhook invokes this bridge.
// https://developer.justcall.io/docs/sms-events and /docs/call-events
import { and, eq, sql } from 'drizzle-orm';
import { inquiryFeeds as feeds, integrationEvents } from '@shared/schema';
import { inquiryFacts, type InquiryFacts, type InquiryInput } from '@shared/inquiries';
import type { Db } from '../../db';
import { callTimestamp, handleJustCall, normalizeJustCall } from '../../integrations/justcall';
import { checkNotes } from '../../service/operations';
import { failed, feedKey, unchanged } from './feeds';
import { usPhone } from './match';
import { capture } from './store';

type Data = Record<string, unknown>;
const record = (v: unknown): Data => (typeof v === 'object' && v && !Array.isArray(v) ? (v as Data) : {});
const string = (v: unknown) =>
  typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : '';
const ignored = { status: 'ignored' } as const;

export async function handleInbound(db: Db, raw: unknown) {
  const root = record(raw),
    data = Object.keys(record(root.data)).length ? record(root.data) : root;
  const type = string(root.type);
  const text = type === 'sms.received' || type === 'sms.sent_received';
  const channel = text ? 'text' : 'missed_call';
  // Keep the existing call timeline and number-review path independent. A
  // duplicate webhook can finish intake after a transient CRM failure.
  const previous = text ? ignored : await handleJustCall(db, raw);
  const call = text ? null : normalizeJustCall(raw);
  if (
    !text &&
    (!call?.missed ||
      call.direction === 'outbound' ||
      previous.status === 'ignored' ||
      (!call.direction && type !== 'call.missed' && type !== 'call.voicemail'))
  )
    return previous;
  if (
    text &&
    (!Object.keys(data).length || !/^(?:incoming|inbound)$/i.test(string(data.direction)) || data.is_deleted === true)
  )
    return ignored;
  const [feed] = await db.select().from(feeds).where(feedKey(channel));
  if (!feed?.enabled || !feed.label) return previous;
  const line = usPhone(string(data.justcall_number));
  if (!line || line !== feed.label) return previous;
  if (call && previous.status === 'duplicate') {
    const [prior] = await db
      .select({ status: integrationEvents.status })
      .from(integrationEvents)
      .where(and(eq(integrationEvents.integration, 'justcall'), eq(integrationEvents.externalId, 'call:' + call.id)));
    if (prior?.status === 'ignored') return previous;
  }
  const message = text ? string(record(data.sms_info).body) : (call?.voicemailText ?? call?.notes ?? '');
  // No changes to appointment replies, opt-out lists or outbound delivery.
  if (
    text &&
    /^(?:stop(?:[ -]?all)?|end|cancel|quit|unsubscribe|opt[ -]?out|start|unstop|yes|no|help)[.!]?$/i.test(message)
  )
    return ignored;
  const sourceId = call?.id ?? string(data.id);
  const receivedAt = call ? callTimestamp(data) : new Date(string(data.sms_date) + 'T' + string(data.sms_time) + 'Z');
  if (
    !sourceId ||
    sourceId.length > 160 ||
    !receivedAt ||
    !Number.isFinite(+receivedAt) ||
    +receivedAt > Date.now() + 300_000
  ) {
    await failed(db, feed, 'Check JustCall event details. The ID or timestamp was missing or invalid.');
    return previous;
  }
  if (+receivedAt < +feed.configuredAt) return previous;
  const facts: InquiryFacts = {
    phone: call?.contactNumber ?? string(data.contact_number),
    name: (call?.contactName ?? string(data.contact_name))?.slice(0, 180) || undefined,
    message: message.slice(0, 12000) || undefined,
  };
  let hold = text && !message ? 'Check the text or attachment in JustCall.' : undefined;
  if (!inquiryFacts.safeParse(facts).success || !usPhone(facts.phone)) {
    await failed(db, feed, 'Check the sender and message in JustCall.');
    return previous;
  }
  try {
    checkNotes(...Object.values(facts));
  } catch {
    delete facts.message;
    delete facts.name;
    hold = 'Open the original in JustCall. Sensitive details were withheld.';
  }
  const input: InquiryInput = { channel, sourceId, receivedAt: receivedAt.toISOString(), facts };
  try {
    return await db.transaction(async (tx) => {
      const [current] = await tx.select({ channel: feeds.channel }).from(feeds).where(unchanged(feed)).for('update');
      if (!current) return previous;
      const { row, duplicate } = await capture(tx, null, input, 'justcall', hold);
      if (!duplicate)
        await tx
          .update(feeds)
          .set({
            lastSuccessAt: new Date(),
            lastReceivedAt: sql`greatest(${feeds.lastReceivedAt},${receivedAt.toISOString()}::timestamptz)`,
            failure: null,
          })
          .where(unchanged(feed));
      return text ? { status: duplicate ? 'duplicate' : row.state === 'review' ? 'review' : 'filed' } : previous;
    });
  } catch {
    await failed(db, feed, 'A delivery failed. Check JustCall before retrying.');
    throw new Error('JustCall inquiry unavailable.');
  }
}
