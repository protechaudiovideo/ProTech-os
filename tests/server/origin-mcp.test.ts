import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { originSavedConfigs } from '@shared/schema';
import { ensureOriginCatalog } from '../../server/origin/catalog';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  await ensureOriginCatalog(db);
});

async function fixture() {
  const admin = await createUser({ email: 'admin@example.com', role: 'admin' });
  const tech = await createUser({ email: 'tech@example.com', role: 'technician' });
  const va = await createUser({ email: 'va@example.com', role: 'virtual_assistant' });
  const session = await loggedIn(admin.email);
  const token = async (userId: string, scope: string) => (await session.post('/api/admin/tokens')
    .send({ name: 'Origin fixture', userId, scopes: [scope] }).expect(201)).body.token as string;
  return { token, tech, va, reader: await token(tech.id, 'origin:read') };
}

const rpc = async (token: string, method: string, params = {}) => (await request(app).post('/mcp')
  .set('Authorization', 'Bearer ' + token).set('Accept', 'application/json, text/event-stream')
  .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;
const call = (token: string, name: string, args: object) => request(app).post('/api/agent/tools/' + name)
  .set('Authorization', 'Bearer ' + token).send(args);

it('discovers read-only Origin tools and reproduces the calculator without saving a project', async () => {
  const { reader, tech } = await fixture();
  const session = await loggedIn(tech.email);
  const tools = (await rpc(reader, 'tools/list')).tools.filter((t: {name: string}) => t.name.startsWith('origin_'));
  expect(tools.map((t: {name: string}) => t.name).sort()).toEqual([
    'origin_calculate_project', 'origin_catalog', 'origin_configs', 'origin_datasheets', 'origin_find_amplifier', 'origin_match', 'origin_read_datasheet', 'origin_spec',
  ]);
  for (const tool of tools) expect(tool.annotations.readOnlyHint).toBe(true);
  const lookup = async (args: object) => (await call(reader, 'origin_catalog', args).expect(200)).body.result;
  const first = await lookup({ kind: 'speaker', limit: 1 });
  expect(first.nextOffset).toBe(1);
  expect((await lookup({ kind: 'speaker', offset: 1, limit: 1 })).items[0].id).not.toEqual(first.items[0].id);
  const speakerId = (await lookup({ kind: 'speaker', q: 'd65' })).items.find((s: {name: string}) => s.name === 'D65').id;
  const amp = (await lookup({ kind: 'amplifier', q: 'ProA125.1' })).items[0];
  expect((await lookup({ kind: 'amplifier', id: amp.id })).item).toEqual(amp);
  expect((await lookup({ kind: 'speaker', id: speakerId })).item).toEqual(
    (await session.get('/api/origin/speakers/' + speakerId + '/specs').expect(200)).body);
  const selection = { speakerId, impedanceMode: 'lowZ' };
  const match = { ...selection, amplifierId: amp.id };
  expect((await call(reader, 'origin_match', match).expect(200)).body.result).toMatchObject(
    (await session.post('/api/origin/calculate/check-matching').send(match).expect(200)).body);
  const group = { ...selection, quantity: 4 };
  expect((await call(reader, 'origin_find_amplifier', group).expect(200)).body.result).toMatchObject(
    (await session.post('/api/origin/calculate/find-amplifier').send(group).expect(200)).body);
  const high = (await lookup({ kind: 'speaker', q: 'PC60' })).items.find((s: {name: string}) => s.name === 'PC60');
  const design = { requireDante: true, optimizeFor: 'consolidation', zones: [
    { name: 'Deck', speakerGroups: [{ ...group, longWireRun: true, loZWattage: 40 }] },
    { name: 'Pool', speakerGroups: [{ speakerId: high.id, impedanceMode: 'hiZ', tapWattage: 7.5, quantity: 10 }] },
  ] };
  const expected = (await session.post('/api/origin/calculate/project').send(design).expect(200)).body;
  const result = await rpc(reader, 'tools/call', { name: 'origin_calculate_project', arguments: design });
  expect(JSON.parse(result.content[0].text)).toEqual(expected);
  expect((await call(reader, 'origin_calculate_project', design).expect(200)).body.result).toEqual(expected);
  expect(await db.select().from(originSavedConfigs)).toHaveLength(0);
});

it('requires scope and role, rejects unrecognized inputs, invalid taps, skipped IDs and oversized designs', async () => {
  const { token, reader, tech, va } = await fixture();
  for (const denied of [await token(va.id, 'origin:read'), await token(tech.id, 'kgear:read')]) {
    expect((await rpc(denied, 'tools/list')).tools.some((t: {name: string}) => t.name.startsWith('origin_'))).toBe(false);
    await call(denied, 'origin_catalog', { kind: 'speaker' }).expect(403);
  }
  const item = (await call(reader, 'origin_catalog', { kind: 'speaker', q: 'PC60' }).expect(200)).body.result.items
    .find((s: {name: string}) => s.name === 'PC60');
  const group = { speakerId: item.id, quantity: 4, impedanceMode: 'hiZ', tapWattage: 7.5 };
  for (const invalid of [{ tapWattage: 9 }, { tapWattage: null }, { quantity: 0 }, { quantity: 1.5 },
    { quantity: 501 }, { speakerId: '1suffix' }, { impedanceMode: 'lowZ' }, { extra: true }]) {
    await call(reader, 'origin_find_amplifier', { ...group, ...invalid }).expect(400);
  }
  const design = (other: object) => ({ zones: [{ name: 'Office', speakerGroups: [group, { ...group, ...other }] }] });
  await call(reader, 'origin_calculate_project', design({ speakerId: '99999999' })).expect(404);
  await call(reader, 'origin_calculate_project', design({ quantity: 500 })).expect(400);
  await call(reader, 'origin_calculate_project', design({ longWireRun: true })).expect(400);
  await call(reader, 'origin_calculate_project', design({ projectId: 'forbidden' })).expect(400);
  await call(reader, 'origin_catalog', { kind: 'speaker', id: item.id, offset: 1 }).expect(400);
});
