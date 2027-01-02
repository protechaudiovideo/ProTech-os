import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, customers, projects } from '@shared/schema';
import { items, projects as lists } from '@shared/schema/projects';
import { layoutPlanFiles, layoutPlans } from '@shared/schema/layout';
import { defaultPlate } from '@shared/layout/plate';
import { emptyDoc } from '@shared/layout/types';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

async function fixture() {
  const admin = await createUser({ email: 'admin@example.com', role: 'admin' });
  const session = await loggedIn(admin.email);
  const [customer] = await db.insert(customers).values({ displayName: 'Fixture' }).returning();
  const [job] = await db.insert(projects).values({ name: 'Living room', customerId: customer!.id }).returning();
  const [list, unrelated] = await db.insert(lists).values([{ name: 'Media', coreProjectId: job.id }, { name: 'Media' }]).returning();
  const [speaker, other] = await db.insert(items).values([list, unrelated].map(l => ({
    projectId: l.id, location: 'Den', itemName: 'Speaker', modelPartSku: 'D81', qtyRequired: 4, costPerUnit: '500',
  }))).returning();
  const createPlan = async () => {
    const doc = emptyDoc();
    const fileId = randomUUID();
    doc.floors.push({ id: 'f', name: 'Main', fileId, pageIndex: 0, widthPt: 800, heightPt: 600, rotation: 0,
      legend: { x: 2, y: 5, scale: 1, visible: true } });
    doc.devices.push({ id: 'a', floorId: 'f', type: 'ceiling_speaker', label: 'Den Left', x: 15, y: 25, size: 1, rot: 0 },
      { id: 'b', floorId: 'f', type: 'outlet', plate: defaultPlate(), x: 50, y: 50, size: 1, rot: 0 });
    const [plan] = await db.insert(layoutPlans).values({ coreProjectId: job.id, name: 'Audio', doc, deviceCount: 2, floorCount: 1 }).returning();
    await db.insert(layoutPlanFiles).values({ id: fileId, planId: plan.id, name: 'Plan.pdf', storageKey: fileId, size: 200, status: 'ready' });
    return plan;
  };
  const plan = await createPlan();
  const result = (await session.get('/api/layout/equipment/plans/' + plan.id).expect(200)).body;
  expect(result).toMatchObject([{ itemId: speaker.id, model: 'D81', quantity: 4, reserved: [] }]);
  expect(result[0]).not.toHaveProperty('costPerUnit');
  const link = { itemId: speaker.id, unit: 2, role: 'primary' as const, revision: result[0].revision };
  return { session, plan, speaker, other, link, createPlan, admin };
}

it('protects units across current plans, preserves labels, checks gang membership and reports a reduced quantity', async () => {
  const { session, plan, speaker, other, link, createPlan } = await fixture();
  const save = (p: typeof plan) => session.put('/api/layout/plans/' + p.id).send({ expectedVersion: p.version, doc: p.doc });
  const [d, gang] = plan.doc.devices;
  d.equipment = [{ ...link, itemId: other.id }];
  await save(plan).expect(409);
  d.equipment = [link];
  gang.equipment = [{ ...link, gangId: 'g1' }];
  await save(plan).expect(400);
  gang.equipment = [{ ...link, unit: 3, gangId: 'missing' }];
  await save(plan).expect(400);
  gang.equipment = [{ ...link, unit: 3, gangId: 'g1' }, { ...link, role: 'accessory', unit: 4, gangId: 'g1' }];
  await save(plan).expect(200);
  const next = await createPlan();
  next.doc.devices[0].equipment = [link];
  await save(next).expect(409);
  const locations = () => session.get('/api/layout/equipment/items/' + speaker.id).expect(200);
  expect((await locations()).body).toMatchObject([{ unit: 2, label: 'Den Left' }, { unit: 3, gang: 1 }, { unit: 4, gang: 1 }]);
  expect(await db.select().from(items).where(eq(items.id, speaker.id))).toEqual([speaker]);
  await db.update(items).set({ qtyRequired: 1 }).where(eq(items.id, speaker.id));
  expect((await locations()).body[0].warning).toContain('Quantity reduced');
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'layout.equipment_changed'))).toHaveLength(1);
});

it('requires both scopes, checks revisions and permits unlinking removed units through MCP', async () => {
  const { session, plan, link, admin } = await fixture();
  const token = async (scopes: string[]) => (await session.post('/api/admin/tokens')
    .send({ name: 'Equipment fixture', userId: admin.id, scopes }).expect(201)).body.token as string;
  const call = (key: string, name: string, args: object) => request(app).post('/api/agent/tools/' + name)
    .set('Authorization', 'Bearer ' + key).send(args);
  const key = await token(['layout:write', 'projects:read']);
  const args = { planId: plan.id, expectedCoreProjectId: plan.coreProjectId, expectedVersion: 1, deviceId: 'a', action: 'link', link };
  await call(await token(['layout:write']), 'layout_link_equipment', args).expect(403);
  await call(key, 'layout_link_equipment', { ...args, link: { ...link, revision: '0'.repeat(32) } }).expect(409);
  await call(key, 'layout_link_equipment', args).expect(200);
  await call(key, 'layout_link_equipment', args).expect(409);
  await db.delete(items).where(eq(items.id, link.itemId));
  await call(key, 'layout_link_equipment', { ...args, expectedVersion: 2, action: 'unlink' }).expect(200);
  expect((await session.get('/api/layout/plans/' + plan.id)).body.doc.devices[0].equipment).toBeUndefined();
});

it('serializes concurrent current claims and keeps a draft out of field counts until issue', async () => {
  const { session, plan, speaker, link, createPlan } = await fixture();
  const other = await createPlan();
  const claims = await Promise.all([plan, other].map(p => {
    p.doc.devices[0].equipment = [link];
    return session.put('/api/layout/plans/' + p.id).send({ expectedVersion: 1, doc: p.doc });
  }));
  expect(claims.map(r => r.status).sort()).toEqual([200, 409]);
  const winner = claims[0].status === 200 ? plan : other;
  const draft = (await session.post('/api/layout/plans/' + winner.id + '/duplicate').send({}).expect(201)).body;
  const locations = async () => (await session.get('/api/layout/equipment/items/' + speaker.id).expect(200)).body;
  expect(await locations()).toMatchObject([{ planId: winner.id, unit: 2 }]);
  const path = '/api/layout/plans/' + draft.id + '/make-current';
  const preview = await session.post(path).send({ expectedVersion: draft.version, preview: true }).expect(200);
  await session.post(path).send({ expectedVersion: draft.version, token: preview.body.token, preview: false }).expect(200);
  expect(await locations()).toMatchObject([{ planId: draft.id, unit: 2 }]);
});
