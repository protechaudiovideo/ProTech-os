// H27. Run the registered morning job with a real database and only in-process providers.
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CollectionReview } from '@shared/collections';
import { DEFAULT_MONEY_SETTINGS } from '@shared/money';
import {
  customers, invoiceReminders, invoices, payments, projects, servicePlans, serviceSites, siteEquipment,
  smsMessages, stripeEvents,
} from '@shared/schema';
import { holdReason, setClickSendFetch } from '../../server/autosms/clicksend';
import { resetEnvCache } from '../../server/env';
import * as dates from '../../server/lifecycle/store';
import { issue, markSent } from '../../server/money/invoices';
import { saveMoneySettings } from '../../server/money/reminders';
import { setPayGateway } from '../../server/money/stripe';
import { createFakeStripe } from '../../server/money/stripe-fake';
import { handleStripeEvent } from '../../server/money/webhooks';
import { setEmailSender } from '../../server/platform/email';
import { runJob } from '../../server/platform/jobs';
import { clearUnifiCache, setUnifiFetch, unifiConfigured } from '../../server/service/unifi';
import { app, createUser, db, loggedIn, ORIGIN, resetDb } from './helpers';

const tuesday = '2026-06-23';
const mobile = '+12155550118';
const amountCents = 100_000;
const quiet = { prepared: 0, held: 0, sent: 0 };
let today: string;

beforeEach(async () => {
  await resetDb();
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected network request in private fixture'); }));
  for (const [key, value] of Object.entries({
    UNIFI_SITE_MANAGER_API_KEY: 'private-test-key',
    VERCEL_ENV: '', CRON_SECRET: 'synthetic-private-scheduler', OUTBOUND_ENABLED: 'true',
    CLICKSEND_USERNAME: 'fixture', CLICKSEND_API_KEY: 'fixture', CLICKSEND_FROM: '+12155550119',
    STRIPE_SECRET_KEY: '', STRIPE_TEST_SECRET_KEY: '', STRIPE_PUBLISHABLE_KEY: '',
    STRIPE_TEST_PUBLISHABLE_KEY: '', STRIPE_PAYMENTS_ENABLED: 'false',
  })) vi.stubEnv(key, value);
  resetEnvCache();
  today = tuesday;
  const original = dates.localDate;
  vi.spyOn(dates, 'localDate').mockImplementation(d => d ? original(d) : today);
});

afterEach(() => {
  setUnifiFetch(null);
  clearUnifiCache();
  setClickSendFetch(null);
  setEmailSender(undefined);
  setPayGateway(null);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetEnvCache();
});

async function morning() {
  const result = await runJob(db, 'money-daily');
  expect(result.status, result.detail).toBe('ok');
  const report = JSON.parse(result.detail!);
  expect(report).toMatchObject({ invoicesIssued: 0, renewals: { reminded: 0, renewed: 0, ended: 0 } });
  return report.reminders;
}

it.each([
  ['progress', 'promise'], ['progress', 'pending ACH'],
  ['service', 'promise'], ['service', 'pending ACH'],
] as const)('holds %s reminders for a %s without a gateway call, a message or any change to service', async (kind, hold) => {
  // The equipment integration is read-only. No request to the site should occur.
  const deviceRequest = vi.fn(async () => Response.json({ data: [] }));
  clearUnifiCache();
  setUnifiFetch(deviceRequest);
  expect(unifiConfigured()).toBe(true);
  const stripe = createFakeStripe();
  const charge = vi.spyOn(stripe, 'createPaymentIntent');
  const confirm = vi.spyOn(stripe, 'confirm');
  setPayGateway(stripe);
  const email = vi.fn(async () => ({ ok: true, status: 200, id: 'private-email' }));
  const sms = vi.fn(async () => Response.json({ response_code: 'SUCCESS', data: { messages: [{ message_id: 'private-text' }] } }));
  setEmailSender({ send: email, async status() { return { ok: true }; } });
  setClickSendFetch(sms);
  expect(holdReason()).toBeNull();

  const person = await createUser({ role: 'admin', email: 'office@example.test' });
  const admin = await loggedIn(person.email);
  await saveMoneySettings(db, { ...DEFAULT_MONEY_SETTINGS, remindersToClient: true, fromEmail: 'billing@example.test' }, person.id);
  const [payer] = await db.insert(customers).values({
    displayName: 'Test home', firstName: 'Taylor', email: 'payer@example.test', mobile,
  }).returning();
  const customerId = payer!.id;
  const [job] = await db.insert(projects).values({ name: 'Test installation', customerId }).returning();
  const [site] = await db.insert(serviceSites).values({ name: 'Test home', customerId, unifiHostId: 'fixture-host' }).returning();
  const jobId = job!.id, siteId = site!.id;
  const [router] = await db.insert(siteEquipment).values({ jobId, siteId, name: 'Router', installedOn: '2026-05-01' }).returning();
  const [coverage] = await db.insert(servicePlans).values({
    jobId, siteId, customerId, tier: 'priority', priceCents: 50000, startDate: '2026-05-01', renewalDate: '2027-05-01',
  }).returning();

  // Progress day four has two permitted drafts. Service day seven has an enabled email sender.
  const dueDate = dates.addDays(today, kind === 'progress' ? -4 : -7);
  const { invoice } = await issue(db, {
    jobId, customerId, kind, amountCents, dueDate, label: 'Test work', sourceKey: 'fixture:collection', dispatch: false,
  });
  await markSent(db, invoice, 'marked', null);
  const sentAt = new Date(dueDate + 'T15:00:00Z');
  await db.update(invoices).set({ sentAt, issuedAt: sentAt }).where(eq(invoices.id, invoice.id));
  const path = '/api/money/invoices/' + invoice.id;
  const plan = async () => (await admin.get(path + '/collection-plan').expect(200)).body.plan as CollectionReview;
  const before = await plan();
  if (kind === 'progress') {
    await admin.post(path + '/collection-review').send({
      today, level: before.level, expectedAction: before.action, contactAt: before.contactAt, eventId: before.eventId,
      decision: 'sms_permitted', mobile, note: 'Payer confirmed this number in the test fixture.',
    }).expect(200);
    expect(await plan()).toMatchObject({ action: 'progress_both', permission: 'confirmed', email: expect.any(String), text: expect.any(String) });
  } else expect(before.action).toBe('legacy_email');

  const through = dates.addDays(tuesday, 1);
  const pending = hold === 'pending ACH';
  if (pending) {
    // Only the payer starts a transfer. Feed its processing event through the real ledger.
    const pay = '/api/public/pay/' + invoice.payToken;
    const start = await request(app).post(pay + '/intent').set('Host', '127.0.0.1').set('Origin', ORIGIN).send({ method: 'ach' }).expect(200);
    expect(charge).toHaveBeenCalledWith(expect.objectContaining({ amountCents, method: 'ach' }), expect.any(String));
    const transfer = stripe.confirm(start.body.intentId, 'processing');
    expect(await handleStripeEvent(db, stripe.event('payment_intent.processing', transfer))).toBe('processed');
    expect((await request(app).get(pay).expect(200)).body.pay.available).toBe(false);
    expect(charge).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    charge.mockClear();
    confirm.mockClear();
  } else {
    await admin.put(path + '/follow-up').send({ hold: { reason: 'promise', through } }).expect(200);
  }

  const ledger = await db.select().from(payments);
  const events = await db.select().from(stripeEvents);
  const issued = await db.select().from(invoices);
  expect(ledger).toHaveLength(pending ? 1 : 0);
  expect(events).toHaveLength(pending ? 1 : 0);
  if (pending) expect(ledger[0]).toMatchObject({ method: 'ach', status: 'pending', amountCents, invoiceId: invoice.id });
  expect(issued[0]).toMatchObject({ status: 'sent', paidCents: 0, pendingCents: pending ? amountCents : 0 });
  const gatewayBefore = structuredClone({ calls: stripe.calls, intents: stripe.intents });
  for (const day of [tuesday, through]) {
    today = day;
    expect(await plan()).toMatchObject({ action: 'pause', email: null, text: null });
    expect(await morning()).toEqual(quiet);
  }
  expect(email).not.toHaveBeenCalled();
  expect(await db.select().from(invoiceReminders)).toHaveLength(0);

  // The date is inclusive. Only a promise may expire, and it cannot initiate payment.
  today = dates.addDays(through, 1);
  if (pending) {
    expect(await plan()).toMatchObject({ action: 'pause', email: null, text: null });
    expect(await morning()).toEqual(quiet);
    expect(await db.select().from(invoiceReminders)).toHaveLength(0);
  } else if (kind === 'progress') {
    expect(await plan()).toMatchObject({ action: 'progress_both', email: expect.any(String), text: expect.any(String) });
    expect(await morning()).toEqual({ prepared: 1, held: 1, sent: 0 });
  } else {
    expect(await morning()).toEqual({ prepared: 1, held: 0, sent: 1 });
  }
  expect(email).toHaveBeenCalledTimes(!pending && kind === 'service' ? 1 : 0);
  expect(sms).not.toHaveBeenCalled();
  expect(await db.select().from(smsMessages)).toHaveLength(0);
  expect(charge).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  expect({ calls: stripe.calls, intents: stripe.intents }).toEqual(gatewayBefore);
  expect(await db.select().from(payments)).toEqual(ledger);
  expect(await db.select().from(stripeEvents)).toEqual(events);
  expect(await db.select().from(invoices)).toEqual(issued);
  expect(await db.select().from(projects)).toEqual([job]);
  expect(await db.select().from(serviceSites)).toEqual([site]);
  expect(await db.select().from(siteEquipment)).toEqual([router]);
  expect(await db.select().from(servicePlans)).toEqual([coverage]);
  expect(deviceRequest).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
