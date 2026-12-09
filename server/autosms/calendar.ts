// Google Calendar sync (protech-auto-sms `server/google-calendar.ts`, SMS-001..011).
// The app reached Google through the Replit connector. ProTech OS will use its own Google OAuth app (plan §5);
// until Ben connects Google Calendar the provider below answers "not connected": the module says so, the
// 10-minute job skips the sync, and nothing calls Google. `googleCalendarApi(accessToken)` is the REST client
// that the OAuth connection will hand in through `setCalendarProvider`.
// Fixes from the audit: a calendar that fails to load keeps its events (A-SMS-08); events that have already
// started are no longer deleted as "not seen" (A-SMS-09); all-day events start at midnight in the app's time zone
// (A-SMS-10); one lookup of the stored calendar events per sync (A-SMS-25).
import { isNotNull } from 'drizzle-orm';
import { smsEvents, type SmsEvent } from '@shared/schema';
import { zonedMidnight } from '@shared/autosms/format';
import type { Db } from '../db';
import { conflict } from '../lib/http';
import { deleteEvents, ensureSeeded, getSettings, log, parsedFields, statusFromParse, updateEvent, updateSettings } from './core';
import { parseEvent } from './parser';
import { now } from './scheduler';

export interface GCalEvent {
  id?: string | null;
  summary?: string | null;
  description?: string | null;
  location?: string | null;
  start?: { dateTime?: string | null; date?: string | null } | null;
  end?: { dateTime?: string | null; date?: string | null } | null;
}

export interface CalendarApi {
  listCalendars(): Promise<{ id: string; summary: string; primary: boolean }[]>;
  listEvents(q: { calendarId: string; timeMin: string; timeMax: string; pageToken?: string }): Promise<{ items: GCalEvent[]; nextPageToken?: string | null }>;
}

export const NOT_CONNECTED = 'Google Calendar is not connected';

let provider: () => Promise<CalendarApi | null> = async () => null;

/** Hands the module a Calendar client (the ProTech OS Google connection, or a fake in tests); null = not connected. */
export function setCalendarProvider(p: (() => Promise<CalendarApi | null>) | null) {
  provider = p ?? (async () => null);
}

export async function isCalendarConnected(): Promise<boolean> {
  try {
    return (await provider()) !== null;
  } catch {
    return false;
  }
}

async function client(): Promise<CalendarApi> {
  const api = await provider();
  if (!api) throw conflict(NOT_CONNECTED, 'calendar_not_connected');
  return api;
}

export async function listCalendars() {
  return (await client()).listCalendars();
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Google Calendar API v3 over REST, the same calls the app made through googleapis. */
export function googleCalendarApi(accessToken: string, fetchImpl: FetchLike = (u, i) => fetch(u, i)): CalendarApi {
  const call = async <T,>(path: string, params: Record<string, string | undefined> = {}): Promise<T> => {
    const qs = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined));
    const res = await fetchImpl(`https://www.googleapis.com/calendar/v3${path}${qs.size ? `?${qs}` : ''}`, { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Google Calendar ${res.status}`);
    return (await res.json()) as T;
  };
  return {
    async listCalendars() {
      const data = await call<{ items?: Array<{ id?: string; summary?: string; primary?: boolean }> }>('/users/me/calendarList');
      return (data.items || []).map((item) => ({ id: item.id || '', summary: item.summary || 'Untitled', primary: item.primary || false }));
    },
    async listEvents({ calendarId, timeMin, timeMax, pageToken }) {
      return call(`/calendars/${encodeURIComponent(calendarId)}/events`, { timeMin, timeMax, singleEvents: 'true', orderBy: 'startTime', maxResults: '250', pageToken });
    },
  };
}

export interface SyncResult {
  created: number;
  updated: number;
  deleted: number;
  total: number;
  skippedByFilter: number;
}

/**
 * `force` is the Sync Now / Refresh path (SMS-002). It reports "not connected" as an error; the 10-minute job
 * (`force` false) skips quietly when auto-sync is off, and logs and skips when Calendar is not connected.
 */
export async function syncCalendarEvents(db: Db, force = false): Promise<SyncResult> {
  await ensureSeeded(db);
  const empty: SyncResult = { created: 0, updated: 0, deleted: 0, total: 0, skippedByFilter: 0 };
  if (force) await client();
  const settings = await getSettings(db);
  if (!settings) return empty;
  if (!force && !settings.calendarSyncEnabled) return empty;

  const calendarIds = settings.calendarIds || [];
  if (calendarIds.length === 0) return empty;

  const calendar = await provider();
  if (!calendar) {
    log(`${NOT_CONNECTED}; calendar sync skipped`, 'calendar-sync');
    return empty;
  }

  const filters = (settings.calendarFilters || []).map((f) => f.toLowerCase().trim()).filter(Boolean);
  const filterMode = settings.calendarFilterMode || 'include';
  const timezone = settings.defaultTimezone || 'America/New_York';
  const start = now();
  const futureDate = new Date(start.getTime() + (settings.syncWindowDays || 14) * 24 * 60 * 60 * 1000);
  const result = { ...empty };

  const stored = await db.select().from(smsEvents).where(isNotNull(smsEvents.calendarEventId));
  const byCalendarId = new Map<string, SmsEvent>(stored.map((e) => [e.calendarEventId!, e]));
  const seenCalendarEventIds = new Set<string>();
  const failedCalendars = new Set<string>();

  const when = (v?: { dateTime?: string | null; date?: string | null } | null) =>
    v?.dateTime ? new Date(v.dateTime) : v?.date ? zonedMidnight(v.date, timezone) : null;

  for (const calendarId of calendarIds) {
    try {
      let pageToken: string | undefined;
      do {
        const res = await calendar.listEvents({ calendarId, timeMin: start.toISOString(), timeMax: futureDate.toISOString(), pageToken });
        const gcalEvents = res.items || [];
        result.total += gcalEvents.length;
        pageToken = res.nextPageToken || undefined;

        for (const gcalEvent of gcalEvents) {
          if (!gcalEvent.id || !gcalEvent.summary) continue;
          seenCalendarEventIds.add(gcalEvent.id);

          if (filters.length > 0) {
            const searchText = (gcalEvent.description || '').toLowerCase();
            const matchesFilter = filters.some((f) => searchText.includes(f)) || searchText.includes('service call');
            if (filterMode === 'include' && !matchesFilter) {
              result.skippedByFilter++;
              continue;
            }
            if (filterMode === 'exclude' && matchesFilter) {
              result.skippedByFilter++;
              continue;
            }
          }

          const eventStart = when(gcalEvent.start);
          if (!eventStart) continue;
          const eventEnd = when(gcalEvent.end);
          const title = gcalEvent.summary || '';
          const description = gcalEvent.description || '';
          const location = gcalEvent.location || '';
          const parsed = parseEvent(title, description);
          const existing = byCalendarId.get(gcalEvent.id);

          if (existing) {
            const existingEndTime = existing.eventEnd ? new Date(existing.eventEnd).getTime() : null;
            const newEndTime = eventEnd ? eventEnd.getTime() : null;
            const timeChanged = new Date(existing.eventStart).getTime() !== eventStart.getTime();
            const needsUpdate =
              existing.rawTitle !== title ||
              // As in the app: an empty description or location is stored as null, so such events count as
              // "updated" on every sync (harmless; listed for Ben).
              existing.rawDescription !== description ||
              existing.rawLocation !== location ||
              timeChanged ||
              existingEndTime !== newEndTime;
            if (needsUpdate) {
              let status = existing.status;
              if (timeChanged && ['sent', 'confirmed', 'scheduled'].includes(existing.status)) {
                status = 'ready';
                log(`  [${existing.id}] Rescheduled — resetting to ready for new SMS`, 'calendar-sync');
              }
              if (['pending', 'ready', 'missing_phone', 'unknown_type'].includes(status)) status = statusFromParse(parsed);
              await updateEvent(db, existing.id, {
                calendarId, rawTitle: title, rawDescription: description || null, rawLocation: location || null, ...parsedFields(parsed), eventStart, eventEnd, status,
              });
              result.updated++;
            } else if (existing.calendarId !== calendarId) {
              await updateEvent(db, existing.id, { calendarId });
            }
          } else {
            const [row] = await db.insert(smsEvents).values({
              calendarEventId: gcalEvent.id, calendarId, rawTitle: title, rawDescription: description || null, rawLocation: location || null,
              ...parsedFields(parsed), eventStart, eventEnd, status: statusFromParse(parsed),
            }).returning();
            byCalendarId.set(gcalEvent.id, row!);
            result.created++;
          }
        }
      } while (pageToken);
    } catch (err) {
      failedCalendars.add(calendarId);
      log(`Failed to sync calendar ${calendarId}: ${err instanceof Error ? err.message : String(err)}`, 'calendar-sync');
    }
  }

  // Not seen this time: removed from the calendar (SMS-009). Kept when texted (sent / confirmed), when the event has
  // already started (A-SMS-09) and when its calendar failed to load (A-SMS-08; rows from before ProTech OS recorded
  // no calendar, so they wait until every calendar loads).
  const toDelete = stored.filter((event) => {
    if (seenCalendarEventIds.has(event.calendarEventId!)) return false;
    if (['sent', 'confirmed'].includes(event.status)) return false;
    if (new Date(event.eventStart).getTime() < start.getTime()) return false;
    if (event.calendarId ? failedCalendars.has(event.calendarId) : failedCalendars.size > 0) return false;
    return true;
  });
  await deleteEvents(db, toDelete.map((e) => e.id));
  result.deleted = toDelete.length;

  await updateSettings(db, { lastSyncAt: new Date() });
  log(`Calendar sync complete: ${result.created} created, ${result.updated} updated, ${result.deleted} deleted, ${result.skippedByFilter} filtered out, ${result.total} total from Google Calendar`, 'calendar-sync');
  return result;
}
