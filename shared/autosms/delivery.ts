import type { SmsMessage } from '../schema';

// Preserve the existing message_status enum. Ambiguous submissions have a
// fixed, non-sensitive reason, even when the upstream error contained PII.
export const SMS_UNCERTAIN = 'Delivery is uncertain. Verify the outcome in ClickSend before taking further action.';
export const SMS_MISSING_REFERENCE = 'No message reference. Verify delivery with the provider before trying again.';
export const uncertainReasons = [SMS_UNCERTAIN, SMS_MISSING_REFERENCE];

export function smsOutcome(message: Pick<SmsMessage, 'status'|'errorDetails'>) {
  return message.status === 'failed' && uncertainReasons.includes(message.errorDetails ?? '') ? 'unknown' : message.status;
}

export type SmsOutcome = ReturnType<typeof smsOutcome>;
