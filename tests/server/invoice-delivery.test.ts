import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_MONEY_SETTINGS } from '@shared/money';
import { customers, invoices, payments, timelineEvents, userPermissionOverrides } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { addDays, localDate } from '../../server/lifecycle/store';
import { inspectCollection } from '../../server/money/collections';
import { issue, loadInvoice, sendInvoice } from '../../server/money/invoices';
import { savePaymentSettings } from '../../server/money/payment-settings';
import { saveMoneySettings } from '../../server/money/reminders';
import { setEmailSender, type EmailResult } from '../../server/platform/email';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const email = 'buyer@example.test';
const note = 'Verified in a synthetic provider record.';
const status = async () => ({ ok: true });

async function setup() {
  const person = await createUser({ email: 'admin@example.test', role: 'admin' });
  const admin = await loggedIn(person.email);
  const [buyer] = await db.insert(customers).values({ firstName: 'Taylor', displayName: 'Example House', email }).returning();
  const { invoice } = await issue(db, {
    customerId: buyer!.id, kind: 'service', jobId: null, sourceKey: 'synthetic:' + randomUUID(), amountCents: 12000,
    label: 'Synthetic service visit', dispatch: false,
  });
  const calls: string[] = [];
  const fake = (fn?: () => Promise<EmailResult>) => {
    setEmailSender({
      async send(message, key) {
        calls.push(key);
        expect(message.to).toBe(email);
        return fn ? fn() : { ok: true, status: 200, id: 'synthetic-receipt' };
      },
      status,
    });
  };
  fake();
  await savePaymentSettings(db, { emailInvoices: true }, person.id);
  await saveMoneySettings(db, { ...DEFAULT_MONEY_SETTINGS, fromEmail: 'billing@example.test' }, person.id);
  process.env.OUTBOUND_ENABLED = 'true';
  resetEnvCache();
  const path = '/api/money/invoices/' + invoice.id;
  const read = () => loadInvoice(db, invoice.id);
  const again = (attemptId: string | null) => ({ attemptId, recipient: email, balanceCents: 12000, note });
  return { admin, person, calls, fake, path, read, invoice, again };
}

describe('Original invoice delivery and intentional extra copies', () => {
  beforeEach(async () => { await resetDb(); });
  afterEach(() => {
    delete process.env.OUTBOUND_ENABLED;
    setEmailSender(undefined);
    resetEnvCache();
  });

  it('only one runtime can send, an ordinary retry is inert and a deliberate resend checks the prior receipt and balance', async () => {
    const { admin, calls, fake, path, read, invoice, again } = await setup();
    fake(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
      return { ok: true, status: 200, id: 'synthetic-receipt' };
    });
    const first = await Promise.all([admin.post(path + '/send'), admin.post(path + '/send')]);
    expect(first.map(r => r.status)).toContain(200);
    expect(first.every(r => [200, 409].includes(r.status))).toBe(true);
    await admin.post(path + '/send').expect(200);
    const row = await read();
    expect(row).toMatchObject({ status: 'sent', sendState: 'sent', sendCount: 1, deliveryProviderId: 'synthetic-receipt', deliveryRecipient: email });
    expect(calls).toEqual(['invoice-email:' + invoice.id + ':1']);
    const repeat = again(row.deliveryAttempt);
    await admin.post(path + '/resend').send({ ...repeat, balanceCents: 1000 }).expect(409);
    await admin.post(path + '/resend').send({ ...repeat, recipient: 'stale@example.test' }).expect(409);
    await admin.post(path + '/resend').send({ ...repeat, note: '' }).expect(400);
    const both = await Promise.all([admin.post(path + '/resend').send(repeat), admin.post(path + '/resend').send(repeat)]);
    expect(both.map(r => r.status).sort()).toEqual([200, 409]);
    await admin.post(path + '/resend').send(repeat).expect(409);
    const second = await read();
    expect(second.sentAt).toEqual(row.sentAt);
    expect(second.sendCount).toBe(2);
    expect(second.deliveryAttempt).not.toBe(row.deliveryAttempt);
    expect(calls).toEqual(['invoice-email:' + invoice.id + ':1', 'invoice-email:' + invoice.id + ':2']);
    expect((await db.select().from(timelineEvents)).filter(e => e.sourceRef?.startsWith('invoice-sent:'))).toHaveLength(1);
    expect(await db.select().from(invoices)).toHaveLength(1);
    expect(await db.select().from(payments)).toHaveLength(0);
  });

  it.each(['network error', 'missing receipt', 'blank receipt', 'previous request in progress'])(
    'blocks automatic and manual retry, mark-sent and void until an admin verifies unknown delivery after %s', async reason => {
    const { admin, person, calls, fake, path, read, invoice, again } = await setup();
    fake(async () => {
      if (reason === 'network error') throw new Error('Synthetic network disconnect');
      if (reason === 'previous request in progress') return { ok: false, status: 409 };
      return reason === 'missing receipt' ? { ok: true, status: 202 } : { ok: true, status: 200, id: '  ' };
    });
    const attempted = await admin.post(path + '/send').expect(200);
    expect(attempted.body.state).toBe('uncertain');
    const pending = await read();
    const queue = await admin.get('/api/money/collections').expect(200);
    expect(queue.body.items).toMatchObject([{ id: invoice.id, action: 'invoice_delivery', day: 0 }]);
    expect(queue.text).not.toContain(email);
    const today = await admin.get('/api/today').expect(200);
    expect(today.text).toContain('Check invoice delivery');
    expect(today.text).not.toContain('/pay/');
    expect(pending).toMatchObject({ sentAt: null, sendCount: 0, status: 'issued', sendState: 'uncertain', deliveryProviderId: null });
    await admin.post(path + '/send').expect(409);
    await admin.post(path + '/mark-sent').expect(409);
    await admin.post(path + '/void').send({ reason: 'A duplicate' }).expect(409);
    await expect(sendInvoice(db, invoice.id, { actorUserId: null, auto: true })).rejects.toMatchObject({ code: 'delivery_uncertain' });
    const proof = { attemptId: pending.deliveryAttempt, deliveredOn: localDate(), note, outcome: 'sent' };
    const office = await createUser({ email: 'assistant@example.test', role: 'virtual_assistant' });
    await db.insert(userPermissionOverrides).values({ userId: office.id, module: 'balances', level: 'view' });
    const clerk = await loggedIn(office.email);
    await clerk.post(path + '/send').expect(409);
    await clerk.post(path + '/delivery-review').send(proof).expect(403);
    await clerk.post(path + '/resend').send(again(pending.deliveryAttempt)).expect(403);
    const token = await admin.post('/api/admin/tokens').send({
      userId: person.id, name: 'Synthetic reviewer', scopes: ['crm:read', 'balances:read'],
    }).expect(201);
    const auth = 'Bearer ' + token.body.token;
    await request(app).post(path + '/delivery-review').set('Authorization', auth).send(proof).expect(403);
    await request(app).post(path + '/resend').set('Authorization', auth).send(again(pending.deliveryAttempt)).expect(403);
    const tool = await request(app).post('/mcp').set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'money_invoice_get', arguments: { invoiceId: invoice.id } } });
    const text = tool.body.result.content[0].text;
    expect(text).toContain('uncertain');
    expect(text).not.toMatch(/buyer@example|deliveryAttempt|deliveryProviderId|\/pay\//);
    await admin.post(path + '/delivery-review').send({ ...proof, deliveredOn: addDays(localDate(), 1) }).expect(400);
    await admin.post(path + '/delivery-review').send({ ...proof, note: '' }).expect(400);
    await admin.post(path + '/delivery-review').send({ ...proof, attemptId: randomUUID() }).expect(409);
    await admin.post(path + '/delivery-review').send(proof).expect(200);
    await admin.post(path + '/delivery-review').send(proof).expect(409);
    await admin.post(path + '/send').expect(200);
    expect(await read()).toMatchObject({ sendState: 'sent', status: 'sent', sendCount: 1 });
    expect(calls).toHaveLength(1);
  });

  it('treats an expired claim and historical refused (0) as unknown, and never retries at the point of review', async () => {
    const { admin, calls, read, path, invoice } = await setup();
    const attemptId = randomUUID();
    const proof = { attemptId, deliveredOn: null, note, outcome: 'not_sent' };
    await db.update(invoices).set({ deliveryAttempt: attemptId, deliveryStartedAt: new Date(), sendState: 'sending' }).where(eq(invoices.id, invoice.id));
    await admin.post(path + '/delivery-review').send(proof).expect(409);
    await db.update(invoices).set({ deliveryStartedAt: new Date(Date.now() - 6 * 60_000) }).where(eq(invoices.id, invoice.id));
    expect((await admin.get(path).expect(200)).body.invoice.sendState).toBe('uncertain');
    await admin.post(path + '/send').expect(409);
    await admin.post(path + '/delivery-review').send(proof).expect(200);
    await db.update(invoices).set({ deliveryAttempt: null, deliveryStartedAt: null, sendState: 'held', sendDetail: 'The email service refused it (0).' });
    await admin.post(path + '/send').expect(409);
    await admin.post(path + '/delivery-review').send({ ...proof, attemptId: null }).expect(200);
    expect(await read()).toMatchObject({ sendState: 'held', sentAt: null, sendCount: 0 });
    expect(calls).toHaveLength(0);
    await admin.post(path + '/send').expect(200);
    expect(calls).toHaveLength(1);
  });

  it('keeps previous delivery when an extra copy times out and holds reminders and pending transfers', async () => {
    const { admin, fake, calls, read, path, invoice, again } = await setup();
    await admin.post(path + '/send').expect(200);
    const first = await read();
    fake(async () => ({ ok: false, status: 504, id: 'synthetic-timeout' }));
    await admin.post(path + '/resend').send(again(first.deliveryAttempt)).expect(200);
    const attempt = await read();
    expect(attempt).toMatchObject({ status: 'sent', sendCount: 1, sentAt: first.sentAt, sendState: 'uncertain' });
    const plan = await inspectCollection(db, { subject: 'invoices', id: invoice.id }, addDays(localDate(), 14));
    expect(plan?.view).toMatchObject({ action: 'invoice_delivery', email: null, text: null });
    await admin.post(path + '/delivery-review').send({ attemptId: attempt.deliveryAttempt, deliveredOn: null, note, outcome: 'not_sent' }).expect(200);
    expect(await read()).toMatchObject({ sendState: 'sent', sentAt: first.sentAt, sendCount: 1 });
    await db.insert(payments).values({ invoiceId: invoice.id, provider: 'stripe', status: 'pending', method: 'ach', amountCents: 12000, appliedCents: 12000 });
    await admin.post(path + '/resend').send(again(attempt.deliveryAttempt)).expect(409);
    expect(calls).toHaveLength(2);
  });

  it('preserves payment recorded while the email provider is returning', async () => {
    const { admin, fake, path, read, invoice } = await setup();
    fake(async () => {
      await db.update(invoices).set({ status: 'paid', paidCents: invoice.amountCents, paidAt: new Date() }).where(eq(invoices.id, invoice.id));
      return { ok: true, status: 200, id: 'synthetic-payment-race' };
    });
    await admin.post(path + '/send').expect(200);
    expect(await read()).toMatchObject({ status: 'paid', paidCents: 12000, sendState: 'sent' });
  });
});
