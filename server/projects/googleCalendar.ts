// Client details from Google Calendar (the app's Replit google-calendar connector; PRJ-021..023).
// Searches the calendar for a meeting matching a client/project name and extracts the client's address, phone and
// email from the event description. ProTech OS reads the one Google Calendar connected in Admin → Integrations
// (D-44) through the calendar service (server/integrations/calendar): the calendars ticked there, read-only.
import { getDb } from "../db";
import { calendarConnected as connected, listCalendars, listEventsPage, NOT_CONNECTED_MESSAGE } from "../integrations/calendar";

/** True when a Google Calendar is connected for ProTech OS; the sync route says so instead of "no match". */
export async function calendarConnected(): Promise<boolean> {
  return connected(getDb());
}

export const CALENDAR_NOT_CONNECTED = NOT_CONNECTED_MESSAGE;

interface CalendarEvent {
  id: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: { dateTime?: string; date?: string };
}

export interface ClientInfo {
  clientName?: string;
  address?: string;
  phone?: string;
  email?: string;
  eventTitle?: string;
  eventDate?: string;
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"');
}

// Token-overlap score between two names (same approach as package matching)
function nameMatchScore(a: string, b: string): number {
  const tokenize = (s: string) =>
    s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(t => t.length > 1);
  const aTokens = tokenize(a);
  const bTokens = new Set(tokenize(b));
  if (aTokens.length === 0 || bTokens.size === 0) return 0;
  const overlap = aTokens.filter(t => bTokens.has(t)).length;
  return overlap / aTokens.length;
}

function isUrlLike(s: string): boolean {
  const t = s.trim();
  // URLs, bare domains, or virtual-meeting locations are not physical addresses
  return /https?:\/\/|www\.|zoom\.us|meet\.google/i.test(t)
    || /^[a-z0-9.-]+\.(com|org|net|io|us|co)(\/\S*)?$/i.test(t);
}

export function parseClientInfoFromText(text: string, location?: string): Omit<ClientInfo, "clientName" | "eventTitle" | "eventDate"> {
  const plain = stripHtml(text || "");
  const lines = plain.split("\n").map(l => l.trim()).filter(Boolean);

  const info: { address?: string; phone?: string; email?: string } = {};

  // Email
  const emailMatch = plain.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  if (emailMatch) info.email = emailMatch[0];

  // Phone: US-style numbers (with optional country code)
  const phoneMatch = plain.match(/(\+?1[\s.-]?)?(\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}/);
  if (phoneMatch) info.phone = phoneMatch[0].trim();

  // Address: prefer a line labeled "address", else a line that looks like a street address
  for (const line of lines) {
    const labeled = line.match(/^address\s*[:\-]\s*(.+)$/i);
    if (labeled) {
      info.address = labeled[1].trim();
      break;
    }
  }
  if (!info.address) {
    const streetLine = lines.find(l =>
      /^\d+\s+[A-Za-z0-9.\s]+(street|st|avenue|ave|road|rd|drive|dr|lane|ln|boulevard|blvd|court|ct|circle|cir|way|place|pl|pike|trail|trl|terrace|ter)\b/i.test(l)
      && !/@/.test(l)
    );
    if (streetLine) info.address = streetLine;
  }
  if (!info.address && location && !isUrlLike(location)) {
    info.address = location.trim();
  }
  if (info.address && isUrlLike(info.address)) {
    delete info.address;
  }

  return info;
}

// Search the connected calendars for events matching the given client/project name.
// Returns extracted client info from the best-matching event, or null.
export async function findClientInfoInCalendar(searchName: string): Promise<ClientInfo | null> {
  if (!searchName?.trim()) return null;

  // Search events from 1 year back to 3 months ahead
  const timeMin = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();
  const timeMax = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();

  // The app searched only its account's primary calendar (ProTech - Audio & Video); ProTech OS searches the
  // calendars ticked in Admin → Integrations.
  const db = getDb();
  const calendarIds = (await listCalendars(db)).map((c) => c.id);

  let best: { event: CalendarEvent; score: number } | null = null;

  for (const calId of calendarIds) {
    let items: CalendarEvent[];
    try {
      items = (await listEventsPage(db, { calendarId: calId, q: searchName, timeMin, timeMax, maxResults: 50 })).items as CalendarEvent[];
    } catch (e) {
      // Skip calendars we can't read
      continue;
    }
    for (const event of items) {
      if (!event.description && !event.location) continue;
      const score = nameMatchScore(searchName, `${event.summary || ""} ${event.description || ""}`);
      if (score > 0 && (!best || score > best.score)) {
        best = { event, score };
      }
    }
  }

  if (!best) return null;

  const { event } = best;
  const parsed = parseClientInfoFromText(event.description || "", event.location);
  if (!parsed.address && !parsed.phone && !parsed.email) return null;

  return {
    ...parsed,
    eventTitle: event.summary,
    eventDate: event.start?.dateTime || event.start?.date,
  };
}
