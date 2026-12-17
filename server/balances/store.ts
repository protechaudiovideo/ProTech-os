// Database side of Account Balances: site rows, the per-site lease, login counters, sealed sessions and the view
// the pages read. All state is here, never on disk or in memory (A-BAL-03).
import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { balancePayments, balanceRuns, balanceSites, type BalanceRunRow, type BalanceSiteRow } from '@shared/schema';
import { REASON_HELP, REASON_LABELS, SITE_IDS, SITE_NAMES, isSiteId, type BalancesView, type RunView, type SiteData, type SiteId, type SiteReason, type SiteView } from '@shared/balances/types';
import { CONFIRM_OVER_CENTS } from '@shared/balances/sop';
import type { Db } from '../db';
import { sealingConfigured, seal, unseal } from '../lib/seal';
import { MAX_FAILED_LOGINS_PER_DAY, MAX_LOGINS_PER_DAY, SITE_LEASE_SECONDS, localDay, nextLocalMidnight, paymentsLive } from './config';
import { partnerUsesGmail } from './config';
import { partnerSnapshot } from './partner-sync';
import { credentialStatus } from './credentials';
import type { SavedSession } from './browser';
import { ReaderError } from './errors';

export async function ensureSites(db: Db) {
  await db.insert(balanceSites).values(SITE_IDS.map((id) => ({ id }))).onConflictDoNothing();
}

export async function getSite(db: Db, id: SiteId): Promise<BalanceSiteRow> {
  await ensureSites(db);
  const [row] = await db.select().from(balanceSites).where(eq(balanceSites.id, id));
  return row!;
}

/** One browser job per site at a time: reader runs and payments share this lease (A-BAL-06). */
export async function acquireLease(db: Db, id: SiteId, kind: 'run' | 'payment', owner: string, seconds = SITE_LEASE_SECONDS): Promise<boolean> {
  await ensureSites(db);
  const now = new Date();
  const rows = await db
    .update(balanceSites)
    .set({ lockedUntil: new Date(now.getTime() + seconds * 1000), lockedBy: owner, lockKind: kind, lockStartedAt: now, updatedAt: now })
    .where(and(eq(balanceSites.id, id), or(isNull(balanceSites.lockedUntil), lt(balanceSites.lockedUntil, now))))
    .returning({ id: balanceSites.id });
  return rows.length > 0;
}

export async function releaseLease(db: Db, id: SiteId, owner: string) {
  await db
    .update(balanceSites)
    .set({ lockedUntil: null, lockedBy: null, lockKind: null, lockStartedAt: null, updatedAt: new Date() })
    .where(and(eq(balanceSites.id, id), eq(balanceSites.lockedBy, owner)));
}

/**
 * Counts a login before it is submitted. Each login counts as "not confirmed" until the site shows a logged-in
 * page (confirmLogin); at most MAX_FAILED_LOGINS_PER_DAY unconfirmed and MAX_LOGINS_PER_DAY in all, per site per
 * New York day. Over the limit: ReaderError('login_limit') and no form is submitted.
 */
export async function countLoginAttempt(db: Db, id: SiteId, now = new Date()) {
  const today = localDay(now);
  const rows = await db
    .update(balanceSites)
    .set({
      loginDay: today,
      loginAttempts: sql`case when ${balanceSites.loginDay} = ${today} then ${balanceSites.loginAttempts} + 1 else 1 end`,
      failedLogins: sql`case when ${balanceSites.loginDay} = ${today} then ${balanceSites.failedLogins} + 1 else 1 end`,
      updatedAt: now,
    })
    .where(
      and(
        eq(balanceSites.id, id),
        or(
          sql`${balanceSites.loginDay} is distinct from ${today}`,
          and(lt(balanceSites.loginAttempts, MAX_LOGINS_PER_DAY), lt(balanceSites.failedLogins, MAX_FAILED_LOGINS_PER_DAY)),
        ),
      ),
    )
    .returning({ id: balanceSites.id });
  if (!rows.length) {
    const s = await getSite(db, id);
    const why = s.failedLogins >= MAX_FAILED_LOGINS_PER_DAY
      ? `${s.failedLogins} logins today did not succeed`
      : `${s.loginAttempts} logins already today`;
    throw new ReaderError('login_limit', `No login tried: ${why}. To keep the account from being locked, runs start again tomorrow.`);
  }
}

export async function confirmLogin(db: Db, id: SiteId) {
  await db
    .update(balanceSites)
    .set({ failedLogins: sql`greatest(${balanceSites.failedLogins} - 1, 0)` })
    .where(eq(balanceSites.id, id));
}

/** The saved browser session, if one is stored and DATA_ENCRYPTION_KEY can open it. */
export async function loadSession(db: Db, id: SiteId): Promise<{ session: SavedSession; version: number } | null> {
  if (!sealingConfigured()) return null;
  const s = await getSite(db, id);
  if (!s.sessionSealed) return null;
  try {
    const session = unseal<SavedSession | null>(s.sessionSealed, null);
    return session ? { session, version: s.sessionVersion } : null;
  } catch {
    // Sealed with a different key: start fresh.
    return null;
  }
}

/** Saves the session sealed (A-BAL-02). Without DATA_ENCRYPTION_KEY nothing is saved (the page says so). */
export async function saveSession(db: Db, id: SiteId, session: SavedSession) {
  if (!sealingConfigured()) return;
  await db
    .update(balanceSites)
    .set({ sessionSealed: seal(session), sessionSavedAt: new Date(), sessionVersion: sql`${balanceSites.sessionVersion} + 1` })
    .where(eq(balanceSites.id, id));
}

/** Clears the session only if nobody saved a newer one since this run loaded it (A-BAL-05). */
export async function clearSession(db: Db, id: SiteId, version: number) {
  await db
    .update(balanceSites)
    .set({ sessionSealed: null, sessionSavedAt: null, sessionVersion: sql`${balanceSites.sessionVersion} + 1` })
    .where(and(eq(balanceSites.id, id), eq(balanceSites.sessionVersion, version)));
}

export function runView(r: BalanceRunRow): RunView {
  return {
    id: r.id,
    siteId: r.siteId as SiteId,
    trigger: r.trigger,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
    outcome: r.outcome as RunView['outcome'],
    reason: (r.reason as SiteReason | null) ?? null,
    message: r.message,
    step: r.step,
    durationMs: r.durationMs,
    usedSavedSession: r.usedSavedSession,
    loggedIn: r.loggedIn,
    diagnostic: (r.diagnostic as RunView['diagnostic']) ?? null,
  };
}

/** A possibly submitted payment stays blocked until explicitly reconciled, even across refreshes. */
export async function blockedInvoices(db: Db, id: SiteId): Promise<Map<string, { status: string; at: Date }>> {
  const rows = await db
    .select()
    .from(balancePayments)
    .where(and(eq(balancePayments.siteId, id), eq(balancePayments.dryRun, false), isNull(balancePayments.clearedAt), or(eq(balancePayments.submitted, true), inArray(balancePayments.status, ['running', 'ok', 'ambiguous', 'already_paid']))));
  const out = new Map<string, { status: string; at: Date }>();
  const now = Date.now();
  for (const p of rows) {
    // A payment whose server stopped mid-way: unknown only if the submit was clicked.
    if (p.status === 'running' && p.createdAt.getTime() + SITE_LEASE_SECONDS * 1000 < now && !p.submitted) continue;
    for (const n of p.invoiceNumbers) out.set(n, { status: p.status, at: p.finishedAt ?? p.createdAt });
  }
  return out;
}

export async function buildView(db: Db, opts: { manage: boolean }): Promise<BalancesView> {
  await ensureSites(db);
  const rows = await db.select().from(balanceSites);
  const credentials = await credentialStatus(db);
  const now = new Date();
  const sites: SiteView[] = [];
  let lastUpdated: Date | null = null;
  for (const id of SITE_IDS) {
    const s = rows.find((r) => r.id === id)!;
    const leased = Boolean(s.lockedUntil && s.lockedUntil > now);
    const reason = (s.lastReason as SiteReason | null) ?? null;
    let hold: SiteReason | null = null;
    if (s.hold === 'login_limit' && s.holdUntil && s.holdUntil > now) hold = 'login_limit';
    else if (s.hold === 'login_refused' || s.hold === 'verification_needed') hold = s.hold;

    const blocked = await blockedInvoices(db, id);
    const view: SiteView = {
      id,
      name: SITE_NAMES[id],
      status: s.lastStatus === 'ok' ? 'ok' : s.lastStatus === 'error' ? 'error' : 'pending',
      reason,
      reasonLabel: reason ? REASON_LABELS[reason] : null,
      reasonHelp: reason ? REASON_HELP[reason] || null : null,
      message: s.lastMessage,
      data: (s.data as SiteData | null) ?? null,
      fetchedAt: s.fetchedAt?.toISOString() ?? null,
      lastAttemptAt: s.lastAttemptAt?.toISOString() ?? null,
      running: leased && s.lockKind === 'run',
      paying: leased && s.lockKind === 'payment',
      queued: Boolean(s.queuedAt),
      hold,
      configured: credentials.sites.find(site => site.id === id)!.configured,
      payBlocked: [...blocked.keys()],
    };
    if (opts.manage) {
      const [last] = await db.select().from(balanceRuns).where(eq(balanceRuns.siteId, id)).orderBy(desc(balanceRuns.startedAt)).limit(1);
      view.lastRun = last ? runView(last) : null;
    }
    if (id === 'snapone' && partnerUsesGmail()) {
      const { attemptedDay, ...ledger } = await partnerSnapshot(db);
      view.partnerLedger = ledger;
      view.hold = null;
      if (!attemptedDay) {
        Object.assign(view, { lastRun: null, data: null, fetchedAt: null, lastAttemptAt: null,
          status: 'pending', message: null, reason: null, reasonLabel: null, reasonHelp: null });
      } else if (view.status === 'error') {
        view.reasonLabel = 'Gmail sync needs attention';
        view.reasonHelp = ledger.syncError;
      }
    }
    if (view.fetchedAt && s.fetchedAt && (!lastUpdated || s.fetchedAt > lastUpdated)) lastUpdated = s.fetchedAt;
    sites.push(view);
  }
  return {
    lastUpdated: lastUpdated?.toISOString() ?? null,
    sites,
    sessionsSaved: sealingConfigured(),
    paymentsLive: paymentsLive(),
    confirmOverCents: CONFIRM_OVER_CENTS,
  };
}

export async function queueSites(db: Db, ids: readonly SiteId[]) {
  await ensureSites(db);
  await db.update(balanceSites).set({ queuedAt: new Date() }).where(inArray(balanceSites.id, [...ids]));
}

export function parseSiteParam(v: unknown): SiteId | null {
  return isSiteId(v) ? v : null;
}

export { nextLocalMidnight };
