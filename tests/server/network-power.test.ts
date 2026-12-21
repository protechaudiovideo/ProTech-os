import request from 'supertest';
import { expect, it } from 'vitest';
import { calculatePower, powerSchema, UPS_PROFILES } from '@shared/network-power';
import { app, createUser, loggedIn, resetDb } from './helpers';
import { os } from '../../server/proposals/os/context';

const empty = { nodes: [] };
const tower = { ups: 'UPS-Tower-US', powerFactor: 0.9, volts: 120 } as const;
const sample = {
  nodes: [
    { id: 'main', sku: 'USW-Pro-Max-24-PoE' },
    { id: 'edge', sku: 'USW-Flex', parent: 'main', port: 17 },
    { id: 'a', sku: 'UVC-G6-Turret', parent: 'edge' },
    { id: 'b', sku: 'UVC-G6-Turret', parent: 'edge' },
  ],
};

it('uses the exact US UPS reference points, checks watts and VA separately and does not extrapolate', () => {
  const run = (measuredWatts: number, powerFactor = 0.9) =>
    calculatePower(empty, { ...tower, measuredWatts, powerFactor });
  expect(run(300)).toMatchObject({
    watts: 300,
    va: 333.33,
    amps: 2.78,
    runtimeMinutes: 7,
    wattsRemaining: 300,
    status: 'estimate',
  });
  expect(run(450).runtimeMinutes).toBe(4.5);
  expect(run(600).runtimeMinutes).toBe(2);
  expect(run(299)).toMatchObject({ status: 'review', runtimeMinutes: null });
  expect(run(601)).toMatchObject({ status: 'overload', runtimeMinutes: null });
  expect(run(550, 0.5)).toMatchObject({ status: 'overload', va: 1100, runtimeMinutes: null });
  expect(
    calculatePower(empty, { ups: 'UPS-2U-US', measuredWatts: 500, powerFactor: 1, targetMinutes: 9 }),
  ).toMatchObject({ runtimeMinutes: 8, status: 'review' });
  expect(calculatePower(empty, { ups: 'UPS-2U-US', measuredWatts: 1000, powerFactor: 1 })).toMatchObject({
    runtimeMinutes: 2.3,
  });
});

it('aggregates a Flex and its downstream clients once, with explicit conversion losses and verified AC additions', () => {
  const plan = {
    nodes: [...sample.nodes, { id: 'ups', sku: 'UPS 2U', parent: 'main' }, { id: 'nvr', sku: 'UNVR', parent: 'main' }],
  };
  expect(calculatePower(plan, { ...tower, otherWatts: 150, poeEfficiency: 90 })).toMatchObject({
    watts: 333.33,
    chassisWatts: 150,
    poeWatts: 30,
    poeAcWatts: 33.33,
    manual: [],
  });
  expect(calculatePower(plan, { ...tower, measuredWatts: 300 })).toMatchObject({
    watts: 300,
    poeWatts: null,
    runtimeMinutes: 7,
  });
  expect(
    calculatePower({ nodes: [{ id: 'r', sku: 'AN-220-SW-R-16-POE' }] }, { ...tower, otherWatts: 300 }),
  ).toMatchObject({ watts: 318.12 });
});
it('does not silently ignore missing inputs, stale power data or incomplete plans', () => {
  for (const input of [tower, { ...tower, otherWatts: 310 }, { ...tower, poeEfficiency: 90 }]) {
    expect(calculatePower(sample, input)).toMatchObject({ watts: null, runtimeMinutes: null, status: 'review' });
  }
  for (const plan of [{ nodes: [{ id: 'x', sku: 'NEW-POE' }] }, { nodes: [{ id: 'x', sku: 'UVC-G6-Turret' }] }]) {
    expect(calculatePower(plan, { ...tower, otherWatts: 300, poeEfficiency: 90 })).toMatchObject({
      runtimeMinutes: null,
      watts: null,
      status: 'review',
    });
  }
  expect(calculatePower(empty, { ups: 'UPS-Tower-US', measuredWatts: 300 })).toMatchObject({
    watts: 300,
    va: null,
    runtimeMinutes: null,
  });
});
it('validates custom ratings and rejects contradictory modes', () => {
  const custom = {
    ups: 'custom',
    custom: { watts: 900, va: 1100, halfMinutes: 9, fullMinutes: 3 },
    measuredWatts: 675,
    powerFactor: 1,
  } as const;
  expect(calculatePower(empty, custom).runtimeMinutes).toBe(6);
  for (const invalid of [
    { ...tower, volts: 240 },
    { ...tower, otherWatts: 0, measuredWatts: 310 },
    { ...tower, powerFactor: 0 },
    { ...tower, powerFactor: 1.1 },
    { ...tower, poeEfficiency: 101 },
    { ...custom, custom: { ...custom.custom, fullMinutes: 15 } },
    { ...custom, custom: undefined },
  ]) {
    expect(powerSchema.safeParse(invalid).success).toBe(false);
  }
});

it('offers the same read-only power model through both scoped network tools', async () => {
  await resetDb();
  await os();
  const admin = await createUser({ email: 'ups-admin@example.com', role: 'admin' });
  const session = await loggedIn(admin.email);
  const mint = async (scope: string) =>
    (
      await session
        .post('/api/admin/tokens')
        .send({ userId: admin.id, scopes: [scope], name: 'Power fixture' })
        .expect(201)
    ).body.token as string;
  const editor = await mint('proposals:write'),
    reader = await mint('proposals:read'),
    rack = await mint('rackbuilder:read');
  const call = (token: string, body: object = {}, tool = 'proposals_network_plan') =>
    request(app)
      .post('/api/agent/tools/' + tool)
      .set('Authorization', 'Bearer ' + token)
      .send(body);
  const power = { ...tower, measuredWatts: 300 };
  await call(reader, { power }).expect(403);
  await call(editor, { power: { ...power, apply: true } }).expect(400);
  await call(editor, { power: { ...power, otherWatts: 200 } }).expect(400);
  expect((await call(editor).expect(200)).body.result.upsProfiles).toEqual(UPS_PROFILES);
  expect((await call(editor, { plan: empty, power }).expect(200)).body.result).toMatchObject({
    canApply: false,
    power: { runtimeMinutes: 7, watts: 300 },
  });
  await call(rack, { projectId: 'invalid', power }, 'rackbuilder_network_plan').expect(400);
  const view = { projectId: '9e07464b-dfca-4475-bda1-ae308809ffb4', power };
  await call(editor, view, 'rackbuilder_network_plan').expect(403);
  expect((await call(rack, view, 'rackbuilder_network_plan').expect(200)).body.result).toMatchObject({
    canApply: false,
    prices: {},
    power: { runtimeMinutes: 7 },
  });
});

it('uses one residential router LAN jack without charging a second switch port for the router', () => {
  const plan = {nodes:[{id:'gateway',sku:'AN-220-RT'}, {id:'switch',sku:'AN-220-SW-R-16-POE',parent:'gateway'}]};
  const summary = calculatePower(plan, {...tower, otherWatts:300});
  expect(summary).toMatchObject({chassisWatts:28.94,watts:328.94});
});
