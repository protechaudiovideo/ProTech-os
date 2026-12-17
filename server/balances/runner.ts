// One reader run for one site (D-33): the unit of work of the balances-<site> jobs, Refresh All and Run now.
//
// What makes it reliable where the Replit app was not:
//  - a database lease per site, shared with payments, so two browser jobs never overlap (A-BAL-03, A-BAL-06);
//  - the last good numbers are kept when a run fails; the card shows the failure next to them (A-BAL-09);
//  - a saved login is only dropped when the site refused it, never for a timeout or an outage (A-BAL-05), and a
//    session that expires part-way through is replaced by one fresh login in the same run;
//  - every failure ends as one reason from a fixed list, with the step it reached and a short redacted diagnostic;
//  - logins are counted per site per day and stop before an account could be locked; a refused login or a
//    verification code page pauses automatic runs and tells Ben;
//  - each run is capped well inside Vercel's 300-second limit.
import { randomBytes } from 'node:crypto';
import { and, eq, inArray, isNull, lt } from 'drizzle-orm';
import { balancePayments, balanceRuns, balanceSites } from '@shared/schema';
import { SITE_NAMES, type RunView, type SiteData, type SiteId } from '@shared/balances/types';
import type { Db } from '../db';
import { getStorage } from '../platform/files';
import { launchBrowser, Portal, type SavedSession } from './browser';
import { JITTER_MS, MAX_RETRIES_PER_SLOT, RETRY_AFTER_MS, RUN_BUDGET_MS, SITE_LEASE_SECONDS, SLOT_MS, credentialsFingerprint, type Credentials, nextLocalMidnight } from './config';
import { partnerUsesGmail } from './config';
import { partnerDue, runPartnerLedger } from './partner-sync';
import { credentialsFor } from './credentials';
import { ReaderError, SessionExpired, classify, redact } from './errors';
import { notifyBalanceChange, notifyNeedsAttention } from './notify';
import { readOrigin } from './readers/origin';
import { readSnapAv } from './readers/snapav';
import { readSnapOne } from './readers/snapone';
import type { Reader, ReaderContext } from './readers/types';
import { acquireLease, clearSession, confirmLogin, countLoginAttempt, getSite, loadSession, releaseLease, runView, saveSession } from './store';

export const READERS: Record<SiteId, Reader> = { snapav: readSnapAv, snapone: readSnapOne, origin: readOrigin };

export type Trigger = 'schedule' | 'retry' | 'refresh' | 'manual';
const RETRYABLE = new Set(['site_unavailable', 'page_changed']);

export interface RunOutcome {
  status: 'ok' | 'error' | 'skipped' | 'busy';
  detail: string;
  run: RunView | null;
}

function logFor(site: SiteId, runId: string) {
  return (msg: string) => console.log(`[balances] ${site} run ${runId.slice(0, 8)}: ${msg}`);
}

/** Should an automatic (scheduled or retry) run happen now? Refresh All and Run now don't ask. */
export async function dueTrigger(db: Db, site: SiteId, now = new Date()): Promise<Trigger | null> {
  const s = await getSite(db, site);
  if (site === 'snapone' && partnerUsesGmail()) {
    if (await partnerDue(db, now)) return 'schedule';
    return s.queuedAt ? 'refresh' : null;
  }
  if (s.queuedAt) return 'refresh';
  if (!s.nextDueAt || s.nextDueAt <= now) return 'schedule';
  const retryable = s.lastStatus === 'error' && RETRYABLE.has(s.lastReason ?? '');
  if (retryable && s.retriesInSlot < MAX_RETRIES_PER_SLOT && s.lastAttemptAt && now.getTime() - s.lastAttemptAt.getTime() >= RETRY_AFTER_MS) return 'retry';
  return null;
}

/** Why automatic runs are paused, if they are. Run now (manual) passes everything but the daily login limit. */
async function holdReason(db: Db, site: SiteId, trigger: Trigger, now: Date, creds: Credentials): Promise<string | null> {
  const s = await getSite(db, site);
  if (s.hold === 'login_limit') {
    if (s.holdUntil && s.holdUntil > now) return 'Paused until tomorrow: daily login limit reached.';
    await db.update(balanceSites).set({ hold: null, holdUntil: null }).where(eq(balanceSites.id, site));
    return null;
  }
  if (s.hold === 'login_refused') {
    if (s.holdCredentials && credentialsFingerprint(creds) !== s.holdCredentials) {
      // New credentials: try again.
      await db.update(balanceSites).set({ hold: null, holdCredentials: null }).where(eq(balanceSites.id, site));
      return null;
    }
    return trigger === 'manual' ? null : 'Paused: the site refused the login. Press Run now after checking the login settings.';
  }
  if (s.hold === 'verification_needed') return trigger === 'manual' ? null : 'Paused: the site asked for a verification code. Press Run now once it is cleared.';
  return null;
}

async function saveScreenshot(site: SiteId, runId: string, png: Buffer | null): Promise<string | null> {
  if (!png) return null;
  const key = `balances/diagnostics/${site}/${runId}.png`;
  try {
    await getStorage().put(key, png, 'image/png');
    return key;
  } catch {
    return null;
  }
}

/** After a good refresh: a live payment's block on its invoices is lifted once a refresh that started after it
 *  finished shows them (still open or gone). A confirmed payment stays blocked while its invoices still show open. */
async function clearPaymentBlocks(db: Db, site: SiteId, runStartedAt: Date, data: SiteData) {
  const open = new Set(data.invoices.map((i) => i.invoiceNumber));
  const pending = await db
    .select()
    .from(balancePayments)
    .where(and(eq(balancePayments.siteId, site), eq(balancePayments.dryRun, false), isNull(balancePayments.clearedAt), inArray(balancePayments.status, ['ok', 'ambiguous', 'already_paid', 'running']), lt(balancePayments.createdAt, runStartedAt)));
  for (const p of pending) {
    const finished = p.finishedAt ?? (p.createdAt.getTime() + SITE_LEASE_SECONDS * 1000 < runStartedAt.getTime() ? p.createdAt : null);
    if (!finished || finished > runStartedAt) continue;
    const stillOpen = p.invoiceNumbers.some((n) => open.has(n));
    const confirmedRecently = p.status === 'ok' && stillOpen && Date.now() - finished.getTime() < 7 * 864e5;
    if (confirmedRecently) continue;
    await db.update(balancePayments).set({ clearedAt: new Date(), status: p.status === 'running' ? 'ambiguous' : p.status }).where(eq(balancePayments.id, p.id));
  }
}

export interface RunOptions {
  trigger: Trigger;
  userId?: string | null;
  testLogin?: boolean;
  syncMail?: boolean;
  portalCheck?: import('@shared/balances/types').PortalCheck;
}

export async function runSite(db: Db, site: SiteId, opts: RunOptions): Promise<RunOutcome> {
  const owner = randomBytes(8).toString('hex');
  if (!(await acquireLease(db, site, 'run', owner))) return { status: 'busy', detail: `${SITE_NAMES[site]} is already being read or paid; try again in a minute.`, run: null };

  try {
    if (site === 'snapone' && partnerUsesGmail()) return await runPartnerLedger(db, opts, owner);
    return await runUnderLease(db, site, opts);
  } finally {
    await releaseLease(db, site, owner);
  }
}

async function runUnderLease(db: Db, site: SiteId, opts: RunOptions): Promise<RunOutcome> {
  const now = new Date();
  const automatic = opts.trigger === 'schedule' || opts.trigger === 'retry';
  const creds = await credentialsFor(db, site);

  if (!creds) {
    const message = `Set the login in Settings → Finance → Vendor Credentials or check ${site.toUpperCase()}_USERNAME and ${site.toUpperCase()}_PASSWORD in Vercel.`;
    const [run] = await db
      .insert(balanceRuns)
      .values({ siteId: site, trigger: opts.trigger, outcome: 'error', reason: 'not_configured', message, finishedAt: now, durationMs: 0, startedBy: opts.userId ?? null })
      .returning();
    await db
      .update(balanceSites)
      .set({ lastStatus: 'error', lastReason: 'not_configured', lastMessage: message, lastRunId: run!.id, lastAttemptAt: now, queuedAt: null, ...(opts.trigger === 'schedule' ? { lastScheduledAt: now, nextDueAt: new Date(now.getTime() + SLOT_MS) } : {}), updatedAt: now })
      .where(eq(balanceSites.id, site));
    return { status: 'error', detail: message, run: runView(run!) };
  }

  const held = await holdReason(db, site, opts.trigger, now, creds);
  if (held) {
    // Refresh All still clears its queue mark, so the page stops waiting.
    await db.update(balanceSites).set({ queuedAt: null, ...(opts.trigger === 'schedule' ? { lastScheduledAt: now, nextDueAt: new Date(now.getTime() + SLOT_MS) } : {}) }).where(eq(balanceSites.id, site));
    if (automatic) return { status: 'skipped', detail: held, run: null };
    const [run] = await db
      .insert(balanceRuns)
      .values({ siteId: site, trigger: opts.trigger, outcome: 'skipped', reason: null, message: held, finishedAt: now, durationMs: 0, startedBy: opts.userId ?? null })
      .returning();
    return { status: 'skipped', detail: held, run: runView(run!) };
  }

  const [run] = await db.insert(balanceRuns).values({ siteId: site, trigger: opts.trigger, startedBy: opts.userId ?? null }).returning();
  const runId = run!.id;
  const log = logFor(site, runId);
  const jitter = Math.round((Math.random() * 2 - 1) * JITTER_MS);
  const s0 = await getSite(db, site);
  await db
    .update(balanceSites)
    .set({
      lastAttemptAt: now,
      queuedAt: null,
      ...(opts.trigger === 'schedule' ? { lastScheduledAt: now, nextDueAt: new Date(now.getTime() + SLOT_MS + jitter), retriesInSlot: 0 } : {}),
      ...(opts.trigger === 'retry' ? { retriesInSlot: s0.retriesInSlot + 1 } : {}),
      updatedAt: now,
    })
    .where(eq(balanceSites.id, site));
  log(`started (${opts.trigger})`);

  const saved = opts.testLogin ? null : await loadSession(db, site);
  let usedSavedSession = Boolean(saved);
  let loggedIn = false;
  let portal: Portal | null = null;
  let browser: Awaited<ReturnType<typeof launchBrowser>> | null = null;
  let budgetHit = false;
  const budget = setTimeout(() => {
    budgetHit = true;
    log('time budget reached; closing the browser');
    void browser?.close().catch(() => undefined);
  }, RUN_BUDGET_MS);

  const attempt = async (session: SavedSession | null): Promise<SiteData> => {
    portal = await Portal.open(browser!, { site, session, log });
    const ctx: ReaderContext = {
      portal,
      credentials: creds,
      hasSession: Boolean(session),
      log,
      beforeLogin: () => countLoginAttempt(db, site),
      loginConfirmed: () => {
        loggedIn = true;
        void confirmLogin(db, site).catch(() => undefined);
      },
    };
    return READERS[site](ctx);
  };

  let data: SiteData | null = null;
  let failure: ReturnType<typeof classify> | null = null;
  let step: string | null = null;
  let urlPath: string | null = null;
  let screenshotKey: string | null = null;
  try {
    browser = await launchBrowser();
    try {
      data = await attempt(saved?.session ?? null);
    } catch (err) {
      if (!(err instanceof SessionExpired) || budgetHit) throw err;
      // The site asked to log in again part-way through: one fresh start with a new login.
      log(`session expired at "${err.where}"; starting again with a fresh login`);
      await portal!.close();
      usedSavedSession = false;
      data = await attempt(null);
    }
  } catch (err) {
    failure = budgetHit ? { reason: 'site_unavailable', message: 'The run took too long and was stopped.', selector: null } : classify(err);
    step = (portal as Portal | null)?.currentStep ?? null;
    urlPath = (portal as Portal | null)?.urlPath() ?? null;
    if (!opts.testLogin && (failure.reason === 'page_changed' || failure.reason === 'verification_needed')) {
      screenshotKey = await saveScreenshot(site, runId, (await (portal as Portal | null)?.screenshot()) ?? null);
    }
  }

  const finished = new Date();
  const durationMs = finished.getTime() - now.getTime();
  try {
    if (data) {
      const session = await (portal as Portal | null)?.capture(saved?.session ?? null).catch(() => null);
      if (session) await saveSession(db, site, session);
      await db
        .update(balanceSites)
        .set({ data, fetchedAt: finished, lastStatus: 'ok', lastReason: 'ok', lastMessage: null, lastRunId: runId, hold: null, holdUntil: null, holdCredentials: null, retriesInSlot: 0, updatedAt: finished })
        .where(eq(balanceSites.id, site));
      const [done] = await db
        .update(balanceRuns)
        .set({ outcome: 'ok', reason: 'ok', finishedAt: finished, durationMs, usedSavedSession, loggedIn, step: (portal as Portal | null)?.currentStep ?? null })
        .where(eq(balanceRuns.id, runId))
        .returning();
      log(`finished ok in ${durationMs} ms (${usedSavedSession && !loggedIn ? 'saved login' : 'logged in'})`);
      if (!opts.testLogin) await clearPaymentBlocks(db, site, now, data);
      await notifyBalanceChange(db, site, data, automatic ? 'scheduled' : 'manual');
      return { status: 'ok', detail: `${SITE_NAMES[site]} read in ${Math.round(durationMs / 1000)} s.`, run: runView(done!) };
    }

    const f = failure!;
    const message = redact(f.message.replaceAll(creds.password, '[hidden]').replaceAll(creds.username, '[hidden]')).slice(0, 300);
    const diagnostic = { step, urlPath, selector: f.selector, detail: message, screenshotKey };
    const holdSet =
      f.reason === 'login_refused'
        ? { hold: 'login_refused', holdUntil: null, holdCredentials: credentialsFingerprint(creds) }
        : f.reason === 'verification_needed'
          ? { hold: 'verification_needed', holdUntil: null, holdCredentials: null }
          : f.reason === 'login_limit'
            ? { hold: 'login_limit', holdUntil: nextLocalMidnight(finished), holdCredentials: null }
            : {};
    await db
      .update(balanceSites)
      .set({ lastStatus: 'error', lastReason: f.reason, lastMessage: message, lastRunId: runId, ...holdSet, updatedAt: finished })
      .where(eq(balanceSites.id, site));
    // A refused or challenged login means the saved session is no good; anything else keeps it (A-BAL-05).
    if (f.reason === 'login_refused' || f.reason === 'verification_needed') {
      if (saved) await clearSession(db, site, saved.version);
      else if (opts.testLogin && s0.sessionSealed) await clearSession(db, site, s0.sessionVersion);
    }
    const [done] = await db
      .update(balanceRuns)
      .set({ outcome: 'error', reason: f.reason, message, step, diagnostic, finishedAt: finished, durationMs, usedSavedSession, loggedIn })
      .where(eq(balanceRuns.id, runId))
      .returning();
    log(`failed at "${step ?? 'start'}" (${f.reason})${f.selector ? ` missing ${f.selector}` : ''} on ${urlPath || '-'} after ${durationMs} ms`);
    if (f.reason === 'login_refused' || f.reason === 'verification_needed') await notifyNeedsAttention(db, site, f.reason, message);
    return { status: 'error', detail: `${SITE_NAMES[site]}: ${message}`, run: runView(done!) };
  } finally {
    clearTimeout(budget);
    await (portal as Portal | null)?.close();
    await (browser as Awaited<ReturnType<typeof launchBrowser>> | null)?.close().catch(() => undefined);
  }
}

export { ReaderError };
