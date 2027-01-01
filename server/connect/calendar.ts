import type { Db } from '../db';
import { listCalendars, listEventsPage, type GoogleEvent } from '../integrations/calendar';
import { ConnectProviderError } from './zoom-fireflies';
import { parseZoomLink } from './zoom-link';

type Invitation = GoogleEvent & {
  organizer?: { email?: string };
  conferenceData?: { entryPoints?: { uri?: string; entryPointType?: string }[] };
  recurringEventId?: string;
  recurrence?: string[];
  attendeesOmitted?: boolean;
};

function originalLink(event: Invitation, expected: string) {
  const points = event.conferenceData?.entryPoints?.filter(p => p.entryPointType === 'video') ?? [];
  if (points.length) return points.length === 1 && points[0]!.uri === expected;
  const links = [event.location, event.description].flatMap(field =>
    (field ?? '').replaceAll('&amp;', '&').match(/https:\/\/[^\s<>"'()]+/g) ?? []);
  const zoom = new Set(links.filter(l => parseZoomLink(l) !== null));
  return zoom.size === 1 && zoom.has(expected);
}

/** Read only selected calendars through the existing service. Single events
 * are expanded there. An iCalUID, recurringEventId or title is not an instance. */
export async function verifyCalendarOccurrence(
  db: Db, owner: string, link: string, id: string, participants: string[], zoomStart?: string,
) {
  const problem = () => new ConnectProviderError(
    'Check this specific invitation, organizer, guests and original link on a selected Google calendar.',
  );
  const start = Date.parse(zoomStart ?? '');
  if (!/^[\w-]{1,256}$/.test(id) || !Number.isFinite(start)) throw problem();
  const allowed = new Set([owner, 'fred@fireflies.ai', ...participants.map(p => p.trim().toLowerCase())]);
  const timeMin = new Date(start - 60_000).toISOString();
  const timeMax = new Date(start + 60_000).toISOString();
  try {
    let matched = false;
    for (const calendar of await listCalendars(db)) {
      let pageToken: string | undefined;
      const seen = new Set<string>();
      do {
        const page = await listEventsPage(db, { calendarId: calendar.id, timeMin, timeMax, pageToken });
        for (const event of page.items as Invitation[]) {
          if (event.id !== id) continue;
          const date = Date.parse(event.start?.dateTime ?? '');
          if (event.recurringEventId === id || event.recurrence?.length || event.status !== 'confirmed' ||
              event.organizer?.email?.toLowerCase() !== owner || event.attendeesOmitted ||
              !Number.isFinite(date) || Math.abs(date - start) >= 60_000 ||
              event.attendees?.some(a => !a.email || !allowed.has(a.email.toLowerCase())) ||
              !originalLink(event, link)) throw problem();
          matched = true;
        }
        pageToken = page.nextPageToken || undefined;
        if (pageToken) {
          if (seen.has(pageToken) || seen.size >= 8) throw problem();
          seen.add(pageToken);
        }
      } while (pageToken);
    }
    if (!matched) throw problem();
  } catch {
    // Do not expose Calendar errors containing calendar IDs or appointment details.
    throw problem();
  }
}
