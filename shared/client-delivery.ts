export type DeliveryReview = {
  id: string;
  channel: 'email' | 'sms';
  recipient: string;
  status: 'sending' | 'queued' | 'uncertain' | 'sent' | 'failed';
  blocked: boolean;
  canCheck: boolean;
  createdAt: string;
};

/** The portal and Auto SMS must use the same destination for opt-outs and claims. */
export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return '+1' + digits;
  return digits.length > 10 ? '+' + digits : null;
}

export function deliveryRecipient(channel: string, value: string) {
  return channel === 'sms' ? normalizePhone(value) ?? value.trim() : value.trim().toLowerCase();
}
