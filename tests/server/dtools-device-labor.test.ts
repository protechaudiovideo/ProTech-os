import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { app, db, createUser, loggedIn, resetDb } from './helpers';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';
import { readDeviceLabor } from '../../server/dtools/device-labor';

const name = 'dtools_device_labor';
const url = '/api/agent/tools/' + name;
let admin: Awaited<ReturnType<typeof loggedIn>>;
let userId: string;

beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  await resetDb();
  const email = 'device-labor@example.test';
  userId = (await createUser({ email, role: 'admin' })).id;
  admin = await loggedIn(email);
  await db.execute(sql`insert into proposals.tenants(id,name,company,revision,created_at,updated_at)
    values ('protech','Local','{}',1,'today','today'),('other','Other','{}',1,'today','today')`);
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function run(status = 'complete') {
  return (await db.execute<{ id: number }>(sql`insert into core.dt_sync_runs(actor,status)
    values ('device labor test',${status}) returning id`)).rows[0].id;
}
async function save(runId: number, id: string, data: Record<string, unknown>, kind = 'product', outcome = 'unchanged') {
  await db.execute(sql`insert into core.dt_sync_records(run_id,kind,source_id,sealed,outcome)
    values (${runId},${kind},${id},${seal({ id, name: 'Secret archive text', price: 987654, ...data })},${outcome})`);
}
async function link(id: string, publish = true) {
  const coreId = (await db.execute<{ id: string }>(sql`insert into core.products(dtools_id,name,brand,model,part_number)
    values (${id},'Device','Brand','Model',${'Part-' + id}) returning id`)).rows[0].id;
  if (publish) await proposal(coreId, id);
  return coreId;
}
async function proposal(coreId: string, id: string, tenant = 'protech') {
  await db.execute(sql`insert into proposals.products(id,tenant_id,core_product_id,name,manufacturer,model,
    sku,sku_norm,pricing_status,created_at,updated_at)
    values (${'pr_' + id},${tenant},${coreId},'Remote','Local brand','Local model',${'P-' + id},${'p-' + id},'verified','today','today')`);
}
const install = { laborType: 'Installation (2 Technicians)', time: 1800 };
const program = { laborType: 'Programming & Configuration (1 Technician)', time: 14400 };
const read = async (args = {}) => (await admin.post(url).send(args).expect(200)).body.result;
const held = { installationSeconds: null, programmingSeconds: null, otherSeconds: null, totalSeconds: null };

it('requires admin plus every sync scope, validates inputs and exposes only a read through both transports', async () => {
  await createUser({ email: 'staff-device@example.test', role: 'technician' });
  const staff = await loggedIn('staff-device@example.test');
  await staff.post(url).send({}).expect(403);
  const token = async (scopes: string[]) => 'Bearer ' +
    (await admin.post('/api/admin/tokens').send({ name: 'Device comparison', userId, scopes }).expect(201)).body.token;
  const scopes = ['crm','proposals','projects','inventory','purchasing','balances','service','timeclock'].map(m => m + ':write');
  const limited = await token(scopes.slice(1)), granted = await token(scopes);
  const rpc = async (auth: string, method: string, params = {}) => (await request(app).post('/mcp')
    .set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;
  const lookup = async (auth: string) => (await rpc(auth, 'tools/list')).tools.find((tool: { name: string }) => tool.name === name);
  expect(await lookup(limited)).toBeUndefined();
  expect((await lookup(granted)).inputSchema.properties.productId).toBeDefined();
  await request(app).post(url).set('Authorization', limited).send({}).expect(403);
  const result = await rpc(granted, 'tools/call', { name, arguments: {} });
  expect(JSON.parse(result.content[0].text)).toEqual({ runId: null, runStatus: null, rows: [], total: 0, nextOffset: null });
  for (const args of [{ raw: true }, { offset: -1 }, { limit: 201 }, { runId: 0 }, { productId: '*?' }])
    await admin.post(url).send(args).expect(400);
  expect((await db.execute(sql`select 1 from core.dt_sync_runs union all select 1 from core.dt_sync_queue`)).rows).toEqual([]);
});

it('uses exact local links, remains scoped to ProTech and keeps catalog times separate from quote durations', async () => {
  const id = await run();
  const a = await link('a'), b = await link('b', false);
  await proposal(a, 'wrong-tenant', 'other');
  await save(id, 'a', { laborItems: [install, program, { laborType: 'Pre-Wire (3 techs)', time: 600 }] });
  await save(id, 'b', { laborItems: [{ laborTypeId: 7, time: 900 }, { laborTypeId: '7', time: 300 }] });
  await save(id, 'secret-quote', { laborTypes: [{ id: 7, name: 'Programming', totalTimeInSeconds: 84600 }] }, 'quote');
  const result = await read();
  expect(result).toEqual({
    runId: id, runStatus: 'complete', total: 2, nextOffset: null,
    rows: [
      { productId: 'pr_a', coreProductId: a, name: 'Remote', brand: 'Local brand', model: 'Local model', sku: 'P-a',
        status: 'verified', installationSeconds: 1800, programmingSeconds: 14400, otherSeconds: 600, totalSeconds: 16800 },
      { productId: null, coreProductId: b, name: 'Device', brand: 'Brand', model: 'Model', sku: 'Part-b',
        status: 'verified', installationSeconds: 0, programmingSeconds: 1200, otherSeconds: 0, totalSeconds: 1200 },
    ],
  });
  expect((await read({ productId: 'pr_a' })).rows).toEqual([result.rows[0]]);
  expect((await readDeviceLabor(db, { productId: a })).rows).toEqual([result.rows[0]]);
  expect((await read({ productId: 'pr_wrong-tenant' })).rows).toEqual([]);
  expect(JSON.stringify(result)).not.toMatch(/Secret|987654|hourly|price|rate|84600|laborType|wrong-tenant|sealed/i);
  expect((await db.execute(sql`select labor_hours from core.products where labor_hours is not null`)).rows).toEqual([]);
});

it('pins pages to the finished run and never carries a type mapping from a different refresh', async () => {
  const previous = await run();
  await save(previous, 'old', { laborTypes: [{ id: 4, name: 'Programming' }] }, 'quote');
  const latest = await run('partial');
  await link('a'); await link('b');
  await save(latest, 'a', { laborItems: [{ laborTypeId: 4, time: 7200 }] });
  await save(latest, 'b', { laborItems: [{ laborType: { id: 2, name: 'Installation (1 Technician) - Morgan' }, time: 0 }] });
  await run('running');
  const page = await read({ limit: 1 });
  expect(page).toMatchObject({ runId: latest, runStatus: 'partial', total: 2, nextOffset: 1,
    rows: [{ status: 'unknownRole', ...held }] });
  const end = await read({ offset: 1, runId: latest });
  expect(end).toMatchObject({ nextOffset: null, rows: [{ status: 'verified', totalSeconds: 0 }] });
  expect(JSON.stringify(end)).not.toMatch(/Morgan/);
  expect(await read({ offset: 2 })).toMatchObject({ runId: latest, total: 2, rows: [] });
  await run();
  await admin.post(url).send({ runId: latest }).expect(409);
});

it('withholds conflicting labor types and missing, length-dependent, unsafe or duplicated components', async () => {
  const id = await run();
  await save(id, 'q1', { laborTypes: [{ id: 1, name: 'Installation' }, { id: 2, name: 'Programming' }] }, 'quote');
  await save(id, 'q2', { laborTypes: [{ id: 1, name: 'Programming' }, { id: 3, name: 'Installation' },
    { id: 3, name: 'Installation' }] }, 'quote');
  const cases: [Record<string, unknown>, string][] = [
    [{ laborItems: [{ laborTypeId: 1, time: 60 }] }, 'conflict'],
    [{ laborItems: [{ ...install, laborTypeId: 2 }] }, 'conflict'],
    [{ laborItems: [{ laborTypeId: 3, time: 60 }] }, 'conflict'],
    [{ laborItems: [{ ...install, laborTypeName: 'Programming' }] }, 'conflict'],
    [{ laborItems: [install, { laborType: 'Installation and programming', time: 300 }] }, 'unknownRole'],
    [{ laborItems: [{ ...install, id: 1 }, { ...program, id: '1' }] }, 'conflict'],
    [{ laborItems: [install], unitLaborTime: 999 }, 'conflict'],
    [{ laborItems: [{ ...install, timePerLength: 50 }] }, 'byLength'],
    [{ laborItems: [install], isLengthBased: true }, 'byLength'],
    [{}, 'unrated'], [{ laborItems: [] }, 'unrated'], [{ laborItems: ['bad'] }, 'invalid'],
    [{ laborItems: [{ laborType: 'Programming' }] }, 'invalid'],
    [{ laborItems: [install, { ...program, time: Number.MAX_SAFE_INTEGER }] }, 'invalid'],
    [{ laborItems: [{ ...install, time: -1 }] }, 'invalid'], [{ laborItems: [{ ...install, time: 0.5 }] }, 'invalid'],
  ];
  for (const [i, [data]] of cases.entries()) {
    const key = 'item' + String(i).padStart(2, '0');
    await link(key); await save(id, key, data);
  }
  const result = await read();
  expect(result.rows).toHaveLength(cases.length);
  for (const [i, [, status]] of cases.entries()) expect(result.rows[i], 'item' + i).toMatchObject({ status, ...held });
});

it('checks source identity and approved aliases and never guesses matches or exposes held identifiers', async () => {
  const id = await run();
  const raw = { laborItems: [install] };
  const alias = async (key: string, product: string, source = key) =>
    db.execute(sql`insert into core.dtools_product_sources(source_id,product_id,sealed)
      values (${key},${product},${seal({ id: source, ...raw })})`);
  const a = await link('original');
  await alias('a', a);
  await alias('b', await link('b-broken'), 'wrong-id');
  await alias('c', await link('c'));
  await link('d'); await link('e');
  const f = await link('shared');
  await alias('f', f); await alias('g', f);
  for (const key of ['a','b','c','f','g','h']) await save(id, key, raw);
  await save(id, 'd', { ...raw, id: 'wrong' });
  await save(id, 'e', raw, 'product', 'review');
  const result = await read();
  expect(result.rows[0]).toMatchObject({ productId: 'pr_original', coreProductId: a, status: 'verified', totalSeconds: 1800 });
  expect(result.rows.slice(1).map((r: { status: string }) => r.status))
    .toEqual(['conflict','conflict','invalid','conflict','conflict','conflict','unlinked']);
  for (const row of result.rows.slice(1)) expect(row).toEqual({ status: row.status, ...held,
    productId: null, coreProductId: null, name: null, brand: null, model: null, sku: null });
});
