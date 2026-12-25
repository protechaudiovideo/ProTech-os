import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { app, db, createUser, loggedIn, resetDb } from './helpers';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';
import { recordSummarySeal } from '../../server/dtools/records';

const url = '/api/agent/tools/dtools_sync_records';
const email = 'sync@example.test';
let user: Awaited<ReturnType<typeof loggedIn>>;
let userId: string;
beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  await resetDb();
  userId = (await createUser({ email, role: 'admin' })).id;
  user = await loggedIn(email);
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function run(status = 'complete') {
  const { rows } = await db.execute<{ id: number }>(sql`
    insert into core.dt_sync_runs(actor,status) values ('test',${status}) returning id`);
  return rows[0]!.id;
}

async function save(runId: number, kind: string, key: string, data: Record<string, unknown>, parent: string | null = null, summary = true) {
  const payload = { ...data, id: key };
  await db.execute(sql`
    insert into core.dt_sync_records(run_id,kind,source_id,parent_id,sealed,summary_sealed,outcome)
    values (${runId},${kind},${key},${parent},${seal(payload)},
      ${summary ? recordSummarySeal(kind, key, parent, 'updated', payload) : null},'updated')`);
}

const read = async (kind: string, fields = {}) => (await user.post(url).send({ kind, ...fields }).expect(200)).body.result;

it('requires an admin with every sync scope, including on token calls, and rejects unexpected input', async () => {
  await createUser({ email: 'tech@example.test', role: 'technician' });
  const tech = await loggedIn('tech@example.test');
  await tech.post(url).send({ kind: 'project' }).expect(403);
  const token = async (scopes: string[]) => {
    const res = await user.post('/api/admin/tokens').send({ name: 'Sync records test', userId, scopes }).expect(201);
    return 'Bearer ' + res.body.token;
  };
  const limited = await token(['proposals:read', 'balances:write']);
  const granted = await token(['crm','proposals','projects','inventory','purchasing','balances','service','timeclock'].map(m => m + ':write'));
  const rpc = async (auth: string, method: string, params = {}) => (await request(app).post('/mcp')
    .set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;
  const names = async (auth: string) => (await rpc(auth, 'tools/list')).tools.map((tool: { name: string }) => tool.name);
  const name = 'dtools_sync_records';
  expect(await names(limited)).not.toContain(name);
  expect(await names(granted)).toContain(name);
  await request(app).post(url).set('Authorization', limited).send({ kind: 'payment' }).expect(403);
  await request(app).post(url).set('Authorization', granted).send({ kind: 'payment' }).expect(200);
  const empty = await rpc(granted, 'tools/call', { name, arguments: { kind: 'payment' } });
  expect(JSON.parse(empty.content[0].text)).toMatchObject({ runId: null, rows: [] });
  await user.post(url).send({ kind: 'payment', raw: true }).expect(400);
  await user.post(url).send({ kind: 'payment', limit: 51 }).expect(400);
  await user.post(url).send({ kind: 'payment', offset: -1 }).expect(400);
});

it('projects selected safe fields from the latest finished refresh without mixing runs or exposing free text', async () => {
  expect(await read('quote')).toMatchObject({ runId: null, runStatus: null, rows: [] });
  const previous = await run();
  await save(previous, 'quote', 'Q1', { state: 'Draft' });
  const current = await run('partial');
  await save(current, 'opportunity', 'O1', { name: 'Music room', clientName: 'Test client', price: 209, total: 999 });
  await save(current, 'quote', 'Q1', { name: 'Music', state: 'Accepted', version: 4, acceptedDate: '2026-12-25',
    systemState: 'Won', price: 125.59, notes: 'PRIVATE', email: 'private@example.test' }, 'O1');
  await save(current, 'quote', 'Q2', { name: 'PRIVATE@example.test', state: 'Declined' }, 'O2', false);
  const pending = await run('running');
  await save(pending, 'quote', 'Q1', { state: 'Pending' });
  await run('failed');
  expect(await read('quote', { parentId: 'O1', search: 'accepted' })).toMatchObject({
    runStatus: 'partial', runId: current, total: 1, nextOffset: null, payments: null,
    rows: [{ kind: 'quote', title: 'Music', version: '4', acceptedDate: '2026-12-25', status: 'Accepted',
      systemState: 'Won', amountCents: 12559, key: 'Q1', parentId: 'O1', outcome: 'updated' }],
  });
  expect((await read('quote', { search: 'private' })).total).toBe(0);
  expect(await read('quote', { search: 'test client' })).toMatchObject({
    total: 1, rows: [{ clientName: 'Test client', parentTitle: 'Music room', parentKind: 'opportunity' }],
  });
  expect((await read('opportunity')).rows[0].amountCents).toBe(20900);
  const all = await read('quote');
  expect(JSON.stringify(all)).not.toContain('PRIVATE');
  expect(all.rows[1].status).toBe('Declined');
  expect(await read('project')).toMatchObject({ runId: current, total: 0 });
});

it('deduplicates payment IDs across projects, change orders and contracts, with totals over all matched pages', async () => {
  const current = await run();
  const payment = { id: 'bill-A', number: 'INV-01', integrationNumber: 'QB-09', billingDate: '2026-12-20',
    dueDate: '2026-12-30', paidDate: '2026-12-21', status: 'Partial', totalAmount: 120.55, amount: 100,
    paidAmount: 16.95, taxAmount: 20.55, convenienceFee: 0, notes: 'PRIVATE', paymentRequestMessage: 'PRIVATE',
    link: 'https://example.test/PRIVATE', paymentMethod: 'PRIVATE', payer: 'PRIVATE' };
  await save(current, 'project', 'P1', { stage: 'Installation', number: 'P-001', payments: [payment] });
  await save(current, 'changeOrder', 'CO1', { number: 'CO-001', price: -10.25, payments: [{ ...payment, id: 'bill-a' }] }, 'P1');
  await save(current, 'service', 'S1', { pricePerMonth: 65, payments: [
    { id: 'bill-B', number: 'INV-02', totalAmount: 65, paidAmount: null, billingDate: '2026-12-22', status: 'Paid' },
    { id: 'bill-C', number: 'INV-03', totalAmount: -10.25, paidAmount: 0, status: 'Void' },
  ] });
  expect((await read('project')).rows[0].stage).toBe('Installation');
  expect((await read('changeOrder')).rows[0].amountCents).toBe(-1025);
  expect((await read('service')).rows[0].pricePerMonthCents).toBe(6500);
  const first = await read('payment', { limit: 1 });
  expect(first).toMatchObject({ total: 3, nextOffset: 1, rows: [{ key: 'bill-B', paidCents: null }],
    payments: { count: 3, totalCents: 17530, paidCents: 1695, unknownPaid: 1, conflicts: 0 } });
  const detail = await read('payment', { offset: 1 });
  expect(detail).toMatchObject({ nextOffset: null, payments: first.payments });
  expect(detail.rows[0]).toMatchObject({ number: 'INV-01', integrationNumber: 'QB-09', date: '2026-12-20',
    dueDate: '2026-12-30', paidDate: '2026-12-21', amountCents: 12055, subtotalCents: 10000, taxCents: 2055, feeCents: 0 });
  expect(JSON.stringify(detail)).not.toContain('PRIVATE');
  expect((await read('payment', { search: 'PRIVATE' })).total).toBe(0);
  expect(await read('payment', { search: 'qb-09', parentId: 'CO1' })).toMatchObject({
    total: 1, rows: [{ parentId: 'CO1', parentNumber: 'CO-001' }], payments: { totalCents: 12055, paidCents: 1695 },
  });
  const { rows } = await db.execute(sql`select 1 from core.invoices union all select 1 from core.dtools_archive`);
  expect(rows).toEqual([]);
});

it('flags contradictory, unidentified and incomplete payments and refuses unreadable evidence', async () => {
  const current = await run();
  const p = { id: 'p1', totalAmount: 125, paidAmount: 75 };
  await save(current, 'project', 'P1', { payments: [p, { totalAmount: 5 }, { id: 'p2', amount: 250, paidAmount: 0 }] });
  await save(current, 'changeOrder', 'CO1', { projectId: 'P1', payments: [{ ...p, paidAmount: 125 }] }, 'P1');
  expect((await read('payment')).payments).toMatchObject({
    count: 3, conflicts: 1, unidentified: 1, unknownTotal: 1, totalCents: 0, paidCents: 0,
  });
  expect((await read('payment', { parentId: 'CO1' })).rows[0]).toMatchObject({
    issue: 'conflict', paidCents: null, amountCents: null,
  });
  await db.execute(sql`update core.dt_sync_records set summary_sealed='unreadable' where kind='project'`);
  await user.post(url).send({ kind: 'payment' }).expect(409);
});
