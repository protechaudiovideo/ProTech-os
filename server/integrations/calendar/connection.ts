// The admin Google Calendar connection (D-44; docs/features/integrations.md INTG-045..INTG-049).
// An admin presses "Connect Google Calendar" in Admin → Integrations and signs in with the shared Google account.
//  - It reuses the Google OAuth client of "Sign in with Google" (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET) and its
//    already-registered redirect address /api/auth/google/callback, so nothing changes in Google Cloud. The state row
//    (core.oauth_states) says purpose 'calendar_connect' and which admin started it; the callback hands such a state
//    here (server/auth/google.ts), which stores the tokens and goes back to the admin page. It never signs anyone in.
//  - It asks for offline access (a refresh token) with prompt=consent, and only calendar.readonly. The tokens are sealed with DATA_ENCRYPTION_KEY (server/lib/seal.ts), like the QuickBooks connection.
//  - The access token is refreshed within a minute of expiry, under a row lock so two refreshes never race.
//  - Disconnect only removes this environment’s tokens. Google sign-in and other grants share the client.
import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { and, eq, lt, sql } from 'drizzle-orm';
import { googleCalendarConnection, oauthStates, users, type GoogleCalendarConnection, type GoogleCalendarListEntry } from '@shared/schema';
import type { Db } from '../../db';
import { env } from '../../env';
import { randomToken, sha256 } from '../../lib/crypto';
import { badRequest, conflict } from '../../lib/http';
import { seal, sealingConfigured, unseal } from '../../lib/seal';
import { audit } from '../../core/audit';
import { recordEvent } from '../settings';
import { CALENDAR_API, CALENDAR_SCOPES, calendarFetch, GOOGLE_AUTH_URL, GOOGLE_TOKEN_URL, GoogleCalendarError, nextPage, readError } from './http';

const ID = 'default';
const STATE_MINUTES = 10;
export const CALENDAR_CONNECT_PURPOSE = 'calendar_connect';
/** Where the browser lands after connecting (the admin page shows the result). */
export const ADMIN_PAGE = '/admin/integrations';

interface Tokens { accessToken: string; refreshToken: string; accessExpiresAt: number }

/** Settings the connection needs before Connect can work (never their values). */
export function oauthMissing(): string[] {
  const e = env();
  const missing: string[] = [];
  if (!e.GOOGLE_CLIENT_ID) missing.push('GOOGLE_CLIENT_ID');
  if (!e.GOOGLE_CLIENT_SECRET) missing.push('GOOGLE_CLIENT_SECRET');
  if (!sealingConfigured()) missing.push('DATA_ENCRYPTION_KEY');
  return missing;
}

// PostgreSQL defaults include microseconds. Drizzle returns millisecond JS Dates,
// so compare at that precision even for rows created outside the OAuth callback.
function sameTimestamp(column: typeof googleCalendarConnection.connectedAt | typeof googleCalendarConnection.updatedAt, time: Date) {
  return sql`date_trunc('milliseconds', ${column}) = ${time.toISOString()}::timestamptz`;
}

export async function getConnection(db: Db): Promise<GoogleCalendarConnection | null> {
  const [row] = await db.select().from(googleCalendarConnection).where(eq(googleCalendarConnection.id, ID));
  return row ?? null;
}

export const canRead = (c: Pick<GoogleCalendarConnection, 'scopes'>) =>
  (c.scopes ?? '').split(/\s+/).includes(CALENDAR_SCOPES[0]);

// ---------- Step 1: send the admin to Google ----------

/** The Google sign-in link for an admin who is signed in to ProTech OS (admins only; checked by the route). */
export async function startCalendarConnect(db: Db, opts: { userId: string; redirectUri: string }): Promise<string> {
  const missing = oauthMissing();
  if (missing.length) throw badRequest(`Google Calendar cannot be connected yet: add ${missing.join(' and ')} in the settings.`, 'not_configured');
  const state = randomToken();
  const codeVerifier = randomToken(48);
  await db.delete(oauthStates).where(lt(oauthStates.expiresAt, new Date()));
  await db.insert(oauthStates).values({
    stateHash: sha256(state), codeVerifier, nonce: randomToken(), redirectUri: opts.redirectUri,
    expiresAt: new Date(Date.now() + STATE_MINUTES * 60_000), purpose: CALENDAR_CONNECT_PURPOSE, userId: opts.userId,
  });
  const params = new URLSearchParams({
    client_id: env().GOOGLE_CLIENT_ID!,
    redirect_uri: opts.redirectUri,
    response_type: 'code',
    scope: CALENDAR_SCOPES.join(' '),
    state,
    access_type: 'offline',
    prompt: 'consent',
    code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  return `${GOOGLE_AUTH_URL}?${params}`;
}

// ---------- Step 2: Google sends the admin back ----------

/** Why a connect did not finish; the admin page turns each into a sentence. */
export type ConnectFailure = 'cancelled' | 'expired' | 'signed_out' | 'not_admin' | 'not_configured' | 'google_failed' | 'no_refresh_token' | 'scope_missing';
const back = (q: string) => `${ADMIN_PAGE}?section=google_calendar&${q}`;

type StateRow = typeof oauthStates.$inferSelect;

/**
 * Finishes a calendar connect for a state row already taken out of core.oauth_states (single use). Returns the
 * address to send the browser to. Never creates a session: the person must already be signed in as the admin who
 * pressed Connect.
 */
export async function finishCalendarConnect(db: Db, req: Request, saved: StateRow, q: { code?: string; error?: string }): Promise<string> {
  const fail = (reason: ConnectFailure) => back(`calendar_error=${reason}`);
  if (q.error) return fail(q.error === 'access_denied' ? 'cancelled' : 'google_failed');
  if (saved.expiresAt.getTime() < Date.now()) return fail('expired');
  const p = req.principal;
  if (!p || p.via !== 'session') return fail('signed_out');
  if (p.userId !== saved.userId || !p.isAdmin) return fail('not_admin');
  if (!q.code) return fail('google_failed');
  if (oauthMissing().length) return fail('not_configured');

  let tokens: Tokens;
  let scopes: string;
  try {
    const res = await calendarFetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        code: q.code, client_id: env().GOOGLE_CLIENT_ID!, client_secret: env().GOOGLE_CLIENT_SECRET!,
        redirect_uri: saved.redirectUri, grant_type: 'authorization_code', code_verifier: saved.codeVerifier,
      }).toString(),
    });
    const data = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string };
    if (!res.ok || !data.access_token) return fail('google_failed');
    if (!data.refresh_token) return fail('no_refresh_token');
    tokens = { accessToken: data.access_token, refreshToken: data.refresh_token, accessExpiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
    scopes = data.scope ?? CALENDAR_SCOPES.join(' ');
  } catch {
    return fail('google_failed');
  }
  if (!canRead({ scopes })) return fail('scope_missing');

  let email: string;
  let calendars: GoogleCalendarListEntry[];
  try {
    // The primary calendar's id is the Google account's email address (no extra email scope needed).
    const primary = await googleGet<{ id?: string }>(tokens.accessToken, '/calendars/primary');
    email = (primary.id ?? '').trim().toLowerCase();
    if (!email) return fail('google_failed');
    calendars = await fetchCalendarList(tokens.accessToken);
  } catch {
    return fail('google_failed');
  }
  // New accounts start with no event access. Never substitute the primary calendar.
  const before = await getConnection(db);
  const ids = new Set(calendars.map((c) => c.id));
  const calendarIds = before && before.googleEmail === email ? before.calendarIds.filter((id) => ids.has(id)) : [];
  const defaultCalendarId = before?.defaultCalendarId && calendarIds.includes(before.defaultCalendarId)
    ? before.defaultCalendarId : calendarIds[0] ?? null;
  const values = {
    googleEmail: email, sealedTokens: seal(tokens), scopes, calendars, calendarIds, defaultCalendarId,
    connectedById: p.userId, connectedAt: new Date(), lastSyncAt: null, lastError: null, lastErrorAt: null, updatedAt: new Date(),
  };
  await db.insert(googleCalendarConnection).values({ id: ID, ...values })
    .onConflictDoUpdate({ target: googleCalendarConnection.id, set: values });
  await audit(db, req, { module: 'core', action: 'integration.google_calendar_connected', entity: 'integration', entityId: 'google_calendar', after: { email, calendars: calendars.length } });
  await recordEvent(db, { integration: 'google_calendar', kind: 'connected', status: 'filed', summary: `Connected as ${email} (${calendars.length} calendars)` });
  return back('calendar=connected');
}

// ---------- Tokens ----------

async function tokenRefresh(refreshToken: string): Promise<Tokens> {
  const res = await calendarFetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: env().GOOGLE_CLIENT_ID ?? '', client_secret: env().GOOGLE_CLIENT_SECRET ?? '' }).toString(),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; scope?: string };
  if (data.error === 'invalid_grant' || res.status === 400 || res.status === 401) {
    throw new GoogleCalendarError('Google no longer accepts the saved connection. An admin connects Google Calendar again in Admin → Integrations.', res.status, true);
  }
  if (!res.ok || !data.access_token) throw new GoogleCalendarError(`Google sign-in refresh answered ${res.status}`, res.status);
  if (data.scope !== undefined && !canRead({ scopes: data.scope })) {
    throw new GoogleCalendarError('Google Calendar read access was removed. Reconnect in Admin → Integrations.', null, true);
  }
  // Google usually keeps the same refresh token; store a new one when it sends one.
  return { accessToken: data.access_token, refreshToken: data.refresh_token ?? refreshToken, accessExpiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
}

/** The sealed tokens, or null when they cannot be opened (no key, or a different DATA_ENCRYPTION_KEY). */
function openTokens(sealed: string): Tokens | null {
  try {
    return unseal<Tokens | null>(sealed, null);
  } catch {
    return null;
  }
}

const unreadable = () => new GoogleCalendarError('The saved Google Calendar connection cannot be read with the current DATA_ENCRYPTION_KEY. An admin connects it again in Admin → Integrations.', null, true);

/**
 * A usable access token for the connected account: the stored one, or a fresh one within a minute of expiry (or
 * when `force`, after Google answered 401). Null when nothing is connected.
 */
export async function connectionAccessToken(db: Db, opts: { force?: boolean; account?: string; calendarIds?: string[] } = {}): Promise<string | null> {
  const c = await getConnection(db);
  const matches = (row: GoogleCalendarConnection) => canRead(row)
    && (!opts.account || row.googleEmail === opts.account)
    && (!opts.calendarIds || opts.calendarIds.every((id) => row.calendarIds.includes(id)));
  if (!c || !matches(c)) return null;
  try {
    const t = openTokens(c.sealedTokens);
    if (!t) throw unreadable();
    if (!opts.force && t.accessExpiresAt - Date.now() >= 60_000) return t.accessToken;
    return await db.transaction(async (tx) => {
      const [row] = await tx.select().from(googleCalendarConnection).where(eq(googleCalendarConnection.id, ID)).for('update');
      if (!row || !matches(row)) return null;
      const cur = openTokens(row.sealedTokens);
      if (!cur) throw unreadable();
      // Someone else refreshed while we waited for the lock.
      if (row.sealedTokens !== c.sealedTokens && cur.accessExpiresAt - Date.now() >= 60_000) return cur.accessToken;
      const next = await tokenRefresh(cur.refreshToken);
      await tx.update(googleCalendarConnection).set({ sealedTokens: seal(next), updatedAt: new Date() }).where(eq(googleCalendarConnection.id, ID));
      return next.accessToken;
    });
  } catch (err) {
    throw readError(err);
  }
}

// ---------- Bookkeeping: the status line ----------

/** Only a complete read of the current selection can clear a failed check. */
export async function noteReadOk(db: Db, connectedAt: Date, calendarIds: string[]) {
  const c = await getConnection(db);
  if (!c || c.connectedAt.getTime() !== connectedAt.getTime()) return;
  if (!c.lastError && c.lastSyncAt && Date.now() - c.lastSyncAt.getTime() < 60_000) return;
  await db.update(googleCalendarConnection).set({ lastSyncAt: new Date(), lastError: null, lastErrorAt: null })
    .where(and(eq(googleCalendarConnection.id, ID), sameTimestamp(googleCalendarConnection.connectedAt, connectedAt), eq(googleCalendarConnection.calendarIds, calendarIds)));
}

export async function noteReadError(db: Db, err: unknown, connectedAt: Date) {
  const message = readError(err).message.slice(0, 300);
  await db.update(googleCalendarConnection).set({ lastError: message, lastErrorAt: new Date() })
    .where(and(eq(googleCalendarConnection.id, ID), sameTimestamp(googleCalendarConnection.connectedAt, connectedAt)));
}

// ---------- The picker ----------

async function googleGet<T>(accessToken: string, path: string, query: Record<string, string> = {}): Promise<T> {
  const qs = new URLSearchParams(query);
  const res = await calendarFetch(`${CALENDAR_API}${path}${qs.size ? `?${qs}` : ''}`, { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } });
  if (!res.ok) throw new GoogleCalendarError(`Google Calendar answered ${res.status}`, res.status);
  return (await res.json()) as T;
}

async function fetchCalendarList(accessToken: string): Promise<GoogleCalendarListEntry[]> {
  const out: GoogleCalendarListEntry[] = [];
  const seen = new Set<string>();
  let pageToken: string | undefined;
  do {
    const page = await googleGet<{ items?: Array<{ id?: string; summary?: string; summaryOverride?: string; primary?: boolean; accessRole?: string }>; nextPageToken?: string }>(
      accessToken, '/users/me/calendarList', { minAccessRole: 'reader', maxResults: '250', ...(pageToken ? { pageToken } : {}) },
    );
    for (const c of page.items ?? []) {
      if (!c.id || c.accessRole === 'freeBusyReader' || c.accessRole === 'none') continue;
      out.push({ id: c.id, summary: c.summaryOverride || c.summary || c.id, primary: c.primary === true, accessRole: c.accessRole ?? null });
    }
    pageToken = nextPage(seen, page.nextPageToken);
  } while (pageToken);
  return out.sort((a, b) => Number(b.primary) - Number(a.primary) || a.summary.localeCompare(b.summary));
}

/** Lists the account's calendars again from Google (the picker's "Refresh list"). Ticked calendars that are gone drop off. */
export async function refreshCalendarList(db: Db): Promise<GoogleCalendarListEntry[]> {
  const before = await getConnection(db);
  if (!before) throw badRequest('Google Calendar is not connected.', 'calendar_not_connected');
  const load = async (force: boolean) => {
    const token = await connectionAccessToken(db, { force, account: before.googleEmail });
    if (!token) throw new GoogleCalendarError('The Google Calendar connection changed. Connect again.');
    return fetchCalendarList(token);
  };
  let calendars: GoogleCalendarListEntry[];
  try {
    calendars = await load(false).catch((err) => {
      if (err instanceof GoogleCalendarError && err.status === 401 && !err.reconnect) return load(true);
      throw err;
    });
  } catch (err) {
    await noteReadError(db, err, before.connectedAt);
    throw readError(err);
  }
  const c = await getConnection(db);
  if (!c || c.googleEmail !== before.googleEmail) throw conflict('Google Calendar changed. Refresh the page.');
  const ids = new Set(calendars.map((x) => x.id));
  const calendarIds = c.calendarIds.filter((id) => ids.has(id));
  const defaultCalendarId = c.defaultCalendarId && calendarIds.includes(c.defaultCalendarId) ? c.defaultCalendarId : (calendarIds[0] ?? null);
  // Listing calendars is not an event read. Keep a failed event check visible until a real read succeeds.
  const [row] = await db.update(googleCalendarConnection).set({ calendars, calendarIds, defaultCalendarId, updatedAt: new Date(),
    ...(calendarIds.length !== c.calendarIds.length ? { lastSyncAt: null } : {}),
  }).where(and(eq(googleCalendarConnection.id, ID), sameTimestamp(googleCalendarConnection.updatedAt, c.updatedAt))).returning();
  if (!row) throw conflict('Google Calendar changed. Refresh the page.');
  return calendars;
}

/** Saves which calendars ProTech OS reads, and the default (where bookings go). Only calendars of the account. */
export async function saveCalendarChoice(db: Db, input: { calendarIds: string[]; defaultCalendarId?: string | null }) {
  const c = await getConnection(db);
  if (!c) throw badRequest('Google Calendar is not connected.', 'calendar_not_connected');
  const known = new Set(c.calendars.filter((x) => x.accessRole !== 'freeBusyReader' && x.accessRole !== 'none').map((x) => x.id));
  const calendarIds = [...new Set(input.calendarIds)];
  if (!calendarIds.length) throw badRequest('Tick at least one calendar.', 'no_calendar');
  const unknown = calendarIds.filter((id) => !known.has(id));
  if (unknown.length) throw badRequest('That calendar is not on the connected Google account. Refresh the list and try again.', 'unknown_calendar');
  const defaultCalendarId = input.defaultCalendarId ?? (c.defaultCalendarId && calendarIds.includes(c.defaultCalendarId) ? c.defaultCalendarId : calendarIds[0]!);
  if (!calendarIds.includes(defaultCalendarId)) throw badRequest('The default calendar must be one of the ticked calendars.', 'bad_default');
  const changed = c.calendarIds.length !== calendarIds.length || calendarIds.some((id) => !c.calendarIds.includes(id));
  const [row] = await db.update(googleCalendarConnection).set({ calendarIds, defaultCalendarId, updatedAt: new Date(),
    ...(changed ? { lastSyncAt: null, lastError: null, lastErrorAt: null } : {}),
  }).where(and(eq(googleCalendarConnection.id, ID), sameTimestamp(googleCalendarConnection.updatedAt, c.updatedAt))).returning();
  if (!row) throw conflict('Google Calendar changed. Refresh the page.');
  return row;
}

// ---------- Disconnect ----------

/** Do not revoke a shared Google OAuth grant when disconnecting only this OS environment. */
export async function disconnectCalendar(db: Db): Promise<{ revoked: boolean; email: string | null }> {
  const [c] = await db.delete(googleCalendarConnection).where(eq(googleCalendarConnection.id, ID)).returning({ googleEmail: googleCalendarConnection.googleEmail });
  if (c) await recordEvent(db, { integration: 'google_calendar', kind: 'disconnected', status: 'filed', summary: `Disconnected ${c.googleEmail} from this environment` });
  return { revoked: false, email: c?.googleEmail ?? null };
}

// ---------- Status for the admin card ----------

export async function connectionStatus(db: Db) {
  const c = await getConnection(db);
  const [by] = c?.connectedById ? await db.select({ name: users.name }).from(users).where(eq(users.id, c.connectedById)) : [];
  const missing = oauthMissing();
  return {
    /** Connect can be pressed (the OAuth client and the sealing key are set). */
    ready: missing.length === 0,
    missing,
    connected: Boolean(c),
    email: c?.googleEmail ?? null,
    connectedAt: c?.connectedAt ?? null,
    connectedByName: by?.name ?? null,
    calendars: (c?.calendars ?? []).map((x) => ({ ...x, selected: c!.calendarIds.includes(x.id) })),
    calendarIds: c?.calendarIds ?? [],
    defaultCalendarId: c?.defaultCalendarId ?? null,
    canWrite: false,
    lastSyncAt: c?.lastSyncAt ?? null,
    lastError: c?.lastError ?? null,
    lastErrorAt: c?.lastErrorAt ?? null,
  };
}

/** Is a state hash a pending calendar connect? (Used to keep the two flows apart.) */
export async function takeCalendarState(db: Db, state: string): Promise<StateRow | null> {
  const [row] = await db.delete(oauthStates)
    .where(and(eq(oauthStates.stateHash, sha256(state)), eq(oauthStates.purpose, CALENDAR_CONNECT_PURPOSE)))
    .returning();
  return row ?? null;
}
