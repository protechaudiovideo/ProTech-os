// Shared lookups for Auto SMS pages and agents. These never seed data, sync calendars or queue a message.
import { and, count, eq, gt, gte, inArray, lt, notInArray } from 'drizzle-orm';
import { smsEvents, smsMessages, smsOptOuts, smsRules, type SmsEvent, type SmsMessage } from '@shared/schema';
import type { Db } from '../db';
import { dedupeKeyFor, firstRuleFor, listTemplates, messagesForEvent, pickTemplate } from './core';
import { smsOutcome, type SmsOutcome } from '@shared/autosms/delivery';
import { excludedAppointment } from './exclusions';
import { normalizePhone } from './parser';

export async function isOptedOut(db: Db, phone: string | null | undefined) {
  const n = phone ? normalizePhone(phone) ?? phone : null;
  if (!n) return false;
  return (await db.select({ id: smsOptOuts.id }).from(smsOptOuts).where(eq(smsOptOuts.phone, n))).length > 0;
}

export function eventTimeframe(timeframe: string, at: Date) {
  return timeframe === 'upcoming' ? gte(smsEvents.eventStart, at) : timeframe === 'past' ? lt(smsEvents.eventStart, at) : undefined;
}

export async function previewTemplate(db: Db, event: SmsEvent) {
  const rules = await db.select().from(smsRules);
  return pickTemplate(await listTemplates(db), event, firstRuleFor(rules, event));
}

export async function eventStats(db: Db, at: Date) {
  const n = async (where: ReturnType<typeof and>) => (await db.select({ n: count() }).from(smsEvents).where(where))[0]!.n;
  return {
    upcoming: await n(gt(smsEvents.eventStart, at)),
    sent: await n(inArray(smsEvents.status, ['sent', 'confirmed'])),
    confirmed: await n(eq(smsEvents.status, 'confirmed')),
    notSent: await n(and(lt(smsEvents.eventStart, at), notInArray(smsEvents.status, ['sent', 'confirmed', 'skipped']))),
  };
}

// A reminder belongs to the original appointment and its exact start, not to
// a rule or sender. Include the older :manual and :ruleId keys on reads.
export const reminderKey = (event: SmsEvent) => dedupeKeyFor(event, 'reminder');
type History = Pick<SmsMessage, 'direction'|'dedupeKey'|'status'|'errorDetails'>;

function occurrence<T extends History>(event: SmsEvent, messages: T[]) {
  const prefix = dedupeKeyFor(event, '');
  return messages.filter(m => m.direction === 'outbound' && m.status !== 'missed' && m.dedupeKey?.startsWith(prefix));
}

function mostImportant<T extends History>(messages: T[]) {
  // A previous attempt outranks a second held/queued row from an older version.
  return messages.find(m => smsOutcome(m) === 'unknown' || m.status === 'sending')
    ?? messages.find(m => !['held','queued'].includes(m.status))
    ?? messages[0];
}

export function appointmentBlocker(event: SmsEvent, at: Date) {
  if (excludedAppointment(event)) return 'excluded';
  if (!event.phoneNormalized) return 'missing_phone';
  if (event.eventType === 'unknown') return 'unknown_type';
  if (['sent','confirmed'].includes(event.status)) return 'already_sent';
  if (event.eventStart <= at) return 'appointment_started';
  if (!['pending','ready','scheduled'].includes(event.status)) return 'ineligible_status';
  return null;
}

export async function reminderState(db: Db, event: SmsEvent) {
  const rows = occurrence(event, await messagesForEvent(db, event.id));
  const row = mostImportant(rows);
  const deliveryStatus = row ? smsOutcome(row) : null;
  const waiting = row && ['queued','held'].includes(row.status) && rows.length === 1 && event.status === 'scheduled' ? row : null;
  const blocker = deliveryStatus === 'unknown' ? 'delivery_unknown'
    : deliveryStatus === 'sending' ? 'in_progress'
    : deliveryStatus === 'failed' ? 'previous_failure'
    : waiting ? (waiting.phone !== event.phoneNormalized ? 'stale_phone' : null)
    : row ? (['held','queued'].includes(row.status) ? 'review_history' : 'already_sent') : null;
  return { deliveryStatus, waiting, blocker };
}

/** Annotate a list without exposing any message fields or performing one query per row. */
export async function withReminderStatus(db: Db, events: SmsEvent[]) {
  const status = new Map<string,SmsOutcome>();
  if (events.length) {
    const m = smsMessages;
    const byId = new Map<string,History[]>();
    const rows = await db.select({eventId:m.eventId,direction:m.direction,dedupeKey:m.dedupeKey,status:m.status,errorDetails:m.errorDetails})
      .from(m).where(and(inArray(m.eventId, events.map(e => e.id)), eq(m.direction,'outbound')));
    for (const row of rows) {
      const group = byId.get(row.eventId!) ?? [];
      group.push(row);
      byId.set(row.eventId!,group);
    }
    for (const event of events) {
      const record = mostImportant(occurrence(event, byId.get(event.id) ?? []));
      if (record) status.set(event.id, smsOutcome(record));
    }
  }
  return events.map(e => ({...e, deliveryStatus:status.get(e.id) ?? null}));
}
