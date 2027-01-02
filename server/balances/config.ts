// Account Balances settings: the three distributor sites, their login settings, and the switches.
//
// These environment values are fallbacks for sites without an admin-saved login.
import { createHash } from 'node:crypto';
import { env, outboundEnabled } from '../env';
import type { SiteId } from '@shared/balances/types';

export interface SiteConfig {
  id: SiteId;
  name: string;
  /** The real site. Tests point the readers at the fake portals instead (testBaseUrl). */
  origin: string;
  usernameVar: string;
  passwordVar: string;
  /** Origin's SuiteCommerce pages need their images to finish loading (BAL-011). */
  blockHeavyResources: boolean;
}

export const SITES: Record<SiteId, SiteConfig> = {
  snapav: { id: 'snapav', name: 'Snap AV', origin: 'https://www.snapav.com', usernameVar: 'SNAPAV_USERNAME', passwordVar: 'SNAPAV_PASSWORD', blockHeavyResources: true },
  snapone: { id: 'snapone', name: 'Snap One Partner Store', origin: 'https://www.snaponepartnerstore.com', usernameVar: 'SNAPONE_USERNAME', passwordVar: 'SNAPONE_PASSWORD', blockHeavyResources: true },
  origin: { id: 'origin', name: 'Origin Acoustics', origin: 'https://www.originacoustics.net', usernameVar: 'ORIGIN_USERNAME', passwordVar: 'ORIGIN_PASSWORD', blockHeavyResources: false },
};

/**
 * Where the readers go. Only a test run (NODE_ENV=test) may point them elsewhere, with BALANCES_TEST_PORTALS_URL
 * (the fake portals the test server serves); everywhere else they always go to the real sites.
 */
export function siteBaseUrl(site: SiteId): string {
  const testBase = process.env.BALANCES_TEST_PORTALS_URL;
  if (testBase && env().NODE_ENV === 'test') return `${testBase.replace(/\/$/, '')}/${site}`;
  return SITES[site].origin;
}

export interface Credentials {
  username: string;
  password: string;
}

export function environmentCredentials(site: SiteId): Credentials | null {
  const c = SITES[site];
  const username = process.env[c.usernameVar]?.trim();
  const password = process.env[c.passwordVar];
  if (!username || !password) return null;
  return { username, password };
}

/** A fingerprint of the login in use (never the login itself), so new credentials lift a "login refused" hold. */
export function credentialsFingerprint(c: Credentials): string {
  return createHash('sha256').update(`${c.username}\u0000${c.password}`).digest('hex');
}

/** Real payment submission needs both switches (D-33); without them only the dry run ("Validate") runs. */
export function paymentsLive(): boolean {
  return !partnerUsesGmail() && outboundEnabled() && env().BALANCES_PAYMENTS_ENABLED === 'true';
}

/**
 * Timing: human-like pauses and page timeouts. Tests shrink them with BALANCES_TEST_TIME_SCALE (test runs only),
 * so a run against the local fake portals takes seconds, not minutes.
 */
export function timeScale(): number {
  const raw = Number(process.env.BALANCES_TEST_TIME_SCALE);
  if (env().NODE_ENV === 'test' && Number.isFinite(raw) && raw > 0) return raw;
  return 1;
}

/** Lease per site: a run must finish well inside Vercel's 300-second limit. */
export const SITE_LEASE_SECONDS = 280;
/** Hard stop for one reader run (the browser is closed after this). */
export const RUN_BUDGET_MS = 240_000;
/** Lock-out protection: at most this many logins that did not end logged in, per site per day. */
export const MAX_FAILED_LOGINS_PER_DAY = 3;
/** And at most this many logins of any kind per site per day (one per 3-hour slot). */
export const MAX_LOGINS_PER_DAY = 8;
/** BAL-008 / BAL-009: every 3 hours ± 10 minutes, and up to 2 retries inside the slot. */
export const SLOT_MS = 3 * 60 * 60 * 1000;
export const JITTER_MS = 10 * 60 * 1000;
export const MAX_RETRIES_PER_SLOT = 2;
export const RETRY_AFTER_MS = 10 * 60 * 1000;
/** Snap One shows no credit limit; Ben's negotiated line (BAL-021, open question 2). */
export const SNAPONE_CREDIT_LIMIT_CENTS = 35_000_00;
/** Snap One terms (BAL-022, open question 2). */
export const SNAPONE_NET_DAYS = 30;

/** Today's date in New York (yyyy-mm-dd): the login counters reset at local midnight. */
export function localDay(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** The next New York midnight after `now`. */
export function nextLocalMidnight(now = new Date()): Date {
  const today = localDay(now);
  let t = new Date(now.getTime());
  // Step forward an hour at a time until the local date changes, then back to the exact hour boundary.
  for (let i = 0; i < 30 && localDay(t) === today; i++) t = new Date(t.getTime() + 3600_000);
  const minutes = t.getUTCMinutes();
  return new Date(t.getTime() - minutes * 60_000 - t.getUTCSeconds() * 1000 - t.getUTCMilliseconds());
}

/** Local portal fixtures still test the legacy reader. Deployed distributor balance access is Gmail-only. */
export function partnerUsesGmail() {
  return !(env().NODE_ENV === 'test' && process.env.BALANCES_TEST_PORTALS_URL);
}
