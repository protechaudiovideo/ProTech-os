import { expect, it } from 'vitest';
import request from 'supertest';
import { accountingRecords, accountingSettings, balanceRuns, balanceSites } from '@shared/schema';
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
