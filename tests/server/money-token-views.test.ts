import { beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import express from 'express';
import { errorHandler } from '../../server/lib/http';
import { loadPrincipal } from '../../server/access/permissions';
import { moneyRoutes } from '../../server/money/routes';
import { customers, invoiceMilestones, invoices, jobBudgets, payments, projects, qboConnection } from '@shared/schema';
import { DEFAULT_MONEY_SETTINGS } from '@shared/money';
import { localDate } from '../../server/lifecycle/store';
import { issue } from '../../server/money/invoices';
import { createMilestoneSchedule } from '../../server/money/milestones';
import { savePaymentSettings } from '../../server/money/payment-settings';
import { saveMoneySettings } from '../../server/money/reminders';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const hidden = 'PRIVATE-BILLING-FIXTURE';
beforeEach(resetDb);

async function fixture() {
  const person = await createUser({ email: 'office@example.test', role: 'admin', name: 'Synthetic office' });
  const admin = await loggedIn(person.email);
  const [buyer] = await db.insert(customers).values({ displayName: 'Test Home', email: hidden + '@example.test', firstName: 'Taylor' }).returning();
  const [job] = await db.insert(projects).values({ name: 'Synthetic theater', customerId: buyer!.id, priceCents: 20000 }).returning();
  const jobId = job!.id;
  const { milestones } = await createMilestoneSchedule(db, jobId, { terms: 'standard', acceptedOn: localDate(), userId: null });
  const milestoneId = milestones[0]!.id;
  const { invoice } = await issue(db, {
    sourceKey: 'milestone:' + milestoneId, jobId, customerId: buyer!.id, kind: 'deposit', label: 'Agreed deposit',
    amountCents: 10000, milestoneId, dispatch: false,
  });
  await db.update(invoiceMilestones).set({ invoiceUrl: 'https://example.test/pay/' + hidden, paymentRef: hidden, approvalNote: hidden })
    .where(eq(invoiceMilestones.id, milestoneId));
  await db.update(invoices).set({ sendDetail: hidden, deliveryProviderId: hidden }).where(eq(invoices.id, invoice.id));
  const [entry] = await db.insert(payments).values({
    invoiceId: invoice.id, jobId, customerId: buyer!.id, method: 'ach', provider: 'stripe', status: 'pending',
    amountCents: 200, appliedCents: 200, note: hidden, providerRef: hidden, verifyUrl: 'https://example.test/' + hidden, methodDetail: hidden,
  }).returning();
  await db.insert(qboConnection).values({ id: 'default', lastSyncDetail: hidden });
  await db.insert(jobBudgets).values({ jobId, budgetHours: 10, note: hidden });
  await saveMoneySettings(db, { ...DEFAULT_MONEY_SETTINGS, reminderSubject: hidden }, person.id);
  await savePaymentSettings(db, { terms: hidden }, person.id);
  const token = async (scopes: string[]) => {
    const res = await admin.post('/api/admin/tokens').send({ name: 'Synthetic role', userId: person.id, scopes }).expect(201);
    const auth = 'Bearer ' + res.body.token;
    return {
      get: (url: string) => request(app).get('/api/money/' + url).set('Authorization', auth),
      call: (tool: string, args = {}) => request(app).post('/api/agent/tools/money_' + tool).set('Authorization', auth).send(args),
    };
  };
  const paths = ['invoices', 'invoices/' + invoice.id, 'jobs/' + jobId + '/invoices', 'milestones/' + milestoneId + '/check',
    'jobs/' + jobId + '/billing', 'customers/' + buyer!.id + '/billing', 'payments', 'payments/' + entry!.id, 'payments.csv', 'overview'];
  return { admin, person, jobId, invoice, token, paths };
}

it('requires both CRM and Balances when a token reads a client ledger, including admin credentials', async () => {
  const { paths, token, jobId } = await fixture();
  for (const scopes of [['crm:read'], ['balances:read']]) {
    const { get } = await token(scopes);
    for (const path of paths) await get(path).expect(403);
    await get('jobs/' + jobId + '/labor').expect(403);
  }
});

it('keeps checkout capabilities, correspondence, provider references and crew notes out of scoped results', async () => {
  const { admin, paths, token, jobId, invoice } = await fixture();
  const { get, call } = await token(['crm:read', 'balances:read']);
  for (const path of [...paths, 'settings', 'payments/settings', 'qbo/status']) {
    const res = await get(path).expect(200);
    expect(res.text, path).not.toContain(hidden);
    expect(res.text, path).not.toContain(invoice.payToken);
    expect(res.text, path).not.toMatch(/payUrl|verifyUrl|deliveryProviderId|publishableKey|lastSyncDetail/);
  }
  const item = await get('invoices/' + invoice.id);
  expect(item.body.invoice).toMatchObject({ number: invoice.number, amountCents: 10000, lines: [{ label: 'Agreed deposit', amountCents: 10000 }] });
  expect((await get('payments?q=' + hidden)).body.rows).toEqual([]);
  expect((await get('overview')).body).toMatchObject({ labor: [], untagged: null });
  await get('jobs/' + jobId + '/labor').expect(403);
  const labor = await token(['crm:read', 'balances:read', 'timeclock:read', 'proposals:read']);
  const detail = await labor.get('jobs/' + jobId + '/labor').expect(200);
  expect(detail.body.budgetHours).toBe(10);
  expect(detail.text).not.toMatch(/PRIVATE-BILLING|byWorker|byType/);
  const settings = await call('payment_settings').expect(200);
  expect(settings.text).toContain('emailInvoices');
  expect(settings.body.result.settings.paymentInstructions).toBe('custom');
  expect(settings.text).not.toMatch(/PRIVATE-BILLING|publishableKey|webhookUrl/);
  const office = await admin.get('/api/money/invoices/' + invoice.id).expect(200);
  expect(office.body.invoice.payUrl).toContain(invoice.payToken);
  expect(office.body.customer.email).toContain(hidden);
  expect(office.body.payments[0].verifyUrl).toContain(hidden);
});

it('denies device principals in the money router even if a display inherits a staff role', async () => {
  const { person, paths } = await fixture();
  const principal = await loadPrincipal(db, person.id);
  const display = express();
  display.use((req, _res, next) => { req.principal = { ...principal!, via: 'device' }; next(); });
  display.use('/money', moneyRoutes(db), errorHandler);
  for (const path of [...paths, 'settings', 'payments/settings', 'qbo/status', 'today', 'dtools-archive?kind=invoice'])
    await request(display).get('/money/' + path).expect(403);
});
