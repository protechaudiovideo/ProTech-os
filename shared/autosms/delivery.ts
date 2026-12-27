import type { SmsEventStatus, SmsMessage } from '../schema';

// Preserve the existing message_status enum. Ambiguous submissions have a
// fixed, non-sensitive reason, even when the upstream error contained PII.
export const SMS_UNCERTAIN = 'Delivery is uncertain. Verify the outcome in ClickSend before taking further action.';
export const SMS_MISSING_REFERENCE = 'No message reference. Verify delivery with the provider before trying again.';
export const uncertainReasons = [SMS_UNCERTAIN, SMS_MISSING_REFERENCE];

export function smsOutcome(message: Pick<SmsMessage, 'status'|'errorDetails'>) {
  return message.status === 'failed' && uncertainReasons.includes(message.errorDetails ?? '') ? 'unknown' : message.status;
}

export type SmsOutcome = SmsMessage['status'] | 'unknown';

export function recordedOutcome(row: Pick<SmsMessage, 'direction'|'status'|'errorDetails'|'providerMessageId'|'sentAt'>): SmsOutcome {
  if (row.direction === 'outbound' && (row.status === 'sent' || row.status === 'delivered') &&
    (!row.sentAt || !row.providerMessageId?.trim())) return 'unknown';
  return smsOutcome(row);
}

export const deliveryLabel: Record<SmsOutcome, string> = {
  sent: 'Submitted', delivered: 'Delivered', held: 'Held', queued: 'To approve', dry_run: 'Dry run',
  failed: 'Failed', unknown: 'Check delivery', sending: 'Submitting', missed: 'Missed',
};

type Reminder = { status: SmsEventStatus; deliveryStatus?: SmsOutcome | null; replyVerified?: boolean };

// Older appointment rows used "sent" to close a simulation. Only count a
// submission when the matching reminder has a receipt for this occurrence.
export function submitted(event: Reminder) {
  return event.deliveryStatus === 'sent' || event.deliveryStatus === 'delivered';
}

export function appointmentStatus(event: Reminder) {
  if (event.status === 'confirmed' || event.status === 'reschedule_requested')
    return submitted(event) && event.replyVerified === true ? event.status : 'check_reply';
  if (['pending', 'ready', 'scheduled', 'error', 'sent'].includes(event.status)) {
    if (event.deliveryStatus) return event.deliveryStatus;
    if (event.status === 'sent') return 'unverified';
  }
  return event.status;
}

export function needsReminderCheck(event: Reminder) {
  return event.status !== 'skipped' && !submitted(event);
}
