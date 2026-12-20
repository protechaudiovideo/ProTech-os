import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, customers, projects } from '@shared/schema';
import { layoutPlanFiles, layoutPlans } from '@shared/schema/layout';
import { emptyDoc } from '@shared/layout/types';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

async function fixture() {
  const admin = await createUser({ email: 'admin@example.com', role: 'admin' });
  const pm = await createUser({ email: 'pm@example.com', role: 'project_manager' });
  const tech = await createUser({ email: 'tech@example.com', role: 'technician' });
  const session = await loggedIn(admin.email);
  const token = async (userId: string, scope: string) => (await session.post('/api/admin/tokens')
    .send({ name: 'Layout fixture', userId, scopes: [scope] }).expect(201)).body.token as string;
  const [customer] = await db.insert(customers).values({ displayName: 'Fixture customer' }).returning();
  const [job] = await db.insert(projects).values({ name: 'Fixture theater', customerId: customer!.id }).returning();
  const doc = emptyDoc();
  const fileId = randomUUID();
  doc.floors.push({ id: 'f1', name: 'Main', fileId, pageIndex: 0, widthPt: 2600, heightPt: 1800, rotation: 0,
    legend: { x: 2000, y: 40, scale: 1, visible: true } });
  doc.devices.push(...['a', 'b'].map(id => ({ id, floorId: 'f1', type: 'tv', x: 10, y: 20, rot: 0, size: 1 })));
  const [plan] = await db.insert(layoutPlans).values({
    coreProjectId: job!.id, name: 'Fixture plan', doc, floorCount: 1, deviceCount: 2,
  }).returning();
  const planId = plan!.id;
  await db.insert(layoutPlanFiles).values({ planId, id: fileId, name: 'Base.pdf', storageKey: 'never-return-this', size: 123, status: 'ready' });
  return { planId, doc, jobId: job!.id, pm, rw: await token(pm.id, 'layout:write'),
    ro: await token(pm.id, 'layout:read'), view: await token(tech.id, 'layout:write') };
}

const rpc = async (token: string, method: string, params = {}) => (await request(app).post('/mcp')
  .set('Authorization', 'Bearer ' + token).set('Accept', 'application/json, text/event-stream')
  .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;
const call = (token: string, name: string, args: object) => request(app).post('/api/agent/tools/' + name)
  .set('Authorization', 'Bearer ' + token).send(args);

it('discovers a plan, pages through devices, edits one field through MCP, verifies audit and rejects stale retries', async () => {
  const { planId, jobId, doc, pm, rw, ro, view } = await fixture();
  const names = async (t: string) => (await rpc(t, 'tools/list')).tools.map((tool: {name: string}) => tool.name);
  expect(await names(rw)).toEqual(expect.arrayContaining(['layout_find_jobs', 'layout_list_plans', 'layout_get_plan', 'layout_edit_item']));
  expect(await names(ro)).not.toContain('layout_edit_item');
  expect(await names(view)).not.toContain('layout_edit_item');
  expect((await call(ro, 'layout_find_jobs', { q: 'Fixture theater' }).expect(200)).body.result[0].id).toBe(jobId);
  expect((await call(ro, 'layout_list_plans', { coreProjectId: jobId }).expect(200)).body.result.items[0].id).toBe(planId);
  const devices = { planId, section: 'devices' };
  const first = (await call(ro, 'layout_get_plan', { ...devices, limit: 1 }).expect(200)).body.result;
  expect(first).toMatchObject({ version: 1, total: 2, nextOffset: 1, items: [{ id: 'a' }] });
  expect((await call(ro, 'layout_get_plan', { ...devices, offset: 1 }).expect(200)).body.result.items[0].id).toBe('b');
  expect((await call(ro, 'layout_get_plan', { planId, section: 'files' }).expect(200)).text).not.toContain('never-return-this');
  const args = { planId, itemId: 'b', expectedVersion: first.version, edit: { field: 'deviceLabel', value: 'Screen' } };
  await call(ro, 'layout_edit_item', args).expect(403);
  await call(view, 'layout_edit_item', args).expect(403);
  await call(rw, 'layout_edit_item', { ...args, edit: { ...args.edit, x: 456 } }).expect(400);
  await call(rw, 'layout_edit_item', { ...args, itemId: 'missing' }).expect(404);
  const result = await rpc(rw, 'tools/call', { name: 'layout_edit_item', arguments: args });
  expect(JSON.parse(result.content[0].text)).toMatchObject({ version: 2, changed: true });
  await call(rw, 'layout_edit_item', args).expect(409);
  const after = (await call(ro, 'layout_get_plan', { ...devices, itemId: 'b' }).expect(200)).body.result;
  expect(after).toMatchObject({ version: 2, items: [{ id: 'b', label: 'Screen' }] });
  doc.devices[1]!.label = 'Screen';
  const [row] = await db.select().from(layoutPlans).where(eq(layoutPlans.id, planId));
  expect(row!.doc).toEqual(doc);
  const log = await db.select().from(auditLog).where(eq(auditLog.module, 'layout'));
  expect(log.map(entry => entry.action).sort()).toEqual(['layout.item_updated', 'tool.layout_edit_item']);
  expect(log.find(entry => entry.action === 'layout.item_updated')).toMatchObject({
    actorKind: 'bot', actorUserId: pm.id, entityId: planId, before: { version: 1, value: null }, after: { version: 2, value: 'Screen' },
  });
  await db.update(layoutPlans).set({ deletedAt: new Date() }).where(eq(layoutPlans.id, planId));
  await call(ro, 'layout_get_plan', { planId }).expect(404);
  await call(rw, 'layout_edit_item', { ...args, expectedVersion: 2 }).expect(404);
});

it('creates exactly once across concurrent requests and version-checks agent and browser renames', async () => {
  const { jobId, rw, ro, view } = await fixture();
  const input = { coreProjectId: jobId, name: 'Network', requestId: randomUUID() };
  const create = (args: object) => call(rw, 'layout_create_plan', args);
  await call(ro, 'layout_create_plan', input).expect(403);
  await call(view, 'layout_create_plan', input).expect(403);
  await create({ ...input, doc: {} }).expect(400);
  await create({ ...input, coreProjectId: randomUUID() }).expect(404);
  const responses = await Promise.all([create(input).expect(200), create(input).expect(200)]);
  const plan = responses[0].body.result;
  expect(responses[1].body.result.id).toBe(plan.id);
  expect(responses.map(r => r.body.result.created).sort()).toEqual([false, true]);
  expect(plan).toMatchObject({ version: 1, name: input.name, coreProjectId: jobId, floors: 0, devices: 0 });
  await create({ ...input, name: 'Another plan' }).expect(409);
  const args = { planId: plan.id, expectedName: plan.name, expectedVersion: 1, name: 'Final' };
  const rename = (values: object) => call(rw, 'layout_rename_plan', values);
  await call(ro, 'layout_rename_plan', args).expect(403);
  await call(view, 'layout_rename_plan', args).expect(403);
  await rename({ ...args, name: '   ' }).expect(400);
  await rename({ ...args, expectedName: 'Stale title' }).expect(409);
  await rename({ ...args, expectedVersion: 2 }).expect(409);
  expect((await rename(args).expect(200)).body.result).toMatchObject({ version: 2, name: 'Final' });
  await rename(args).expect(409);
  await create(input).expect(409);
  const read = (await call(ro, 'layout_get_plan', { planId: plan.id }).expect(200)).body.result;
  expect(read).toMatchObject({ name: 'Final', version: 2, counts: { floors: 0, devices: 0 } });
  const entries = await db.select().from(auditLog).where(eq(auditLog.entityId, plan.id));
  expect(entries.map(row => row.action).sort()).toEqual(['layout.plan_created', 'layout.plan_renamed']);
  await db.update(layoutPlans).set({ deletedAt: new Date() }).where(eq(layoutPlans.id, plan.id));
  await create(input).expect(404);
  await rename({ ...args, expectedVersion: 2, expectedName: 'Final', name: 'Reopen' }).expect(404);
});
