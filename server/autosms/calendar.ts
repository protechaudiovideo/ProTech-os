// Google Calendar sync (protech-auto-sms `server/google-calendar.ts`, SMS-001..011).
// The app reached Google through the Replit connector. ProTech OS reads the one Google Calendar connected in
// Admin → Integrations (D-44), through the calendar service (server/integrations/calendar). Auto SMS reads the
// calendars ticked on its own Calendar tab, among those ProTech OS reads; when none of those is ticked there, it
// reads all of them. Reading only fills the event list: texting stays behind Auto SMS's own switches and OUTBOUND_ENABLED.
// Fixes from the audit: a calendar that fails to load keeps its events (A-SMS-08); events that have already
// started are no longer deleted as "not seen" (A-SMS-09); all-day events start at midnight in the app's time zone
// (A-SMS-10); one lookup of the stored calendar events per sync (A-SMS-25).
import { isNotNull } from 'drizzle-orm';
import { smsEvents, type SmsEvent } from '@shared/schema';
import { zonedMidnight } from '@shared/autosms/format';
import type { Db } from '../db';
import { conflict } from '../lib/http';
import { calendarConnected, listCalendars as connectedCalendars, listEventsPage, NOT_CONNECTED_MESSAGE } from '../integrations/calendar';
import { deleteEvents, ensureSeeded, getSettings, log, parsedFields, statusFromParse, updateEvent, updateSettings } from './core';
import { parseEvent } from './parser';
import { excludedAppointment, type InviteDetails } from './exclusions';
import { now } from './scheduler';

export interface GCalEvent extends InviteDetails {
  id?: string | null;
  summary?: string | null;
  description?: string | null;
  location?: string | null;
  start?: { dateTime?: string | null; date?: string | null } | null;
  end?: { dateTime?: string | null; date?: string | null } | null;
}

/** What Auto SMS needs from a calendar: the calendars it may read, and a page of events. */
export interface CalendarApi {
  listCalendars(): Promise<{ id: string; summary: string; primary: boolean }[]>;
  listEvents(q: { calendarId: string; timeMin: string; timeMax: string; pageToken?: string }): Promise<{ items: GCalEvent[]; nextPageToken?: string | null }>;
}

export const NOT_CONNECTED = 'Google Calendar is not connected';
/** The status line on the Calendar tab when nothing is connected. */
export const NOT_CONNECTED_STATUS = NOT_CONNECTED_MESSAGE;

/** The connected calendar through the shared service, or null when nothing is connected. */
async function serviceCalendar(db: Db): Promise<CalendarApi | null> {
  if (!(await calendarConnected(db))) return null;
  return {
    listCalendars: () => connectedCalendars(db),
    listEvents: (q) => listEventsPage(db, q),
  };
}

let override: (() => Promise<CalendarApi | null>) | null = null;

/** Tests: hand in a fake calendar (null goes back to the connected calendar). */
export function setCalendarProvider(p: (() => Promise<CalendarApi | null>) | null) {
  override = p;
}

const provider = (db: Db) => (override ? override() : serviceCalendar(db));

export async function isCalendarConnected(db: Db): Promise<boolean> {
  try {
    return (await provider(db)) !== null;
  } catch {
    return false;
  }
}

async function client(db: Db): Promise<CalendarApi> {
  const api = await provider(db);
  if (!api) throw conflict(NOT_CONNECTED, 'calendar_not_connected');
  return api;
}

/** The calendars Auto SMS can pick from: the ones ProTech OS reads (ticked in Admin → Integrations). */
export async function listCalendars(db: Db) {
  return (await client(db)).listCalendars();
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
  if (force) await client(db);
  const settings = await getSettings(db);
  if (!settings) return empty;
  if (!force && !settings.calendarSyncEnabled) return empty;

  const calendar = await provider(db);
  if (!calendar) {
    log(`${NOT_CONNECTED}; calendar sync skipped`, 'calendar-sync');
    return empty;
  }

  // Auto SMS's own ticks, among the calendars ProTech OS reads; none of them ticked here means all of them.
  const calendars = await calendar.listCalendars();
  const readable = calendars.map((c) => c.id);
  const chosen = settings.calendarIds || [];
  const picked = chosen.filter((id) => readable.includes(id));
  const calendarIds = picked.length ? picked : readable;
  for (const id of chosen.filter((c) => !readable.includes(c))) log(`Calendar ${id} is not ticked in Admin → Integrations; skipped`, 'calendar-sync');
  if (calendarIds.length === 0) return empty;

  const filters = (settings.calendarFilters || []).map((f) => f.toLowerCase().trim()).filter(Boolean);
  const filterMode = settings.calendarFilterMode || 'include';
  const timezone = settings.defaultTimezone || 'America/New_York';
  const start = now();
  const futureDate = new Date(start.getTime() + (settings.syncWindowDays || 14) * 24 * 60 * 60 * 1000);
  const result = { ...empty };

  const stored = await db.select().from(smsEvents).where(isNotNull(smsEvents.calendarEventId));
  const byCalendarId = new Map<string, SmsEvent>(stored.map((e) => [e.calendarEventId!, e]));
  const seenCalendarEventIds = new Set<string>();
  const excludedIds = new Set<string>();
  const failedCalendars = new Set<string>();

  const when = (v?: { dateTime?: string | null; date?: string | null } | null) =>
    v?.dateTime ? new Date(v.dateTime) : v?.date ? zonedMidnight(v.date, timezone) : null;

  for (const calendarId of calendarIds) {
    const calendarName = calendars.find(c => c.id === calendarId)?.summary;
    try {
      let pageToken: string | undefined;
      do {
        const res = await calendar.listEvents({ calendarId, timeMin: start.toISOString(), timeMax: futureDate.toISOString(), pageToken });
        const gcalEvents = res.items || [];
        result.total += gcalEvents.length;
        pageToken = res.nextPageToken || undefined;

        for (const gcalEvent of gcalEvents) {
          if (!gcalEvent.id) continue;
          const existing = byCalendarId.get(gcalEvent.id);
          if (excludedAppointment({
            rawTitle: gcalEvent.summary ?? '', rawDescription: gcalEvent.description, rawLocation: gcalEvent.location, calendarId,
          }, gcalEvent, calendarName)) excludedIds.add(gcalEvent.id);
          // The same invitation can appear on multiple calendars with different detail visibility.
          const excluded = excludedIds.has(gcalEvent.id);
          // An old reminder can still be waiting even when today's invitation no longer
          // matches a keyword filter. Retire it before any early return, without deleting history.
          const newlySkipped = excluded && existing && existing.status !== 'skipped' && existing.status !== 'opted_out';
          if (newlySkipped) {
            await updateEvent(db, existing.id, { status: 'skipped' });
            existing.status = 'skipped';
            result.updated++;
          }
          if (!gcalEvent.summary && !excluded) continue;
          seenCalendarEventIds.add(gcalEvent.id);
          if (!gcalEvent.summary) continue;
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
              if (!newlySkipped) result.updated++;
            } else if (existing.calendarId !== calendarId) {
              await updateEvent(db, existing.id, { calendarId });
            }
          } else {
            const [row] = await db.insert(smsEvents).values({
              calendarEventId: gcalEvent.id, calendarId, rawTitle: title, rawDescription: description || null, rawLocation: location || null,
              ...parsedFields(parsed), eventStart, eventEnd, status: excluded ? 'skipped' : statusFromParse(parsed),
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

  // Not seen this time: removed from the calendar (SMS-009). A skipped event may already have message history.
  // Kept when texted (sent / confirmed), when the event has
  // already started (A-SMS-09) and when its calendar failed to load (A-SMS-08; rows from before ProTech OS recorded
  // no calendar, so they wait until every calendar loads).
  const toDelete = stored.filter((event) => {
    if (seenCalendarEventIds.has(event.calendarEventId!)) return false;
    if (['sent', 'confirmed', 'skipped'].includes(event.status)) return false;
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
