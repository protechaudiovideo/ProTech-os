// Google Calendar sync (protech-auto-sms `server/google-calendar.ts`, SMS-001..011).
// The app reached Google through the Replit connector. ProTech OS reads the one Google Calendar connected in
// Admin → Integrations (D-44), through the calendar service (server/integrations/calendar). Auto SMS reads the
// calendars ticked on its own Calendar tab, among those ProTech OS reads; when none of those is ticked there, it
// reads all of them. Reading only fills the event list: texting stays behind Auto SMS's own switches and OUTBOUND_ENABLED.
// Fixes from the audit: a calendar that fails to load keeps its events (A-SMS-08); events that have already
// started are no longer deleted as "not seen" (A-SMS-09); all-day events start at midnight in the app's time zone
// (A-SMS-10); one lookup of the stored calendar events per sync (A-SMS-25).
import { and, eq, inArray, isNotNull, notExists } from 'drizzle-orm';
import { smsEvents, smsMessages, smsInboundMessages, type SmsEvent, type SmsSettings } from '@shared/schema';
import { zonedMidnight } from '@shared/autosms/format';
import type { Db } from '../db';
import { nextPage } from '../integrations/calendar/http';
import { conflict } from '../lib/http';
import { calendarConnected, listCalendars as connectedCalendars, listEventsPage, NOT_CONNECTED_MESSAGE } from '../integrations/calendar';
import { ensureSeeded, getSettings, log, parsedFields, statusFromParse, updateEvent, updateSettings } from './core';
import { parseEvent } from './parser';
import { excludedAppointment, type InviteDetails } from './exclusions';
import { now } from './scheduler';
import { mayLinkAttendees, refreshVisitLinks, type GuestCheck } from '../crm/inquiries/visit-links';

export interface GCalEvent extends InviteDetails {
  attendees?: GuestCheck['guests'] | null;
  id?: string | null;
  summary?: string | null;
  status?: string | null;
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

async function calendarScope(api: CalendarApi, settings: SmsSettings) {
  const readable = await api.listCalendars();
  const chosen = settings.calendarIds ?? [];
  const calendars = chosen.length ? readable.filter(c => chosen.includes(c.id)) : readable;
  const missing = chosen.some(id => !readable.some(c => c.id === id));
  const filters = (settings.calendarFilters ?? []).map(f => f.toLowerCase().trim()).filter(Boolean);
  const matches = (description?: string | null) => {
    if (!filters.length) return true;
    const text = (description ?? '').toLowerCase();
    const hit = filters.some(f => text.includes(f)) || text.includes('service call');
    return settings.calendarFilterMode === 'exclude' ? !hit : hit;
  };
  return { calendars, missing, matches };
}

async function* eventPages(api: CalendarApi, calendarId: string, from: Date, to: Date) {
  const seen = new Set<string>();
  let pageToken: string | undefined;
  do {
    const page = await api.listEvents({ calendarId, timeMin: from.toISOString(), timeMax: to.toISOString(), pageToken });
    pageToken = nextPage(seen, page.nextPageToken);
    yield page.items;
  } while (pageToken);
}

const cancelled = (event: GCalEvent) => event.status === 'cancelled' || event.status === 'canceled';
const excludedInvite = (event: GCalEvent, calendarId: string, name: string) =>
  cancelled(event) || excludedAppointment({
    rawTitle: event.summary ?? '', rawDescription: event.description, rawLocation: event.location, calendarId,
  }, event, name);

const when = (v: GCalEvent['start'], timezone: string) =>
  v?.dateTime ? new Date(v.dateTime) : v?.date ? zonedMidnight(v.date, timezone) : null;

// Send Now and inbound auto-replies happen between scheduler ticks. Recheck just
// this appointment's start time, including less-visible copies on other calendars.
export async function calendarEventCurrent(db: Db, event: SmsEvent, settings?: SmsSettings) {
  if (event.calendarEventId === null) return true;
  if (!settings || !event.calendarId) return false;
  try {
    const api = await provider(db);
    if (!api) return false;
    const { calendars, missing, matches } = await calendarScope(api, settings);
    if (missing || !matches(event.rawDescription)) return false;
    const time = event.eventStart.getTime();
    let found = false;
    for (const { id, summary } of calendars) {
      for await (const items of eventPages(api, id, new Date(time - 1000), new Date(time + 1000))) {
        for (const item of items) {
          if (item.id !== event.calendarEventId) continue;
          if (!item.start?.dateTime || excludedInvite(item, id, summary)) return false;
          if (event.calendarId !== id) continue;
          if (item.summary !== event.rawTitle || (item.description || null) !== event.rawDescription ||
              (item.location || null) !== event.rawLocation ||
              when(item.start, settings.defaultTimezone || 'America/New_York')?.getTime() !== time) return false;
          found = true;
        }
      }
    }
    return found;
  } catch {
    log('Could not verify calendar appointment. Text held.', 'calendar-sync');
    return false;
  }
}

export interface SyncResult {
  created: number;
  updated: number;
  deleted: number;
  total: number;
  skippedByFilter: number;
  partial?: true;
}

/**
 * `force` is the Sync Now / Refresh path (SMS-002). It reports "not connected" as an error; the 10-minute job
 * (`force` false) skips quietly when auto-sync is off, and logs and skips when Calendar is not connected.
 */
export async function syncCalendarEvents(db: Db, force = false): Promise<SyncResult> {
  return (await refreshCalendar(db, force)).result;
}

/** Only the current, fully successful read can authorize automatic reminders. */
export async function refreshCalendar(db: Db, force = false) {
  await ensureSeeded(db);
  const empty: SyncResult = { created: 0, updated: 0, deleted: 0, total: 0, skippedByFilter: 0 };
  const held = { result: empty, eligibleIds: new Set<string>() };
  const settings = await getSettings(db);
  if (!settings || (!force && !settings.calendarSyncEnabled)) return held;

  const calendar = force ? await client(db) : await provider(db);
  if (!calendar) {
    log(`${NOT_CONNECTED}; calendar sync skipped`, 'calendar-sync');
    return held;
  }

  const { calendars, missing, matches } = await calendarScope(calendar, settings);
  const calendarIds = calendars.map(c => c.id);
  if (!calendarIds.length) {
    empty.partial = true;
    return held;
  }
  const eligibleIds = new Set<string>();
  const timezone = settings.defaultTimezone || 'America/New_York';
  const start = now();
  const futureDate = new Date(start.getTime() + (settings.syncWindowDays || 14) * 24 * 60 * 60 * 1000);
  const result: SyncResult = { ...empty };

  const stored = await db.select().from(smsEvents).where(isNotNull(smsEvents.calendarEventId));
  const byCalendarId = new Map<string, SmsEvent>(stored.map((e) => [e.calendarEventId!, e]));
  const seenCalendarEventIds = new Set<string>();
  const excludedIds = new Set<string>();
  let partial = missing;
  const visits = (await mayLinkAttendees(db).catch(() => false)) ? new Map<string, GuestCheck>() : null;

  for (const { id: calendarId, summary: calendarName } of calendars) {
    try {
      for await (const gcalEvents of eventPages(calendar, calendarId, start, futureDate)) {
        result.total += gcalEvents.length;
        for (const gcalEvent of gcalEvents) {
          if (!gcalEvent.id) continue;
          const existing = byCalendarId.get(gcalEvent.id);
          if (excludedInvite(gcalEvent, calendarId, calendarName)) excludedIds.add(gcalEvent.id);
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
          seenCalendarEventIds.add(gcalEvent.id);
          if (excluded && existing) eligibleIds.delete(existing.id);
          if (cancelled(gcalEvent) || !gcalEvent.summary) continue;
          if (!matches(gcalEvent.description)) {
            result.skippedByFilter++;
            continue;
          }

          const eventStart = when(gcalEvent.start, timezone);
          if (!eventStart || !Number.isFinite(eventStart.getTime())) continue;
          const eventEnd = when(gcalEvent.end, timezone);
          const title = gcalEvent.summary || '';
          const description = gcalEvent.description || '';
          const location = gcalEvent.location || '';
          const parsed = parseEvent(title, description);
          if (visits && !excluded && gcalEvent.start?.dateTime && gcalEvent.attendees?.length &&
              (parsed.eventType === 'consultation' || /\bconsult(?:ation)?\b/i.test(title))) {
            visits.set(gcalEvent.id, { calendarId, guests: gcalEvent.attendees });
          }

          if (existing) {
            if (!excluded && gcalEvent.start?.dateTime) eligibleIds.add(existing.id);
            const existingEndTime = existing.eventEnd ? new Date(existing.eventEnd).getTime() : null;
            const newEndTime = eventEnd ? eventEnd.getTime() : null;
            const timeChanged = new Date(existing.eventStart).getTime() !== eventStart.getTime();
            const needsUpdate =
              existing.rawTitle !== title ||
              existing.rawDescription !== (description || null) ||
              existing.rawLocation !== (location || null) ||
              timeChanged ||
              existingEndTime !== newEndTime;
            if (needsUpdate) {
              let status = existing.status;
              if (timeChanged && ['sent', 'confirmed', 'scheduled', 'error', 'reschedule_requested'].includes(existing.status)) {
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
            if (!excluded && gcalEvent.start?.dateTime) eligibleIds.add(row!.id);
            result.created++;
          }
        }
      }
    } catch (err) {
      partial = true;
      log(`Failed to sync calendar ${calendarId}: ${err instanceof Error ? err.message : String(err)}`, 'calendar-sync');
    }
  }

  if (partial) {
    log('Incomplete calendar refresh. Calendar reminders and cleanup held.', 'calendar-sync');
    result.partial = true;
    return { result, eligibleIds: held.eligibleIds };
  }

  // Missing means removed only inside a fully read calendar and time range.
  // Never erase a reminder's message history to reconcile a calendar deletion.
  const removed = stored.filter(event =>
    event.calendarId && calendarIds.includes(event.calendarId) &&
    event.eventStart >= start && event.eventStart < futureDate &&
    !seenCalendarEventIds.has(event.calendarEventId!) &&
    !['sent', 'confirmed', 'skipped', 'opted_out'].includes(event.status)
  ).map(event => event.id);
  if (removed.length) {
    const deleted = await db.delete(smsEvents).where(and(
      inArray(smsEvents.id, removed),
      notExists(db.select().from(smsMessages).where(eq(smsMessages.eventId, smsEvents.id))),
      notExists(db.select().from(smsInboundMessages).where(eq(smsInboundMessages.matchedEventId, smsEvents.id))),
    )).returning({ id: smsEvents.id });
    result.deleted = deleted.length;
    if (deleted.length < removed.length) {
      await db.update(smsEvents).set({ status: 'skipped', updatedAt: new Date() }).where(inArray(smsEvents.id, removed));
    }
  }

  if (visits) {
    const local = new Map<string, GuestCheck>();
    for (const [id, visit] of visits) {
      const event = byCalendarId.get(id);
      if (event) local.set(event.id, visit);
    }
    // An optional CRM check must never change reminder eligibility or delivery.
    await refreshVisitLinks(db, local, eligibleIds, start).catch(() => log('Inquiry appointment check unavailable.', 'calendar-sync'));
  }
  await updateSettings(db, { lastSyncAt: new Date() });
  log(`Calendar sync complete: ${result.created} created, ${result.updated} updated, ${result.deleted} deleted, ${result.skippedByFilter} filtered out, ${result.total} total from Google Calendar`, 'calendar-sync');
  return { result, eligibleIds };
}
