// Google Calendar integration (Replit connector: google-calendar)
// Scans the user's calendars for a meeting matching a client/project name and
// extracts the client's address, phone, and email from the event description.
// ProTech OS: the Replit Google Calendar connector does not exist here yet. Until Google Calendar is
// connected for ProTech OS (docs/attention.md), the lookup reports that clearly instead of calling Google.
/** False until Google Calendar is connected for ProTech OS; the sync route then says so instead of "no match". */
export const calendarConnected = false;

const connectors = {
  async proxy(..._args: unknown[]): Promise<Response> {
    throw new Error("Google Calendar is not connected in ProTech OS yet.");
  },
};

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

async function calendarGet(path: string): Promise<any> {
  const response = await connectors.proxy("google-calendar", `/calendar/v3${path}`, { method: "GET" });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Google Calendar API error ${response.status}: ${body.slice(0, 300)}`);
  }
  return response.json();
}

// Search all calendars for events matching the given client/project name.
// Returns extracted client info from the best-matching event, or null.
export async function findClientInfoInCalendar(searchName: string): Promise<ClientInfo | null> {
  if (!searchName?.trim()) return null;

  // Search events from 1 year back to 3 months ahead
  const timeMin = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();
  const timeMax = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();

  // Only search the primary calendar (ProTech - Audio & Video), per user preference
  const calendarIds: string[] = ["primary"];

  let best: { event: CalendarEvent; score: number } | null = null;

  for (const calId of calendarIds) {
    const params = new URLSearchParams({
      q: searchName,
      singleEvents: "true",
      orderBy: "startTime",
      timeMin,
      timeMax,
      maxResults: "50",
    });
    let data: any;
    try {
      data = await calendarGet(`/calendars/${encodeURIComponent(calId)}/events?${params.toString()}`);
    } catch (e) {
      // Skip calendars we can't read
      continue;
    }
    for (const event of (data.items || []) as CalendarEvent[]) {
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
