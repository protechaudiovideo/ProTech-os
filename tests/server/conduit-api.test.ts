import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDoc } from '@shared/layout/types';
import { layoutPlans } from '@shared/schema/layout';
import type { Run } from '@shared/conduit/engine';
import { auditLog, conduitPlans, purchaseOrders, purchaseRequests, projects as jobs } from '@shared/schema';
import { items, projects } from '@shared/schema/projects';
import { agent, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens, callTool, listTools } from './projects/bot-tools';
import { wakeConduitReview } from '../../server/conduit/wake';

vi.mock('../../server/conduit/wake', () => ({ wakeConduitReview: vi.fn(async () => 'held') }));

const path = '/api/agent/tools/projects_conduit_';
const run: Run = {
  name: 'Pool patio', type: 'emt', size: '1', expansion: false,
  cables: [{ id: 'cat6', qty: 2 }], lengthFt: 12, heightFt: 5, stockFt: 10,
};
let pm: ReturnType<typeof agent>;
let tech: ReturnType<typeof agent>;
let viewer: ReturnType<typeof agent>;
let manager: Awaited<ReturnType<typeof botTokens>>;
let token: string;

async function fixture(projectId: string, status = 'Active') {
  await db.insert(projects).values({ id: projectId, name: projectId + ' site', status, wifiCurrentPassword: 'never-show' });
  return { projectId };
}

beforeAll(async () => {
  await resetDb();
  manager = await botTokens('PM');
  pm = await loggedIn(manager.bot.email);
  token = await manager.mint(['projects:write', 'purchasing:write']);
  tech = await loggedIn((await createUser({ role: 'technician', email: 'tech@example.test' })).email);
  viewer = await loggedIn((await createUser({ role: 'virtual_assistant', email: 'va@example.test' })).email);
});
beforeEach(() => vi.clearAllMocks());

describe('Conduit plans through the staff API and MCP', () => {
  it('accepts signed-in sessions without API keys, and filters discovery by both roles and token scopes', async () => {
    const ref = await fixture('Discovery');
    await agent().post(path + 'get').send(ref).expect(401);
    await viewer.post(path + 'save').send({ ...ref, runs: [run], version: 0 }).expect(403);
    await tech.post(path + 'queue').send({}).expect(403);
    const names = (await listTools(token)).map(t => t.name).filter(n => n.startsWith('projects_conduit_'));
    expect(names.sort()).toEqual(['calculate', 'get', 'handoff', 'projects', 'queue', 'save'].map(k => 'projects_conduit_' + k));
    const projectsToken = await manager.mint(['projects:write']);
    const readToken = await manager.mint(['projects:read', 'purchasing:read']);
    const purchasesToken = await manager.mint(['purchasing:write']);
    expect((await callTool(projectsToken, 'conduit_queue')).isError).toBe(true);
    expect((await callTool(projectsToken, 'conduit_get', ref)).json).toMatchObject({ canEdit: true, canHandoff: false });
    expect((await callTool(readToken, 'conduit_queue')).json).toMatchObject({ reviewOnly: true, purchasingAuthorized: false });
    expect((await callTool(readToken, 'conduit_handoff', { ...ref, action: 'queue', version: 0 })).isError).toBe(true);
    const restricted = await agent().post('/api/agent/tools/purchasing_orders_ready')
      .set('Authorization', 'Bearer ' + purchasesToken).send({}).expect(200);
    expect(restricted.body.result).not.toHaveProperty('conduitReviews');
    const list = await viewer.post(path + 'projects').send({ query: 'discov' }).expect(200);
    expect(list.body.result.projects).toEqual([{ id: 'Discovery', name: 'Discovery site' }]);
    const fresh = await viewer.post(path + 'get').send(ref).expect(200);
    expect(fresh.body.result).toMatchObject({ ...ref, version: 0, queued: false, runs: [], canEdit: false, canHandoff: false });
    expect(fresh.text).not.toContain('never-show');
    const library = await callTool(readToken, 'conduit_calculate');
    expect(library.json.cables.some((c: { id: string }) => c.id === 'cat6')).toBe(true);
    expect(library.json.conduits.length).toBeGreaterThan(3);
    const calc = await callTool(readToken, 'conduit_calculate', { run });
    expect(calc.json).toMatchObject({ status: 'comfortable', materials: { groups: [{ lengthFt: 17, pieces: 2 }] } });
    expect(await db.select().from(conduitPlans)).toEqual([]);
  });

  it('queues only the saved revision, coalesces retries, and withdraws reviews on edits without creating an order', async () => {
    const ref = await fixture('Review');
    const runs = [run, { ...run, name: 'Shed', lengthFt: 2, heightFt: 1 }];
    const saved = await tech.post(path + 'save').send({ ...ref, version: 0, runs }).expect(200);
    expect(saved.body.result).toMatchObject({ ...ref, version: 1, canEdit: true, canHandoff: false, handoffBlockers: [] });
    const send = { ...ref, action: 'queue', version: 1 };
    await tech.post(path + 'handoff').send(send).expect(403);
    await pm.post(path + 'handoff').send({ ...send, checkout: true }).expect(400);
    await pm.post(path + 'handoff').send({ ...send, version: 0 }).expect(409);
    const attempts = await Promise.all([1, 2].map(() => callTool(token, 'conduit_handoff', send)));
    expect(attempts.map(a => a.json?.version)).toEqual([2, 2]);
    expect(attempts.filter(a => a.json?.wake === 'held')).toHaveLength(1);
    expect(wakeConduitReview).toHaveBeenCalledTimes(1);
    expect(wakeConduitReview).toHaveBeenCalledWith(db, ref.projectId, 2);
    const pending = await tech.post(path + 'get').send(ref).expect(200);
    expect(pending.body.result).toMatchObject({ queued: true, canEdit: false, canHandoff: false, runs });
    await tech.post(path + 'save').send({ ...ref, version: 2, runs: [] }).expect(403);
    const queue = (await callTool(token, 'conduit_queue')).json;
    expect(queue).toMatchObject({
      reviewOnly: true, purchasingAuthorized: false, nextOffset: null,
      items: [{ ...ref, version: 2, materials: { groups: [{ lengthFt: 20, pieces: 2 }] } }],
    });
    const poll = async () => (await agent().post('/api/agent/tools/purchasing_orders_ready')
      .set('Authorization', 'Bearer ' + token).send({}).expect(200)).body.result;
    const ready = await poll();
    expect(ready).toMatchObject({ orders: [], conduitReviews: {
      tool: 'projects_conduit_queue', reviewOnly: true, purchasingAuthorized: false, nextOffset: null,
      items: [{ ...ref, version: 2, stock: [{ type: 'emt', size: '1', lengthFt: 20, stockFt: 10, pieces: 2 }] }],
    } });
    expect(JSON.stringify(ready.conduitReviews)).not.toContain(run.name);
    const edit = { ...ref, version: 2, runs: [run] };
    await pm.post(path + 'save').send({ ...edit, version: 1 }).expect(409);
    expect((await callTool(token, 'conduit_save', edit)).json).toMatchObject({ version: 3, queued: false });
    expect((await callTool(token, 'conduit_save', edit)).json).toMatchObject({ version: 3, queued: false });
    await pm.post(path + 'handoff').send(send).expect(409);
    expect((await callTool(token, 'conduit_queue')).json.items).toEqual([]);
    expect((await poll()).conduitReviews.items).toEqual([]);
    expect(await db.select().from(purchaseOrders)).toEqual([]);
    expect(await db.select().from(purchaseRequests)).toEqual([]);
    const events = await db.select().from(auditLog).where(eq(auditLog.entityId, ref.projectId));
    expect(events.map(e => e.action).sort()).toEqual(['conduit.queue', 'conduit.save', 'conduit.save']);
    expect(JSON.stringify(events)).not.toContain(run.name);
  });

  it('validates dimensions, caps, incomplete runs, overfill, held jobs and stale concurrent drafts', async () => {
    const ref = await fixture('Validate');
    const save = (version: number, runs: unknown[]) => pm.post(path + 'save').send({ ...ref, version, runs });
    for (const invalid of [{ name: '  ' }, { size: '33' }, { stockFt: 0 }, { order: true }, { cables: [{ id: 'bogus', qty: 1 }] }]) {
      await save(0, [{ ...run, ...invalid }]).expect(400);
    }
    await save(0, Array(51).fill(run)).expect(400);
    await save(0, Array(8).fill({ ...run, cables: Array(200).fill(run.cables[0]) })).expect(400);
    const attempts = await Promise.all([save(0, [run]), save(0, [{ ...run, name: 'Different' }])]);
    expect(attempts.map(a => a.status).sort()).toEqual([200, 409]);
    let version = 1;
    for (const invalid of [{ type: 'ent', lengthFt: 125, stockFt: 100 }, { cables: [] }, { heightFt: 0, lengthFt: 0 }, { stockFt: undefined }, { cables: [{ id: 'cat6', qty: 20 }] }]) {
      const draft = await save(version++, [{ ...run, ...invalid }]).expect(200);
      expect(draft.body.result.handoffBlockers.length).toBeGreaterThan(0);
      await pm.post(path + 'handoff').send({ ...ref, version, action: 'queue' }).expect(400);
    }
    await db.update(projects).set({ status: 'On Hold' }).where(eq(projects.id, ref.projectId));
    await save(version++, [run]).expect(200);
    await pm.post(path + 'handoff').send({ ...ref, version, action: 'queue' }).expect(400);
    expect(wakeConduitReview).not.toHaveBeenCalled();
    await db.update(projects).set({ status: 'Archived' }).where(eq(projects.id, ref.projectId));
    await pm.post(path + 'get').send(ref).expect(404);
    await save(version, [run]).expect(404);
  });

  it('checks the device against its project and permits cancellation after removal, including a failed wake', async () => {
    const ref = await fixture('Devices');
    const other = await fixture('Other');
    const cable = { id: 'cat6', qty: 1, deviceId: 'ap', deviceName: 'Access Point' };
    await db.insert(items).values({ id: cable.deviceId, ...ref, itemName: cable.deviceName, qtyRequired: 1 });
    const runWithDevice = { ...run, cables: [cable] };
    await pm.post(path + 'save').send({ ...other, version: 0, runs: [runWithDevice] }).expect(400);
    await pm.post(path + 'save').send({ ...ref, version: 0, runs: [runWithDevice] }).expect(200);
    vi.mocked(wakeConduitReview).mockRejectedValueOnce(new Error('Unavailable'));
    const result = await pm.post(path + 'handoff').send({ ...ref, action: 'queue', version: 1 }).expect(200);
    expect(result.body.result).toMatchObject({ queued: true, wake: 'failed', version: 2 });
    expect((await callTool(token, 'conduit_queue')).json.items).toHaveLength(1);
    await db.update(items).set({ qtyRequired: 2 }).where(eq(items.id, cable.deviceId));
    expect((await callTool(token, 'conduit_queue')).json.items).toEqual([]);
    expect((await callTool(token, 'conduit_get', ref)).json.handoffBlockers[0]).toMatch(/equipment/i);
    await db.delete(items).where(eq(items.id, cable.deviceId));
    expect((await callTool(token, 'conduit_queue')).json.items).toEqual([]);
    const read = (await pm.post(path + 'get').send(ref).expect(200)).body.result;
    expect(read.queued).toBe(true);
    expect(read.handoffBlockers[0]).toMatch(/device/i);
    const cancel = { ...ref, action: 'cancel', version: 2 };
    expect((await callTool(token, 'conduit_handoff', cancel)).json).toMatchObject({ queued: false, version: 3 });
    expect((await callTool(token, 'conduit_handoff', cancel)).json).toMatchObject({ queued: false, version: 3 });
    await tech.post(path + 'save').send({ ...ref, version: 3, runs: [] }).expect(200);
    expect(wakeConduitReview).toHaveBeenCalledTimes(1);
  });

  it('keeps floor plan links private and does not strip them on a scoped cancellation', async () => {
    const ref = await fixture('Drawing');
    const [job] = await db.insert(jobs).values({ name: 'Drawing job' }).returning();
    await db.update(projects).set({ coreProjectId: job.id }).where(eq(projects.id, ref.projectId));
    const doc = emptyDoc();
    doc.floors.push({
      id: 'floor', name: 'First', fileId: 'file', pageIndex: 0, widthPt: 500, heightPt: 500, rotation: 0,
      legend: { x: 0, y: 0, scale: 1, visible: false },
    });
    doc.devices.push({ id: 'ap', type: 'ap', floorId: 'floor', x: 5, y: 5, rot: 0, size: 1, label: 'Private label' });
    await db.insert(layoutPlans).values({ coreProjectId: job.id, name: 'Private drawing', doc });
    const [device] = (await pm.post(path + 'get').send(ref).expect(200)).body.result.devices;
    const cable = { id: 'cat6', qty: 1, deviceId: device.id, deviceName: device.name };
    await pm.post(path + 'save').send({ ...ref, version: 0, runs: [{ ...run, cables: [cable] }] }).expect(200);
    await pm.post(path + 'handoff').send({ ...ref, version: 1, action: 'queue' }).expect(200);
    const restricted = await callTool(token, 'conduit_get', ref);
    expect(restricted.text).not.toContain('Private label');
    expect(restricted.text).not.toContain(device.id);
    expect(restricted.json.canEdit).toBe(false);
    expect((await callTool(token, 'conduit_save', { ...ref, version: 2, runs: [] })).isError).toBe(true);
    expect((await callTool(token, 'conduit_queue', ref)).json.items).toEqual([]);
    expect((await pm.post(path + 'queue').send(ref).expect(200)).body.result.items).toHaveLength(1);
    const canceled = await callTool(token, 'conduit_handoff', { ...ref, action: 'cancel', version: 2 });
    expect(canceled.json.queued).toBe(false);
    expect(canceled.text).not.toContain('Private label');
    expect((await pm.post(path + 'get').send(ref).expect(200)).body.result.runs[0].cables).toEqual([cable]);
  });

  it('paginates reviews and falls closed on newly held jobs or a stale calculation', async () => {
    const first = await fixture('First');
    const second = await fixture('Second');
    for (const ref of [first, second]) {
      await pm.post(path + 'save').send({ ...ref, version: 0, runs: [run] }).expect(200);
      await pm.post(path + 'handoff').send({ ...ref, version: 1, action: 'queue' }).expect(200);
    }
    expect((await callTool(token, 'conduit_queue', second)).json.items).toMatchObject([second]);
    await db.update(projects).set({ status: 'On Hold' }).where(eq(projects.id, first.projectId));
    expect((await callTool(token, 'conduit_queue', { limit: 1 })).json).toMatchObject({ items: [], nextOffset: 1 });
    expect((await callTool(token, 'conduit_queue', { limit: 1, offset: 1 })).json).toMatchObject({ items: [second], nextOffset: null });
    await db.update(conduitPlans).set({ calculationKey: 'old' }).where(eq(conduitPlans.projectId, second.projectId));
    expect((await callTool(token, 'conduit_queue', second)).json.items).toEqual([]);
    const refreshed = await pm.post(path + 'save').send({ ...second, version: 2, runs: [run] }).expect(200);
    expect(refreshed.body.result).toMatchObject({ version: 3, queued: false, handoffBlockers: [] });
    await db.update(conduitPlans).set({ runs: [{ ...run, size: 'retired' }] }).where(eq(conduitPlans.projectId, first.projectId));
    await db.update(projects).set({ status: 'Active' }).where(eq(projects.id, first.projectId));
    expect((await callTool(token, 'conduit_queue')).json.items).toEqual([]);
    expect((await callTool(token, 'conduit_get', first)).json.handoffBlockers[0]).toMatch(/retired/i);
    await pm.post(path + 'handoff').send({ ...first, version: 2, action: 'cancel' }).expect(200);
  });

  it('requires fresh review on a changed job link, and drops plans with deleted materials lists', async () => {
    const ref = await fixture('Rebind');
    await pm.post(path + 'save').send({ ...ref, version: 0, runs: [run] }).expect(200);
    await pm.post(path + 'handoff').send({ ...ref, version: 1, action: 'queue' }).expect(200);
    const [job] = await db.insert(jobs).values({ name: 'Different client' }).returning();
    await db.update(projects).set({ coreProjectId: job!.id }).where(eq(projects.id, ref.projectId));
    expect((await callTool(token, 'conduit_queue')).json.items).toEqual([]);
    const read = (await pm.post(path + 'get').send(ref).expect(200)).body.result;
    expect(read.handoffBlockers[0]).toMatch(/job link/i);
    expect(read.needsReview).toBe(true);
    await pm.post(path + 'handoff').send({ ...ref, version: 2, action: 'queue' }).expect(400);
    const resaved = await pm.post(path + 'save').send({ ...ref, version: 2, runs: [run] }).expect(200);
    expect(resaved.body.result).toMatchObject({ version: 3, queued: false, needsReview: false, handoffBlockers: [] });
    await db.delete(projects).where(eq(projects.id, ref.projectId));
    expect(await db.select().from(conduitPlans).where(eq(conduitPlans.projectId, ref.projectId))).toEqual([]);
  });
});
