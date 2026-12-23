// Private, synthetic follow-up. No live delivery or payment providers.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectionPolicy, type CollectionReview } from '@shared/collections';
import { DEFAULT_MONEY_SETTINGS } from '@shared/money';
import {
  customers, invoiceReminders, invoices, payments, stripeEvents, smsInboundMessages, smsMessages, smsOptOuts, timelineEvents, userPermissionOverrides,
} from '@shared/schema';
import * as dates from '../../server/lifecycle/store';
import { inspectCollection } from '../../server/money/collections';
import { issue, markSent } from '../../server/money/invoices';
import { runInvoiceReminders, saveMoneySettings } from '../../server/money/reminders';
import { setEmailSender } from '../../server/platform/email';
import { resetEnvCache } from '../../server/env';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const today = '2026-06-23'; // Tuesday in New York
const date = (n: number) => dates.addDays(today, n);
const at = (n: number) => new Date(date(n) + 'T15:00:00Z');
const phone = '+12155550118';
const policy = (kind: string, n: number, reviewed: number[] = []) =>
  collectionPolicy({ kind, today, due: date(-n), sent: date(-n), reviewed: new Set(reviewed) }).action;

it('plans each morning separately and leaves timing decisions and all intervention with people', () => {
  expect([1, 2, 3].map(n => policy('progress', n))).toEqual(Array(3).fill('progress_email'));
  expect([4, 5, 6].map(n => policy('progress', n))).toEqual(Array(3).fill('progress_both'));
  expect(policy('progress', 7)).toBe('personal');
  expect(policy('progress', 8)).toBe('personal');
  expect(policy('progress', 9, [7])).toBe('progress_both');
  expect(policy('progress', 10)).toBe('installation');
  expect(policy('progress', 12)).toBe('installation');
  expect(policy('progress', 13, [7, 10])).toBe('progress_both');
  expect(policy('progress', 14)).toBe('owner');
  expect(policy('progress', 30)).toBe('owner');
  expect([1, 2, 3, 4, 5].map(n => policy('final', n)))
    .toEqual(['grace', 'grace', 'final_timing', 'final_timing', 'final_timing']);
  expect(policy('change_order', 7)).toBe('change_timing');
  for (const kind of ['service', 'progress']) {
    const input = { kind, today, due: date(-8), sent: date(-8), reviewed: new Set<number>() };
    expect(collectionPolicy({ ...input, today: date(4), reviewed: new Set([7, 10]) }).action).toBe('weekend');
    if (kind === 'progress') expect(collectionPolicy({ ...input, today: date(4) }).action).toBe('installation');
    expect(collectionPolicy({ ...input, due: null }).action).toBe('dates');
    expect(collectionPolicy({ ...input, sent: date(-1) }).action).toBe('dates');
    expect(collectionPolicy({ ...input, sent: date(1) }).action).toBe('dates');
  }
});

async function setup(kind: 'service' | 'progress' | 'final', overdue: number) {
  const person = await createUser({ email: 'admin@example.test', role: 'admin' });
  const admin = await loggedIn(person.email);
  const [buyer] = await db.insert(customers).values({
    displayName: 'Example Residence', firstName: 'Taylor', email: 'owner@example.test', mobile: phone,
  }).returning();
  const { invoice } = await issue(db, {
    kind, customerId: buyer!.id, jobId: null, sourceKey: 'synthetic:' + randomUUID(), label: 'Example work',
    amountCents: 100000, dueDate: date(-overdue), dispatch: false,
  });
  await markSent(db, invoice, 'marked', null);
  await db.update(invoices).set({ sentAt: at(-overdue), issuedAt: at(-overdue) }).where(eq(invoices.id, invoice.id));
  const target = { subject: 'invoices' as const, id: invoice.id };
  const path = '/api/money/invoices/' + invoice.id;
  const plan = async () => (await admin.get(path + '/collection-plan').expect(200)).body.plan as CollectionReview;
  const read = async (day: string) => (await inspectCollection(db, target, day))?.view;
  const sent: string[] = [];
  const enableFake = async (failure?: 'timeout' | 'missing receipt' | 'blank receipt') => {
    setEmailSender({
      async send(msg, key) {
        sent.push(msg.to + '|' + key);
        if (failure === 'timeout') throw new Error('Synthetic timeout after provider accepted a request');
        if (failure === 'missing receipt') return { ok: true, status: 202 };
        if (failure === 'blank receipt') return { ok: true, status: 200, id: '  ' };
        return { ok: true, status: 200, id: 'test-delivery' };
      },
      async status() { return { ok: true }; },
    });
    await saveMoneySettings(db, { ...DEFAULT_MONEY_SETTINGS, remindersToClient: true, fromEmail: 'billing@example.test' }, person.id);
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
  };
  return { admin, person, invoice, customerId: buyer!.id, path, plan, read, target, sent, enableFake };
}

const decision = (p: CollectionReview, value: string) => ({
  today: p.today, level: p.level, expectedAction: p.action, contactAt: p.contactAt, eventId: p.eventId,
  decision: value, note: 'Verified with the office on the test record.',
});
const none = { prepared: 0, held: 0, sent: 0 };

describe('Collection reviews and delivery claims', () => {
  beforeEach(async () => {
    await resetDb();
    const original = dates.localDate;
    vi.spyOn(dates, 'localDate').mockImplementation(d => d ? original(d) : today);
  });
  afterEach(() => {
    setEmailSender(undefined);
    delete process.env.OUTBOUND_ENABLED;
    resetEnvCache();
    vi.restoreAllMocks();
  });

  it('claims an eligible legacy email once across two workers and a restart', async () => {
    const { enableFake, sent } = await setup('service', 7);
    await enableFake();
    const workers = await Promise.all([runInvoiceReminders(db), runInvoiceReminders(db)]);
    expect(workers).toContainEqual({ prepared: 1, sent: 1, held: 0 });
    expect(workers).toContainEqual(none);
    expect(await runInvoiceReminders(db)).toEqual(none);
    const rows = await db.select().from(invoiceReminders);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ plannedOn: today, level: 7, status: 'sent', providerId: 'test-delivery' });
    expect(sent).toEqual(['owner@example.test|invoice-reminder:' + rows[0]!.id]);
  });

  it('prepares both channels once, checks permission for this mobile and never hands a draft to a provider', async () => {
    const { admin, enableFake, plan, sent, path, customerId } = await setup('progress', 4);
    await enableFake();
    const p = await plan();
    expect(p).toMatchObject({ action: 'progress_both', email: expect.stringContaining('Hi Taylor'), text: null, permission: 'needs_evidence' });
    const allow = decision(p, 'sms_permitted');
    await admin.post(path + '/collection-review').send({ ...allow, mobile: '+12155550119' }).expect(409);
    await admin.post(path + '/collection-review').send({ ...allow, mobile: '(215) 555-0118' }).expect(200);
    const workers = await Promise.all([runInvoiceReminders(db), runInvoiceReminders(db)]);
    expect(workers).toContainEqual(none);
    expect(workers).toContainEqual({ prepared: 1, held: 1, sent: 0 });
    expect(await runInvoiceReminders(db)).toEqual(none);
    const rows = await db.select().from(invoiceReminders);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'draft', smsStatus: 'draft', body: expect.stringContaining('Taylor'), smsBody: expect.stringContaining('Taylor') });
    expect((await plan()).text).toContain('following up on invoice');
    await admin.post(path + '/collection-review').send(decision(p, 'reviewed')).expect(409); // stale day claim
    await db.update(customers).set({ mobile: '+12155550119' }).where(eq(customers.id, customerId));
    expect(await plan()).toMatchObject({ text: null, permission: 'needs_evidence' });
    await db.update(customers).set({ mobile: phone }).where(eq(customers.id, customerId));
    await db.insert(smsOptOuts).values({ phone });
    expect(await plan()).toMatchObject({ text: null, permission: 'opted_out' });
    expect(sent).toEqual([]);
    expect(await db.select().from(smsMessages)).toHaveLength(0);
  });

  it('pauses both channels for client contact and rechecks newer replies on review', async () => {
    const { admin, customerId, plan, path } = await setup('progress', 5);
    await admin.post(path + '/collection-review').send({ ...decision(await plan(), 'sms_permitted'), mobile: phone }).expect(200);
    await db.insert(smsInboundMessages).values({ phone, body: 'Private client text', createdAt: at(-2) });
    const reply = await plan();
    expect(reply).toMatchObject({ action: 'reply', contactAt: at(-2).toISOString(), email: null, text: null });
    expect(JSON.stringify(reply)).not.toContain('Private client text');
    expect(await runInvoiceReminders(db)).toEqual(none);
    await db.insert(timelineEvents).values({ customerId, kind: 'email', title: 'Re: client request', occurredAt: at(-1) });
    await admin.post(path + '/collection-review').send(decision(reply, 'contact_reviewed')).expect(409);
    await admin.post(path + '/collection-review').send(decision(await plan(), 'contact_reviewed')).expect(200);
    expect(await plan()).toMatchObject({ action: 'progress_both', text: expect.stringContaining('ProTech') });
    await admin.put(path + '/follow-up').send({ hold: { reason: 'promise', through: today } }).expect(200);
    expect(await plan()).toMatchObject({ action: 'pause', text: null, email: null });
    expect(await runInvoiceReminders(db)).toEqual(none);
    expect(await runInvoiceReminders(db, date(1))).toEqual({ prepared: 1, sent: 0, held: 1 });
    await db.update(invoices).set({ status: 'paid', paidCents: 100000 });
    expect(await plan()).toBeNull();
    expect(await runInvoiceReminders(db, date(2))).toEqual(none);
  });

  it('clears both draft channels for a pending ACH transfer without payment or outbound effects', async () => {
    const { enableFake, sent, invoice, admin, path, plan } = await setup('progress', 4);
    await enableFake();
    await admin.post(path + '/collection-review').send({ ...decision(await plan(), 'sms_permitted'), mobile: phone }).expect(200);
    expect(await plan()).toMatchObject({ email: expect.any(String), text: expect.any(String) });
    expect((await admin.get('/api/money/overview').expect(200)).body.summary)
      .toMatchObject({ outstanding: 100000, overdue: 1, overdueCents: 100000 });
    const [transfer] = await db.insert(payments).values({
      invoiceId: invoice.id, method: 'ach', status: 'pending', provider: 'stripe',
      amountCents: 100000, appliedCents: 100000,
    }).returning();
    expect(await plan()).toMatchObject({ action: 'pause', email: null, text: null });
    expect(await runInvoiceReminders(db)).toEqual(none);
    await db.update(invoices).set({ pendingCents: 100000 }).where(eq(invoices.id, invoice.id));
    expect(await plan()).toMatchObject({ action: 'pause', email: null, text: null });
    expect(await runInvoiceReminders(db, date(1))).toEqual(none);
    expect((await admin.get('/api/money/overview').expect(200)).body.summary)
      .toMatchObject({ outstanding: 100000, overdue: 0, overdueCents: 0 });
    expect(sent).toEqual([]);
    expect(await db.select().from(smsMessages)).toHaveLength(0);
    expect(await db.select().from(invoiceReminders)).toHaveLength(0);
    expect(await db.select().from(stripeEvents)).toHaveLength(0);
    expect(await db.select().from(payments)).toEqual([transfer]);
    expect((await db.select().from(invoices))[0]).toMatchObject({ paidCents: 0, pendingCents: 100000, status: 'sent' });
  });

  it.each(['timeout', 'missing receipt', 'blank receipt'] as const)('holds all levels after %s until an administrator checks the delivery provider', async failure => {
    const { admin, plan, path, enableFake, sent, read } = await setup('service', 7);
    await enableFake(failure);
    expect(await runInvoiceReminders(db)).toEqual({ prepared: 1, sent: 0, held: 1 });
    const pending = await plan();
    expect(pending).toMatchObject({ action: 'provider', emailStatus: 'uncertain' });
    expect((await db.select().from(invoiceReminders))[0]).toMatchObject({ status: 'uncertain', providerId: null });
    expect(await runInvoiceReminders(db)).toEqual(none);
    expect(await runInvoiceReminders(db, date(7))).toEqual(none);
    expect(await read(date(23))).toMatchObject({ action: 'provider' });
    const office = await createUser({ email: 'support@example.test', role: 'virtual_assistant' });
    await db.insert(userPermissionOverrides).values({ userId: office.id, module: 'balances', level: 'view' });
    const assistant = await loggedIn(office.email);
    const proof = decision(pending, 'provider_sent');
    await assistant.post(path + '/collection-review').send(proof).expect(403);
    await admin.post(path + '/collection-review').send({ ...proof, note: '' }).expect(400);
    await admin.post(path + '/collection-review').send(proof).expect(200);
    await admin.post(path + '/collection-review').send(proof).expect(409);
    expect(await runInvoiceReminders(db)).toEqual(none);
    expect(sent).toHaveLength(1);
    expect((await db.select().from(invoiceReminders))[0]).toMatchObject({ status: 'sent', review: { decision: 'provider_sent' } });
  });

  it('recognizes a process exit, historic uncertain responses and prior outbound texts', async () => {
    const { invoice, plan, path, admin, sent, enableFake } = await setup('service', 14);
    await enableFake();
    await db.insert(invoiceReminders).values({ invoiceId: invoice.id, level: 7, status: 'prepared', preparedAt: at(-7) });
    expect((await plan()).action).toBe('provider');
    await db.update(invoiceReminders).set({ status: 'held', detail: 'The email service refused it (0).' });
    expect(await runInvoiceReminders(db)).toEqual(none);
    await admin.post(path + '/collection-review').send(decision(await plan(), 'provider_not_sent')).expect(200);
    await db.insert(smsMessages).values({ phone, direction: 'outbound', body: 'Reminder for ' + invoice.number, status: 'delivered', sentAt: at(0) });
    expect(await runInvoiceReminders(db)).toEqual(none);
    expect(sent).toEqual([]);
  });

  it('keeps uncertain dates, grace and weekends private even with an enabled fake sender', async () => {
    const { read, enableFake, sent, invoice } = await setup('final', 1);
    await enableFake();
    expect(await read(today)).toMatchObject({ action: 'grace' });
    expect(await runInvoiceReminders(db)).toEqual(none);
    expect(await runInvoiceReminders(db, date(1))).toEqual(none);
    expect(await runInvoiceReminders(db, date(2))).toEqual({ prepared: 1, sent: 0, held: 1 });
    expect(await runInvoiceReminders(db, date(3))).toEqual(none);
    await db.update(invoices).set({ kind: 'service', dueDate: date(-8), sentAt: at(-8) }).where(eq(invoices.id, invoice.id));
    expect(await runInvoiceReminders(db, date(4))).toEqual({ prepared: 1, sent: 0, held: 1 });
    expect((await read(date(4)))?.action).toBe('weekend');
    expect(sent).toHaveLength(0);
  });

  it('limits drafts to staff sessions and denies agent review, even for an admin token', async () => {
    const { admin, person, target, path, plan } = await setup('progress', 7);
    const privatePlan = await plan();
    expect(privatePlan.email).toContain('Hi Taylor');
    const token = await admin.post('/api/admin/tokens').send({
      name: 'Synthetic billing reader', userId: person.id, scopes: ['crm:read', 'balances:read'],
    }).expect(201);
    const auth = 'Bearer ' + token.body.token;
    const fromApi = await request(app).get(path + '/collection-plan').set('Authorization', auth).expect(200);
    expect(fromApi.body.plan).toMatchObject({ action: 'personal', email: null, text: null });
    const response = await request(app).post('/mcp').set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'money_collection_plan', arguments: { target } } });
    const text = response.body.result.content[0].text;
    expect(text).toContain('personal');
    expect(text).not.toMatch(/Hi Taylor|owner@example|2155550118|\/pay\//);
    await request(app).post(path + '/collection-review').set('Authorization', auth).send(decision(privatePlan, 'reviewed')).expect(403);
    const tech = await createUser({ email: 'crew@example.test', role: 'technician' });
    const field = await loggedIn(tech.email);
    await field.get('/api/money/collections').expect(403);
    await field.get(path + '/collection-plan').expect(403);
  });
});
