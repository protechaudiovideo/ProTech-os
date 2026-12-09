// Outgoing email through Resend. Nothing leaves until Ben switches email on (OUTBOUND_ENABLED=true,
// plan §1) and RESEND_API_KEY is set. Tests replace the sender so nothing real is ever sent.
import { env, outboundEnabled } from '../env';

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
