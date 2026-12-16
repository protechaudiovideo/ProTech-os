// The one place ProTech OS reaches Google for calendars (D-44). Every call (sign-in token, refresh and the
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
// No event write or account identity scopes are requested.
export const CALENDAR_SCOPES = ['https://www.googleapis.com/auth/calendar.readonly'] as const;

export class GoogleCalendarError extends Error {
  constructor(message: string, public status: number | null = null, public reconnect = false) {
    super(message);
  }
}

/** Never echo a provider response body, token, URL or low-level exception to a module or the admin page. */
export function readError(err: unknown) {
  return err instanceof GoogleCalendarError ? err : new GoogleCalendarError('Google Calendar could not be read. Try again.');
}

export function nextPage(seen: Set<string>, token?: string | null) {
  if (!token) return undefined;
  if (seen.has(token)) throw new GoogleCalendarError('Google Calendar repeated a page. Try again.');
  seen.add(token);
  return token;
}
