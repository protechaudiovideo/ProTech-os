// Google Calendar for jobs, service calls and consultations (plan 5.12; INTG-030..INTG-039).
// Reaches Google as a service account (GOOGLE_CALENDAR_CREDENTIALS, the key file's JSON; each calendar in
// GOOGLE_CALENDAR_IDS is shared with the account's client_email). Reads are used for the conflict check across
// every listed calendar. Writes (create / update an event) happen only when the Google Calendar switch is on AND
// OUTBOUND_ENABLED=true; otherwise the booking is kept in ProTech OS as "held" and nothing reaches Google.
// Events are created without guests and without Google Meet, so Google never emails a client (Skyler's rule:
// the client is invited by a person after Ben says yes).
// Without credentials the slot check still works from ProTech OS's own data: the calendar events Auto SMS has
// stored and the bookings held here.
import { createSign } from 'node:crypto';
import { and, eq, gt, lt, ne, sql } from 'drizzle-orm';
import { calendarBookings, smsEvents, type CalendarBooking } from '@shared/schema';
import { CALENDAR_TIMEZONE, TYPE_LABELS, validateCalendarEvent, type BusyEvent, type CalendarCheck, type CalendarEventInput, type CalendarEventKind } from '@shared/integrations/calendar-rules';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { integrationActive, recordEvent } from './settings';

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (u, i) => fetch(u, i);
/** Tests hand in a fake; nothing in tests reaches Google. */
export function setGoogleCalendarFetch(f: FetchLike | null) {
  fetchImpl = f ?? ((u, i) => fetch(u, i));
  cachedToken = null;
}

export const calendarIds = (): string[] => (env().GOOGLE_CALENDAR_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

interface ServiceAccount { client_email: string; private_key: string; token_uri?: string }
function serviceAccount(): ServiceAccount | null {
  try {
    const j = JSON.parse(env().GOOGLE_CALENDAR_CREDENTIALS ?? '') as Partial<ServiceAccount>;
    return j.client_email && j.private_key ? (j as ServiceAccount) : null;
  } catch {
    return null;
  }
}

export class GoogleCalendarError extends Error {}

let cachedToken: { token: string; expiresAt: number } | null = null;
const b64url = (v: string | Buffer) => Buffer.from(v).toString('base64url');

/** OAuth access token for the service account (JWT bearer grant). The key and token are never logged. */
async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.token;
  const sa = serviceAccount();
  if (!sa) throw new GoogleCalendarError('GOOGLE_CALENDAR_CREDENTIALS is not a service-account key');
  const tokenUri = sa.token_uri ?? 'https://oauth2.googleapis.com/token';
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/calendar', aud: tokenUri, iat: now, exp: now + 3600,
  }))}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(sa.private_key);
  const res = await fetchImpl(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${b64url(signature)}` }).toString(),
  });
  if (!res.ok) throw new GoogleCalendarError(`Google sign-in answered ${res.status}`);
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) throw new GoogleCalendarError('Google sign-in returned no token');
  cachedToken = { token: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
  return cachedToken.token;
}

async function call<T>(method: string, path: string, opts: { query?: Record<string, string>; body?: unknown } = {}): Promise<T> {
  const token = await accessToken();
  const qs = opts.query ? `?${new URLSearchParams(opts.query)}` : '';
  const res = await fetchImpl(`https://www.googleapis.com/calendar/v3${path}${qs}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (!res.ok) throw new GoogleCalendarError(`Google Calendar answered ${res.status}`);
  return (await res.json()) as T;
}

interface GEvent { id?: string; summary?: string; status?: string; transparency?: string; start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string } }

/** Events on every listed calendar between the two times (cancelled and "free" events left out). */
export async function googleBusy(timeMin: Date, timeMax: Date): Promise<BusyEvent[]> {
  const out: BusyEvent[] = [];
  for (const calendarId of calendarIds()) {
    let pageToken: string | undefined;
    do {
      const page = await call<{ items?: GEvent[]; nextPageToken?: string }>('GET', `/calendars/${encodeURIComponent(calendarId)}/events`, {
        query: { timeMin: timeMin.toISOString(), timeMax: timeMax.toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '250', ...(pageToken ? { pageToken } : {}) },
      });
      for (const e of page.items ?? []) {
        if (e.status === 'cancelled' || e.transparency === 'transparent') continue;
        const s = e.start?.dateTime ?? (e.start?.date ? `${e.start.date}T00:00:00` : null);
        const en = e.end?.dateTime ?? (e.end?.date ? `${e.end.date}T00:00:00` : null);
        if (!s || !en) continue;
        out.push({ id: e.id ?? null, title: e.summary ?? '(busy)', start: new Date(s), end: new Date(en), calendarId });
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
  }
  return out;
}

/** What ProTech OS itself knows is booked: Auto SMS's stored calendar events and bookings not yet on Google. */
async function protechBusy(db: Db, timeMin: Date, timeMax: Date, includeSynced: boolean): Promise<BusyEvent[]> {
  const sms = await db
    .select({ id: smsEvents.calendarEventId, title: smsEvents.rawTitle, start: smsEvents.eventStart, end: smsEvents.eventEnd, calendarId: smsEvents.calendarId })
    .from(smsEvents)
    .where(and(lt(smsEvents.eventStart, timeMax), gt(sql`coalesce(${smsEvents.eventEnd}, ${smsEvents.eventStart} + interval '1 hour')`, timeMin)));
  const bookings = await db
    .select()
    .from(calendarBookings)
    .where(and(ne(calendarBookings.status, 'cancelled'), lt(calendarBookings.startsAt, timeMax), gt(calendarBookings.endsAt, timeMin)));
  return [
    ...(includeSynced ? sms.map((e) => ({ id: e.id, title: e.title, start: e.start, end: e.end ?? new Date(e.start.getTime() + 3600_000), calendarId: e.calendarId })) : []),
    ...bookings
      .filter((b) => includeSynced || b.status !== 'synced')
      .map((b) => ({ id: b.googleEventId ?? b.id, bookingId: b.id, title: b.title, start: b.startsAt, end: b.endsAt, calendarId: b.calendarId })),
  ];
}

export interface SlotResult {
  /** google: read from every listed Google calendar; protech_os: from ProTech OS's own data (no Google). */
  source: 'google' | 'protech_os';
  free: boolean;
  conflicts: CalendarCheck['conflicts'];
  calendars: string[];
  note?: string;
}

/** Busy events overlapping [start, end) across every calendar ProTech OS can see. */
export async function busyBetween(db: Db, start: Date, end: Date): Promise<{ source: SlotResult['source']; events: BusyEvent[]; note?: string }> {
  if (await integrationActive(db, 'google_calendar')) {
    try {
      const google = await googleBusy(start, end);
      return { source: 'google', events: [...google, ...(await protechBusy(db, start, end, false))] };
    } catch (err) {
      const note = `Google Calendar could not be read (${err instanceof Error ? err.message : 'error'}); checked ProTech OS’s copy instead.`;
      return { source: 'protech_os', events: await protechBusy(db, start, end, true), note };
    }
  }
  return { source: 'protech_os', events: await protechBusy(db, start, end, true), note: 'Google Calendar is not connected: checked the events ProTech OS has stored.' };
}

/** Read-only: is this time free on every calendar? Also checks the rules when the event's details are given. */
export async function checkSlot(db: Db, input: { start: Date; end: Date; ignoreId?: string | null; event?: Omit<CalendarEventInput, 'start' | 'end'> | null }) {
  const busy = await busyBetween(db, input.start, input.end);
  const events = busy.events.filter((e) => !input.ignoreId || (e.id !== input.ignoreId && (e as { bookingId?: string }).bookingId !== input.ignoreId));
  const conflicts = events.map((e) => ({ title: e.title, start: new Date(e.start).toISOString(), end: new Date(e.end).toISOString(), calendarId: e.calendarId ?? null }));
  const slot: SlotResult = { source: busy.source, free: conflicts.length === 0, conflicts, calendars: calendarIds(), ...(busy.note ? { note: busy.note } : {}) };
  const rules = input.event ? validateCalendarEvent({ ...input.event, start: input.start, end: input.end }, events) : null;
  return { slot, rules };
}

// ---------- Booking ----------

export interface BookingInput {
  title: string;
  description: string;
  location?: string | null;
  start: Date;
  end: Date;
  eventType?: CalendarEventKind | null;
  customerId?: string | null;
  projectId?: string | null;
}

function googleBody(b: { title: string; description: string; location: string | null; startsAt: Date; endsAt: Date }, colorId: string | null) {
  return {
    summary: b.title, description: b.description, location: b.location ?? undefined,
    start: { dateTime: b.startsAt.toISOString(), timeZone: CALENDAR_TIMEZONE },
    end: { dateTime: b.endsAt.toISOString(), timeZone: CALENDAR_TIMEZONE },
    ...(colorId ? { colorId } : {}),
    // No guests and no Meet: Google sends nobody anything (sendUpdates=none below as well).
    attendees: [],
  };
}

export type BookingOutcome = { booking: CalendarBooking; check: CalendarCheck; sent: boolean; heldReason: string | null };

/** Why a booking stays in ProTech OS instead of going to Google, or null when it may be written. */
export async function writeBlockedReason(db: Db): Promise<string | null> {
  if (!(await integrationActive(db, 'google_calendar'))) return 'Google Calendar is switched off or has no keys: the event is saved in ProTech OS only.';
  if (!outboundEnabled()) return 'Sending is off (OUTBOUND_ENABLED): the event is saved in ProTech OS and not written to Google.';
  if (!calendarIds().length) return 'No calendar is listed in GOOGLE_CALENDAR_IDS.';
  return null;
}

async function pushToGoogle(db: Db, booking: CalendarBooking, colorId: string | null): Promise<CalendarBooking> {
  const calendarId = booking.calendarId ?? calendarIds()[0]!;
  const body = googleBody(booking, colorId);
  try {
    const res = booking.googleEventId
      ? await call<{ id: string }>('PATCH', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(booking.googleEventId)}`, { query: { sendUpdates: 'none' }, body })
      : await call<{ id: string }>('POST', `/calendars/${encodeURIComponent(calendarId)}/events`, { query: { sendUpdates: 'none', conferenceDataVersion: '0' }, body });
    const [row] = await db.update(calendarBookings).set({ googleEventId: res.id, calendarId, status: 'synced', lastError: null, updatedAt: new Date() }).where(eq(calendarBookings.id, booking.id)).returning();
    await recordEvent(db, { integration: 'google_calendar', kind: booking.googleEventId ? 'event_updated' : 'event_created', status: 'sent', summary: `“${booking.title}” written to Google Calendar`, externalId: null, customerId: booking.customerId });
    return row!;
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 200) : 'error';
    const [row] = await db.update(calendarBookings).set({ status: 'error', lastError: message, updatedAt: new Date() }).where(eq(calendarBookings.id, booking.id)).returning();
    await recordEvent(db, { integration: 'google_calendar', kind: 'event_error', status: 'error', summary: `“${booking.title}” could not be written: ${message}`, customerId: booking.customerId });
    return row!;
  }
}

export class BookingRejected extends Error {
  constructor(public check: CalendarCheck) {
    super(check.errors.map((e) => e.message).join(' '));
  }
}

/** Creates (or, with `id`, changes) a booking. Rule errors and overlaps block it; warnings do not. */
export async function saveBooking(db: Db, input: BookingInput, actorUserId: string | null, id?: string): Promise<BookingOutcome> {
  const existing = id ? (await db.select().from(calendarBookings).where(eq(calendarBookings.id, id)))[0] : undefined;
  if (id && !existing) throw new Error('not_found');
  const busy = await busyBetween(db, input.start, input.end);
  const others = busy.events.filter((e) => !existing || ((e as { bookingId?: string }).bookingId !== existing.id && (!existing.googleEventId || e.id !== existing.googleEventId)));
  const check = validateCalendarEvent({ title: input.title, description: input.description, location: input.location, start: input.start, end: input.end, eventType: input.eventType }, others);
  if (!check.ok) throw new BookingRejected(check);
  const values = {
    eventType: check.eventType ?? input.eventType ?? 'meeting', title: input.title.trim(), description: input.description.trim(), location: input.location?.trim() || null,
    startsAt: input.start, endsAt: input.end, customerId: input.customerId ?? existing?.customerId ?? null, projectId: input.projectId ?? existing?.projectId ?? null, updatedAt: new Date(),
  };
  const [row] = existing
    ? await db.update(calendarBookings).set({ ...values, status: existing.status === 'synced' ? 'synced' : 'held' }).where(eq(calendarBookings.id, existing.id)).returning()
    : await db.insert(calendarBookings).values({ ...values, calendarId: calendarIds()[0] ?? null, status: 'held', createdById: actorUserId }).returning();
  const heldReason = await writeBlockedReason(db);
  if (heldReason) {
    const [held] = await db.update(calendarBookings).set({ status: 'held', updatedAt: new Date() }).where(eq(calendarBookings.id, row!.id)).returning();
    await recordEvent(db, { integration: 'google_calendar', kind: existing ? 'event_updated' : 'event_created', status: 'held', summary: `“${values.title}” saved in ProTech OS (held, not on Google)`, customerId: values.customerId });
    return { booking: held!, check, sent: false, heldReason };
  }
  const pushed = await pushToGoogle(db, row!, check.colorId);
  return { booking: pushed, check, sent: pushed.status === 'synced', heldReason: null };
}

export const eventTypeLabel = (k: string) => TYPE_LABELS[k as CalendarEventKind] ?? k;
