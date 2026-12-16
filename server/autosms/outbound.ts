import { mayDeliver } from '../platform/delivery-controls';
// Sending one text. A-SMS-11: the message row is claimed first (its unique dedupe key, status "sending"), the
// text goes out only if this call won the claim, and the row is then updated. Two overlapping runs or a double
// tap therefore send once. The result is "sent", "failed" or "held" (ProTech OS texting off / no ClickSend keys).
import { and, eq, inArray } from 'drizzle-orm';
import { smsMessages, type SmsEvent, type SmsMessage } from '@shared/schema';
import type { Db } from '../db';
import { sendSMS, type SendResult } from './clicksend';
import { eventById, recordOnTimeline } from './core';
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

async function finish(db: Db, claimed: SmsMessage, to: string, event: SmsEvent | null): Promise<Outcome> {
  const result: SendResult = await mayDeliver(db, 'sms', to)
    ? await sendSMS(to, claimed.body)
    : { status: 'held', reason: 'Text delivery is paused or outside the approved pilot.' };
  const [message] = await db
    .update(smsMessages)
    .set(
      result.status === 'sent'
        ? { status: 'sent', providerMessageId: result.messageId ?? null, errorDetails: null, sentAt: new Date() }
        : result.status === 'failed'
          ? { status: 'failed', providerMessageId: null, errorDetails: result.error, sentAt: new Date() }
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
  return finish(db, claimed, values.phone, event);
}

/** A-SMS-14: approving a queued (Manual Approval) or held text sends that same row; null if someone else took it first. */
export async function sendExisting(db: Db, message: SmsMessage, event: SmsEvent | null): Promise<Outcome | null> {
  if (await blocked(db, event)) return null;
  const [claimed] = await db
    .update(smsMessages)
    .set({ status: 'sending' })
    .where(and(eq(smsMessages.id, message.id), inArray(smsMessages.status, ['queued', 'held'])))
    .returning();
  if (!claimed) return null;
  return finish(db, claimed, claimed.phone, event);
}

/** Inserts a row that is not sent (dry run, queued, missed); null if the dedupe key is taken. */
export async function insertOnce(db: Db, values: typeof smsMessages.$inferInsert): Promise<SmsMessage | null> {
  const [row] = await db.insert(smsMessages).values(values).onConflictDoNothing().returning();
  return row ?? null;
}
