// Local development fallback only (plan 5.12; INTG-030..INTG-039): a Google service account
// (GOOGLE_CALENDAR_CREDENTIALS, the key file's JSON; each calendar in GOOGLE_CALENDAR_IDS is shared with the account's
// client_email). Used only when no admin connection exists, and, as before, only while the Google Calendar switch is
// on. The key and its tokens are never logged.
import { createSign } from 'node:crypto';
import { env } from '../../env';
import { CALENDAR_SCOPES, calendarFetch, GoogleCalendarError, onCalendarFetchReset } from './http';

export const serviceAccountCalendarIds = (): string[] =>
  (env().GOOGLE_CALENDAR_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

interface ServiceAccount { client_email: string; private_key: string; token_uri?: string }

function serviceAccount(): ServiceAccount | null {
  try {
    const j = JSON.parse(env().GOOGLE_CALENDAR_CREDENTIALS ?? '') as Partial<ServiceAccount>;
    return j.client_email && j.private_key ? (j as ServiceAccount) : null;
  } catch {
    return null;
  }
}

/** A usable service-account key and at least one calendar listed. */
export const serviceAccountConfigured = () =>
  process.env.NODE_ENV !== 'production' && !process.env.VERCEL && !process.env.VERCEL_ENV &&
  serviceAccount() !== null && serviceAccountCalendarIds().length > 0;

let cached: { token: string; expiresAt: number } | null = null;
onCalendarFetchReset(() => { cached = null; });
const b64url = (v: string | Buffer) => Buffer.from(v).toString('base64url');

/** OAuth access token for the service account (JWT bearer grant). */
export async function serviceAccountToken(): Promise<string> {
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const sa = serviceAccount();
  if (!sa) throw new GoogleCalendarError('GOOGLE_CALENDAR_CREDENTIALS is not a service-account key');
  const tokenUri = sa.token_uri ?? 'https://oauth2.googleapis.com/token';
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({
    iss: sa.client_email, scope: CALENDAR_SCOPES.join(' '), aud: tokenUri, iat: now, exp: now + 3600,
  }))}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(sa.private_key);
  const res = await calendarFetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${b64url(signature)}` }).toString(),
  });
  if (!res.ok) throw new GoogleCalendarError(`Google sign-in answered ${res.status}`, res.status);
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) throw new GoogleCalendarError('Google sign-in returned no token');
  cached = { token: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
  return cached.token;
}
