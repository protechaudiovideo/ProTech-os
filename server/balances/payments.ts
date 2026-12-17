// Paying Snap AV and Origin invoices (BAL-034 – BAL-043), with the guards the app lacked (A-BAL-06, D-33):
//  - real submission only when OUTBOUND_ENABLED=true AND BALANCES_PAYMENTS_ENABLED=true; otherwise only the dry
//    run ("Validate") runs, and the driver's last step re-checks both switches before it could click submit;
//  - over $25,000 selected, nothing runs without Ben's second confirmation (SOP);
//  - one browser job per site (the lease shared with the reader), one live payment per invoice set at a time
//    (idempotency key), and after an unclear result those invoices can't be paid again until reconciliation;
//  - the CVV is used once and never stored or logged.
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, lt, sql } from 'drizzle-orm';
import { balancePayments, balanceSites } from '@shared/schema';
import { formatCents } from '@shared/balances/money';
import { PAYMENT_MAX_AGE_MS } from '@shared/balances/plan';
import { needsBenConfirmation } from '@shared/balances/sop';
import { PAYABLE_SITES, SITE_HOSTS, SITE_NAMES, type PayRequest, type PayResult, type SiteData, type SiteId } from '@shared/balances/types';
import type { Db } from '../db';
import { HttpError } from '../lib/http';
import { launchBrowser, Portal } from './browser';
import { checkApprovedRun } from './approved-run';
import { credentialsFor } from './credentials';
import { paymentsLive, SITE_LEASE_SECONDS } from './config';
import { redact } from './errors';
import { payOrigin } from './pay/origin';
import { paySnapAv } from './pay/snapav';
import { redactCvv, type DriverHooks, type DriverInput, type DriverResult } from './pay/common';
import type { ReaderContext } from './readers/types';
import { acquireLease, blockedInvoices, confirmLogin, countLoginAttempt, getSite, loadSession, releaseLease } from './store';

export const PAYMENTS_OFF_MESSAGE = 'Paying is switched off in ProTech OS: only Validate (a dry run) is possible. Ben switches paying on with OUTBOUND_ENABLED and BALANCES_PAYMENTS_ENABLED.';

export function idempotencyKey(site: SiteId, invoiceNumbers: string[]): string {
  return createHash('sha256').update(`${site}\u0000${[...new Set(invoiceNumbers.map((n) => n.trim()))].sort().join('\u0000')}`).digest('hex');
}

type Driver = (ctx: ReaderContext, input: DriverInput, hooks: DriverHooks) => Promise<DriverResult>;
const DRIVERS: Partial<Record<SiteId, Driver>> = { snapav: paySnapAv, origin: payOrigin };

/** Test hook: lets server tests replace a driver (e.g. one that reports an unclear outcome). */
export function setDriverForTests(site: SiteId, driver: Driver | null) {
  if (process.env.NODE_ENV !== 'test') return;
  if (driver) DRIVERS[site] = driver;
  else DRIVERS[site] = site === 'snapav' ? paySnapAv : payOrigin;
}

export async function payInvoices(db: Db, site: SiteId, req: PayRequest, userId: string): Promise<{ httpStatus: number; result: PayResult; paymentId: string }> {
  if (!PAYABLE_SITES.includes(site)) throw new HttpError(400, `Paying is not available for ${SITE_NAMES[site]}.`);
  const live = !req.dryRun;
  if (live && !paymentsLive()) throw new HttpError(403, PAYMENTS_OFF_MESSAGE, 'payments_off');

  const owner = randomBytes(8).toString('hex');
  if (!(await acquireLease(db, site, 'payment', owner))) {
    throw new HttpError(409, `${SITE_NAMES[site]} is being refreshed or paid right now. Try again in a minute.`, 'busy');
  }
  let paymentId = '';
  try {
    const creds = await credentialsFor(db, site);
    if (!creds) throw new HttpError(400, `${SITE_NAMES[site]} is not configured (login settings missing).`, 'not_configured');
    const s = await getSite(db, site);
    const data = s.data as SiteData | null;
    const age = s.fetchedAt ? Date.now() - s.fetchedAt.getTime() : Infinity;
    if (!data || s.lastStatus !== 'ok' || (live && (s.hold || !Number.isFinite(age) || age < 0 || age > PAYMENT_MAX_AGE_MS))) {
      throw new HttpError(409, 'Refresh this account successfully before paying.', 'refresh_required');
    }
    const numbers = [...new Set(req.invoiceNumbers.map((n) => n.trim()))];
    const open = new Map(data.invoices.map((i) => [i.invoiceNumber, i]));
    const missing = numbers.filter((n) => !open.has(n));
    if (missing.length) throw new HttpError(409, `Invoice ${missing.join(', ')} is not on the latest open-invoice list. Refresh first.`, 'not_open');
    const balances = new Map<string, number>();
    for (const n of numbers) {
      const amount = open.get(n)?.balanceCents;
      if (!amount || !Number.isSafeInteger(amount) || amount <= 0 || data.invoices.filter((i) => i.invoiceNumber === n).length !== 1) {
        throw new HttpError(409, 'Each invoice needs a unique, positive open balance. Refresh and review the invoices.', 'invalid_balance');
      }
      balances.set(n, amount);
    }
    const totalCents = [...balances.values()].reduce((sum, amount) => sum + amount, 0);
    if (live && (req.expectedTotalCents !== totalCents || req.expectedChargeCents === undefined ||
        !Number.isSafeInteger(req.expectedChargeCents) || req.expectedChargeCents < 0 || req.expectedChargeCents > totalCents ||
        (site === 'snapav' && req.expectedChargeCents !== totalCents))) {
      throw new HttpError(409, 'The selected amount has changed or is missing. Refresh and review the payment.', 'amount_changed');
    }
    const cards = data.paymentMethods.filter((c) => c.rawValue === req.walletRawValue);
    if (req.walletRawValue || req.cardLabel || req.cvv || site === 'snapav' || (live && req.expectedChargeCents)) {
      if (cards.length !== 1 || !req.walletRawValue || cards[0]!.label !== req.cardLabel ||
          !/^\d{4}$/.test(cards[0]!.last4) || !req.cardLabel.endsWith(cards[0]!.last4)) {
        throw new HttpError(409, 'The saved card could not be verified. Refresh and choose it again.', 'card_changed');
      }
    }
    if (needsBenConfirmation(totalCents) && !req.confirmOverLimit) {
      throw new HttpError(409, `The selected total is ${formatCents(totalCents)}, over $25,000. Ben must confirm this payment run.`, 'needs_confirmation');
    }
    if (live) {
      const blocked = await blockedInvoices(db, site);
      const hit = numbers.filter((n) => blocked.has(n));
      if (hit.length) {
        throw new HttpError(409, `A payment for invoice ${hit.join(', ')} may already have been submitted. Reconcile it with ${SITE_HOSTS[site]} and your card statement before paying again.`, 'blocked');
      }
    }
    if (req.paymentRunId) await checkApprovedRun(db, site, req);
    // The old worker cannot submit once its lease has expired. Release only abandoned pre-submit attempts.
    if (live) {
      await db.update(balancePayments).set({ status: 'failed', finishedAt: new Date() })
        .where(and(eq(balancePayments.siteId, site), eq(balancePayments.status, 'running'), eq(balancePayments.submitted, false),
          lt(balancePayments.createdAt, new Date(Date.now() - SITE_LEASE_SECONDS * 1000))));
    }
    const key = idempotencyKey(site, numbers);
    let inserted;
    try {
      [inserted] = await db
        .insert(balancePayments)
        .values({ siteId: site, idempotencyKey: key, invoiceNumbers: numbers, totalCents, dryRun: !live, cardLabel: req.cardLabel || null, overLimitConfirmed: Boolean(req.confirmOverLimit), createdBy: userId })
        .returning();
    } catch {
      throw new HttpError(409, 'A payment for these invoices is already running.', 'busy');
    }
    paymentId = inserted!.id;
    const log = (m: string) => console.log(`[balances] ${site} payment ${paymentId.slice(0, 8)}: ${m}`);
    log(`started (${live ? 'live' : 'dry run'}, ${numbers.length} invoice(s), ${formatCents(totalCents)})`);

    const input: DriverInput = {
      invoiceNumbers: numbers, balances, creditMemos: data.creditMemos, totalCents, expectedChargeCents: req.expectedChargeCents,
      walletRawValue: req.walletRawValue, cardLabel: req.cardLabel, cvv: req.cvv, dryRun: !live,
    };
    const hooks: DriverHooks = {
      beforeSubmit: async () => {
        // The last gate before the real submit click.
        if (input.dryRun || !paymentsLive()) throw new Error('Paying is switched off: the payment was stopped before submit.');
        if (req.paymentRunId) await checkApprovedRun(db, site, req);
        const marked = await db.update(balancePayments).set({ submitted: true }).where(and(
          eq(balancePayments.id, paymentId), eq(balancePayments.status, 'running'), eq(balancePayments.submitted, false),
          sql`exists (select 1 from ${balanceSites} where ${balanceSites.id} = ${site}
            and ${balanceSites.lockedBy} = ${owner} and ${balanceSites.lockedUntil} > now())`,
        )).returning({ id: balancePayments.id });
        if (!marked.length) throw new Error('Payment lock expired or the attempt already ran. Check the account before retrying.');
      },
    };

    let result: DriverResult;
    const browser = await launchBrowser().catch(() => null);
    let portal: Portal | null = null;
    try {
      if (!browser) {
        result = { status: 'error', totalChargedCents: null, confirmationNumber: null, creditAppliedCents: null, cardCharged: null, error: 'The browser could not start on the server.', submitted: false };
      } else {
        const saved = await loadSession(db, site);
        portal = await Portal.open(browser, { site, session: saved?.session ?? null, log });
        const ctx: ReaderContext = {
          portal,
          credentials: creds,
          hasSession: Boolean(saved),
          log,
          beforeLogin: () => countLoginAttempt(db, site),
          loginConfirmed: () => void confirmLogin(db, site).catch(() => undefined),
        };
        // Only read-only balance refreshes may persist cookies and browser storage. Never capture payment pages.
        result = await DRIVERS[site]!(ctx, input, hooks);
      }
    } catch (err) {
      // Anything unexpected: the row must not stay "running". Whether the submit happened is in the database.
      const [row] = await db.select({ submitted: balancePayments.submitted }).from(balancePayments).where(eq(balancePayments.id, paymentId));
      const message = redactCvv(err instanceof Error ? err.message : String(err), req.cvv);
      result = { status: 'error', totalChargedCents: null, confirmationNumber: null, creditAppliedCents: null, cardCharged: null, error: message.slice(0, 300), submitted: Boolean(row?.submitted) };
    } finally {
      await portal?.close();
      await browser?.close().catch(() => undefined);
    }

    const ambiguous = live && result.status === 'error' && (result.submitted || result.possibleDuplicate === true);
    const status = result.status === 'ok' ? 'ok' : result.status === 'already_paid' ? (live ? 'already_paid' : 'failed') : ambiguous ? 'ambiguous' : 'failed';
    const error = result.error ? redact(redactCvv(result.error.replaceAll(creds.password, '[hidden]').replaceAll(creds.username, '[hidden]'), req.cvv)).slice(0, 400) : null;
    const out: PayResult = {
      status: result.status,
      dryRun: !live,
      totalChargedCents: result.totalChargedCents,
      confirmationNumber: result.confirmationNumber,
      creditAppliedCents: result.creditAppliedCents,
      cardCharged: result.cardCharged,
      error,
      ambiguous,
    };
    await db.update(balancePayments).set({ status, result: out, finishedAt: new Date() }).where(eq(balancePayments.id, paymentId));
    log(`finished: ${status}`);
    if (status === 'ok' && live) await db.update(balanceSites).set({ queuedAt: new Date() }).where(eq(balanceSites.id, site));
    return { httpStatus: result.status === 'error' ? 502 : 200, result: out, paymentId };
  } finally {
    await releaseLease(db, site, owner);
  }
}
