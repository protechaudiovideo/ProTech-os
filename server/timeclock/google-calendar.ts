// Google Calendar in Time Clock (the app's server/google-calendar.ts; TCK-043, TCK-044, TCK-156).
// The app had each person connect their own Google Calendar. ProTech OS has one Google Calendar connection, made by
// an admin in Admin → Integrations (D-44), read through the calendar service (server/integrations/calendar):
//  - the 7 AM digest and "Send to Slack" read today's events from it (calendars named "ProTech" or "Vital" among the
//    calendars ticked there, as in the app; all ticked calendars when none has such a name);
//  - the Calendar page shows it to Time Clock admins (it is Ben's calendar, not each worker's);
//  - Settings says "Uses the calendar connected in Admin → Integrations" instead of its own Connect button.
// The app's event filters for the digest are unchanged (and tested).
import { eq, sql } from "drizzle-orm";
import { users } from "@shared/schema/timeclock";
import { zonedMidnight } from "@shared/autosms/format";
import { easternParts } from "@shared/timeclock/payroll-period";
import {
  CALENDAR_SETTINGS_PATH, NOT_CONNECTED_MESSAGE, calendarConnected, getConnection, listCalendars, listEvents,
} from "../integrations/calendar";
import { db } from "./db";

export const CALENDAR_NOT_CONNECTED = NOT_CONNECTED_MESSAGE;

export interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  description?: string;
  location?: string;
  attendees?: string[];
  calendarName?: string;
}

/** What the Settings card and the Calendar page show. */
export async function calendarStatus() {
  const connected = await calendarConnected(db);
  const connection = await getConnection(db);
  return {
    connected,
    email: connection?.googleEmail ?? undefined,
    available: true,
    message: connected ? "Uses the calendar connected in Admin → Integrations." : CALENDAR_NOT_CONNECTED,
    managedIn: CALENDAR_SETTINGS_PATH,
    lastSyncAt: connection?.lastSyncAt ?? null,
    lastError: connection?.lastError ?? null,
  };
}

const matches = (name: string, only?: string | string[]) => {
  if (!only) return true;
  const words = (Array.isArray(only) ? only : [only]).map((w) => w.toLowerCase());
  return words.some((w) => name.toLowerCase().includes(w));
};

/**
 * Events between two times from the connected calendar. With `onlyCalendarMatching`, only calendars whose name
 * contains one of the words (the digest's "ProTech" / "Vital"); when no ticked calendar has such a name, all of them.
 */
export async function getEventsBetween(timeMin: Date, timeMax: Date, onlyCalendarMatching?: string | string[]): Promise<CalendarEvent[]> {
  if (!(await calendarConnected(db))) throw new Error(CALENDAR_NOT_CONNECTED);
  const calendars = await listCalendars(db);
  const named = calendars.filter((c) => matches(c.summary, onlyCalendarMatching));
  const ids = (named.length ? named : calendars).map((c) => c.id);
  const events = await listEvents(db, { timeMin, timeMax }, ids);
  return events
    .filter((e) => e.status !== "cancelled")
    .map((e) => ({
      id: e.id ?? `${e.calendarId}:${e.start.toISOString()}`,
      title: e.title,
      start: e.start.toISOString(),
      end: e.end.toISOString(),
      allDay: e.allDay,
      description: e.description || undefined,
      location: e.location || undefined,
      attendees: e.attendees,
      calendarName: e.calendarName,
    }));
}

/** Today (Eastern) from midnight to midnight. */
export function easternDay(now: Date = new Date()): { start: Date; end: Date; dateKey: string } {
  const p = easternParts(now);
  const start = zonedMidnight(p.dateKey, "America/New_York");
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1)).toISOString().slice(0, 10);
  return { start, end: zonedMidnight(next, "America/New_York"), dateKey: p.dateKey };
}

export async function getTodayEvents(onlyCalendarMatching?: string | string[], now: Date = new Date()): Promise<CalendarEvent[]> {
  const day = easternDay(now);
  return getEventsBetween(day.start, day.end, onlyCalendarMatching);
}

/**
 * The person the digest is about: the Time Clock admin linked to whoever connected the calendar (their guest
 * exclusions apply), else the first Time Clock admin, as the app did.
 */
export async function digestOwner() {
  const connection = await getConnection(db);
  if (connection?.connectedById) {
    const [linked] = await db.select().from(users).where(eq(users.coreUserId, connection.connectedById));
    if (linked) return linked;
  }
  const [admin] = await db.select().from(users).where(eq(users.role, "admin")).orderBy(sql`${users.username} collate "C"`).limit(1);
  return admin ?? null;
}

export function filterEventsByExcludedEmails(events: CalendarEvent[], excludedEmails: string[]): CalendarEvent[] {
  if (!excludedEmails || excludedEmails.length === 0) return events;
  const excludedSet = new Set(excludedEmails.map(e => e.toLowerCase()));
  return events.filter(event => {
    if (!event.attendees || event.attendees.length === 0) return true;
    return !event.attendees.some(email => excludedSet.has(email));
  });
}

export function filterEventsByCompanyDomain(events: CalendarEvent[], adminEmail: string): CalendarEvent[] {
  const adminDomain = adminEmail.split('@')[1]?.toLowerCase();
  if (!adminDomain) return events;
  return events.filter(event => {
    if (!event.attendees || event.attendees.length < 2) return true;
    let companyCount = 0;
    for (const email of event.attendees) {
      const domain = email.split('@')[1]?.toLowerCase();
      if (domain === adminDomain) companyCount++;
      if (companyCount >= 2) return false;
    }
    return true;
  });
}

/** The digest's filters, in the app's order: excluded guests, "install" titles, internal meetings. */
export function filterDigestEvents(events: CalendarEvent[], excludedEmails: string[], googleEmail?: string | null): CalendarEvent[] {
  const filteredByEmail = filterEventsByExcludedEmails(events, excludedEmails);
  const filteredByTitle = filteredByEmail.filter((e) => !/install(ation)?/i.test(e.title || ''));
  return googleEmail ? filterEventsByCompanyDomain(filteredByTitle, googleEmail) : filteredByTitle;
}
