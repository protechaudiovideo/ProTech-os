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
  const equipment = 'dtools_quote_equipment';
  await staff.post('/api/agent/tools/' + equipment).send({ sourceId: 'q' }).expect(403);
  expect(await names(limited)).not.toContain(equipment);
  expect(await names(granted)).toContain(equipment);
  await request(app).post('/api/agent/tools/' + equipment).set('Authorization', limited).send({ sourceId: 'q' }).expect(403);
  expect(await names(limited)).not.toContain(name);
  expect(await names(granted)).toContain(name);
  const discovered = (await rpc(granted, 'tools/list')).tools.find((t: { name: string }) => t.name === name);
  const schema = discovered.inputSchema;
  expect(discovered.description).toContain('partTimeByRole');
  expect(schema.properties.includeWork.description).toContain('partTimeUnit');
  expect(schema.properties.includeCrews).toBeDefined();
  await request(app).post(url).set('Authorization', limited).send({ kind: 'quote', includeWork: true }).expect(403);
  await request(app).post(url).set('Authorization', limited).send({ kind: 'quote', includeCrews: true }).expect(403);
  await request(app).post(url).set('Authorization', limited).send({ kind: 'quote' }).expect(403);
  await request(app).post(url).set('Authorization', granted).send({ kind: 'quote' }).expect(200);
  const empty = await rpc(granted, 'tools/call', { name, arguments: { kind: 'project', includeCrews: true } });
  expect(JSON.parse(empty.content[0].text)).toMatchObject({ runId: null, total: 0, rows: [] });
  for (const args of [{ kind: 'time' }, { includeCrews: 'true' }, { raw: true }, { offset: -1 }, { limit: 51 }, { parentId: '?' }, { runId: 0 }])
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
  expect(last.work.partTimeUnit).toBeNull();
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

it('uses explicit header staffing for mixed work and leaves existing reads unchanged', async () => {
  const n = await run();
  const laborTypes = [
    { ...install, name: 'Installation (2 technicians)', totalTimeInSeconds: 2400 },
    { id: 2, name: ' Programming & Configuration (1 Technician)  ', totalTimeInSeconds: 1800 },
    { id: 3, name: 'Prewire (3 Techs)', totalTimeInSeconds: 1200 },
    { id: 4, name: 'PRE-WIRE (3 technicians)', totalTimeInSeconds: 600 },
    { id: 5, name: 'Secret note', totalTimeInSeconds: 0 },
  ];
  await save(n, 'a', {
    number: 'Q-1', state: 'Accepted', laborTypes,
    items: [{ type: 'Product', quantity: 3, laborTypeId: 2, laborItems: [
      { time: 600, laborTypeId: 2 }, { time: 800, laborTypeId: 1 }, { time: 600, laborTypeId: 3 },
    ] }],
  }, 'quote');
  const args = { kind: 'quote', includeWork: true };
  const original = (await read(args)).rows[0];
  expect(original).not.toHaveProperty('staffing');
  const { staffing, ...same } = (await read({ ...args, includeCrews: true })).rows[0];
  expect(same).toEqual(original);
  expect(same).toMatchObject({ reportedSeconds: 6000, work: { partTimeUnit: 'seconds', lines: [{ role: 'mixed', partTime: 2000,
    partTimeByRole: { installation: 800, programming: 600, other: 600 } }] } });
  expect(staffing).toEqual({
    personSeconds: 12000, unassignedSeconds: 0,
    groups: [
      { role: 'installation', technicians: 2, seconds: 2400 },
      { role: 'programming', technicians: 1, seconds: 1800 },
      { role: 'prewire', technicians: 3, seconds: 1800 },
    ],
  });
  expect(JSON.stringify(staffing)).not.toMatch(/Secret|99999|44444|price|cost|note/i);
});

it('reports component roles in original minutes per unit after matching every header role', async () => {
  const n = await run();
  const laborTypes = [
    { ...install, name: 'Installation (Amy & Sam)', totalTimeInSeconds: 3600 },
    { id: 2, name: 'Programming & Configuration (1 Technician)', totalTimeInSeconds: 28800 },
    { id: 3, name: 'Installation (1 Technician) - Morgan', totalTimeInSeconds: 600 },
  ];
  const product = { type: 'Product', quantity: 2, unitLaborTime: 270, laborItems: [
    { laborTypeId: 2, time: 180 }, { laborTypeId: 1, time: 30 }, { laborTypeId: 2, time: 60 },
  ] };
  await save(n, 'a', { laborTypes, items: [
    product, { type: 'Labor', quantity: 1, laborTypeId: 3, unitLaborTime: 10 },
    { type: 'Product', quantity: 1 }, { ...product, isOptional: true }, { ...product, alternateSetId: 4 },
  ] }, 'quote');
  const [row] = (await read({ kind: 'quote', includeWork: true })).rows;
  expect(row).toMatchObject({ reportedSeconds: 33000, itemTimeMatch: 'unknown', acceptedDeltaSeconds: null });
  expect(row.work.partTimeUnit).toBe('minutes');
  expect(row.work.lines.map((l: { partTimeByRole: unknown }) => l.partTimeByRole)).toEqual([
    { installation: 30, programming: 240, other: 0 }, null, null, null, null,
  ]);
  expect(JSON.stringify(row.work)).not.toMatch(/Morgan|Amy|Sam|99999|44444|price|cost|laborTypeId/i);
});

it('distinguishes explicit zero components from absent, empty or ignored parts', async () => {
  const n = await run();
  const laborTypes = [{ ...install, totalTimeInSeconds: 0 }];
  const zero = { quantity: 1, laborItems: [{ laborTypeId: 1, time: 0 }] };
  await save(n, 'a', { laborTypes, items: [zero, { quantity: 1 }, { quantity: 1, laborItems: [] }] }, 'project');
  await save(n, 'b', { laborTypes, items: [zero], isIgnoreItemLaborItems: true }, 'project');
  await save(n, 'c', { laborTypes, items: [{ id: 7, isIgnorePackageItemLaborItems: true },
    { ...zero, packageId: 7 }] }, 'project');
  await save(n, 'd', { laborTypes: [install],
    items: [{ type: 'Labor', quantity: 1, laborTypeId: 1, unitLaborTime: 3600 }] }, 'project');
  await save(n, 'e', { laborTypes, items: [{ quantity: 1, laborItems: [] }] }, 'project');
  const [a, b, c, d, e] = (await read({ kind: 'project', includeWork: true })).rows;
  expect(a.work.partTimeUnit).toBe('zero');
  expect(a.work.lines[0].partTimeByRole).toEqual({ installation: 0, programming: 0, other: 0 });
  for (const row of [b, c, d, e]) expect(row.work.partTimeUnit).toBeNull();
  for (const line of [...a.work.lines.slice(1), ...b.work.lines, ...c.work.lines]) expect(line.partTimeByRole).toBeNull();
});

it('withholds role splits for unknown, unsafe, conflicting and ambiguous source evidence', async () => {
  const n = await run();
  const programming = { id: 2, name: 'Programming', totalTimeInSeconds: 3600 };
  const part = { laborTypeId: 1, time: 3600 };
  const line = { id: 1, quantity: 1, laborItems: [part] };
  const invalid = [
    { laborTypes: [install, install] }, { laborTypes: [] }, { laborTypes: [{ ...install, name: 'Unrelated' }] },
    { laborTypes: [{ ...install, name: 'Installation and programming' }] },
    { laborTypes: [install, programming], items: [{ ...line, quantity: 2 }] },
    { laborTypes: [{ ...install, totalTimeInSeconds: 3599 }] },
    { items: [{ ...line, unitLaborTime: 0 }] }, { items: [{ ...line, unitLaborTime: 3599 }] },
    { items: [{ ...line, isLengthBased: true }] },
    { items: [line, line], laborTypes: [{ ...install, totalTimeInSeconds: 7200 }] },
    { items: [{ ...line, laborItems: [{ ...part, id: 7, time: 1800 }, { ...part, id: '7', time: 1800 }] }] },
    { items: [{ ...line, id: Number.MAX_SAFE_INTEGER + 1 }] },
    { items: [{ ...line, laborItems: [{ ...part, id: { toString: 'invalid' } }] }] },
    { items: [{ ...line, quantity: 0.5 }] }, { items: [{ ...line, quantity: Number.MAX_SAFE_INTEGER }] },
    { items: [{ ...line, laborItems: [null] }] },
    ...[{}, { time: 3600 }, { ...part, time: -3600 }, { ...part, laborTypeId: 9 }, { ...part, time: 0.5 },
      { ...part, time: Number.MAX_SAFE_INTEGER + 1 }, { ...part, timePerLength: 1 }]
      .map(p => ({ items: [{ ...line, laborItems: [p] }] })),
  ];
  for (const [i, data] of invalid.entries())
    await save(n, 'a' + i, { laborTypes: [install], items: [line], ...data }, 'quote');
  for (let offset = 0; offset < invalid.length; offset += 5) {
    const page = await read({ kind: 'quote', includeWork: true, offset, runId: n });
    expect(page.rows).toHaveLength(Math.min(5, invalid.length - offset));
    for (const row of page.rows) {
      expect(row.work.lines[0].partTimeByRole, row.key).toBeNull();
      expect(row.work.partTimeUnit, row.key).toBeNull();
    }
  }
});

it('compares signed role sums without applying removal signs twice or relying on additions-only headers', async () => {
  const n = await run();
  const added = { quantity: 2, changeType: 'Added', laborItems: [{ laborTypeId: 1, time: 3600 }] };
  const removed = { ...added, quantity: -1, changeType: 'Removed' };
  await save(n, 'a', { ...change, items: [added, removed] });
  await save(n, 'b', { ...change, items: [added, removed], laborTypes: [{ ...install, totalTimeInSeconds: 7200 }] });
  await save(n, 'c', { ...change, items: [added, { ...removed, quantity: 2 }],
    laborTypes: [{ ...install, totalTimeInSeconds: 0 }] });
  await save(n, 'd', { ...change, items: [added, { ...removed, changeType: 'Modified' }] });
  // 3,600 seconds could be either 3,600 raw additions or a 60-minute net.
  await save(n, 'e', { ...change, items: [{ ...added, quantity: 1 },
    { ...removed, laborItems: [{ laborTypeId: 1, time: 3540 }] }] });
  const [a, b, c, d, e] = (await read({ includeWork: true })).rows;
  expect(a.acceptedDeltaSeconds).toBe(3600);
  expect(a.work.partTimeUnit).toBe('seconds');
  for (const line of a.work.lines) expect(line.partTimeByRole).toEqual({ installation: 3600, programming: 0, other: 0 });
  expect(b.work.visibleChange.headerBasis).toBe('additionsOnly');
  for (const record of [b, c, d, e]) {
    expect(record.work.partTimeUnit).toBeNull();
    for (const line of record.work.lines) expect(line.partTimeByRole).toBeNull();
  }
});

it('reports unassigned time without guessing crew sizes from rates, names or ambiguous labels', async () => {
  const n = await run();
  const labels = ['Installation', 'Secret (2 Techs)', 'Installation (2 or 3 techs)', 'Prewire (0 techs)',
    'Installation (3 techs) plus one', 'Programming (1 person)', 'Installation (13 technicians)', null];
  const laborTypes = labels.map((name, i) => ({ ...install, id: i + 1, name, totalTimeInSeconds: 60 }));
  await save(n, 'a', { laborTypes: [...laborTypes, { ...install, id: 9, name: 'Installation (1 technician)' }] }, 'project');
  const { rows } = await read({ kind: 'project', includeCrews: true });
  expect(rows[0].staffing).toEqual({
    groups: [
      { role: 'unassigned', technicians: null, seconds: 480 },
      { role: 'installation', technicians: 1, seconds: 3600 },
    ], unassignedSeconds: 480, personSeconds: null,
  });
  expect(JSON.stringify(rows)).not.toMatch(/Secret|99999|44444|price|cost/i);
});

it('withholds unsafe, missing and negative breakdowns and keeps additions separate from net changes', async () => {
  const n = await run();
  const type = { ...install, name: 'Installation (3 technicians)' };
  const examples = [null, [], [type, type], [{ ...type, totalTimeInSeconds: -60 }],
    [{ ...type, totalTimeInSeconds: Number.MAX_SAFE_INTEGER }], [{ ...type, totalTimeInSeconds: 0.5 }]];
  for (const [i, laborTypes] of examples.entries()) await save(n, 'a' + i, { ...change, laborTypes });
  await save(n, 'b', { ...change, laborTypes: [type],
    items: [...change.items, { changeType: 'Removed', quantity: -1, unitLaborTime: 900 }] });
  await save(n, 'c', { ...change, laborTypes: [{ ...type, totalTimeInSeconds: 0 }] });
  const { rows } = await read({ includeCrews: true, includeWork: true, limit: 50 });
  expect(rows).toHaveLength(5);
  for (const r of rows) expect(r.staffing).toBeNull();
  const { rows: more } = await read({ includeCrews: true, includeWork: true, offset: 5, runId: n });
  expect(more[0].staffing).toBeNull();
  expect(more[1]).toMatchObject({
    staffing: { personSeconds: 10800 }, reportedSeconds: 3600, acceptedDeltaSeconds: null,
    work: { visibleChange: { addedSeconds: 3600, removedSeconds: 900 } },
  });
  expect(more[2].staffing).toEqual({ personSeconds: 0, unassignedSeconds: 0, groups: [] });
});

it('separates named two and three person installation types without promoting a roster to confirmed staffing', async () => {
  const n = await run();
  const laborTypes = [
    { ...install, name: 'Installation (Alice & Claire)' },
    { id: 2, name: 'Installation (Amy, Claire & Omar)', totalTimeInSeconds: 2400 },
    { id: 3, name: 'Installation (2 Technicians)', totalTimeInSeconds: 600 },
    { id: 4, name: 'Installation (Sam & Lana)', totalTimeInSeconds: 900 },
  ];
  await save(n, 'a', { laborTypes }, 'quote');
  const { rows } = await read({ kind: 'quote', includeCrews: true });
  expect(rows[0].staffing).toEqual({
    groups: [
      { role: 'installation', technicians: null, rosterSize: 2, seconds: 4500 },
      { role: 'installation', technicians: null, rosterSize: 3, seconds: 2400 },
      { role: 'installation', technicians: 2, seconds: 600 },
    ],
    personSeconds: null, unassignedSeconds: 6900,
  });
  expect(rows[0].reportedSeconds).toBe(7500);
  expect(JSON.stringify(rows)).not.toMatch(/Alice|Claire|Amy|Omar|Sam|Lana|99999|44444/);
  expect((await read({ kind: 'quote' })).rows[0]).not.toHaveProperty('staffing');
});

it('keeps the explicit single technician on a named labor type without exposing the suffix', async () => {
  const n = await run();
  await save(n, 'a', { laborTypes: [
    { ...install, name: 'Installation (1 Technician) - Morgan' },
    { id: 2, name: 'Installation (1 Technician) - Morgan and team', totalTimeInSeconds: 300 },
  ] }, 'project');
  const { rows } = await read({ kind: 'project', includeCrews: true });
  expect(rows[0].staffing).toEqual({
    groups: [
      { role: 'installation', technicians: 1, seconds: 3600 },
      { role: 'unassigned', technicians: null, seconds: 300 },
    ], unassignedSeconds: 300, personSeconds: null,
  });
  expect(JSON.stringify(rows)).not.toMatch(/Morgan/i);
});

it('keeps ambiguous lists, repeated names, parts, tasks and private annotations unclassified', async () => {
  const n = await run();
  const tags = ['Parts & Materials', 'Install & Trim', 'Audio & Video', 'Sam & Sam', 'Alice & Claire & Amy',
    'Tom, John, Amy & Sam', 'Alice + Claire', 'Sam & Claire 2', 'Amy & Claire) - (Other', 'Amy, Sam & Crew',
    '2 techs & Bill', 'Sam & ' + 'a'.repeat(170)];
  await save(n, 'a', { laborTypes: tags.map((s, i) => ({
    id: i, name: 'Installation (' + s + ')', totalTimeInSeconds: 1,
  })) }, 'project');
  const { rows } = await read({ kind: 'project', includeCrews: true });
  expect(rows[0].staffing.groups).toEqual([{ role: 'unassigned', technicians: null, seconds: tags.length }]);
  expect(rows[0].staffing.personSeconds).toBeNull();
});

it('compares one quote using only corroborated product fields and normalized option flags', async () => {
  const path = '/api/agent/tools/dtools_quote_equipment';
  const runId = await run('partial');
  const device = { brand: 'Acme', model: 'Cloud 2', partNumber: 'AC-2' };
  const item = { ...device, catalogId: 'prod1', quantity: 2, type: 'Product' };
  await save(runId, 'prod1', { ...device, name: 'Private name', unitPrice: 96252 }, 'product');
  await save(runId, 'prod2', { model: 'private@example.com', partNumber: '555-333-8989' }, 'product');
  await save(runId, 'q', {
    opportunityId: 'p1', clientName: 'Private client', locations: [{ id: 19, isOptional: true }],
    items: [
      { ...item, id: 1, location: 'Private room', description: 'Private note', unitCost: 96252 },
      { ...item, id: 2, type: 'Accessory', alternateSetId: 0, isClientSupplied: true, quantity: 1.5, partNumber: null },
      { ...item, id: 3, type: 'Labor' }, { ...item, id: 4, type: 'Allowance' },
      { ...item, id: 5, type: 'Package', isOptional: true },
      { ...item, id: 6, packageId: 5, brand: 'Private', model: 'Private', partNumber: 'Private' },
      { ...item, id: 7, catalogId: 'prod2', model: 'private@example.com', partNumber: '555-333-8989', quantity: -2 },
      { ...item, id: 8, catalogId: 'unknown', locationId: 19, name: 'Private', quantity: 'Private' },
    ],
  }, 'quote');
  await run('running');
  const page = async (offset: number) =>
    (await admin.post(path).send({ runId, sourceId: 'q', limit: 2, offset }).expect(200)).body.result;
  const first = await page(0);
  const second = await page(2);
  const third = await page(4);
  const work = (await read({ kind: 'quote', sourceId: 'q', includeWork: true })).rows[0].work.lines;
  const refs = { catalogRef: work[0].catalogRef, lineRef: work[0].lineRef };
  expect(first).toEqual({ runId, runStatus: 'partial', nextOffset: 2, total: 5, rows: [
    { ...refs, brand: 'Acme', model: 'Cloud 2', sku: 'AC-2', optional: false, clientSupplied: false, quantity: 2 },
    { ...refs, lineRef: work[1].lineRef, brand: 'Acme', model: 'Cloud 2', sku: 'Cloud 2', optional: true, clientSupplied: true, quantity: 1.5 },
  ] });
  const hidden = { brand: null, model: null, sku: null };
  expect(second).toMatchObject({ nextOffset: 4, rows: [{ ...hidden, optional: true }, { ...hidden, quantity: null }] });
  expect(third).toMatchObject({ nextOffset: null, rows: [{ ...hidden, quantity: null, optional: true }] });
  expect(JSON.stringify([first,second,third])).not.toMatch(/private|prod1|96252|555-333/i);
  for (const args of [{}, { sourceId: '?' }, { sourceId: 'q', limit: 101 }, { sourceId: 'q', raw: true }])
    await admin.post(path).send(args).expect(400);
  await admin.post(path).send({ sourceId: 'prod1' }).expect(404);
  await save(runId, 'bad', { opportunityId: 'p2', items: [item] }, 'quote');
  await admin.post(path).send({ sourceId: 'bad' }).expect(409);
  await run();
  await admin.post(path).send({ sourceId: 'q', runId }).expect(409);
  await admin.post(path).send({ sourceId: 'q' }).expect(404);
});
