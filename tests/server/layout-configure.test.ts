import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, customers, projects } from '@shared/schema';
import { layoutPlanFiles, layoutPlans } from '@shared/schema/layout';
import { emptyDoc } from '@shared/layout/types';
import { defaultPlate } from '@shared/layout/plate';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

const name = 'layout_configure_device';
const call = (token: string, tool: string, args: object) => request(app).post('/api/agent/tools/' + tool)
  .set('Authorization', 'Bearer ' + token).send(args);
const rpc = async (token: string, method: string, params = {}) => (await request(app).post('/mcp')
  .set('Authorization', 'Bearer ' + token).set('Accept', 'application/json, text/event-stream')
  .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;

async function fixture() {
  const admin = await createUser({ email: 'admin@example.com', role: 'admin' });
  const pm = await createUser({ email: 'pm@example.com', role: 'project_manager' });
  const tech = await createUser({ email: 'tech@example.com', role: 'technician' });
  const session = await loggedIn(admin.email);
  const token = async (userId: string, scope: string) => (await session.post('/api/admin/tokens')
    .send({ name: 'Layout fixture', userId, scopes: [scope] }).expect(201)).body.token as string;
  const [customer] = await db.insert(customers).values({ displayName: 'Fixture customer' }).returning();
  const [job] = await db.insert(projects).values({ name: 'Fixture kitchen', customerId: customer.id }).returning();
  const doc = emptyDoc(), fileId = randomUUID();
  doc.floors.push({ id: 'main', fileId, pageIndex: 0, name: 'Main', widthPt: 800, heightPt: 600, rotation: 0,
    legend: { x: 10, y: 10, visible: true, scale: 1 } });
  doc.devices.push({ id: 'tv', type: 'tv', floorId: 'main', x: 200, y: 225, rot: 90, size: 1 });
  const [plan] = await db.insert(layoutPlans).values({
    coreProjectId: job.id, name: 'Assembly fixture', doc, floorCount: 1, deviceCount: 1,
  }).returning();
  const planId = plan.id;
  await db.insert(layoutPlanFiles).values({ planId, id: fileId, name: 'Base.pdf', storageKey: 'fixture', size: 123, status: 'ready' });
  const rw = await token(pm.id, 'layout:write'), ro = await token(pm.id, 'layout:read');
  const target = { planId, expectedCoreProjectId: job.id };
  const placed = (await call(rw, 'layout_add_devices', { ...target, expectedVersion: 1,
    devices: [{ floorId: 'main', type: 'outlet', x: 120, y: 400, area: 'Kitchen', label: 'Plate' }],
  }).expect(200)).body.result;
  const args = { ...target, expectedVersion: placed.version, deviceId: placed.createdIds[0] as string };
  const read = async () => (await call(ro, 'layout_get_plan', { planId, section: 'devices' }).expect(200)).body.result;
  return { args, read, pm, rw, ro, view: await token(tech.id, 'layout:write') };
}

it('configures a plate and stretches artwork without moving the symbol, rewriting wire codes or leaking notes into audit', async () => {
  const { args, read, pm, rw, ro, view } = await fixture();
  const original = (await read()).items;
  expect(original[1]).toMatchObject({ plate: defaultPlate(), type: 'outlet', wireLabel: 'KIT-OUT' });
  const plate = { gangs: [
    { id: 'g1', kind: 'gfci', face: 'decora', color: 'White', amps: '20', gauge: '12' },
    { id: 'b', kind: 'lutron_switch', face: 'decora', notes: 'Installer detail' },
    { id: 'c', kind: 'blank', face: 'decora' },
  ] };
  const update = { ...args, stretchX: 1.4, stretchY: .65, plate };
  const discover = async (t: string) => (await rpc(t, 'tools/list')).tools.map((tool: { name: string }) => tool.name);
  expect(await discover(rw)).toContain(name);
  for (const token of [ro, view]) {
    expect(await discover(token)).not.toContain(name);
    await call(token, name, update).expect(403);
  }
  const result = await rpc(rw, 'tools/call', { name, arguments: update });
  expect(JSON.parse(result.content[0].text)).toMatchObject({ deviceId: args.deviceId, version: 3, changed: true });
  expect((await read()).items).toEqual([original[0], { ...original[1], plate, stretchX: 1.4, stretchY: .65 }]);
  await call(rw, name, update).expect(409);
  expect((await call(rw, name, { ...update, expectedVersion: 3 }).expect(200)).body.result).toMatchObject({ changed: false, version: 3 });
  const log = await db.select().from(auditLog).where(eq(auditLog.action, 'layout.device_configured'));
  expect(log).toMatchObject([{ actorUserId: pm.id, actorKind: 'bot', entityId: args.planId, before: { version: 2, deviceId: args.deviceId },
    after: { version: 3, fields: expect.arrayContaining(['plate', 'stretchX', 'stretchY']) } }]);
  expect(JSON.stringify(log)).not.toContain('Installer detail');
  await call(rw, name, { ...args, deviceId: 'tv', expectedVersion: 3, stretchY: 2 }).expect(200);
  expect((await read()).items[0]).toEqual({ ...original[0], stretchY: 2 });
});

it('refuses mismatched jobs, issued plans, malformed plates, unknown devices and invalid drawing proportions', async () => {
  const { args, read, rw } = await fixture();
  const original = await read();
  const plate = defaultPlate();
  for (const change of [{ deviceId: 'missing' }, { deviceId: 'tv', plate }, { plate: { gangs: [] } },
    { plate: { gangs: [...plate.gangs, ...plate.gangs] } }, { stretchX: 0 }, { stretchY: 10.1 }, { x: 300 }]) {
    await call(rw, name, { ...args, ...change }).expect(400);
  }
  await call(rw, name, { ...args, expectedCoreProjectId: randomUUID(), stretchY: 2 }).expect(409);
  await db.update(layoutPlans).set({ issued: true }).where(eq(layoutPlans.id, args.planId));
  await call(rw, name, { ...args, stretchX: 2 }).expect(409);
  const after = await read();
  expect(after.version).toBe(original.version);
  expect(after.items).toEqual(original.items);
});
