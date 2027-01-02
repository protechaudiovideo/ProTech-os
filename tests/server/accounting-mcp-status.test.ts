import { expect, it } from 'vitest';
import request from 'supertest';
import { accountingRecords, accountingSettings, balanceRuns, balanceSites, balanceState } from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

it('reads saved finance snapshots without initialization, diagnostic leaks, sync or payment actions', async () => {
  await resetDb();
  const manager = await createUser({ email: 'manager@example.com', role: 'admin' });
  const worker = await createUser({ email: 'worker@example.com', role: 'technician' });
  const admin = await loggedIn(manager.email);
  const mint = async (scope: string, userId = manager.id) => (await admin.post('/api/admin/tokens')
    .send({ name: 'Fixture', userId, scopes: [scope] }).expect(201)).body.token as string;
  const reader = await mint('balances:read');
  const writer = await mint('balances:write');
  const call = (name: string, body: object = {}, token = reader) =>
    request(app).post('/api/agent/tools/balances_' + name).set('Authorization', 'Bearer ' + token).send(body);
  await call('status', {}, await mint('balances:read', worker.id)).expect(403);
  await call('accounting_status', {}, await mint('crm:read')).expect(403);
  await call('status', { refresh: true }).expect(400);
  await call('run_history', { site: 'origin' }).expect(403);
  expect((await call('status').expect(200)).body.result.sites).toHaveLength(3);
  expect(await db.select().from(balanceSites)).toHaveLength(0);
  await call('accounting_status').expect(200);
  expect(await db.select().from(accountingSettings)).toHaveLength(0);

  await db.insert(balanceSites).values({
    id: 'origin', lastStatus: 'error', lastReason: 'site_unavailable', lastMessage: 'private',
    fetchedAt: new Date(), data: { balanceDueCents: 12500, paymentMethods: [{ rawValue: 'private' }],
      invoices: [{ invoiceNumber: 'N1', balanceCents: 12500, reference: 'private', dueDate: '2026-12-31' }] },
  });
  await db.insert(balanceRuns).values({
    siteId: 'origin', trigger: 'manual', outcome: 'error', message: 'private', diagnostic: { screenshotKey: 'private' },
  });
  const pending = await call('status', { site: 'origin' }).expect(200);
  expect(pending.body.result.sites[0]).toMatchObject({ estimate: true, status: 'pending', balanceDueCents: null });
  expect((await call('invoices', { site: 'origin' })).body.result.invoices).toEqual([]);
  await db.insert(balanceState).values({ key: 'origin:sync', value: {
    attemptedDay: '2026-12-17', lastSyncAt: '2026-12-16T12:00:00Z', warnings: [],
  } });
  const snapshot = await call('status', { site: 'origin' }).expect(200);
  expect(snapshot.body.result.sites).toEqual([expect.objectContaining({ status: 'error', balanceDueCents: 12500 })]);
  const invoices = await call('invoices', { site: 'origin', invoiceNumber: 'N1' }).expect(200);
  expect(invoices.body.result.invoices[0]).toMatchObject({ balanceCents: 12500, dueDate: '2026-12-31', paymentBlocked: false });
  const history = await call('run_history', { site: 'origin' }, writer).expect(200);
  expect(history.body.result.runs).toHaveLength(1);
  for (const r of [snapshot, history, invoices]) expect(r.text).not.toMatch(/private|diagnostic|screenshotKey|rawValue|paymentMethods/);

  await db.insert(accountingSettings).values({
    id: 'default', lastRunDetail: 'private', config: { depositAccount: { id: 'private', name: 'private' } },
  });
  await db.insert(accountingRecords).values(['waiting', 'pending', 'failed'].map(status => ({
    status, kind: 'invoice', direction: 'out', requestId: status, dedupeKey: status,
    summary: 'private', lastError: 'private', payload: { secret: 'private' }, detail: 'private',
  })));
  const status = await call('accounting_status').expect(200);
  expect(status.body.result.counts).toMatchObject({ waiting: 2, failed: 1 });
  expect(status.body.result.mapping.depositAccountSelected).toBe(true);
  const first = await call('accounting_records', { status: 'waiting', limit: 1 }).expect(200);
  expect(first.body.result.nextOffset).toBe(1);
  const second = await call('accounting_records', { status: 'waiting', limit: 1, offset: 1 }).expect(200);
  expect(second.body.result.nextOffset).toBeNull();
  expect(second.body.result.records[0].id).not.toBe(first.body.result.records[0].id);
  for (const r of [status, first, second]) expect(r.text).not.toMatch(/private|payload|candidates|requestId|lastError|realmId/);
  await call('accounting_records', { limit: 101 }).expect(400);
  await call('accounting_records', { jobId: 'not-a-job' }).expect(400);
  const other = await call('accounting_records', { jobId: 'dafbc933-0c78-470b-af42-603e9f7fd4e2' }).expect(200);
  expect(other.body.result.records).toEqual([]);
  expect(await db.select().from(balanceRuns)).toHaveLength(1);
});

it('limits distributor ledger discovery and history to the requested site and sanitized evidence', async () => {
  await resetDb();
  const owner = await createUser({ email: 'finance@example.test', role: 'admin' });
  const staff = await createUser({ email: 'worker@example.test', role: 'technician' });
  const admin = await loggedIn(owner.email);
  const mint = async (scope: string, userId = owner.id) => 'Bearer ' + (await admin.post('/api/admin/tokens')
    .send({ name: 'Finance test', userId, scopes: [scope] }).expect(201)).body.token;
  const read = await mint('balances:read');
  const name = 'balances_mail_ledger';
  const call = (body: object, auth = read) =>
    request(app).post('/api/agent/tools/' + name).set('Authorization', auth).send(body);
  const rpc = (auth: string, method: string, params: object = {}) =>
    request(app).post('/mcp').set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200);
  const list = async (auth: string) => (await rpc(auth, 'tools/list')).body.result.tools.map((t: { name: string }) => t.name);
  expect(await list(read)).toContain(name);
  for (const denied of [await mint('crm:read'), await mint('balances:read', staff.id)]) {
    expect(await list(denied)).not.toContain(name);
    await call({ site: 'origin' }, denied).expect(403);
  }
  for (const args of [{}, { site: 'other' }, { site: 'origin', kind: 'refund' }, { site: 'snapone', sync: true },
    { site: 'snapav', limit: 101 }, { site: 'snapav', offset: -1 }]) await call(args).expect(400);

  const base = { date: '2026-12-20', messageId: 'private', account: 'private' };
  const invoice = { ...base, kind: 'invoice', key: '266292', cents: 0, invoice: {
    invoiceNumber: '266292', reference: 'private', amountCents: 2500, balanceCents: 0, dueDate: '2027-01-16',
  } };
  const credit = { ...base, kind: 'credit', key: '277112', cents: 900, invoiceNumbers: ['266292'], rmaNumber: '59812' };
  const rma = { ...base, kind: 'rma', key: 'RA-59812', cents: 0, rmaNumber: '59812', invoiceNumbers: ['266292'] };
  const receipt = { ...base, kind: 'payment', key: 'receipt:private', cents: 4000, invoiceNumbers: ['266292'] };
  const review = { ...base, kind: 'review', key: 'review:private', cents: 0, reason: 'private' };
  const order = { date: base.date, orderNumber: 'SO-1234567', totalCents: 500 };
  const meta = { lastSyncAt: '2027-01-01T12:00:00Z', attemptedDay: '2027-01-01', warnings: ['private'] };
  await db.insert(balanceState).values([
    { key: 'origin:sync', value: { ...meta, openingBalanceDate: '2026-12-17' } },
    { key: 'snapav:sync', value: { ...meta, statementDate: '2027-01-01' } },
    { key: 'partner:sync', value: meta },
    { key: 'origin:mail:a', value: { id: 'a', entries: [invoice, credit, rma, receipt, review], orders: [] } },
    { key: 'origin:mail:b', value: { id: 'b', entries: [invoice, credit, rma, receipt], orders: [] } },
    { key: 'snapav:mail:a', value: { id: 'a', entries: [{ ...credit, key: 'CM 123456' }, { ...credit, key: 'CM 123456', cents: 1200 }], orders: [] } },
    { key: 'partner:mail:c', value: { id: 'c', entries: [], orders: [order, order] } },
  ]);
  const status = (await request(app).post('/api/agent/tools/balances_status').set('Authorization', read).send({}).expect(200)).body.result;
  expect(status.sites).toEqual(expect.arrayContaining([
    expect.objectContaining({ site: 'origin', openingBalanceDate: '2026-12-17', estimate: true }),
    expect.objectContaining({ site: 'snapav', statementDate: '2027-01-01', estimate: true }),
    expect.objectContaining({ site: 'snapone', warningCount: 1, estimate: true }),
  ]));
  const origin = (await call({ site: 'origin', limit: 2 }).expect(200)).body.result;
  expect(origin).toMatchObject({ total: 5, nextOffset: 2, rows: [
    { kind: 'credit', reference: '277112', amountCents: 900 }, { kind: 'invoice', amountCents: 2500, related: [] },
  ] });
  const next = (await call({ site: 'origin', offset: origin.nextOffset }).expect(200)).body.result;
  expect(next).toMatchObject({ nextOffset: null, rows: [
    { kind: 'payment', reference: 'Payment receipt' }, { kind: 'review', amountCents: null },
    { kind: 'rma', status: 'Credit issued', rmaNumber: '59812', amountCents: null, related: ['266292', '277112'] },
  ] });
  const result = await rpc(read, 'tools/call', { name, arguments: { site: 'origin', kind: 'rma' } });
  expect(JSON.parse(result.body.result.content[0].text)).toMatchObject({ total: 1, rows: [next.rows[2]] });
  const av = (await call({ site: 'snapav' })).body.result;
  expect(av).toMatchObject({ total: 1, rows: [{ reference: 'CM 123456', amountCents: null, status: 'Needs review' }] });
  expect((await call({ site: 'snapone' })).body.result).toMatchObject({ total: 1, rows: [{ reference: 'SO-1234567', amountCents: 500 }] });
  expect(JSON.stringify([origin, next, status, av])).not.toMatch(/private|messageId|account|receipt:|review:/);
  expect(await db.select().from(balanceSites)).toHaveLength(0);
  expect(await db.select().from(balanceRuns)).toHaveLength(0);
  expect(await db.select().from(balanceState)).toHaveLength(7);
});
