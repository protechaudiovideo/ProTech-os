// The calendar service every module reads through (D-44; INTG-051..INTG-054): Auto SMS, Time Clock, Projects, the
// calendar check (calendar_check_slot), bookings and consultations.
//  - Where it reads: the admin connection (Ben's Google account, connected in Admin → Integrations) when there is
//    one, with the calendars ticked there. Otherwise the older service account (GOOGLE_CALENDAR_CREDENTIALS +
//    GOOGLE_CALENDAR_IDS) while the Google Calendar switch is on, exactly as before. Otherwise nothing: callers
//    say "not connected" or fall back to ProTech OS's own data.
//  - Reading is allowed once the admin connects. Writing (createEvent / updateEvent) happens only when the Google
//    Calendar switch is on AND OUTBOUND_ENABLED=true, with no guests and no Google Meet, and Google is told to send
//    nobody anything (sendUpdates=none). Anything else is refused here, whoever calls.
//  - Only ticked calendars are read: a caller asking for another calendar gets an error.
//  - calendarFetch (./http) is the only way out, so tests hand in one fake.
import { zonedMidnight } from '@shared/autosms/format';
import { CALENDAR_TIMEZONE, type BusyEvent } from '@shared/integrations/calendar-rules';
import type { Db } from '../../db';
import { outboundEnabled } from '../../env';
import { getIntegrationSetting, missingEnv, statusFor } from '../settings';
import { canWriteEvents, connectionAccessToken, getConnection, noteReadError, noteReadOk } from './connection';
import { CALENDAR_API, calendarFetch, GoogleCalendarError } from './http';
import { serviceAccountCalendarIds, serviceAccountToken } from './service-account';

/** What every module says when nothing is connected. */
export const NOT_CONNECTED_MESSAGE = 'Google Calendar is not connected. An admin connects it in Admin → Integrations.';
/** Where the settings cards in the modules link to. */
export const CALENDAR_SETTINGS_PATH = '/admin/integrations';

export interface CalendarSource {
  kind: 'oauth' | 'service_account';
  /** The connected Google account (oauth), or null (service account). */
  account: string | null;
  /** Calendars ProTech OS may read. */
  calendarIds: string[];
  /** Where new bookings go. */
  defaultCalendarId: string | null;
  canWrite: boolean;
  token(force?: boolean): Promise<string>;
}

/** The connection to read through right now, or null when nothing is connected. */
export async function calendarSource(db: Db): Promise<CalendarSource | null> {
  const c = await getConnection(db);
  if (c) {
    return {
      kind: 'oauth', account: c.googleEmail, calendarIds: c.calendarIds,
      defaultCalendarId: c.defaultCalendarId && c.calendarIds.includes(c.defaultCalendarId) ? c.defaultCalendarId : (c.calendarIds[0] ?? null),
      canWrite: canWriteEvents(c),
      async token(force) {
        const t = await connectionAccessToken(db, { force });
        if (!t) throw new GoogleCalendarError(NOT_CONNECTED_MESSAGE);
        return t;
      },
    };
  }
  // Fallback: the service account, as before (keys in the settings and the switch on).
  if (!missingEnv('google_calendar').length && (await getIntegrationSetting(db, 'google_calendar')).enabled) {
    const ids = serviceAccountCalendarIds();
    return { kind: 'service_account', account: null, calendarIds: ids, defaultCalendarId: ids[0] ?? null, canWrite: true, token: () => serviceAccountToken() };
  }
  return null;
}

export async function calendarConnected(db: Db): Promise<boolean> {
  return (await calendarSource(db)) !== null;
}

async function call<T>(db: Db, src: CalendarSource, method: string, path: string, opts: { query?: Record<string, string>; body?: unknown } = {}): Promise<T> {
  const qs = opts.query ? `?${new URLSearchParams(opts.query)}` : '';
  const send = async (token: string) => calendarFetch(`${CALENDAR_API}${path}${qs}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let res = await send(await src.token());
  // An access token Google stopped accepting early: refresh once and try again.
  if (res.status === 401 && src.kind === 'oauth') res = await send(await src.token(true));
  if (!res.ok) throw new GoogleCalendarError(`Google Calendar answered ${res.status}`, res.status);
  return (await res.json()) as T;
}

/** Runs a read and keeps the admin card's "last read" / "last error" line up to date. */
async function reading<T>(db: Db, src: CalendarSource, fn: () => Promise<T>): Promise<T> {
  try {
    const out = await fn();
    if (src.kind === 'oauth') await noteReadOk(db);
    return out;
  } catch (err) {
    if (src.kind === 'oauth') await noteReadError(db, err);
    throw err;
  }
}

async function requireSource(db: Db): Promise<CalendarSource> {
  const src = await calendarSource(db);
  if (!src) throw new GoogleCalendarError(NOT_CONNECTED_MESSAGE);
  return src;
}

function allowed(src: CalendarSource, calendarId: string) {
  if (!src.calendarIds.includes(calendarId)) {
    throw new GoogleCalendarError(src.kind === 'oauth'
      ? `The calendar ${calendarId} is not ticked in Admin → Integrations, so ProTech OS does not read it.`
      : `The calendar ${calendarId} is not listed in GOOGLE_CALENDAR_IDS.`);
  }
}

// ---------- Reading ----------

export interface CalendarInfo { id: string; summary: string; primary: boolean }

/** The calendars ProTech OS reads, with their names (no call to Google). Empty when not connected. */
export async function listCalendars(db: Db): Promise<CalendarInfo[]> {
  const c = await getConnection(db);
  if (c) {
    const byId = new Map(c.calendars.map((x) => [x.id, x]));
    return c.calendarIds.map((id) => ({ id, summary: byId.get(id)?.summary ?? id, primary: byId.get(id)?.primary ?? false }));
  }
  const src = await calendarSource(db);
  return src ? src.calendarIds.map((id, i) => ({ id, summary: id, primary: i === 0 })) : [];
}

/** A Google event as the Calendar API returns it (the fields ProTech OS uses). */
export interface GoogleEvent {
  id?: string | null;
  summary?: string | null;
  description?: string | null;
  location?: string | null;
  status?: string | null;
  transparency?: string | null;
  start?: { dateTime?: string | null; date?: string | null } | null;
  end?: { dateTime?: string | null; date?: string | null } | null;
  attendees?: Array<{ email?: string | null; responseStatus?: string | null }> | null;
}

export interface EventsPageQuery { calendarId: string; timeMin: string; timeMax: string; pageToken?: string; q?: string; maxResults?: number }

/** One page of events from one ticked calendar (recurring events expanded, in start order). */
export async function listEventsPage(db: Db, q: EventsPageQuery): Promise<{ items: GoogleEvent[]; nextPageToken?: string | null }> {
  const src = await requireSource(db);
  allowed(src, q.calendarId);
  return reading(db, src, () => call<{ items?: GoogleEvent[]; nextPageToken?: string }>(db, src, 'GET', `/calendars/${encodeURIComponent(q.calendarId)}/events`, {
    query: {
      timeMin: q.timeMin, timeMax: q.timeMax, singleEvents: 'true', orderBy: 'startTime', maxResults: String(q.maxResults ?? 250),
      ...(q.pageToken ? { pageToken: q.pageToken } : {}), ...(q.q ? { q: q.q } : {}),
    },
  }).then((p) => ({ items: p.items ?? [], nextPageToken: p.nextPageToken ?? null })));
}

export interface CalendarEvent {
  id: string | null;
  calendarId: string;
  calendarName: string;
  title: string;
  description: string;
  location: string;
  start: Date;
  end: Date;
  allDay: boolean;
  /** confirmed | tentative | cancelled */
  status: string;
  /** False for events marked "free" in Google. */
  busy: boolean;
  /** Guests' emails, lower case. */
  attendees: string[];
}

/** All-day events start at midnight in the calendar's time zone (A-SMS-10). */
const when = (v: GoogleEvent['start']) => (v?.dateTime ? new Date(v.dateTime) : v?.date ? zonedMidnight(v.date, CALENDAR_TIMEZONE) : null);

export function toCalendarEvent(e: GoogleEvent, calendarId: string, calendarName: string): CalendarEvent | null {
  const start = when(e.start);
  if (!start) return null;
  const end = when(e.end) ?? new Date(start.getTime() + 3600_000);
  return {
    id: e.id ?? null, calendarId, calendarName, title: e.summary ?? '(busy)', description: e.description ?? '', location: e.location ?? '',
    start, end, allDay: !e.start?.dateTime, status: e.status ?? 'confirmed', busy: e.transparency !== 'transparent',
    attendees: (e.attendees ?? []).map((a) => (a.email ?? '').toLowerCase()).filter(Boolean),
  };
}

export interface EventRange { timeMin: Date; timeMax: Date; q?: string }

/**
 * Every event between two times on the given calendars (default: every calendar ProTech OS reads). Calendars that
 * are not ticked are left out. A calendar that cannot be read throws, so callers can fall back.
 */
export async function listEvents(db: Db, range: EventRange, calendars?: string[]): Promise<CalendarEvent[]> {
  const src = await requireSource(db);
  const names = new Map((await listCalendars(db)).map((c) => [c.id, c.summary]));
  const ids = (calendars ?? src.calendarIds).filter((id) => src.calendarIds.includes(id));
  const out: CalendarEvent[] = [];
  for (const calendarId of ids) {
    let pageToken: string | undefined;
    do {
      const page = await listEventsPage(db, { calendarId, timeMin: range.timeMin.toISOString(), timeMax: range.timeMax.toISOString(), pageToken, q: range.q });
      for (const e of page.items) {
        const ev = toCalendarEvent(e, calendarId, names.get(calendarId) ?? calendarId);
        if (ev) out.push(ev);
      }
      pageToken = page.nextPageToken ?? undefined;
    } while (pageToken);
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** Busy time on the calendars (cancelled and "free" events left out), with titles for the conflict list. */
export async function freeBusy(db: Db, range: { timeMin: Date; timeMax: Date }, calendars?: string[]): Promise<BusyEvent[]> {
  const events = await listEvents(db, range, calendars);
  return events
    .filter((e) => e.status !== 'cancelled' && e.busy)
    .map((e) => ({ id: e.id, title: e.title, start: e.start, end: e.end, calendarId: e.calendarId }));
}

// ---------- Writing (gated) ----------

/** Why nothing may be written to Google right now, or null when it may. Reading is not affected. */
export async function writeBlockedReason(db: Db): Promise<string | null> {
  const enabled = (await getIntegrationSetting(db, 'google_calendar')).enabled;
  const src = await calendarSource(db);
  if (!enabled || !src) return 'Google Calendar is switched off or has no keys: the event is saved in ProTech OS only.';
  if (!src.canWrite) return 'The Google Calendar connection may only read: connect it again in Admin → Integrations and allow calendar events.';
  if (!outboundEnabled()) return 'Sending is off (OUTBOUND_ENABLED): the event is saved in ProTech OS and not written to Google.';
  if (!src.defaultCalendarId) return src.kind === 'oauth' ? 'No calendar is ticked in Admin → Integrations.' : 'No calendar is listed in GOOGLE_CALENDAR_IDS.';
  return null;
}

export class CalendarWriteBlocked extends GoogleCalendarError {}

export interface EventBody {
  summary: string;
  description?: string;
  location?: string;
  start: { dateTime: string; timeZone?: string };
  end: { dateTime: string; timeZone?: string };
  colorId?: string;
}

/** No guests and no Meet, whatever the caller sent: Google then never emails anyone. */
const safeBody = (b: EventBody) => ({
  summary: b.summary, description: b.description, location: b.location, start: b.start, end: b.end,
  ...(b.colorId ? { colorId: b.colorId } : {}), attendees: [],
});

/** The calendar to write to: the one asked for if ProTech OS uses it, else the default. */
async function writeTarget(db: Db, calendarId?: string | null): Promise<{ src: CalendarSource; calendarId: string }> {
  const reason = await writeBlockedReason(db);
  if (reason) throw new CalendarWriteBlocked(reason);
  const src = (await calendarSource(db))!;
  const target = calendarId && src.calendarIds.includes(calendarId) ? calendarId : src.defaultCalendarId!;
  return { src, calendarId: target };
}

/** Creates an event. Only with the switch on AND OUTBOUND_ENABLED=true; throws CalendarWriteBlocked otherwise. */
export async function createEvent(db: Db, input: { calendarId?: string | null; body: EventBody }): Promise<{ id: string; calendarId: string }> {
  const { src, calendarId } = await writeTarget(db, input.calendarId);
  const res = await call<{ id: string }>(db, src, 'POST', `/calendars/${encodeURIComponent(calendarId)}/events`, {
    query: { sendUpdates: 'none', conferenceDataVersion: '0' }, body: safeBody(input.body),
  });
  return { id: res.id, calendarId };
}

/** Changes an event ProTech OS made. Same gate as createEvent. */
export async function updateEvent(db: Db, input: { calendarId?: string | null; eventId: string; body: EventBody }): Promise<{ id: string; calendarId: string }> {
  const { src, calendarId } = await writeTarget(db, input.calendarId);
  const res = await call<{ id: string }>(db, src, 'PATCH', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(input.eventId)}`, {
    query: { sendUpdates: 'none' }, body: safeBody(input.body),
  });
  return { id: res.id, calendarId };
}

// ---------- The Integrations card's status line ----------

/** Connected through the admin connection, the service account, or not at all. */
export async function calendarIntegrationStatus(db: Db, enabled: boolean) {
  const c = await getConnection(db);
  const base = statusFor('google_calendar', enabled);
  if (c) {
    const label = `Connected as ${c.googleEmail}. ${enabled ? 'Bookings are written to Google when sending is on.' : 'Read-only: bookings stay in ProTech OS until this switch is on.'}`;
    return { ...base, state: 'connected' as const, label, missing: [], sendingHeld: enabled && !outboundEnabled(), via: 'oauth' as const };
  }
  if (base.state === 'needs_keys' && base.missing.length === 2) {
    return { ...base, label: 'Not connected — press Connect Google Calendar below', via: null };
  }
  return { ...base, via: base.state === 'needs_keys' ? null : ('service_account' as const) };
}
