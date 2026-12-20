import { sql } from 'drizzle-orm';
import request from 'supertest';
import { expect, it } from 'vitest';
import { parseOrderLedger } from '../../server/purchasing/ledger-import';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

it('pages through restricted ledger evidence, previews missing labels and leaves corrections to signed-in admins', async () => {
  await resetDb();
  const admin = await createUser({ role: 'admin', email: 'admin@example.com' });
  const a = await loggedIn(admin.email);
  const base = '/api/purchasing/ledger';
  const csv = [
    'date,vendor,order_number,item,sku,qty,unit_price,total,currency,ship_to,tracking,email_link,return_by,status',
    '2026-06-20,Origin,123456,Order item (line 37),,2,120,240,USD,Warehouse,TRACK123,private,,delivered',
    '2026-06-19,Origin,123456,Speaker,D85,2,120,240,USD,Warehouse,TRACK123,private,,delivered',
  ].join('\n');
  await a.post(base + '/import').send({ csv, digest: parseOrderLedger(csv).digest }).expect(200);
  async function token(scope: string) {
    const r = await a.post('/api/admin/tokens').send({ name: scope, userId: admin.id, scopes: [scope] }).expect(201);
    return 'Bearer ' + r.body.token;
  }
  const writer = await token('purchasing:write');
  const reader = await token('purchasing:read');
  const unrelated = await token('crm:read');
  const list = 'purchasing_ledger_list';
  const preview = 'purchasing_ledger_preview_name';
  const call = (name: string, args: object, auth = reader) =>
    request(app).post('/api/agent/tools/' + name).set('Authorization', auth).send(args);
  const discover = async (auth: string) => {
    const res = await request(app).post('/mcp').set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' }).expect(200);
    return res.body.result.tools.map((t: { name: string }) => t.name);
  };
  expect(await discover(reader)).toEqual(expect.arrayContaining([list, preview]));
  expect(await discover(unrelated)).not.toContain(list);
  await call(list, {}, unrelated).expect(403);
  await call(list, { money: true }, writer).expect(400);
  const first = (await call(list, { query: '123456', limit: 1 }).expect(200)).body.result;
  expect(first).toMatchObject({ total: 2, nextOffset: 1, items: [{ missingItemName: true, sourceLine: '37' }] });
  expect(JSON.stringify(first.items)).not.toMatch(/private|Warehouse|TRACK123|unitPrice|total|currency|shipTo|emailLink/);
  const { id } = first.items[0];
  const second = (await call(list, { query: '123456', limit: 1, offset: first.nextOffset }).expect(200)).body.result;
  expect(second).toMatchObject({ nextOffset: null, items: [{ item: 'Speaker', missingItemName: false }] });
  const fix = { id, name: 'Ceiling speaker' };
  const evidence = async () => (await db.execute(sql`select identity,payload from purchasing.ledger_entries where id=${id}::uuid`)).rows[0]!;
  const original = await evidence();
  await call(list, { id, query: '123456' }).expect(400);
  await call(preview, { ...fix, save: true }, writer).expect(400);
  await call(preview, { ...fix, name: 'Speaker | private notes' }).expect(400);
  await call(preview, { ...fix, id: second.items[0].id }).expect(409);
  expect((await call(preview, fix).expect(200)).body.result).toMatchObject({
    line: { id, missingItemName: true }, proposedName: fix.name, saved: false, requiresSignedInAdmin: true,
  });
  await request(app).post(base + '/item-name').set('Authorization', writer).send(fix).expect(403);
  expect(await evidence()).toEqual(original);
  await a.post(base + '/item-name').send(fix).expect(200);
  await a.post(base + '/item-name').send(fix).expect(409);
  await call(preview, fix).expect(409);
  expect((await call(list, { id }).expect(200)).body.result.items).toEqual([
    expect.objectContaining({ id, item: fix.name, missingItemName: false, needsReview: true }),
  ]);
  expect(await evidence()).toEqual({ identity: original.identity, payload: { ...original.payload as object, displayName: fix.name } });
  const audit = await db.execute(sql`select actor_kind from core.audit_log where action='ledger.item_named' and entity_id=${id}`);
  expect(audit.rows).toEqual([{ actor_kind: 'user' }]);
});
