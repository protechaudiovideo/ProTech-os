// Per-user Google Calendar (the app's server/google-calendar.ts).
// ProTech OS: Google Calendar is not connected for ProTech OS yet (Q9; the same as the Projects module's
// calendar lookup, server/projects/googleCalendar.ts). Until ProTech's own Google OAuth app is set up for
// calendars, nothing here calls Google: the calendar page, the Settings card and the 7 AM digest say so.
// The app's event filters for the digest are kept unchanged (and tested) for when it is connected. When it
// is, the OAuth request must also ask for the email scope (audit A-TCK-23), see CALENDAR_SCOPES.
import { storage } from "./storage";

export const CALENDAR_NOT_CONNECTED = "Google Calendar is not connected in ProTech OS yet.";

/** The app asked only for calendar.readonly but then read the account email (audit A-TCK-23). */
export const CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/userinfo.email",
];

/** False until Google Calendar is connected for ProTech OS. */
export const calendarConnected = false;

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

export async function getTodayEventsForUser(_userId: string, _onlyCalendarMatching?: string | string[]): Promise<CalendarEvent[]> {
  throw new Error(CALENDAR_NOT_CONNECTED);
}

export async function isUserCalendarConnected(_userId: string): Promise<{ connected: boolean; email?: string; available: boolean; message: string }> {
  return { connected: false, available: calendarConnected, message: CALENDAR_NOT_CONNECTED };
}

export async function disconnectUserCalendar(userId: string): Promise<boolean> {
  return storage.deleteUserCalendarCredentials(userId);
}
