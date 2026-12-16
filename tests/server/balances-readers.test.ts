// Account Balances readers against the local fake portals (tests/fake-portals): the three sites read end to end
// in a real headless Chromium, every failure reason, keep-last-good, the login-attempt cap, the lease, saved
// logins, and the Origin credit-memo walk that never submits. No outside host is reached (D-33).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import { desc, eq } from 'drizzle-orm';
import { balanceHistory, balanceRuns, balanceSites } from '@shared/schema';
import type { SiteData } from '@shared/balances/types';
import { resetEnvCache } from '../../server/env';
import { runSite, dueTrigger } from '../../server/balances/runner';
import { acquireLease, getSite, releaseLease } from '../../server/balances/store';
import { sentForTests } from '../../server/balances/notify';
import { resetFake, state } from '../fake-portals';
import { createUser, db, resetDb } from './helpers';
import { balanceEnv, startFakePortals } from './balances-helpers';

let server: Server;
let base = '';
beforeAll(async () => {
  ({ server, base } = await startFakePortals());
});
afterAll(async () => {
  server.close();
  vi.unstubAllEnvs();
  resetEnvCache();
});

beforeEach(async () => {
  await resetDb();
  resetFake();
  sentForTests.length = 0;
  vi.unstubAllEnvs();
  balanceEnv(base);
  await createUser({ email: 'ben@protech.test', role: 'admin' });
});

const site = async (id: 'snapav' | 'snapone' | 'origin') => getSite(db, id);
const lastRun = async (id: string) => (await db.select().from(balanceRuns).where(eq(balanceRuns.siteId, id)).orderBy(desc(balanceRuns.startedAt)).limit(1))[0]!;

describe('reading the three sites', () => {
  it('Snap AV: header login (never /shop/LogonForm), balance grid, invoices, saved cards', async () => {
    const t0 = Date.now();
    const out = await runSite(db, 'snapav', { trigger: 'manual' });
    console.log(`snapav run took ${Date.now() - t0} ms`);
    expect(out.status, out.detail).toBe('ok');
    const s = await site('snapav');
    const data = s.data as SiteData;
    expect(data.balanceDueCents).toBe(1234567);
    expect(data.creditLimitCents).toBe(5000000);
    expect(data.availableCreditCents).toBe(3765433);
    expect(data.invoices.map((i) => i.invoiceNumber)).toEqual(['IN 1001', 'IN 1002', 'IN 1003', 'IN 1004']);
    expect(data.invoices[0]).toMatchObject({ reference: 'Smith Theater', amountCents: 120000, balanceCents: 120000 });
    expect(data.paymentMethods.map((c) => [c.brand, c.last4, c.rawValue])).toEqual([['VISA', '4242', 'w-111'], ['MC', '5454', 'w-222']]);
    expect(state.logins.snapav).toBe(1);
    expect(state.images.snapav).toBe(0); // BAL-011: images skipped
    expect(s.sessionSealed).toBeTruthy();
    expect(s.sessionSealed).not.toContain('fake_snapav');
  });

  it('Snap One: My invoices link, every page, every outstanding amount (A-BAL-07)', async () => {
    const t0 = Date.now();
    const out = await runSite(db, 'snapone', { trigger: 'manual' });
    console.log(`snapone run took ${Date.now() - t0} ms`);
    expect(out.status, out.detail).toBe('ok');
    const data = (await site('snapone')).data as SiteData;
    // 1,234.50 + 500.00 + 987.65 + 750.00 (the older unpaid one after a paid one, on page 2)
    expect(data.balanceDueCents).toBe(347215);
    expect(data.invoices.map((i) => i.invoiceNumber)).toEqual(['INV-3025', 'INV-3024', 'INV-3023', 'INV-3012']);
    expect(data.creditLimitCents).toBe(3500000);
    expect(data.availableCreditCents).toBe(3500000 - 347215);
  });

  it('Origin: balance pane, invoices, cards (deduped, default first), credit memos without submitting', async () => {
    const t0 = Date.now();
    const out = await runSite(db, 'origin', { trigger: 'manual' });
    console.log(`origin run took ${Date.now() - t0} ms`);
    expect(out.status, out.detail).toBe('ok');
    const data = (await site('origin')).data as SiteData;
    expect(data.balanceDueCents).toBe(385000);
    expect(data.creditLimitCents).toBe(2500000);
    expect(data.availableCreditCents).toBe(2115000);
    expect(data.invoices.map((i) => i.invoiceNumber)).toEqual(['5001', '5002', '5003', '5004']);
    // "Mon D, YYYY" due dates are read without JavaScript Date parsing (BAL-025).
    expect(data.invoices[0]!.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(data.paymentMethods.map((c) => c.label)).toEqual(['VISA4242', 'MC5454']);
    expect(data.creditMemos).toEqual([
      { memoNumber: '70001', originalCents: 50000, remainingCents: 30000 },
      { memoNumber: '70002', originalCents: 15000, remainingCents: 15000 },
      { memoNumber: '70003', originalCents: 20000, remainingCents: 20000 },
    ]);
    expect(state.wizardOpened).toBe(1);
    expect(state.submissions).toHaveLength(0);
    expect(state.images.origin).toBeGreaterThan(0); // BAL-011: Origin keeps its images
  });
});

describe('a clear reason per site, and the last good numbers kept', () => {
  it('not configured: no browser, card says which settings are missing', async () => {
    vi.stubEnv('ORIGIN_PASSWORD', '');
    resetEnvCache();
    const out = await runSite(db, 'origin', { trigger: 'schedule' });
    expect(out.status).toBe('error');
    const s = await site('origin');
    expect(s.lastReason).toBe('not_configured');
    expect(s.lastMessage).toContain('ORIGIN_USERNAME and ORIGIN_PASSWORD');
    expect(state.logins.origin).toBe(0);
  });

  it('login refused: stops, pauses automatic runs, tells Ben, keeps the last good numbers', async () => {
    expect((await runSite(db, 'snapone', { trigger: 'manual' })).status).toBe('ok');
    const good = await site('snapone');
    state.scenario.snapone = 'wrong_password';
    // A fresh login is needed: drop the saved session the good run left.
    await db.update(balanceSites).set({ sessionSealed: null }).where(eq(balanceSites.id, 'snapone'));
    const out = await runSite(db, 'snapone', { trigger: 'manual' });
    expect(out.status).toBe('error');
    const s = await site('snapone');
    expect(s.lastReason).toBe('login_refused');
    expect(s.lastMessage).toContain('Invalid email or password');
    expect(s.hold).toBe('login_refused');
    expect(s.data).toEqual(good.data); // A-BAL-09
    expect(s.fetchedAt).toEqual(good.fetchedAt);
    expect(sentForTests.map((n) => n.title)).toContain('Snap One Partner Store refused the login');
    // Automatic runs don't try again (no lock-out); Run now does.
    const logins = state.logins.snapone;
    expect((await runSite(db, 'snapone', { trigger: 'schedule' })).status).toBe('skipped');
    expect((await runSite(db, 'snapone', { trigger: 'refresh' })).status).toBe('skipped');
    expect(state.logins.snapone).toBe(logins);
    // New credentials lift the hold.
    vi.stubEnv('SNAPONE_PASSWORD', 'a-new-fake-password');
    resetEnvCache();
    await runSite(db, 'snapone', { trigger: 'schedule' });
    expect(state.logins.snapone).toBe(logins + 1);
  });

  it('verification code needed: stop, no retry, notify Ben; a screenshot is kept privately', async () => {
    state.scenario.snapav = 'verification';
    const out = await runSite(db, 'snapav', { trigger: 'manual' });
    expect(out.status).toBe('error');
    const s = await site('snapav');
    expect(s.lastReason).toBe('verification_needed');
    expect(s.hold).toBe('verification_needed');
    expect(sentForTests.some((n) => n.kind === 'verification_needed' && n.title === 'Snap AV needs a verification code')).toBe(true);
    const run = await lastRun('snapav');
    expect(run.diagnostic).toMatchObject({ step: 'login: submit' });
    expect((run.diagnostic as { screenshotKey: string }).screenshotKey).toMatch(/^balances\/diagnostics\/snapav\//);
    expect((await runSite(db, 'snapav', { trigger: 'schedule' })).status).toBe('skipped');
    expect((await runSite(db, 'snapav', { trigger: 'retry' })).status).toBe('skipped');
    expect(state.logins.snapav).toBe(1);
    // Origin's captcha page is the same reason.
    state.scenario.origin = 'verification';
    await runSite(db, 'origin', { trigger: 'manual' });
    expect((await site('origin')).lastReason).toBe('verification_needed');
  });

  it('a bot check that never clears pauses automatic runs (no hammering) and tells Ben', async () => {
    state.scenario.snapone = 'bot_wall';
    await runSite(db, 'snapone', { trigger: 'manual' });
    const s = await site('snapone');
    expect(s.lastReason).toBe('verification_needed');
    expect(s.lastMessage).toContain('bot check');
    expect(s.hold).toBe('verification_needed');
    expect((await runSite(db, 'snapone', { trigger: 'schedule' })).status).toBe('skipped');
  });

  it("Snap AV's ADI header: the Log In menu does not open, so the header form is sent as the menu would send it", async () => {
    state.scenario.snapav = 'adi_header';
    await db.update(balanceSites).set({ sessionSealed: null }).where(eq(balanceSites.id, 'snapav'));
    const out = await runSite(db, 'snapav', { trigger: 'manual' });
    expect(out.status).toBe('ok');
    expect(state.logins.snapav).toBe(1); // the header form (fromHeader=1), never LogonForm
    expect((await site('snapav')).lastReason).toBe('ok');
  });

  it('page changed: names the missing element and the step; retried later in the slot', async () => {
    state.scenario.snapav = 'changed';
    await runSite(db, 'snapav', { trigger: 'schedule' });
    const s = await site('snapav');
    expect(s.lastReason).toBe('page_changed');
    const run = await lastRun('snapav');
    expect(run.step).toBe('read balance');
    expect(run.diagnostic).toMatchObject({ step: 'read balance', selector: 'text "Available Limit"', urlPath: '/shop/AjaxTermsBalance' });
    expect(JSON.stringify(run.diagnostic)).not.toMatch(/krypto|catalogId|12,345/);
    // BAL-009: a retry is due 10 minutes later, at most twice in the slot.
    expect(await dueTrigger(db, 'snapav', new Date(Date.now() + 5 * 60_000))).toBe(null);
    expect(await dueTrigger(db, 'snapav', new Date(Date.now() + 11 * 60_000))).toBe('retry');
    await db.update(balanceSites).set({ retriesInSlot: 2 }).where(eq(balanceSites.id, 'snapav'));
    expect(await dueTrigger(db, 'snapav', new Date(Date.now() + 11 * 60_000))).toBe(null);
    expect(await dueTrigger(db, 'snapav', new Date(Date.now() + 3.2 * 3600_000))).toBe('schedule');
    // Origin and Snap One layouts too.
    state.scenario.origin = 'changed';
    await runSite(db, 'origin', { trigger: 'manual' });
    expect((await site('origin')).lastReason).toBe('page_changed');
    state.scenario.snapone = 'changed';
    await runSite(db, 'snapone', { trigger: 'manual' });
    expect((await site('snapone')).lastReason).toBe('page_changed');
    expect((await lastRun('snapone')).diagnostic).toMatchObject({ selector: 'invoice rows (INV-…)' });
  });

  it('site unavailable: a 503 and a page too slow to load', async () => {
    state.scenario.origin = 'down';
    await runSite(db, 'origin', { trigger: 'manual' });
    expect((await site('origin')).lastReason).toBe('site_unavailable');
    expect((await site('origin')).lastMessage).toContain('503');
    state.scenario.snapone = 'slow';
    await runSite(db, 'snapone', { trigger: 'manual' });
    expect((await site('snapone')).lastReason).toBe('site_unavailable');
  });

  it('a failure keeps the saved login (A-BAL-05) and the last good numbers (A-BAL-09)', async () => {
    expect((await runSite(db, 'origin', { trigger: 'manual' })).status).toBe('ok');
    const good = await site('origin');
    state.scenario.origin = 'down';
    await runSite(db, 'origin', { trigger: 'manual' });
    const failed = await site('origin');
    expect(failed.lastStatus).toBe('error');
    expect(failed.sessionSealed).toBe(good.sessionSealed);
    expect(failed.data).toEqual(good.data);
    // Back up: the saved login is used, no new login.
    state.scenario.origin = 'ok';
    const logins = state.logins.origin;
    expect((await runSite(db, 'origin', { trigger: 'manual' })).status).toBe('ok');
    expect(state.logins.origin).toBe(logins);
    expect((await lastRun('origin')).usedSavedSession).toBe(true);
  });

  it('a session that expires mid-run is replaced by one fresh login in the same run', async () => {
    expect((await runSite(db, 'snapone', { trigger: 'manual' })).status).toBe('ok');
    state.scenario.snapone = 'expire_midrun';
    const logins = state.logins.snapone;
    const out = await runSite(db, 'snapone', { trigger: 'manual' });
    expect(out.status, out.detail).toBe('ok');
    expect(state.logins.snapone).toBe(logins + 1);
    expect(((await site('snapone')).data as SiteData).balanceDueCents).toBe(347215);
  });

  it('without DATA_ENCRYPTION_KEY: runs work, nothing is saved', async () => {
    vi.stubEnv('DATA_ENCRYPTION_KEY', '');
    resetEnvCache();
    expect((await runSite(db, 'snapav', { trigger: 'manual' })).status).toBe('ok');
    expect((await site('snapav')).sessionSealed).toBeNull();
  });
});

describe('never locking an account', () => {
  it('at most 3 logins a day that did not succeed; then paused until tomorrow, even for Run now', async () => {
    state.scenario.snapav = 'wrong_password';
    for (let i = 0; i < 3; i++) await runSite(db, 'snapav', { trigger: 'manual' });
    expect(state.logins.snapav).toBe(3);
    const out = await runSite(db, 'snapav', { trigger: 'manual' });
    expect(out.status).toBe('error');
    expect(state.logins.snapav).toBe(3);
    const s = await site('snapav');
    expect(s.lastReason).toBe('login_limit');
    expect(s.hold).toBe('login_limit');
    expect(s.holdUntil!.getTime()).toBeGreaterThan(Date.now());
    state.scenario.snapav = 'ok';
    expect((await runSite(db, 'snapav', { trigger: 'manual' })).status).toBe('skipped');
    expect(state.logins.snapav).toBe(3);
  });

  it('successful logins count too, up to 8 a day', async () => {
    vi.stubEnv('DATA_ENCRYPTION_KEY', ''); // no saved sessions: every run logs in
    resetEnvCache();
    await getSite(db, 'snapone');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    await db.update(balanceSites).set({ loginDay: today, loginAttempts: 7, failedLogins: 0 }).where(eq(balanceSites.id, 'snapone'));
    expect((await runSite(db, 'snapone', { trigger: 'manual' })).status).toBe('ok');
    expect((await runSite(db, 'snapone', { trigger: 'manual' })).status).toBe('error');
    expect((await site('snapone')).lastReason).toBe('login_limit');
    expect(state.logins.snapone).toBe(1);
  });
});

describe('one browser job per site', () => {
  it('a run waits for the lease (another run or a payment holds it)', async () => {
    expect(await acquireLease(db, 'origin', 'payment', 'someone-else')).toBe(true);
    const out = await runSite(db, 'origin', { trigger: 'manual' });
    expect(out.status).toBe('busy');
    expect(state.logins.origin).toBe(0);
    await releaseLease(db, 'origin', 'someone-else');
    expect((await runSite(db, 'origin', { trigger: 'manual' })).status).toBe('ok');
  });

  it('two runs at once: one reads, the other is told it is busy', async () => {
    const [a, b] = await Promise.all([runSite(db, 'snapav', { trigger: 'manual' }), runSite(db, 'snapav', { trigger: 'manual' })]);
    expect([a.status, b.status].sort()).toEqual(['busy', 'ok']);
    expect(state.logins.snapav).toBe(1);
  });
});

describe('balance change notifications (BAL-044)', () => {
  it('first value is recorded silently; a change notifies the Balances managers', async () => {
    await runSite(db, 'snapav', { trigger: 'schedule' });
    expect(sentForTests.filter((n) => n.kind === 'balance_change')).toHaveLength(0);
    await db.update(balanceHistory).set({ valueCents: 1000000 }).where(eq(balanceHistory.key, 'portal:snapav'));
    await runSite(db, 'snapav', { trigger: 'schedule' });
    const sent = sentForTests.filter((n) => n.kind === 'balance_change');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.title).toBe('Snap AV balance changed');
    expect(sent[0]!.body).toBe('Scheduled refresh detected balance changes:\nSnap AV: $10,000.00 → $12,345.67  ▲ +$2,345.67');
    expect(sent[0]!.userIds).toHaveLength(1);
  });
});
