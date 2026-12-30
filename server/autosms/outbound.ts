import { env, outboundEnabled } from '../env';
import { mayDeliver } from '../platform/delivery-controls';
// Sending one text. A-SMS-11: the message row is claimed first (its unique dedupe key, status "sending"), the
// text goes out only if this call won the claim, and the row is then updated. Two overlapping runs or a double
// tap therefore send once. The result is "sent", "failed" or "held" (ProTech OS texting off / no ClickSend keys).
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { smsEvents, smsMessages, smsRules, smsSettings, smsTemplates, type SmsEvent, type SmsMessage, type SmsRule, type SmsSettings } from '@shared/schema';
import type { Db } from '../db';
import { sendSMS, sendAppointment, type SendResult } from './clicksend';
import { SMS_UNCERTAIN } from '@shared/autosms/delivery';
import { appointmentBlocker, isOptedOut, reminderKey, reminderState } from './reads';
import { dedupeKeyFor, eventById, recordOnTimeline, renderFor, updateEvent } from './core';
import { excludedAppointment } from './exclusions';

export type NewMessage = Omit<typeof smsMessages.$inferInsert, 'status' | 'direction'>;

export interface Outcome {
  message: SmsMessage;
  result: SendResult;
}

// Recheck the stored event immediately before claiming a send. A calendar refresh can
// exclude an appointment after the scheduler loaded it or a queued text was reviewed.
async function blocked(db: Db, event: SmsEvent | null) {
  if (!event) return false; // Explicit test texts and unrelated lifecycle messages.
  const current = await eventById(db, event.id);
  return !current || excludedAppointment(current);
}

async function finish(db: Db, claimed: SmsMessage, to: string, event: SmsEvent | null, scheduled = false): Promise<Outcome> {
  const response: SendResult = scheduled && event && !outboundEnabled() && env().VERCEL_ENV === 'production'
    ? await sendAppointment(db,event,to,claimed.body)
    : await mayDeliver(db, 'sms', to)
    ? await sendSMS(to, claimed.body)
    : { status: 'held', reason: 'Text delivery is paused or outside the approved pilot.' };
  // Provider errors can include the recipient, an account ID or a reference.
  const result: SendResult = response.status === 'failed' && event && claimed.dedupeKey
    ? { ...response, error:response.uncertain ? SMS_UNCERTAIN :
        ['No credit','Invalid recipient'].includes(response.error) ? response.error : 'ClickSend rejected this text.' }
    : response;
  const [message] = await db
    .update(smsMessages)
    .set(
      result.status === 'sent'
        ? { status: 'sent', providerMessageId: result.messageId ?? null, errorDetails: null, sentAt: new Date() }
        : result.status === 'failed'
          ? { status: 'failed', providerMessageId: null, errorDetails: result.uncertain ? SMS_UNCERTAIN : result.error, sentAt: null }
          : { status: 'held', errorDetails: result.reason },
    )
    .where(eq(smsMessages.id, claimed.id))
    .returning();
  await recordOnTimeline(db, event, message!);
  return { message: message!, result };
}

/** Claims a new outbound row and sends it; null when another run already holds this dedupe key. */
export async function claimAndSend(db: Db, values: NewMessage, event: SmsEvent | null): Promise<Outcome | null> {
  if (await blocked(db, event)) return null;
  const [claimed] = await db.insert(smsMessages).values({ ...values, direction: 'outbound', status: 'sending' }).onConflictDoNothing().returning();
  if (!claimed) return null;
  return finish(db, claimed, values.phone, event, !!event && !!values.templateId && !values.dedupeKey);
}

type ReminderText = Pick<NewMessage, 'templateId'|'body'|'sendOffset'|'scheduledAt'>;
type ReminderResult = SendResult | { status: 'dry_run' | 'queued' };
type Trigger = { manual: true; waiting: SmsMessage | null } | { manual: false; rule: SmsRule };

/**
 * Reserve one occurrence for either the scheduler or Send Now. The same lock
 * covers the eligibility check, the legacy history and approval of a saved row.
 * The provider is called only after the sending claim commits.
 */
export async function submitReminder(db: Db, event: SmsEvent, text: ReminderText, trigger: Trigger,
  settings: SmsSettings | undefined, at: Date): Promise<ReminderResult | null> {
  const claimed = await db.transaction(async tx => {
    const [current] = await tx.select().from(smsEvents).where(eq(smsEvents.id,event.id)).for('update');
    if (!current?.phoneNormalized || appointmentBlocker(current,at) ||
        current.eventStart.getTime() !== event.eventStart.getTime() || current.calendarId !== event.calendarId ||
        current.calendarEventId !== event.calendarEventId || current.phoneNormalized !== event.phoneNormalized ||
        current.rawTitle !== event.rawTitle || current.rawDescription !== event.rawDescription ||
        current.rawLocation !== event.rawLocation || current.eventType !== event.eventType ||
        current.templateOverrideId !== event.templateOverrideId || await isOptedOut(tx,current.phoneNormalized)) return null;

    const [live] = await tx.select().from(smsSettings).orderBy(asc(smsSettings.id)).limit(1).for('share');
    if (!live || !settings || live.globalSendEnabled !== settings.globalSendEnabled || live.sendMode !== settings.sendMode ||
        live.defaultTimezone !== settings.defaultTimezone || live.quietHoursStart !== settings.quietHoursStart ||
        live.quietHoursEnd !== settings.quietHoursEnd || (current.calendarEventId && (
          live.calendarSyncEnabled !== settings.calendarSyncEnabled || live.calendarFilterMode !== settings.calendarFilterMode || JSON.stringify(live.calendarIds) !== JSON.stringify(settings.calendarIds) ||
          JSON.stringify(live.calendarFilters) !== JSON.stringify(settings.calendarFilters)))) return null;
    if (!trigger.manual) {
      const [active] = await tx.select().from(smsRules).where(eq(smsRules.id,trigger.rule.id)).for('share');
      if (!active?.isActive || active.offsetHours !== trigger.rule.offsetHours || active.offsetMinutes !== trigger.rule.offsetMinutes ||
          active.eventType !== trigger.rule.eventType || active.templateId !== trigger.rule.templateId) return null;
    }
    // Different calendar IDs may represent the same visit. Serialize by
    // recipient and time, so concurrent jobs cannot submit both copies.
    const slot = current.phoneNormalized + '/' + current.eventStart.toISOString();
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${slot}, 0))`);
    const peers = await tx.select().from(smsEvents).where(and(ne(smsEvents.id,current.id),
      eq(smsEvents.phoneNormalized,current.phoneNormalized),eq(smsEvents.eventStart,current.eventStart)));
    for (const peer of peers) {
      const previous = await reminderState(tx,peer);
      if ((previous.deliveryStatus && previous.deliveryStatus !== 'missed') ||
          ['sent','confirmed','reschedule_requested'].includes(peer.status)) return null;
    }
    const { blocker, waiting } = await reminderState(tx,current);
    if (blocker || waiting?.id !== (trigger.manual ? trigger.waiting?.id : undefined)) return null;
    if (!text.templateId) return null;
    const [template] = await tx.select().from(smsTemplates).where(eq(smsTemplates.id,text.templateId)).for('share');
    if (!template?.isActive || template.isReplyTemplate || renderFor(template.body,current,live) !== text.body) return null;
    const status = !live.globalSendEnabled || live.sendMode === 'dry_run' ? 'dry_run'
      : !trigger.manual && live.sendMode === 'manual_approval' ? 'queued' : 'sending';
    const [row] = waiting
      ? await tx.update(smsMessages).set({status, sentAt:null, errorDetails:null})
        .where(and(eq(smsMessages.id,waiting.id),eq(smsMessages.status,waiting.status),eq(smsMessages.body,text.body),
          eq(smsMessages.phone,current.phoneNormalized),eq(smsMessages.eventId,current.id))).returning()
      : await tx.insert(smsMessages).values({...text, eventId:current.id, phone:current.phoneNormalized, direction:'outbound',
          status, sentAt:null, dedupeKey:reminderKey(current)}).onConflictDoNothing().returning();
    if (!row) return null;
    if (status !== 'sending') await updateEvent(tx,current.id,{status:'scheduled'});
    return row;
  });
  if (!claimed) return null;
  if (claimed.status === 'dry_run' || claimed.status === 'queued') return {status:claimed.status};
  const {result} = await finish(db,claimed,claimed.phone,event,!trigger.manual);
  // A receipt for the old time must not mark a newly booked visit as sent
  // or reopen a skipped, confirmed or opted-out event.
  await db.update(smsEvents).set({
    status:result.status === 'sent' ? 'sent' : result.status === 'held' ? 'scheduled' : 'error', updatedAt:new Date(),
  }).where(and(eq(smsEvents.id,event.id),eq(smsEvents.eventStart,event.eventStart),eq(smsEvents.phoneNormalized,claimed.phone),
    inArray(smsEvents.status,['ready','pending','scheduled'])));
  return result;
}

/** A concurrent Send Now or another scheduler may have claimed the occurrence
 * since the initial list was read. Recheck under the same lock as submitReminder. */
export async function recordMissedReminder(db: Db, event: SmsEvent, rule: SmsRule, text: ReminderText) {
  return db.transaction(async tx => {
    const [current] = await tx.select().from(smsEvents).where(eq(smsEvents.id, event.id)).for('update');
    if (!current?.phoneNormalized || current.phoneNormalized !== event.phoneNormalized ||
        current.updatedAt.getTime() !== event.updatedAt.getTime() || current.status !== event.status ||
        reminderKey(current) !== reminderKey(event)) return null;
    const { deliveryStatus } = await reminderState(tx, current);
    if (deliveryStatus && deliveryStatus !== 'missed') return null;
    return insertOnce(tx, {
      ...text, eventId: current.id, phone: current.phoneNormalized, direction: 'outbound', status: 'missed',
      dedupeKey: `missed:${dedupeKeyFor(current, rule.id)}`,
      errorDetails: 'The send window (up to 1 hour after the send time) passed without a text.',
    });
  });
}

/** Inserts a row that is not sent (dry run, queued, missed); null if the dedupe key is taken. */
export async function insertOnce(db: Db, values: typeof smsMessages.$inferInsert): Promise<SmsMessage | null> {
  const [row] = await db.insert(smsMessages).values(values).onConflictDoNothing().returning();
  return row ?? null;
}
