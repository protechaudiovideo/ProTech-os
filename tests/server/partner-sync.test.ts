import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { balanceSites, balanceState } from '@shared/schema';
import * as mail from '../../server/balances/partner-mail';
import { partnerSnapshot, paymentWarning } from '../../server/balances/partner-sync';
import { dueTrigger, runSite } from '../../server/balances/runner';
import { acquireLease, ensureSites, getSite } from '../../server/balances/store';
import { getJobHealth, runJob } from '../../server/platform/jobs';
import { createUser, db, loggedIn, resetDb } from './helpers';
import { resetEnvCache } from '../../server/env';

const url = '/api/balances/partner-store/sync';
const order = { id: 'order', date: '2026-12-04T14:30:00Z', subject: 'Snap One Partner Store Order Confirmation',
  body: 'The order number is: SO-1234567 Total incl. tax $19.99', pdfs: [], from: 'test' };
const batch: mail.PartnerMail[] = [
  order, { ...order, id: 'pdf', body: '', pdfs: ['Sales order confirmation\n12/04/2026\nSO-1234567\nOn Acct\nInvoice Total 19.99'] },
  { ...order, id: 'st', body: '', subject: 'Snap One Partner Store Account Statement', pdfs: [
    'Account statement Date 12/01/2026 Account number S111111 Total balance due 0.00 Total account balance 0.00'] },
  { ...order, id: 'inv', body: '', subject: 'Snap One Partner Store Invoice', pdfs: [
    'Invoice number INV-2345678 Invoice date 12/04/2026 Account number S111111 Sales order number SO-1234567 Invoice total 19.99 Invoice balance 19.99'] },
];
beforeEach(async () => {
  await resetDb();
  vi.stubEnv('BALANCES_TEST_PORTALS_URL', '');
  resetEnvCache();
  await createUser({ role: 'admin', email: 'admin@company.test' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); resetEnvCache(); });

it('imports once per day, links duplicate confirmations to one invoice and refreshes offline', async () => {
  const scan = vi.spyOn(mail, 'readPartnerMail').mockResolvedValueOnce(batch).mockResolvedValue([]);
  await ensureSites(db);
  await db.update(balanceSites).set({ hold: 'verification_needed', lastReason: 'verification_needed', lastStatus: 'error' })
    .where(eq(balanceSites.id, 'snapone'));
  expect(await dueTrigger(db, 'snapone')).toBe('schedule');
  expect((await runJob(db, 'balances-snapone')).status).toBe('ok');
  expect(await dueTrigger(db, 'snapone')).toBeNull();
  expect((await runJob(db, 'balances-snapone')).detail).toBe('Not due.');
  const stored = await partnerSnapshot(db);
  expect(stored.orders).toEqual([{ orderNumber: 'SO-1234567', date: '2026-12-04', totalCents: 1999, needsReview: false, invoiceNumbers: ['INV-2345678'] }]);
  const admin = await loggedIn('admin@company.test');
  const refresh = await admin.post('/api/balances/sites/snapone/run').send({ trigger: 'manual' }).expect(200);
  expect(refresh.body.status).toBe('ok');
  expect(scan).toHaveBeenCalledTimes(1);
  const view = (await admin.get('/api/balances').expect(200)).body.sites.find((s: { id: string }) => s.id === 'snapone');
  expect(view).toMatchObject({ hold: null, fetchedAt: stored.lastSyncAt, data: { balanceDueCents: 1999 }, partnerLedger: { invoiceCount: 1 } });
  await admin.post(url).send({}).expect(200);
  expect(scan.mock.calls[1]![1]).toEqual(new Set(batch.map(x => x.id)));
  expect((await getSite(db, 'snapone')).data).toMatchObject({ balanceDueCents: 1999 });
  expect(JSON.stringify(await db.select().from(balanceState))).not.toContain('Account number S111111');
  const noReceipt = { ...stored, warnings: [] as string[] };
  paymentWarning('2026-12-17', noReceipt);
  expect(noReceipt.warnings.join(' ')).toContain('16th');
});

it('keeps the prior estimate, scan timestamp and warning on Gmail failure and ledger refresh', async () => {
  vi.spyOn(mail, 'readPartnerMail').mockResolvedValueOnce(batch).mockRejectedValue(new Error('private transport error'));
  const sync = () => runSite(db, 'snapone', { trigger: 'manual', syncMail: true });
  await sync();
  const before = await partnerSnapshot(db);
  const failure = await sync();
  expect(failure.status).toBe('error');
  expect(failure.detail).not.toContain('private transport');
  await runSite(db, 'snapone', { trigger: 'refresh' });
  expect(await partnerSnapshot(db)).toMatchObject({ lastSyncAt: before.lastSyncAt, syncError: expect.stringContaining('Gmail') });
  expect((await getSite(db, 'snapone')).data).toMatchObject({ balanceDueCents: 1999 });
});

it('restricts syncing to admins, honors a busy lease and disables Partner Store browser controls', async () => {
  const scan = vi.spyOn(mail, 'readPartnerMail');
  const admin = await loggedIn('admin@company.test');
  await createUser({ role: 'technician', email: 'tech@company.test' });
  const tech = await loggedIn('tech@company.test');
  await tech.post(url).send({}).expect(403);
  await admin.put('/api/balances/credentials/snapone').send({ username: 'unused', password: 'ignore' }).expect(400);
  await admin.post('/api/balances/credentials/snapone/test').send({}).expect(400);
  await acquireLease(db, 'snapone', 'run', 'busy');
  await admin.post(url).send({}).expect(409);
  expect(scan).not.toHaveBeenCalled();
});

it('adds only the distributor Gmail feeds to the production baseline and keeps an explicit pause', async () => {
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('LIVE_DATABASE_URL', process.env.DATABASE_URL);
  vi.stubEnv('PRODUCTION_JOBS_ENABLED', 'protrack-email-checks');
  vi.stubEnv('DTOOLS_API_KEY', undefined);
  vi.stubEnv('PARTNER_STORE_GMAIL_DAILY', undefined);
  resetEnvCache();
  const active = async () => (await getJobHealth(db)).filter(j => j.active).map(j => j.name).sort();
  const baseline = await active();
  // job-controls.test.ts owns the exact baseline. This switch must add only the three mail jobs and leave all others alone.
  expect(baseline).not.toContain('balances-snapone');
  vi.stubEnv('PARTNER_STORE_GMAIL_DAILY', 'true');
  resetEnvCache();
  expect(await active()).toEqual([...baseline, 'balances-snapone', 'balances-snapav', 'balances-origin'].sort());
  const admin = await loggedIn('admin@company.test');
  await admin.post('/api/admin/health/jobs/balances-snapone').send({ enabled: false }).expect(200);
  expect(await active()).toEqual([...baseline, 'balances-snapav', 'balances-origin'].sort());
  expect(await runJob(db, 'balances-snapone')).toEqual({ status: 'skipped', detail: 'Schedule is paused.' });
});

it('uses a single matching invoice to distinguish amended confirmations, leaving other conflicts unresolved', async () => {
  const earlier = { ...order, id: 'earlier', body: order.body.replace('19.99', '16.00') };
  const unmatched = [earlier, order].map(o => ({ ...o, id: 'other-' + o.id, body: o.body.replace('1234567', '9999999') }));
  vi.spyOn(mail, 'readPartnerMail').mockResolvedValueOnce([earlier, ...batch, ...unmatched]);
  await runSite(db, 'snapone', { trigger: 'manual', syncMail: true });
  const { orders } = await partnerSnapshot(db);
  expect(orders).toContainEqual(expect.objectContaining({ orderNumber: 'SO-1234567', totalCents: 1999, needsReview: false }));
  expect(orders).toContainEqual(expect.objectContaining({ orderNumber: 'SO-9999999', totalCents: null, needsReview: true }));
});

it('retries a transient scan on later cron ticks and stops after two retries', async () => {
  const scan = vi.spyOn(mail, 'readPartnerMail').mockRejectedValue(new Error('interrupted'));
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    // Use a future date so the test lease is valid against the database clock.
    const nextDay = new Date(Date.now() + 86_400_000);
    nextDay.setUTCHours(12, 7, 0, 0);
    vi.setSystemTime(nextDay);
    await ensureSites(db);
    for (let i = 0; i < 3; i++) {
      expect(await dueTrigger(db, 'snapone')).toBe('schedule');
      expect((await runSite(db, 'snapone', { trigger: 'schedule' })).status).toBe('error');
      await runSite(db, 'snapone', { trigger: 'refresh' });
      expect(await dueTrigger(db, 'snapone')).toBeNull();
      vi.setSystemTime(Date.now() + 15 * 60_000);
    }
    expect(await dueTrigger(db, 'snapone')).toBeNull();
    expect(scan).toHaveBeenCalledTimes(3);
    vi.setSystemTime(nextDay.getTime() + 86_400_000);
    expect(await dueTrigger(db, 'snapone')).toBe('schedule');
  } finally { vi.useRealTimers(); }
});

it('reconciles exact closed invoices once, keeps credits, and resumes monitoring next month', async () => {
  const path = '/api/balances/partner-store/reconcile';
  const admin = await loggedIn('admin@company.test');
  await createUser({ role: 'technician', email: 'tech@company.test' });
  const tech = await loggedIn('tech@company.test');
  await tech.post(path).send({}).expect(403);
  const next = new Date(Date.now() + 40 * 86_400_000);
  next.setUTCDate(17);
  next.setUTCHours(16, 0, 0, 0);
  const month = next.toISOString().slice(0, 7);
  const short = (day: string) => month.slice(5) + '/' + day + '/' + month.slice(0, 4);
  const later = new Date(next);
  later.setUTCMonth(later.getUTCMonth() + 1);
  const jan = later.toISOString().slice(0, 7);
  const laterShort = (day: string) => jan.slice(5) + '/' + day + '/' + jan.slice(0, 4);
  const item = (id: string, subject: string, pdf: string) => ({ ...order, id, subject: 'Snap One Partner Store ' + subject, body: '', pdfs: [pdf] });
  const docs = [
    item('start','Account Statement', 'Account statement Date ' + short('01') + ' Account number S111111 Total balance due 0.00 Total account balance 0.00'),
    ...['16','17'].map((day, i) => item('inv'+i, 'Invoice', 'Invoice number INV-1000' + i + ' Invoice date ' + short('05') + ' Due date ' + short(day) + ' Account number S111111 Invoice total 30.00 Invoice balance 30.00')),
    item('credit','Credit memo', 'Credit memo number SCN-12345 Credit memo date ' + short('15') + ' Account number S111111 Total -5.00'),
  ];
  const scan = vi.spyOn(mail, 'readPartnerMail').mockResolvedValueOnce(docs)
    .mockResolvedValueOnce([item('late','Receipt', 'Receipt number AR-9876 Payment date ' + short('16') + ' Amount paid $30.00 INV-10000')])
    .mockResolvedValueOnce([item('new','Receipt', 'Receipt number AR-9877 Payment date ' + laterShort('16') + ' Amount paid $30.00 INV-10001')])
    .mockResolvedValueOnce([item('next', 'Account Statement', 'Account statement Date ' + laterShort('17') + ' Account number S111111 Total balance due 0.00 Total account balance 0.00')]);
  // Preserve session expiry and the database lease clock while testing a future cycle.
  const config = await import('../../server/balances/config');
  const day = vi.spyOn(config, 'localDay').mockReturnValue(month + '-17');
  await admin.post(url).send({}).expect(200);
  const body = { statementDate: month + '-01', cycle: month + '-16', invoiceNumbers: ['INV-10000'], settledCents: 3000, netCents: 2500 };
  await admin.post(path).send({ ...body, netCents: 2501 }).expect(409);
  await admin.post(path).send({ ...body, invoiceNumbers: ['INV-10001'] }).expect(409);
  await admin.post(path).send(body).expect(200);
  await admin.post(path).send(body).expect(409);
  await runSite(db, 'snapone', { trigger: 'refresh' });
  expect(scan).toHaveBeenCalledTimes(1);
  expect((await getSite(db, 'snapone')).data).toMatchObject({ balanceDueCents: 2500, invoices: [{ invoiceNumber: 'INV-10001' }] });
  const saved = await partnerSnapshot(db);
  expect(saved).toMatchObject({ lastPaymentDate: null, paymentCount: 0, portalCheck: { count: 1, settledCents: 3000 } });
  expect(saved.warnings.join(' ')).not.toContain('16th');
  await admin.post(url).send({}).expect(200);
  expect((await getSite(db, 'snapone')).data).toMatchObject({ balanceDueCents: 2500 });
  day.mockReturnValue(jan + '-17');
  await runSite(db, 'snapone', { trigger: 'refresh' });
  expect((await partnerSnapshot(db)).warnings.join(' ')).toContain('16th');
  await admin.post(url).send({}).expect(200);
  expect((await getSite(db, 'snapone')).data).toMatchObject({ balanceDueCents: -500, invoices: [] });
  expect(await partnerSnapshot(db)).toMatchObject({ lastPaymentDate: jan + '-16', paymentCount: 1 });
  await admin.post(url).send({}).expect(200);
  expect((await partnerSnapshot(db)).portalCheck).toBeUndefined();
  expect((await getSite(db, 'snapone')).data).toMatchObject({ balanceDueCents: 0 });
});

it('preserves the opening balance through offline refresh, scans once and exports an authenticated workbook', async () => {
  await ensureSites(db);
  await db.update(balanceSites).set({ fetchedAt: new Date('2026-12-17T06:25:00Z'),
    data: { balanceDueCents: 0, creditLimitCents: 1000000, invoices: [] } }).where(eq(balanceSites.id, 'origin'));
  const admin = await loggedIn('admin@company.test');
  const scan = vi.spyOn(mail, 'readPartnerMail').mockResolvedValueOnce([{
    pdfs: [`Origin Acoustics
Invoice
#123456
12/17/2026
Bill To TOTAL $270.90
Due Date: 1/16/2027
Acct. No. Date Due Date Terms PO # Sales Order Shipping
Method Tracking
CU1000 12/17/2026 1/16/2027 Net 30 111111 Sales Order
#848484 FedEx
Subtotal $301.00
Charges $0.00
Discount $-30.10
Tax Total (%)
Total $270.90
Amount Due $270.90
Click Here to Pay Now
Origin Acoustics Invoice #123456 12/17/2026`],
    id: 'test', subject: 'Origin Acoustics: CU1000 Example Business - Invoice #123456',
    from: 'billing@originacoustics.com', body: '', date: '2026-12-18T00:30:00Z',
  }]).mockResolvedValue([]);
  await admin.post('/api/balances/sites/origin/run').send({ trigger: 'manual' }).expect(200);
  expect(scan).not.toHaveBeenCalled();
  expect((await runJob(db, 'balances-origin')).status).toBe('ok');
  expect((await runJob(db, 'balances-origin')).detail).toBe('Not due.');
  expect(scan).toHaveBeenCalledTimes(1);
  expect((await getSite(db, 'origin')).data).toMatchObject({ balanceDueCents: 27090 });
  await admin.post('/api/balances/mail/snapav/sync').send({}).expect(200);
  expect(scan).toHaveBeenCalledTimes(2);
  await admin.get('/api/balances/distributors.xlsx').expect('Content-Type', /spreadsheetml/).expect(200);
});
