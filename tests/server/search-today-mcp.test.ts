import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { apiTokens, customers, intakes } from '@shared/schema';
import { packages, users } from '@shared/schema/protrack';
import { sha256 } from '../../server/lib/crypto';
import { app, createUser, db, resetDb } from './helpers';

beforeEach(resetDb);

async function token(scopes: string[], role = 'admin') {
  const user = await createUser({ email: randomUUID() + '@example.com', role });
  const secret = 'ptos_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  await db.insert(apiTokens).values({ name: 'Fixture', tokenHash: sha256(secret), tokenPrefix: secret.slice(0, 12), userId: user.id, scopes });
  return 'Bearer ' + secret;
}
const rpc = async (auth: string, method: string, params = {}) => (await request(app).post('/mcp')
  .set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
  .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;
const call = (auth: string, name: string, args: object) => request(app).post('/api/agent/tools/' + name).set('Authorization', auth).send(args);

it('searches only explicitly requested and authorized sources and enforces joined CRM scope', async () => {
  const [client] = await db.insert(customers).values({ displayName: 'Zebra family' }).returning();
  await db.insert(intakes).values({ name: 'Zebra site', customerId: client!.id });
  const reader = await token(['core:read', 'intake:read', 'crm:read']);
  const args = { query: 'Zebra', types: ['intake'] };
  const result = await rpc(reader, 'tools/call', { name: 'core_search', arguments: args });
  expect(JSON.parse(result.content[0].text).groups).toMatchObject([{ type: 'intake', items: [{ title: 'Zebra site' }] }]);
  await call(reader, 'core_search', { ...args, types: ['customer', 'inventory'] }).expect(403);
  await call(reader, 'core_search', { ...args, types: ['proposal'] }).expect(400);
  await call(reader, 'core_search', { ...args, query: '%' }).expect(400);
  await call(reader, 'core_search', { ...args, types: [] }).expect(400);
  await call(reader, 'core_search', { ...args, includeCosts: true }).expect(400);
  const narrow = await token(['core:read', 'intake:read']);
  await call(narrow, 'core_search', args).expect(403);
  expect((await request(app).get('/api/search?q=Zebra').set('Authorization', narrow).expect(200)).body.groups).toEqual([]);
  await call(await token(['core:read', 'crm:read', 'sign:read'], 'technician'), 'core_search',
    { ...args, types: ['document'] }).expect(403);
  const noCore = await token(['crm:read']);
  const names = (await rpc(noCore, 'tools/list')).tools.map((t: { name: string }) => t.name);
  expect(names).not.toContain('core_search');
  expect(names).not.toContain('core_today');
});

it('filters Today before loading, protects joined modules and distinguishes missing cards from empty results', async () => {
  const [owner] = await db.insert(users).values({ email: 'fixture@example.com' }).returning();
  await db.insert(packages).values({ userId: owner!.id, trackingNumber: '1ZTEST', name: 'Fixture cable', carrier: 'ups', status: 'exception' });
  const reader = await token(['core:read', 'protrack:read', 'timeclock:read', 'projects:read']);
  const tools = (await rpc(reader, 'tools/list')).tools.filter((t: { name: string }) => ['core_today', 'core_search'].includes(t.name));
  expect(tools).toHaveLength(2);
  for (const tool of tools) expect(tool.annotations.readOnlyHint).toBe(true);
  const result = await rpc(reader, 'tools/call', { name: 'core_today', arguments: { cards: ['packages', 'clock'] } });
  expect(JSON.parse(result.content[0].text)).toMatchObject({
    unavailable: ['clock'], cards: [{ id: 'packages', items: [{ title: 'Fixture cable' }] }],
  });
  await call(reader, 'core_today', { cards: ['jobs-week', 'packages'] }).expect(403);
  await call(reader, 'core_today', { cards: ['balances'] }).expect(400);
  await call(reader, 'core_today', { cards: ['clock'], userId: randomUUID() }).expect(400);
  await call(await token(['core:read', 'inventory:read'], 'technician'), 'core_today', { cards: ['low-stock'] }).expect(403);
  const narrow = await token(['core:read']);
  const today = await request(app).get('/api/today').set('Authorization', narrow).expect(200);
  expect(today.body.cards).toEqual([]);
  await call(narrow, 'core_today', { cards: ['packages'] }).expect(403);
});
