// Invitations have a separate opt-in from regular outbound jobs. Tests inject a fake sender.
import { env, outboundEnabled } from '../env';

// A 2xx without a provider receipt can follow a lost or invalid response body.
// Keep the claim until the office verifies whether the provider accepted the request.
export function deliveryReceipt(result: EmailResult) {
  const providerId = typeof result.id === 'string' && result.id.trim() || null;
  const success = result.status >= 200 && result.status < 300;
  if (result.ok && success && providerId) return { state: 'sent', providerId } as const;
  const refused = !result.ok && result.status >= 400 && result.status < 500 && ![408, 409].includes(result.status) && !providerId;
  return { state: refused ? 'held' : 'uncertain', providerId } as const;
}

export interface EmailMessage {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: Array<{ filename: string; content: string }>; // base64
}
export interface EmailResult { ok: boolean; status: number; id?: string }
export interface EmailSender {
  send(message: EmailMessage, idempotencyKey: string): Promise<EmailResult>;
  status(providerId: string): Promise<{ ok: boolean; lastEvent?: string }>;
}

const resend: EmailSender = {
  async send(message, idempotencyKey) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env().RESEND_API_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(30_000),
    });
    const data = (await res.json().catch(() => ({}))) as { id?: string };
    return { ok: res.ok, status: res.status, id: data.id };
  },
  async status(providerId) {
    const res = await fetch(`https://api.resend.com/emails/${encodeURIComponent(providerId)}`, {
      headers: { Authorization: `Bearer ${env().RESEND_API_KEY}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { ok: false };
    const data = (await res.json().catch(() => ({}))) as { last_event?: string };
    return { ok: true, lastEvent: data.last_event };
  },
};

let override: EmailSender | undefined;
export function setEmailSender(s: EmailSender | undefined) {
  override = s;
}

/** The sender to use, or null while email is switched off. */
export function emailSender(): EmailSender | null {
  if (override) return override;
  if (!outboundEnabled() || !env().RESEND_API_KEY) return null;
  return resend;
}

/** Only an admin-triggered account invitation may use this sender. */
export function invitationSender(): EmailSender | null {
  if (env().INVITE_EMAIL_ENABLED !== 'true') return null;
  return override ?? (env().RESEND_API_KEY ? resend : null);
}

/** Isolated transactional channel. Never unlocks general billing, reminders or drafts.
 * The only caller is the signed Priority first-payment worker. Tests must inject a sender.
 */
export function membershipConfirmationSender(live: boolean): EmailSender | null {
  const config = env();
  if (config.SERVICE_MEMBERSHIP_CONFIRMATIONS_ENABLED !== 'true') return null;
  if (!config.VERCEL_ENV && config.NODE_ENV === 'test') return live ? null : override ?? null;
  if (config.VERCEL_ENV !== 'production' || config.NODE_ENV !== 'production' || !live ||
    !config.RESEND_API_KEY || !config.APP_URL || new URL(config.APP_URL).origin !== 'https://os.protechaudiovideo.com')
    return null;
  return resend;
}

/** Quote requests notify the office only. Neither demos nor tests can reach the provider. */
export function membershipUpgradeSender(): Pick<EmailSender, 'send'> | null {
  const config = env();
  if (!config.VERCEL_ENV && config.NODE_ENV === 'test') return override ?? null;
  if (config.VERCEL_ENV !== 'production' || config.NODE_ENV !== 'production' ||
    !config.APP_URL || new URL(config.APP_URL).origin !== 'https://os.protechaudiovideo.com') return null;
  if (config.SERVICE_MEMBERSHIP_UPGRADE_NOTICES !== 'true' || !config.RESEND_API_KEY) return null;
  // Office-only opt-in. General outbound, customer mail and payment switches are independent.
  return {
    send: (message, key) => {
      if (message.to !== 'ben@protechaudiovideo.com' || !key.startsWith('membership-upgrade-'))
        throw new Error('Invalid upgrade notice');
      return resend.send(message, key);
    },
  };
}
