import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { app, db, createUser, loggedIn, resetDb } from './helpers';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';

const name = 'dtools_labor_records';
const url = '/api/agent/tools/' + name;
let admin: Awaited<ReturnType<typeof loggedIn>>;
let userId: string;
beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  await resetDb();
  const email = 'labor-records@example.test';
  userId = (await createUser({ email, role: 'admin' })).id;
  admin = await loggedIn(email);
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function run(status = 'complete') {
  return (await db.execute<{ id: number }>(sql`
    insert into core.dt_sync_runs(actor,status) values ('labor test',${status}) returning id`)).rows[0].id;
}
async function save(runId: number, id: string, data: Record<string, unknown>, kind = 'changeOrder',
                    parent = 'p1', outcome = 'updated') {
  await db.execute(sql`
    insert into core.dt_sync_records(run_id,kind,source_id,parent_id,sealed,summary_sealed,outcome)
    values (${runId},${kind},${id},${parent},${seal({ id, ...data })},${seal({ name: 'Secret summary' })},${outcome})`);
}
const read = async (args = {}) => (await admin.post(url).send({ kind: 'changeOrder', ...args }).expect(200)).body.result;
const install = { id: 1, name: 'Install', totalTimeInSeconds: 3600, hourlyPrice: 99999, hourlyCost: 44444 };
const change = { state: 'Accepted', systemState: 'Accepted', projectId: 'p1', number: 1,
  laborTypes: [install], items: [{ id: 1, changeType: 'Added', quantity: 2, unitLaborTime: 1800 }] };

it('enforces administrator and every sync scope for discovery and both callers, without starting a refresh', async () => {
  await createUser({ email: 'other@example.test', role: 'technician' });
  const staff = await loggedIn('other@example.test');
  await staff.post(url).send({ kind: 'project' }).expect(403);
  const token = async (scopes: string[]) => 'Bearer ' +
    (await admin.post('/api/admin/tokens').send({ name: 'Labor comparison', userId, scopes }).expect(201)).body.token;
  const scopes = ['crm','proposals','projects','inventory','purchasing','balances','service','timeclock'].map(m => m + ':write');
  const limited = await token(scopes.slice(0, -1)), granted = await token(scopes);
  const rpc = async (auth: string, method: string, params = {}) => (await request(app).post('/mcp')
    .set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;
  const names = async (auth: string) => (await rpc(auth, 'tools/list')).tools.map((tool: { name: string }) => tool.name);
  expect(await names(limited)).not.toContain(name);
  expect(await names(granted)).toContain(name);
  await request(app).post(url).set('Authorization', limited).send({ kind: 'quote' }).expect(403);
  await request(app).post(url).set('Authorization', granted).send({ kind: 'quote' }).expect(200);
  const empty = await rpc(granted, 'tools/call', { name, arguments: { kind: 'project' } });
  expect(JSON.parse(empty.content[0].text)).toMatchObject({ runId: null, total: 0, rows: [] });
  for (const args of [{ kind: 'time' }, { raw: true }, { offset: -1 }, { limit: 51 }, { parentId: '?' }, { runId: 0 }])
    await admin.post(url).send({ kind: 'quote', ...args }).expect(400);
  expect((await db.execute(sql`select 1 from core.dt_sync_runs union all select 1 from core.dt_sync_queue`)).rows).toEqual([]);
});

it('locks pages to the latest finished refresh, returns typed totals and no private fields', async () => {
  await save(await run(), 'prior', change);
  const runId = await run('partial');
  await save(runId, 'b', change);
  await save(runId, 'a', {
    ...change, name: 'Secret name', timeEntries: [{ name: 'Secret name' }], price: 88888,
    laborTypes: [install, { id: 2, name: 'Programming', totalTimeInSeconds: 630 },
      { id: 3, name: 'Secret role', totalTimeInSeconds: 90 }],
    items: [{ quantity: 2, unitLaborTime: 36, laborItems: [{ time: 35 }, { time: 1 }], changeType: 'Added' }],
  });
  await save(runId, 'c', { ...change, projectId: 'p2' }, 'changeOrder', 'p2');
  await run('running');
  const first = await read({ parentId: 'p1', limit: 1 });
  expect(first).toMatchObject({ runId, runStatus: 'partial', total: 2, nextOffset: 1, rows: [{
    key: 'a', parentId: 'p1', number: '1', reportedHours: 1.2, reportedSeconds: 4320,
    byTypeSeconds: { installation: 3600, programming: 630, other: 90 },
    itemTimeMatch: 'minutes', acceptedDeltaSeconds: 4320,
  }] });
  expect(JSON.stringify(first)).not.toMatch(/Secret|hourly|99999|44444|88888|price|timeEntries|sealed|cost/i);
  expect(await read({ parentId: 'p1', runId, limit: 1, offset: 1 })).toMatchObject({ nextOffset: null, rows: [{ key: 'b' }] });
  expect(await read({ parentId: 'p1', runId, offset: 2 })).toMatchObject({ runId, total: 2, rows: [] });
  expect(await read({ sourceId: 'c' })).toMatchObject({ total: 1, rows: [{ key: 'c' }] });
  await run();
  await admin.post(url).send({ kind: 'changeOrder', runId, offset: 1 }).expect(409);
});

it('keeps source totals separate from acceptance, double negatives, approval gaps and unclear deductions', async () => {
  const n = await run();
  const removed = { changeType: 'Removed', quantity: -2, unitLaborTime: 1800 };
  const credit = { ...change, state: 'Accepted and Paid', laborTypes: [{ ...install, totalTimeInSeconds: -3600 }], items: [removed] };
  await save(n, 'a', credit);
  await save(n, 'b', { ...credit, items: [{ ...removed, quantity: 2 }] });
  await save(n, 'c', { ...change, items: [removed] });
  await save(n, 'd', { ...change, state: 'Pending Payment' });
  await save(n, 'e', { ...change, systemState: 'Declined' });
  await save(n, 'f', change, 'changeOrder', 'p1', 'review');
  await save(n, 'g', { ...change, items: [{ ...removed, changeType: 'Modified' }] });
  await save(n, 'h', { ...change, items: [{ ...removed, quantity: -1, changeType: null },
    { changeType: 'Added', quantity: 3, laborItems: [{ time: 1800 }] }] });
  const { rows } = await read();
  expect(rows.map((r: { acceptedDeltaSeconds: number | null }) => r.acceptedDeltaSeconds))
    .toEqual([-3600, -3600, null, null, null, null, null, 3600]);
  expect(rows[2]).toMatchObject({ reportedSeconds: 3600, itemTimeMatch: 'mismatch' });
  expect(rows[7]).toMatchObject({ itemTimeMatch: 'seconds', addedSeconds: 5400, removedSeconds: 1800 });
});

it('distinguishes explicit zero, missing detail, conflicting types and project snapshots from quote versions', async () => {
  const n = await run();
  const zero = { ...change, laborTypes: [{ ...install, totalTimeInSeconds: 0 }] };
  await save(n, 'a', { ...zero, items: [{ quantity: 1, unitLaborTime: 0 }] });
  await save(n, 'b', { ...zero, items: [] });
  await save(n, 'c', { ...change, laborTypes: [] });
  await save(n, 'd', { ...change, laborTypes: [install, install] });
  await save(n, 'e', { ...change, laborTypes: [install, { id: 2 }] });
  await save(n, 'f', { ...change, items: [{ ...change.items[0], laborItems: [{ time: 900 }] }] });
  await save(n, 'g', { ...change, items: [...change.items, { quantity: 1, type: 'Labor' }] });
  await save(n, 'h', { ...change, items: [{ ...change.items[0], isOptional: true }] });
  const { rows } = await read();
  expect(rows[0]).toMatchObject({ reportedSeconds: 0, acceptedDeltaSeconds: 0, itemTimeMatch: 'zero' });
  expect(rows[1]).toMatchObject({ reportedSeconds: 0, acceptedDeltaSeconds: null });
  for (const row of rows.slice(2, 5)) expect(row).toMatchObject({ reportedSeconds: null, byTypeSeconds: null });
  for (const row of rows.slice(5)) expect(row).toMatchObject({ acceptedDeltaSeconds: null, ambiguousLines: 1 });
  await save(n, 'q', { state: 'Accepted', number: 'Q-12', version: 2, laborTypes: [install] }, 'quote');
  await save(n, 'p', { systemState: 'Completed', laborTypes: [install] }, 'project', 'client');
  expect((await read({ kind: 'quote' })).rows[0]).toMatchObject({ accepted: true, reportedHours: 1, version: 2, acceptedDeltaSeconds: null });
  expect((await read({ kind: 'project' })).rows[0]).toMatchObject({ status: 'Completed', reportedHours: 1, acceptedDeltaSeconds: null });
});

it('fails closed on a broken seal or mismatched source identity', async () => {
  const n = await run();
  await save(n, 'bad-parent', { ...change, projectId: 'other' });
  await save(n, 'bad-id', { ...change, id: 'wrong' });
  await save(n, 'broken', change);
  await db.execute(sql`update core.dt_sync_records set sealed='broken' where source_id='broken'`);
  for (const sourceId of ['bad-parent', 'bad-id', 'broken'])
    await admin.post(url).send({ kind: 'changeOrder', sourceId }).expect(409);
});

it('exposes only controlled work evidence and preserves an unresolved swap', async () => {
  const id = await run();
  const original = { ...change, items: [
    { type: 'Product', name: 'Secret', quantity: -1, unitLaborTime: 3600, laborItems: [{ laborTypeId: 1, time: 3600, price: 77777 }], changeType: 'Removed' },
    { type: 'Product', quantity: 2, unitLaborTime: 1800, laborItems: [{ time: 1800, laborTypeId: 1 }], changeType: 'Added' },
    { type: 'Secret', quantity: 1, changeType: 'Secret', unitLaborTime: 0, laborItems: null },
  ] };
  for (let i = 0; i < 5; i++) await save(id, 'a' + i, original);
  await save(id, 'z', { ...change, items: Array(501).fill(null) });
  expect((await read()).rows[0]).not.toHaveProperty('work');
  const page = await read({ includeWork: true, limit: 50 });
  expect(page.nextOffset).toBe(5);
  expect(page.rows[0]).toMatchObject({ acceptedDeltaSeconds: null, itemTimeMatch: 'mismatch', work: {
    truncated: false, lines: [
      { type: 'product', role: 'installation', change: 'removed', quantity: -1, unitTime: 3600, partTime: 3600 },
      { type: 'product', change: 'added', quantity: 2, unitTime: 1800, partTime: 1800 },
      { type: 'other', change: 'other', quantity: 1, unitTime: 0, partTime: null },
    ],
  } });
  expect(JSON.stringify(page)).not.toMatch(/Secret|hourly|99999|44444|77777|price|timeEntries|sealed|cost/i);
  const last = (await read({ includeWork: true, offset: 5 })).rows[0];
  expect(last.work.truncated).toBe(true);
  expect(last.work.lines).toHaveLength(500);
});

it('keeps provisional added and credited work separate from a signed delta and matches only opaque references', async () => {
  const id = await run();
  const added = {...change.items[0], id: 17, catalogId:'Catalog-Never-Return-This'};
  const removed = {id:19, catalogId:added.catalogId, changeType:'Removed', quantity:-1, unitLaborTime:900};
  const missing = {id:20, catalogId:'free text', changeType:'Added', quantity:2};
  const rows = [added, removed, missing];
  await save(id,'a',{...change,items:rows});
  await save(id,'b',{...change,items:[added,removed]});
  await save(id,'c',{...change,items:[added,removed,removed]});
  await save(id,'d',{...change,items:[added,{...removed, isOptional:true}]});
  await save(id,'e',{...change,items:[added,{...removed, unitLaborTime:3540}]});
  const [a,b,c,d,e] = (await read({includeWork:true})).rows;
  expect(a.acceptedDeltaSeconds).toBeNull();
  expect(a.work.visibleChange).toEqual({headerBasis:'additionsOnly',unratedLines:1,addedSeconds:3600,removedSeconds:900,netSeconds:2700});
  expect(b.work.visibleChange.unratedLines).toBe(0);
  expect(a.work.lines[0].catalogRef).toMatch(/^[a-f0-9]{24}$/);
  expect(a.work.lines[0].catalogRef).toBe(b.work.lines[1].catalogRef);
  expect(a.work.lines[0].lineRef).not.toBe(b.work.lines[1].lineRef);
  expect(a.work.lines[0].lineRef).toBe(b.work.lines[0].lineRef);
  expect(a.work.lines[2].catalogRef).toBeNull();
  expect(JSON.stringify(a)).not.toMatch(/Never-Return|free text/);
  for(const x of [c,d,e]) expect(x.work.visibleChange).toBeNull();
});
