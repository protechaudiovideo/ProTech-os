// Every module reads the calendars explicitly selected by an admin through this one service.
// No deployed environment falls back to legacy credentials. All bookings stay local.
import { zonedMidnight } from '@shared/autosms/format';
import { CALENDAR_TIMEZONE, type BusyEvent } from '@shared/integrations/calendar-rules';
import type { Db } from '../../db';
import { badRequest } from '../../lib/http';
import { getIntegrationSetting, statusFor } from '../settings';
import { canRead, connectionAccessToken, getConnection, noteReadError, noteReadOk, oauthMissing } from './connection';
import { CALENDAR_API, calendarFetch, GoogleCalendarError, nextPage, readError } from './http';
import { serviceAccountCalendarIds, serviceAccountConfigured, serviceAccountToken } from './service-account';

/** What every module says when nothing is connected. */
export const NOT_CONNECTED_MESSAGE = 'Google Calendar is not connected. An admin connects it in Admin → Integrations.';
/** Where the settings cards in the modules link to. */
export const CALENDAR_SETTINGS_PATH = '/admin/integrations?section=google_calendar';

export interface CalendarSource {
  kind: 'oauth' | 'service_account';
  /** The connected Google account (oauth), or null (service account). */
  account: string | null;
  /** Snapshot used to avoid updating the status of a new connection. */
  connectedAt: Date | null;
  /** Calendars ProTech OS may read. */
  calendarIds: string[];
  /** Local reference on new bookings. */
  defaultCalendarId: string | null;
  canWrite: boolean;
  token(force?: boolean): Promise<string>;
}

/** The connection to read through right now, or null when nothing is connected. */
export async function calendarSource(db: Db): Promise<CalendarSource | null> {
  const c = await getConnection(db);
  if (c) {
    if (!c.calendarIds.length || !canRead(c)) return null;
    return {
      kind: 'oauth', account: c.googleEmail, connectedAt: c.connectedAt, calendarIds: c.calendarIds,
      defaultCalendarId: c.defaultCalendarId && c.calendarIds.includes(c.defaultCalendarId) ? c.defaultCalendarId : (c.calendarIds[0] ?? null),
      canWrite: false,
      async token(force) {
        const t = await connectionAccessToken(db, { force, account: c.googleEmail, calendarIds: c.calendarIds });
        if (!t) throw new GoogleCalendarError(NOT_CONNECTED_MESSAGE);
        return t;
      },
    };
  }
  // Fallback: the service account, as before (keys in the settings and the switch on).
  if (serviceAccountConfigured() && (await getIntegrationSetting(db, 'google_calendar')).enabled) {
    const ids = serviceAccountCalendarIds();
    return { kind: 'service_account', account: null, connectedAt: null, calendarIds: ids, defaultCalendarId: ids[0] ?? null, canWrite: false, token: () => serviceAccountToken() };
  }
  return null;
}

export async function calendarConnected(db: Db): Promise<boolean> {
  return (await calendarSource(db)) !== null;
}

async function get<T>(src: CalendarSource, path: string, query: Record<string, string>): Promise<T> {
  const url = `${CALENDAR_API}${path}?${new URLSearchParams(query)}`;
  const send = (token: string) => calendarFetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  let res = await send(await src.token());
  // An access token Google stopped accepting early: refresh once and try again.
  if (res.status === 401 && src.kind === 'oauth') res = await send(await src.token(true));
  if (!res.ok) throw new GoogleCalendarError(`Google Calendar answered ${res.status}`, res.status);
  return (await res.json()) as T;
}

/** Runs a read and keeps the admin card's "last read" / "last error" line up to date. */
async function reading<T>(db: Db, src: CalendarSource, fn: () => Promise<T>, complete: (result: T) => boolean = () => true): Promise<T> {
  try {
    const out = await fn();
    if (src.connectedAt && complete(out)) await noteReadOk(db, src.connectedAt, src.calendarIds);
    return out;
  } catch (err) {
    if (src.connectedAt) await noteReadError(db, err, src.connectedAt);
    throw readError(err);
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
    if (!canRead(c)) return [];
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
  return reading(db, src, () => eventsPage(src, q), (page) =>
    src.calendarIds.length === 1 && !q.pageToken && !page.nextPageToken);
}

async function eventsPage(src: CalendarSource, q: EventsPageQuery) {
  const page = await get<{ items?: GoogleEvent[]; nextPageToken?: string }>(src, `/calendars/${encodeURIComponent(q.calendarId)}/events`, {
    timeMin: q.timeMin, timeMax: q.timeMax, singleEvents: 'true', orderBy: 'startTime', maxResults: String(q.maxResults ?? 250),
    ...(q.pageToken ? { pageToken: q.pageToken } : {}), ...(q.q ? { q: q.q } : {}),
  });
  return { items: page.items ?? [], nextPageToken: page.nextPageToken ?? null };
}

/** Prove each selected calendar permits listing events. Never request or return appointment details. */
export async function checkCalendarReads(db: Db) {
  const src = await calendarSource(db);
  if (!src || src.kind !== 'oauth') throw badRequest('Connect Google Calendar and select calendars first.', 'calendar_not_selected');
  return reading(db, src, async () => {
    const now = Date.now();
    for (const id of src.calendarIds) {
      const result = await get<{ kind?: string }>(src, `/calendars/${encodeURIComponent(id)}/events`, {
        timeMin: new Date(now).toISOString(), timeMax: new Date(now + 3600_000).toISOString(),
        maxResults: '1', fields: 'kind',
      });
      if (result.kind !== 'calendar#events') throw new GoogleCalendarError('Unexpected response from Google Calendar.');
    }
    return { ok: true, calendarsChecked: src.calendarIds.length };
  });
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
  const ids = [...new Set(calendars ?? src.calendarIds)].filter((id) => src.calendarIds.includes(id));
  return reading(db, src, async () => {
    const out: CalendarEvent[] = [];
    for (const calendarId of ids) {
      const seen = new Set<string>();
      let pageToken: string | undefined;
      do {
        const page = await eventsPage(src, { calendarId, timeMin: range.timeMin.toISOString(), timeMax: range.timeMax.toISOString(), pageToken, q: range.q });
        for (const e of page.items) {
          const ev = toCalendarEvent(e, calendarId, names.get(calendarId) ?? calendarId);
          if (ev) out.push(ev);
        }
        pageToken = nextPage(seen, page.nextPageToken);
      } while (pageToken);
    }
    return out.sort((a, b) => a.start.getTime() - b.start.getTime());
  }, () => ids.length === src.calendarIds.length);
}

/** Busy time on the calendars (cancelled and "free" events left out), with titles for the conflict list. */
export async function freeBusy(db: Db, range: { timeMin: Date; timeMax: Date }, calendars?: string[]): Promise<BusyEvent[]> {
  const events = await listEvents(db, range, calendars);
  return events
    .filter((e) => e.status !== 'cancelled' && e.busy)
    .map((e) => ({ id: e.id, title: e.title, start: e.start, end: e.end, calendarId: e.calendarId }));
}

// Keep the existing API for callers. No flags or previously granted scopes allow writes.
export async function writeBlockedReason(_db: Db) {
  return 'Google Calendar is read-only. This booking stays in ProTech OS.';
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

export async function createEvent(db: Db, _input: { calendarId?: string | null; body: EventBody }): Promise<never> {
  throw new CalendarWriteBlocked(await writeBlockedReason(db));
}

export async function updateEvent(db: Db, _input: { calendarId?: string | null; eventId: string; body: EventBody }): Promise<never> {
  throw new CalendarWriteBlocked(await writeBlockedReason(db));
}

/** The admin connection status is independent of the old write switch. */
export async function calendarIntegrationStatus(db: Db, enabled: boolean) {
  const c = await getConnection(db);
  const base = { ...statusFor('google_calendar', false), sendingHeld: false };
  const missing = oauthMissing();
  if (c) {
    const detail = !canRead(c) ? 'Reconnect for read access.' : !c.calendarIds.length ? 'Select calendars to start reading.'
      : c.lastError ? 'Calendar read failed. Check access.' : 'Read-only. Bookings stay in ProTech OS.';
    return { ...base, state: missing.length ? 'needs_keys' as const : 'connected' as const,
      label: `Connected as ${c.googleEmail}. ${detail}`, missing, via: 'oauth' as const };
  }
  if (enabled && serviceAccountConfigured()) {
    return { ...base, state: 'connected' as const, label: 'Local service account (read-only)', missing: [], via: 'service_account' as const };
  }
  return { ...base, state: missing.length ? 'needs_keys' as const : 'off' as const, missing,
    label: 'Not connected — press Connect Google Calendar below', via: null };
}
