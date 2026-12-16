// A reader failure always ends as one reason from the fixed list (D-33), with the step it reached and, for
// "page changed", the element that was missing. Messages are short and never carry page text, passwords,
// cookies or card details.
import type { SiteReason } from '@shared/balances/types';

export class ReaderError extends Error {
  constructor(
    public reason: Exclude<SiteReason, 'ok'>,
    message: string,
    public selector: string | null = null,
  ) {
    super(message);
    this.name = 'ReaderError';
  }
}

/** The site asked for the login form again part-way through (session expired mid-run). */
export class SessionExpired extends Error {
  constructor(public where: string) {
    super(`The site asked to log in again (${where}).`);
    this.name = 'SessionExpired';
  }
}

/** Turns any error from a run into a reason and a short message. */
export function classify(err: unknown): { reason: Exclude<SiteReason, 'ok'>; message: string; selector: string | null } {
  if (err instanceof ReaderError) return { reason: err.reason, message: err.message, selector: err.selector };
  if (err instanceof SessionExpired) return { reason: 'site_unavailable', message: err.message, selector: null };
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err);
  if (name === 'TimeoutError' || /timeout|timed out/i.test(msg)) return { reason: 'site_unavailable', message: 'The site did not answer in time.', selector: null };
  if (/net::ERR_|ECONNREFUSED|ENOTFOUND|ECONNRESET|EAI_AGAIN/.test(msg)) {
    const code = /net::ERR_[A-Z_]+|ECONNREFUSED|ENOTFOUND|ECONNRESET|EAI_AGAIN/.exec(msg)?.[0] ?? 'network error';
    return { reason: 'site_unavailable', message: `The site could not be reached (${code}).`, selector: null };
  }
  if (/Target closed|Session closed|Protocol error|browser has disconnected|Connection closed/i.test(msg)) {
    return { reason: 'site_unavailable', message: 'The browser stopped before the run finished (time limit or crash).', selector: null };
  }
  if (/Failed to launch|Could not find (Chrome|Chromium|expected browser)|executable|spawn |ETXTBSY|EACCES|ENOEXEC/i.test(msg)) {
    return { reason: 'site_unavailable', message: 'The browser could not start on the server.', selector: null };
  }
  return { reason: 'page_changed', message: `Unexpected page state: ${redact(msg).slice(0, 160)}`, selector: null };
}

/** Removes things that must never be stored or logged: long digit runs (card / account numbers), emails, URLs'
 *  query strings. */
export function redact(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/g, '$1?…')
    .replace(/\b\d[\d -]{6,}\d\b/g, '[number]');
}
