// Paying Snap AV and Origin invoices (BAL-034 – BAL-043), with the guards the app lacked (A-BAL-06, D-33):
//  - real submission only when OUTBOUND_ENABLED=true AND BALANCES_PAYMENTS_ENABLED=true; otherwise only the dry
//    run ("Validate") runs, and the driver's last step re-checks both switches before it could click submit;
//  - over $25,000 selected, nothing runs without Ben's second confirmation (SOP);
//  - one browser job per site (the lease shared with the reader), one live payment per invoice set at a time
//    (idempotency key), and after an unclear result those invoices can't be paid again until a refresh shows them;
//  - the CVV is used once and never stored or logged.
import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { balancePayments, balanceSites } from '@shared/schema';
import { formatCents } from '@shared/balances/money';
import { needsBenConfirmation } from '@shared/balances/sop';
import { PAYABLE_SITES, SITE_HOSTS, SITE_NAMES, type PayRequest, type PayResult, type SiteData, type SiteId } from '@shared/balances/types';
import type { Db } from '../db';
import { HttpError } from '../lib/http';
import { launchBrowser, Portal } from './browser';
import { credentialsFor } from './credentials';
import { paymentsLive } from './config';
import { redact } from './errors';
import { payOrigin } from './pay/origin';
import { paySnapAv } from './pay/snapav';
import { redactCvv, type DriverHooks, type DriverInput, type DriverResult } from './pay/common';
import type { ReaderContext } from './readers/types';
import { acquireLease, blockedInvoices, confirmLogin, countLoginAttempt, getSite, loadSession, releaseLease, saveSession } from './store';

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
    const s = await getSite(db, site);
    const data = s.data as SiteData | null;
    const numbers = [...new Set(req.invoiceNumbers.map((n) => n.trim()))];
    const open = new Map((data?.invoices ?? []).map((i) => [i.invoiceNumber, i]));
    const missing = numbers.filter((n) => !open.has(n));
    if (missing.length) throw new HttpError(409, `Invoice ${missing.join(', ')} is not on the latest open-invoice list. Refresh first.`, 'not_open');
    const totalCents = numbers.reduce((sum, n) => sum + (open.get(n)!.balanceCents ?? 0), 0);
    if (needsBenConfirmation(totalCents) && !req.confirmOverLimit) {
      throw new HttpError(409, `The selected total is ${formatCents(totalCents)}, over $25,000. Ben must confirm this payment run.`, 'needs_confirmation');
    }
    if (live) {
      const blocked = await blockedInvoices(db, site);
      const hit = numbers.filter((n) => blocked.has(n));
      if (hit.length) {
        throw new HttpError(409, `A payment for invoice ${hit.join(', ')} was already submitted and its result is not confirmed yet. Check ${SITE_HOSTS[site]}, then Refresh before paying again.`, 'blocked');
      }
    }
    const creds = await credentialsFor(db, site);
    if (!creds) throw new HttpError(400, `${SITE_NAMES[site]} is not configured (login settings missing).`, 'not_configured');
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

    const input: DriverInput = { invoiceNumbers: numbers, walletRawValue: req.walletRawValue, cardLabel: req.cardLabel, cvv: req.cvv, dryRun: !live };
    const hooks: DriverHooks = {
      beforeSubmit: async () => {
        // The last gate before the real submit click.
        if (input.dryRun || !paymentsLive()) throw new Error('Paying is switched off: the payment was stopped before submit.');
        await db.update(balancePayments).set({ submitted: true }).where(eq(balancePayments.id, paymentId));
      },
    };

    let result: DriverResult;
    const saved = await loadSession(db, site);
    const browser = await launchBrowser().catch(() => null);
    let portal: Portal | null = null;
    try {
      if (!browser) {
        result = { status: 'error', totalChargedCents: null, confirmationNumber: null, creditAppliedCents: null, cardCharged: null, error: 'The browser could not start on the server.', submitted: false };
      } else {
        portal = await Portal.open(browser, { site, session: saved?.session ?? null, log });
        const ctx: ReaderContext = {
          portal,
          credentials: creds,
          hasSession: Boolean(saved),
          log,
          beforeLogin: () => countLoginAttempt(db, site),
          loginConfirmed: () => void confirmLogin(db, site).catch(() => undefined),
        };
        result = await DRIVERS[site]!(ctx, input, hooks);
        if (result.status !== 'error' || !result.submitted) {
          const session = await portal.capture(saved?.session ?? null).catch(() => null);
          if (session) await saveSession(db, site, session);
        }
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

    const ambiguous = live && result.submitted && result.status === 'error' && !result.notCharged;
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
