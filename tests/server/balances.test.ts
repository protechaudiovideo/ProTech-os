// Account Balances API on the server (docs/features/account-balances.md): the dashboard data, Refresh All and Run
// now, role access, payments (dry run, the two switches, the SOP $25,000 stop, one payment at a time, the re-pay
// block after an unclear result, CVV never kept), the 3-day summary, the jobs, and the shared money parser.
// Payments run against the local fake portals; nothing reaches a real site (D-33).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { auditLog, balancePayments, balanceSites, rolePermissions, roles } from '@shared/schema';
import { extractMoneyCents, formatCents, moneyAmounts, parseMoneyToCents } from '@shared/balances/money';
import { payThroughDate, sopPreselect, needsBenConfirmation } from '@shared/balances/sop';
import type { SiteData } from '@shared/balances/types';
import { runSite } from '../../server/balances/runner';
import { acquireLease, getSite, releaseLease } from '../../server/balances/store';
import { buildSummary, sendSummaryIfDue, sentForTests } from '../../server/balances/notify';
import { idempotencyKey, setDriverForTests } from '../../server/balances/payments';
import { siteBaseUrl } from '../../server/balances/config';
import { addDaysIso, parseLooseDate, parseSnapAvBalance, parseSnapAvRows, parseSnapOneRows, snapOneBalance, extractAfterLabel } from '../../server/balances/parse';
import { classify, redact } from '../../server/balances/errors';
import { listJobs, runJob } from '../../server/platform/jobs';
import { resetEnvCache } from '../../server/env';
import { resetFake, state } from '../fake-portals';
import { agent, createUser, db, loggedIn, resetDb } from './helpers';
import { balanceEnv, startFakePortals } from './balances-helpers';

let server: Server;
let base = '';
beforeAll(async () => {
  ({ server, base } = await startFakePortals());
});
afterAll(() => {
  server.close();
  vi.unstubAllEnvs();
  resetEnvCache();
});

type Agent = ReturnType<typeof agent>;
let ben: Agent;

beforeEach(async () => {
  await resetDb();
  resetFake();
  sentForTests.length = 0;
  vi.unstubAllEnvs();
  balanceEnv(base);
  setDriverForTests('snapav', null);
  setDriverForTests('origin', null);
  await createUser({ email: 'ben@protech.test', role: 'admin' });
  ben = await loggedIn('ben@protech.test');
});

const CVV = '7319';
const pay = (site: string, body: Record<string, unknown>, who: Agent = ben) => who.post(`/api/balances/sites/${site}/pay`).send(body);
const savCard = { walletRawValue: 'w-111', cardLabel: 'VISA4242', cvv: CVV };
const approve = (expectedTotalCents: number, expectedChargeCents = expectedTotalCents) => ({ expectedTotalCents, expectedChargeCents });
const paymentsOn = () => balanceEnv(base, { OUTBOUND_ENABLED: 'true', BALANCES_PAYMENTS_ENABLED: 'true' });

describe('dashboard data and refresh', () => {
  it('GET /api/balances: three sites, never HTTP-cached (BAL-005), flags for the page', async () => {
    const res = await ben.get('/api/balances');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.sites.map((s: { id: string; status: string }) => [s.id, s.status])).toEqual([['snapav', 'pending'], ['snapone', 'pending'], ['origin', 'pending']]);
    expect(res.body).toMatchObject({ sessionsSaved: true, paymentsLive: false, confirmOverCents: 2500000, lastUpdated: null });
    expect(res.body.sites[0]).toMatchObject({ name: 'Snap AV', configured: true, running: false, queued: false, lastRun: null });
  });

  it('Refresh All queues the three sites; each queued site runs once; the page sees results (BAL-004)', async () => {
    const q = await ben.post('/api/balances/refresh').send({});
    expect(q.status).toBe(200);
    expect(q.body.sites.every((s: { queued: boolean }) => s.queued)).toBe(true);
    const runs = await Promise.all(['snapav', 'snapone', 'origin'].map((s) => ben.post(`/api/balances/sites/${s}/run`).send({ trigger: 'refresh' })));
    expect(runs.map((r) => r.body.status)).toEqual(['ok', 'ok', 'ok']);
    // Already done: a second "refresh" start does nothing.
    const again = await ben.post('/api/balances/sites/snapav/run').send({ trigger: 'refresh' });
    expect(again.body).toMatchObject({ status: 'skipped', detail: 'Already refreshed.' });
    const view = (await ben.get('/api/balances')).body;
    expect(view.sites.map((s: { status: string; queued: boolean }) => [s.status, s.queued])).toEqual([['ok', false], ['ok', false], ['ok', false]]);
    expect(view.lastUpdated).toBeTruthy();
    expect(view.sites[0].data.balanceDueCents).toBe(1234567);
    expect(view.sites[0].lastRun).toMatchObject({ outcome: 'ok', trigger: 'refresh' });
  });

  it('Run now returns the run with its diagnostic; run history and the private screenshot (manage only)', async () => {
    state.scenario.origin = 'changed';
    const res = await ben.post('/api/balances/sites/origin/run').send({ trigger: 'manual' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'error', run: { outcome: 'error', reason: 'page_changed', diagnostic: { selector: 'text "Outstanding Balance"' } } });
    const runs = await ben.get('/api/balances/sites/origin/runs');
    expect(runs.body.runs[0].id).toBe(res.body.run.id);
    const shot = await ben.get(`/api/balances/runs/${res.body.run.id}/screenshot`);
    expect(shot.status).toBe(200);
    expect(shot.headers['content-type']).toBe('image/png');
    const audit = await db.select().from(auditLog).where(eq(auditLog.module, 'balances'));
    expect(audit.map((a) => a.action)).toContain('run_now');
  });

  it('the readers only go to the fake portals in a test run', async () => {
    expect(siteBaseUrl('snapav')).toBe(`${base}/snapav`);
    vi.stubEnv('NODE_ENV', 'production');
    resetEnvCache();
    expect(siteBaseUrl('snapav')).toBe('https://www.snapav.com');
    expect(siteBaseUrl('snapone')).toBe('https://www.snaponepartnerstore.com');
    expect(siteBaseUrl('origin')).toBe('https://www.originacoustics.net');
  });
});

describe('role access (A-BAL-01, BAL-053)', () => {
  it('built-in roles other than Admin cannot open the module', async () => {
    for (const role of ['project_manager', 'technician', 'virtual_assistant']) {
      await createUser({ email: `${role}@protech.test`, role });
      const a = await loggedIn(`${role}@protech.test`);
      expect((await a.get('/api/balances')).status, role).toBe(403);
      expect((await a.post('/api/balances/refresh').send({})).status, role).toBe(403);
      expect((await pay('snapav', { invoiceNumbers: ['IN 1001'], ...savCard, dryRun: true }, a)).status, role).toBe(403);
    }
    expect((await agent().get('/api/balances')).status).toBe(401);
  });

  it('view sees, edit refreshes, only manage runs now, reads diagnostics and pays', async () => {
    const [custom] = await db.insert(roles).values({ key: 'bookkeeper', name: 'Bookkeeper', isAdmin: false }).returning();
    await createUser({ email: 'books@protech.test', role: 'bookkeeper' });
    const a = await loggedIn('books@protech.test');
    const setLevel = (level: 'view' | 'edit' | 'manage') => db.insert(rolePermissions).values({ roleId: custom!.id, module: 'balances', level }).onConflictDoUpdate({ target: [rolePermissions.roleId, rolePermissions.module], set: { level } });
    await setLevel('view');
    const v = await a.get('/api/balances');
    expect(v.status).toBe(200);
    expect(v.body.sites[0].lastRun).toBeUndefined(); // diagnostics are manage only
    expect((await a.post('/api/balances/refresh').send({})).status).toBe(403);
    await setLevel('edit');
    expect((await a.post('/api/balances/refresh').send({})).status).toBe(200);
    expect((await a.post('/api/balances/sites/snapav/run').send({ trigger: 'manual' })).status).toBe(403);
    expect((await a.get('/api/balances/sites/snapav/runs')).status).toBe(403);
    expect((await pay('snapav', { invoiceNumbers: ['IN 1001'], ...savCard, dryRun: true }, a)).status).toBe(403);
  });
});

describe('payments', () => {
  beforeEach(async () => {
    expect((await runSite(db, 'snapav', { trigger: 'manual' })).status).toBe('ok');
    expect((await runSite(db, 'origin', { trigger: 'manual' })).status).toBe('ok');
    state.logins = { snapav: 0, snapone: 0, origin: 0 };
  });

  it('Validate (dry run) walks the whole flow and never submits (BAL-038)', async () => {
    const res = await pay('snapav', { invoiceNumbers: ['IN 1001', 'IN 1002'], ...savCard, dryRun: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', dryRun: true, totalChargedCents: 340000, confirmationNumber: null });
    expect(state.submissions).toHaveLength(0);
    const [row] = await db.select().from(balancePayments);
    expect(row).toMatchObject({ dryRun: true, status: 'ok', submitted: false, invoiceNumbers: ['IN 1001', 'IN 1002'] });
  });

  it('a real payment is impossible with either switch off (D-33)', async () => {
    for (const flags of [{}, { OUTBOUND_ENABLED: 'true' }, { BALANCES_PAYMENTS_ENABLED: 'true' }] as Array<Record<string, string>>) {
      balanceEnv(base, flags);
      const res = await pay('snapav', { invoiceNumbers: ['IN 1001'], ...savCard, ...approve(120000), dryRun: false });
      expect(res.status, JSON.stringify(flags)).toBe(403);
      expect(res.body.code).toBe('payments_off');
      const origin = await pay('origin', { invoiceNumbers: ['5002'], walletRawValue: 'c-1', cardLabel: 'VISA4242', cvv: CVV, dryRun: false });
      expect(origin.status).toBe(403);
    }
    expect(state.submissions).toHaveLength(0);
    expect(await db.select().from(balancePayments)).toHaveLength(0);
    expect((await ben.get('/api/balances')).body.paymentsLive).toBe(false);
  });

  it('the driver\'s last gate re-checks the switches right before the submit click', async () => {
    paymentsOn();
    const { paySnapAv } = await import('../../server/balances/pay/snapav');
    // Switch paying off while the payment is under way: the submit must not happen.
    setDriverForTests('snapav', async (ctx, input, hooks) => {
      balanceEnv(base, { OUTBOUND_ENABLED: 'false', BALANCES_PAYMENTS_ENABLED: 'true' });
      return paySnapAv(ctx, input, hooks);
    });
    const res = await pay('snapav', { invoiceNumbers: ['IN 1001'], ...savCard, ...approve(120000), dryRun: false });
    expect(res.body.status).toBe('error');
    expect(res.body.error).toContain('switched off');
    expect(state.submissions).toHaveLength(0);
  });

  it('with both switches on: pays Snap AV, records the confirmation, never keeps the CVV (BAL-039, BAL-042)', async () => {
    paymentsOn();
    const logs: string[] = [];
    const capture = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
    const spies = [vi.spyOn(console, 'log').mockImplementation(capture), vi.spyOn(console, 'warn').mockImplementation(capture), vi.spyOn(console, 'error').mockImplementation(capture)];
    const res = await pay('snapav', { invoiceNumbers: ['IN 1002'], ...savCard, ...approve(220000), dryRun: false });
    spies.forEach((s) => s.mockRestore());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', dryRun: false, totalChargedCents: 220000, confirmationNumber: 'SAV-778899' });
    expect(state.submissions).toEqual([{ site: 'snapav', invoices: ['1002'], card: 'w-111', cvvGiven: true }]);
    const rows = await db.select().from(balancePayments);
    expect(rows[0]).toMatchObject({ status: 'ok', submitted: true, dryRun: false });
    const everything = JSON.stringify(rows) + JSON.stringify(await db.select().from(auditLog)) + logs.join('\n');
    expect(everything).not.toContain(CVV);
    expect(logs.some((l) => l.includes('pay: ready to submit'))).toBe(true);
    // A confirmed payment blocks paying the same invoice again while it still shows open.
    const again = await pay('snapav', { invoiceNumbers: ['IN 1002'], ...savCard, ...approve(220000), dryRun: false });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('blocked');
  });

  it('an unclear result blocks re-paying those invoices across refreshes (A-BAL-06)', async () => {
    paymentsOn();
    state.scenario.snapav = 'pay_unclear';
    const res = await pay('snapav', { invoiceNumbers: ['IN 1001'], ...savCard, ...approve(120000), dryRun: false });
    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ status: 'error', ambiguous: true });
    expect(res.body.error).toContain('no clear confirmation');
    expect((await db.select().from(balancePayments))[0]!.status).toBe('ambiguous');
    const blocked = await pay('snapav', { invoiceNumbers: ['IN 1001', 'IN 1002'], ...savCard, ...approve(340000), dryRun: false });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('blocked');
    expect((await ben.get('/api/balances')).body.sites[0].payBlocked).toEqual(['IN 1001']);
    // Other invoices can still be paid.
    state.scenario.snapav = 'ok';
    expect((await pay('snapav', { invoiceNumbers: ['IN 1004'], ...savCard, ...approve(894567), dryRun: false })).status).toBe(200);
    // A refresh cannot prove whether a charge settled. No second attempt until explicit reconciliation.
    await runSite(db, 'snapav', { trigger: 'manual' });
    expect((await ben.get('/api/balances')).body.sites[0].payBlocked).toContain('IN 1001');
    expect((await pay('snapav', { invoiceNumbers: ['IN 1001'], ...savCard, ...approve(120000), dryRun: false })).status).toBe(409);
    expect(state.submissions).toHaveLength(2);
  });

  it('treats an already processed banner as a potential prior payment', async () => {
    paymentsOn();
    state.scenario.snapav = 'pay_blocked';
    const res = await pay('snapav', { invoiceNumbers: ['IN 1001'], ...savCard, ...approve(120000), dryRun: false });
    expect(res.body.status).toBe('error');
    expect(res.body.error).toContain('already processed');
    expect(res.body.ambiguous).toBe(true);
    expect((await db.select().from(balancePayments))[0]!.status).toBe('ambiguous');
    expect((await ben.get('/api/balances')).body.sites[0].payBlocked).toContain('IN 1001');
  });

  it('rejects missing or changed live approvals, card mismatch and stale balances before opening a browser', async () => {
    paymentsOn();
    const request = { invoiceNumbers: ['IN 1001'], ...savCard, dryRun: false };
    expect((await pay('snapav', request)).body.code).toBe('amount_changed');
    expect((await pay('snapav', { ...request, ...approve(120001) })).body.code).toBe('amount_changed');
    expect((await pay('snapav', { ...request, ...approve(120000), cardLabel: 'MC5454' })).body.code).toBe('card_changed');
    await db.update(balanceSites).set({ fetchedAt: new Date(Date.now() - 5 * 3600_000) }).where(eq(balanceSites.id, 'snapav'));
    expect((await pay('snapav', { ...request, ...approve(120000) })).body.code).toBe('refresh_required');
    expect(await db.select().from(balancePayments)).toHaveLength(0);
  });

  it('stops on changed Snap AV review details, even when invoice totals or wallet ids still match', async () => {
    paymentsOn();
    for (const scenario of ['review_total', 'review_invoice', 'review_card'] as const) {
      state.scenario.snapav = scenario;
      const res = await pay('snapav', { invoiceNumbers: ['IN 1001'], ...savCard, ...approve(120000), dryRun: false });
      expect(res.status, scenario).toBe(502);
      expect(res.body.ambiguous).toBe(false);
    }
    expect(state.submissions).toHaveLength(0);
  });

  it('stops when Origin applies different credits or shows a different payment total', async () => {
    paymentsOn();
    const request = { invoiceNumbers: ['5002'], walletRawValue: 'c-2', cardLabel: 'MC5454', cvv: CVV, dryRun: false };
    const credit = await pay('origin', { ...request, ...approve(250000, 234999) });
    expect(credit.body.error).toContain('approved charge');
    state.scenario.origin = 'review_total';
    const amount = await pay('origin', { ...request, ...approve(250000, 235000) });
    expect(amount.body.error).toContain('review total');
    expect(state.submissions).toHaveLength(0);
  });

  it('over $25,000 selected: stops until Ben confirms (SOP, D-33)', async () => {
    state.scenario.snapav = 'big';
    await runSite(db, 'snapav', { trigger: 'manual' });
    const stop = await pay('snapav', { invoiceNumbers: ['IN 1004'], ...savCard, dryRun: true });
    expect(stop.status).toBe(409);
    expect(stop.body).toMatchObject({ code: 'needs_confirmation' });
    expect(stop.body.error).toContain('$26,000.00');
    const ok = await pay('snapav', { invoiceNumbers: ['IN 1004'], ...savCard, dryRun: true, confirmOverLimit: true });
    expect(ok.status).toBe(200);
    expect((await db.select().from(balancePayments))[0]!.overLimitConfirmed).toBe(true);
  });

  it('one payment at a time per site, sharing the reader\'s lease; idempotency key per invoice set', async () => {
    expect(await acquireLease(db, 'snapav', 'run', 'a-reader')).toBe(true);
    const busy = await pay('snapav', { invoiceNumbers: ['IN 1001'], ...savCard, dryRun: true });
    expect(busy.status).toBe(409);
    expect(busy.body.code).toBe('busy');
    await releaseLease(db, 'snapav', 'a-reader');
    expect(idempotencyKey('snapav', ['IN 1002', 'IN 1001'])).toBe(idempotencyKey('snapav', ['IN 1001', 'IN 1002', 'IN 1001']));
    expect(idempotencyKey('snapav', ['IN 1001'])).not.toBe(idempotencyKey('origin', ['IN 1001']));
    // Two live payments of the same set can't both be running (database guard).
    await db.insert(balancePayments).values({ siteId: 'snapav', idempotencyKey: 'k', invoiceNumbers: ['x'], totalCents: 1, dryRun: false });
    await expect(db.insert(balancePayments).values({ siteId: 'snapav', idempotencyKey: 'k', invoiceNumbers: ['x'], totalCents: 1, dryRun: false })).rejects.toThrow();
  });

  it('refuses invoices that are not on the latest open list, bad CVVs and Snap One', async () => {
    expect((await pay('snapav', { invoiceNumbers: ['IN 9999'], ...savCard, dryRun: true })).body.code).toBe('not_open');
    expect((await pay('snapav', { invoiceNumbers: ['IN 1001'], ...savCard, cvv: '12', dryRun: true })).status).toBe(400);
    expect((await pay('snapone', { invoiceNumbers: ['INV-3025'], ...savCard, dryRun: true })).status).toBe(400);
  });

  it('Origin: credits first, then the card for the rest; memos stay ticked (BAL-040, A-BAL-14)', async () => {
    const dry = await pay('origin', { invoiceNumbers: ['5002'], walletRawValue: 'c-2', cardLabel: 'MC5454', cvv: CVV, dryRun: true });
    expect(dry.status, JSON.stringify(dry.body)).toBe(200);
    expect(dry.body).toMatchObject({ status: 'ok', creditAppliedCents: 15000, cardCharged: true, totalChargedCents: 235000 });
    expect(state.submissions).toHaveLength(0);
    paymentsOn();
    const live = await pay('origin', { invoiceNumbers: ['5002'], walletRawValue: 'c-2', cardLabel: 'MC5454', cvv: CVV, ...approve(250000, 235000), dryRun: false });
    expect(live.body).toMatchObject({ status: 'ok', confirmationNumber: 'OA-424242', creditAppliedCents: 15000 });
    expect(state.submissions).toEqual([{ site: 'origin', invoices: ['5002'], card: 'c-2', cvvGiven: true, memos: ['70002'] }]);
  });

  it('Origin credit-only: no card at all when credits cover it (BAL-037); refused if a card is still needed', async () => {
    const credit = await pay('origin', { invoiceNumbers: ['5004'], dryRun: true });
    expect(credit.status, JSON.stringify(credit.body)).toBe(200);
    expect(credit.body).toMatchObject({ status: 'ok', cardCharged: false, creditAppliedCents: 12000 });
    const needsCard = await pay('origin', { invoiceNumbers: ['5002'], dryRun: true });
    expect(needsCard.body.status).toBe('error');
    expect(needsCard.body.error).toContain('still needs a card');
    // Half a card is refused before anything runs.
    expect((await pay('origin', { invoiceNumbers: ['5002'], walletRawValue: 'c-1', dryRun: true })).status).toBe(400);
  });

  it('Origin: stops before the CVV when the site ignores the chosen card (never the wrong card)', async () => {
    paymentsOn();
    state.scenario.origin = 'card_ignored';
    const res = await pay('origin', { invoiceNumbers: ['5001'], walletRawValue: 'c-2', cardLabel: 'MC5454', cvv: CVV, ...approve(100000, 70000), dryRun: false });
    expect(res.body.status).toBe('error');
    expect(res.body.error).toContain('did not register the choice of card "MC5454"');
    expect(state.submissions).toHaveLength(0);
    expect((await db.select().from(balancePayments))[0]!.status).toBe('failed');
  });
});

describe('3-day summary (BAL-045) and jobs', () => {
  it('sends when due, with last good numbers for a failed site, then waits 3 days', async () => {
    expect(await sendSummaryIfDue(db)).toContain('no balances');
    await runSite(db, 'snapav', { trigger: 'manual' });
    await runSite(db, 'origin', { trigger: 'manual' });
    state.scenario.origin = 'down';
    await runSite(db, 'origin', { trigger: 'manual' });
    expect(await sendSummaryIfDue(db)).toBe('Summary sent.');
    const sent = sentForTests.find((n) => n.kind === 'summary')!;
    expect(sent.title).toBe('ProTech 3-day balance update');
    expect(sent.body).toContain('Total vendor balance due: $16,195.67 (partial total)');
    expect(sent.body).toContain('• Snap AV: $12,345.67 due');
    expect(sent.body).toMatch(/• Origin Acoustics: unavailable — refresh failed \(last good \$3,850.00, /);
    expect(sent.body).toContain('• Snap One Partner Store: unavailable — refresh failed');
    expect(await sendSummaryIfDue(db, new Date(Date.now() + 2 * 864e5))).toBe('Not due yet.');
    expect(await sendSummaryIfDue(db, new Date(Date.now() + 3.1 * 864e5))).toBe('Summary sent.');
  });

  it('buildSummary: all fresh means no "partial"', () => {
    const d = (c: number): SiteData => ({ balanceDueCents: c, creditLimitCents: null, availableCreditCents: null, invoices: [], paymentMethods: [], creditMemos: [] });
    const s = buildSummary([{ id: 'snapav', ok: true, data: d(100), fetchedAt: new Date() }, { id: 'snapone', ok: true, data: d(250), fetchedAt: new Date() }, { id: 'origin', ok: true, data: d(-50), fetchedAt: new Date() }]);
    expect(s!.body.split('\n')[0]).toBe('Total vendor balance due: $3.00');
  });

  it('one job per site plus the summary, each with a matching Vercel cron', async () => {
    const crons: Array<{ path: string; schedule: string }> = JSON.parse(readFileSync('vercel.json', 'utf8')).crons;
    for (const name of ['balances-snapav', 'balances-snapone', 'balances-origin', 'balances-summary']) {
      const job = listJobs().find((j) => j.name === name)!;
      expect(job, name).toBeTruthy();
      expect(job.leaseSeconds).toBeLessThan(300);
      expect(crons).toContainEqual({ path: `/api/jobs/${name}`, schedule: job.schedule });
    }
  });

  it('a site job runs only when due: first run, then not again until its slot, Refresh All picks up a queue', async () => {
    expect((await runJob(db, 'balances-snapav')).detail).toMatch(/^schedule: ok/);
    expect((await runJob(db, 'balances-snapav')).detail).toBe('Not due.');
    await db.update(balanceSites).set({ queuedAt: new Date() }).where(eq(balanceSites.id, 'snapav'));
    expect((await runJob(db, 'balances-snapav')).detail).toMatch(/^refresh: ok/);
    const s = await getSite(db, 'snapav');
    const slot = s.nextDueAt!.getTime() - s.lastScheduledAt!.getTime();
    expect(slot).toBeGreaterThanOrEqual(170 * 60_000);
    expect(slot).toBeLessThanOrEqual(190 * 60_000);
  });
});

describe('one money parser (A-BAL-10, A-BAL-11) and the readers\' text parsing', () => {
  it('parses every format the sites use, in cents', () => {
    expect(parseMoneyToCents('$1,234.56')).toBe(123456);
    expect(parseMoneyToCents('$1234.56')).toBe(123456); // the old regex read "$123"
    expect(parseMoneyToCents('-$50')).toBe(-5000);
    expect(parseMoneyToCents('($12.00)')).toBe(-1200); // parseFloat read 12 or 0
    expect(parseMoneyToCents('$ (12.00)')).toBe(-1200);
    expect(parseMoneyToCents('USD 1,234.5')).toBe(123450);
    expect(parseMoneyToCents('—')).toBeNull();
    expect(moneyAmounts('$1,234.50 $1234.50 $500.00 $500.00')).toEqual([123450, 123450, 50000, 50000]);
    expect(extractMoneyCents('Balance $ 99.10 due')).toBe(9910);
    expect(formatCents(123456)).toBe('$1,234.56');
    expect(formatCents(-5000)).toBe('-$50.00');
    expect(formatCents(5)).toBe('$0.05');
  });

  it('Snap AV grid by position after "Available Limit" (BAL-016) and rows anchored at the start (BAL-017)', () => {
    const text = 'Total Payment Due: $0.00 Account Balance Credit Limit Balance Due Past Due Available Limit $50,000.00 $12,345.67 $1,200.00 $37,654.33 Days Past Due Past Due $0.00';
    expect(parseSnapAvBalance(text)).toEqual({ creditLimitCents: 5000000, balanceDueCents: 1234567, pastDueCents: 120000, availableCreditCents: 3765433 });
    const rows = parseSnapAvRows([
      'Type Number Purchase Order Issue Date Due Date Original Amount Remaining Balance',
      'Invoice IN 1001 Smith Theater 11/1/26 12/1/26 $1,200.00 $1,200.00 Type Invoice Number IN 1001 Purchase Order Smith Theater $1,200.00',
      'Credit Memo CM 2001 Return 11/1/26 11/1/26 -$500.00 -$500.00',
    ]);
    expect(rows).toEqual([{ invoiceNumber: 'IN 1001', reference: 'Smith Theater', issueDate: '2026-11-01', dueDate: '2026-12-01', amountCents: 120000, balanceCents: 120000 }]);
  });

  it('Snap One: every outstanding amount, Net 30 due dates in UTC (BAL-020, BAL-022, A-BAL-07)', () => {
    const rows = parseSnapOneRows('INV-2 Lutron SO-12 1/31/2026 ProTech $100.00 $100.00 $40.00 $40.00 View details INV-1 Lutron SO-11 1/2/2026 ProTech $5.00 $5.00 $0.00 $0.00 View details INV-0 Lutron SO-10 1/1/2026 ProTech $1,000.00 $1000.00 $1,000.00 $1000.00 View details');
    const { balanceDueCents, invoices } = snapOneBalance(rows, 30);
    expect(balanceDueCents).toBe(104000);
    expect(invoices.map((i) => [i.invoiceNumber, i.dueDate])).toEqual([['INV-2', '2026-03-02'], ['INV-0', '2026-01-31']]);
    expect(addDaysIso('2026-01-31', 30)).toBe('2026-03-02');
    expect(addDaysIso('2026-03-01', 30)).toBe('2026-03-31');
  });

  it('Origin labels, loose dates without time-zone shifts (BAL-024, BAL-025)', () => {
    expect(extractAfterLabel('Available Items 42 Available Credit $1.00', ['Available Credit'])).toBe(100);
    expect(extractAfterLabel('Available Items: 42 and more text here before $9.00', ['Available'], 30)).toBeNull();
    expect(parseLooseDate('Apr 24, 2026')).toBe('2026-04-24');
    expect(parseLooseDate('4/5/26')).toBe('2026-04-05');
    expect(parseLooseDate('2026-04-24')).toBe('2026-04-24');
    expect(parseLooseDate('soon')).toBeNull();
  });

  it('SOP pre-selection: due through the 15th of next month; $25,000 needs Ben', () => {
    const today = new Date(2026, 11, 10);
    expect(payThroughDate(today)).toBe('2027-01-15');
    expect(payThroughDate(new Date(2026, 0, 31))).toBe('2026-02-15');
    const inv = (dueDate: string | null, balanceCents = 100) => ({ dueDate, balanceCents });
    expect(sopPreselect([inv('2026-11-01'), inv('2027-01-15'), inv('2027-01-16'), inv(null), inv('2026-12-01', 0)], today)).toEqual([inv('2026-11-01'), inv('2027-01-15')]);
    expect(needsBenConfirmation(2500000)).toBe(false);
    expect(needsBenConfirmation(2500001)).toBe(true);
  });

  it('errors become a reason with a short redacted message', () => {
    expect(classify(Object.assign(new Error('Navigation timeout of 3000 ms exceeded'), { name: 'TimeoutError' })).reason).toBe('site_unavailable');
    expect(classify(new Error('net::ERR_CONNECTION_REFUSED at https://x')).message).toContain('ERR_CONNECTION_REFUSED');
    expect(classify(new Error('spawn ETXTBSY'))).toMatchObject({ reason: 'site_unavailable', message: 'The browser could not start on the server.' });
    expect(redact('card 4111 1111 1111 1111 for ben@protech.test at https://a.example/p?krypto=abc')).toBe('card [number] for [email] at https://a.example/p?…');
  });
});

it('the CVV column never exists and payment rows carry no card number', async () => {
  const cols = await db.execute(sql`select column_name from information_schema.columns where table_schema = 'balances'`);
  const names = (cols.rows as Array<{ column_name: string }>).map((r) => r.column_name);
  expect(names.some((n) => /cvv|card_number|password/.test(n))).toBe(false);
});
