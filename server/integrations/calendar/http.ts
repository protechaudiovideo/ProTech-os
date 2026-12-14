// The one place ProTech OS reaches Google for calendars (D-44). Every call (sign-in token, refresh, revoke and the
// Calendar API) goes through calendarFetch, so a test hands in one fake and nothing in tests reaches Google.
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const realFetch: FetchLike = (u, i) => fetch(u, { ...i, signal: i?.signal ?? AbortSignal.timeout(30_000) });
let fetchImpl: FetchLike = realFetch;
const onReset: Array<() => void> = [];

/** Tests hand in a fake (null puts the real fetch back). Cached service-account tokens are dropped too. */
export function setCalendarFetch(f: FetchLike | null) {
  fetchImpl = f ?? realFetch;
  for (const h of onReset) h();
}

export function onCalendarFetchReset(h: () => void) {
  onReset.push(h);
}

export const calendarFetch: FetchLike = (u, i) => fetchImpl(u, i);

export const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

/**
 * What the admin connection asks Google for: read every calendar, and create / change events. The events scope is
 * used only by the existing booking writes, which still need the Google Calendar switch AND OUTBOUND_ENABLED=true.
 */
export const CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
] as const;

export class GoogleCalendarError extends Error {
  constructor(message: string, public status: number | null = null, public reconnect = false) {
    super(message);
  }
}
