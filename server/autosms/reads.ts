// Shared lookups for Auto SMS pages and agents. These never seed data, sync calendars or queue a message.
import { and, asc, eq, gte, inArray, lt } from 'drizzle-orm';
import { smsEvents, smsMessages, smsOptOuts, smsRules, type SmsEvent, type SmsMessage } from '@shared/schema';
import type { Db } from '../db';
import { dedupeKeyFor, firstRuleFor, listTemplates, messagesForEvent, pickTemplate } from './core';
import { appointmentStatus, needsReminderCheck, recordedOutcome, submitted, type SmsOutcome } from '@shared/autosms/delivery';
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
  const e = smsEvents;
  const rows = await db.select({ id:e.id, calendarEventId:e.calendarEventId, eventStart:e.eventStart,
    phoneNormalized:e.phoneNormalized, status:e.status }).from(e);
  const stats = { upcoming:0, sent:0, confirmed:0, notSent:0 };
  for (const event of await withReminderStatus(db, rows)) {
    if (event.eventStart >= at) stats.upcoming++;
    if (submitted(event)) stats.sent++;
    if (appointmentStatus(event) === 'confirmed') stats.confirmed++;
    if (event.eventStart < at && needsReminderCheck(event)) stats.notSent++;
  }
  return stats;
}

// A reminder belongs to the original appointment and its exact start, not to
// a rule or sender. Include the older :manual and :ruleId keys on reads.
export const reminderKey = (event: SmsEvent) => dedupeKeyFor(event, 'reminder');
type Appointment = Pick<SmsEvent, 'id'|'calendarEventId'|'eventStart'|'phoneNormalized'>;
type History = Pick<SmsMessage, 'direction'|'dedupeKey'|'status'|'errorDetails'|'phone'|'providerMessageId'|'sentAt'>;

function occurrence<T extends History>(event: Appointment, messages: T[]) {
  const prefix = dedupeKeyFor(event, '');
  return messages.filter(m => m.direction === 'outbound' && m.status !== 'missed' && m.dedupeKey?.startsWith(prefix));
}

// Do not change the stored history. Older dry runs were assigned a send time.
export function messageView(row: SmsMessage) {
  const status = recordedOutcome(row);
  return { ...row, sentAt: row.status === 'dry_run' ? null : row.sentAt, deliveryStatus: status };
}

function currentOutcome(event: Appointment, row: History): SmsOutcome {
  if (row.phone !== event.phoneNormalized && (row.status === 'sent' || row.status === 'delivered')) return 'unknown';
  return recordedOutcome(row);
}

function mostImportant<T extends History>(event: Appointment, messages: T[]) {
  // An uncertain submission must block another attempt, even when a legacy
  // approval or a simulation is present. Reads always use the same precedence.
  const order: SmsOutcome[] = ['unknown','sending','delivered','sent','failed','dry_run','held','queued'];
  for (const status of order) {
    const record = messages.find(m => currentOutcome(event, m) === status);
    if (record) return record;
  }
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
  const row = mostImportant(event, rows);
  const deliveryStatus: SmsOutcome | null = row ? currentOutcome(event, row) : null;
  const waiting = row && ['queued','held'].includes(row.status) && rows.length === 1 && event.status === 'scheduled' ? row : null;
  const blocker = deliveryStatus === 'unknown' ? 'delivery_unknown'
    : deliveryStatus === 'sending' ? 'in_progress'
    : deliveryStatus === 'failed' ? 'previous_failure'
    : deliveryStatus === 'dry_run' ? 'simulation_recorded'
    : waiting ? (waiting.phone !== event.phoneNormalized ? 'stale_phone' : null)
    : row ? (['held','queued'].includes(row.status) ? 'review_history' : 'already_sent') : null;
  return { deliveryStatus, waiting, blocker };
}

/** Annotate a list without exposing any message fields or performing one query per row. */
export async function withReminderStatus<T extends Appointment>(db: Db, events: T[]): Promise<(T & { deliveryStatus: SmsOutcome | null })[]> {
  const status = new Map<string,SmsOutcome>();
  for (let i = 0; i < events.length; i += 1000) {
    const batch = events.slice(i, i + 1000);
    const m = smsMessages;
    const byId = new Map<string,History[]>();
    const rows = await db.select({eventId:m.eventId,direction:m.direction,dedupeKey:m.dedupeKey,status:m.status,
      errorDetails:m.errorDetails,phone:m.phone,providerMessageId:m.providerMessageId,sentAt:m.sentAt})
      .from(m).where(and(inArray(m.eventId, batch.map(e => e.id)), eq(m.direction,'outbound')))
      .orderBy(asc(m.createdAt), asc(m.id));
    for (const row of rows) {
      const group = byId.get(row.eventId!) ?? [];
      group.push(row);
      byId.set(row.eventId!,group);
    }
    for (const event of batch) {
      const record = mostImportant(event, occurrence(event, byId.get(event.id) ?? []));
      if (record) status.set(event.id, currentOutcome(event, record));
    }
  }
  return events.map(e => ({...e, deliveryStatus:status.get(e.id) ?? null}));
}
