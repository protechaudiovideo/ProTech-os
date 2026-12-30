// ClickSend REST API v3 (protech-auto-sms `server/clicksend.ts`). In ProTech OS:
//  - the username, API key and from number are Vercel settings (A-SMS-04), never database rows
//  - only the dedicated appointment route can send with general delivery disabled. Otherwise a blocked text comes back
//    "held" and is saved that way, so it shows in the module
//  - tests replace the network call with setClickSendFetch (plan §7: no real sends)
import { SMS_MISSING_REFERENCE } from '@shared/autosms/delivery';
import { env, outboundEnabled } from '../env';

interface ClickSendResponse {
  http_code: number;
  response_code: string;
  response_msg: string;
  data?: { messages?: Array<{ message_id?: string }> };
}

export type SendResult =
  | { status: 'sent'; messageId?: string }
  | { status: 'failed'; error: string; uncertain?: boolean }
  | { status: 'held'; reason: string };

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (url, init) => fetch(url, init);

/** Test hook: every ClickSend call goes through this function. */
export function setClickSendFetch(f: FetchLike | null) {
  fetchImpl = f ?? ((url, init) => fetch(url, init));
}

export function clicksendConfig() {
  const e = env();
  return { username: e.CLICKSEND_USERNAME || null, apiKey: e.CLICKSEND_API_KEY || null, from: e.CLICKSEND_FROM || null };
}

export const clicksendConfigured = () => {
  const c = clicksendConfig();
  return Boolean(c.username && c.apiKey);
};

export const HELD_OUTBOUND = 'Texting is switched off in ProTech OS (OUTBOUND_ENABLED is not true). Nothing was sent; the text is saved as held.';
export const HELD_KEYS = 'ClickSend keys are not set (CLICKSEND_USERNAME, CLICKSEND_API_KEY). Nothing was sent; the text is saved as held.';

/** Why a text would be held right now, or null when ClickSend may be called. */
export function holdReason(): string | null {
  if (!outboundEnabled()) return HELD_OUTBOUND;
  if (!clicksendConfigured()) return HELD_KEYS;
  return null;
}

export async function sendSMS(to: string, body: string): Promise<SendResult> {
  return dispatch(to, body, false);
}

import type { Db } from '../db';
import type { SmsEvent } from '@shared/schema';
import { approvedAppointment } from './appointments';
import { isOptedOut } from './reads';

export async function sendAppointment(db: Db, event: SmsEvent, to:string, body:string): Promise<SendResult> {
  if (event.phoneNormalized !== to || !await approvedAppointment(db,event,new Date()) || await isOptedOut(db,to))
    return {status:'held',reason:'Calendar appointment delivery is paused or outside the approved release.'};
  return dispatch(to,body,true);
}

async function dispatch(to: string, body:string, approved:boolean):Promise<SendResult> {
  const held = approved ? null : holdReason();
  if (held) return { status: 'held', reason: held };
  const { username, apiKey, from } = clicksendConfig();
  const auth = Buffer.from(`${username}:${apiKey}`).toString('base64');
  try {
    const payload = { messages: [{ body, to, source: 'ProTech SMS', ...(from ? { from } : {}) }] };
    const response = await fetchImpl('https://rest.clicksend.com/v3/sms/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` },
      body: JSON.stringify(payload),
    });
    const result = (await response.json()) as ClickSendResponse;
    if (response.ok && result.response_code === 'SUCCESS') {
      const id = result.data?.messages?.[0]?.message_id;
      if (typeof id !== 'string' || !id.trim()) {
        return { status: 'failed', uncertain: true, error: SMS_MISSING_REFERENCE };
      }
      return { status: 'sent', messageId: id.trim() };
    }
    const uncertain = response.status >= 500 || [408,409].includes(response.status) ||
      (response.ok && !result.response_code?.trim());
    return { status: 'failed', ...(uncertain && { uncertain: true }), error: result.response_msg || `HTTP ${response.status}` };
  } catch (err) {
    return { status: 'failed', uncertain: true, error: err instanceof Error ? err.message : String(err) };
  }
}

/** SMS-054: checks the keys against ClickSend's /v3/account (a read, so it does not need OUTBOUND_ENABLED). */
export async function validateCredentials(): Promise<{ valid: boolean; error?: string }> {
  const { username, apiKey } = clicksendConfig();
  if (!username || !apiKey) return { valid: false, error: 'Credentials not configured' };
  const auth = Buffer.from(`${username}:${apiKey}`).toString('base64');
  try {
    const response = await fetchImpl('https://rest.clicksend.com/v3/account', { headers: { Authorization: `Basic ${auth}` } });
    if (response.ok) return { valid: true };
    return { valid: false, error: `Auth failed: ${response.status}` };
  } catch (err) {
    return { valid: false, error: err instanceof Error ? err.message : String(err) };
  }
}
