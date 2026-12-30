import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { apiTokens, auditLog, jobLifecycle, projects, userPermissionOverrides } from '@shared/schema';
import { projects as lists, equipmentDeadlines as reminders } from '@shared/schema/projects';
import { sha256 } from '../../server/lib/crypto';
import { equipmentDeadlines } from '../../server/today/equipment-deadlines';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);
const path = '/api/today/equipment-deadlines';
const tool = 'projects_set_equipment_deadlines';
const dates = { accounted: '2028-02-29', ordered: '2028-03-03', processed: null, staged: '2028-03-13' };
const reset = { accounted: null, ordered: null, processed: null, staged: null };

async function token(userId: string, scopes: string[]) {
  const secret = 'ptos_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  await db.insert(apiTokens).values({ name: 'Test', userId, tokenHash: sha256(secret), tokenPrefix: secret.slice(0, 12), scopes });
  return 'Bearer ' + secret;
}
const call = (auth: string, input: object) =>
  request(app).post('/api/agent/tools/' + tool).set('Authorization', auth).send(input);
const rpc = async (auth: string, method: string, params = {}) =>
  (await request(app).post('/mcp').set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;
async function discover(auth: string) {
  return (await rpc(auth, 'tools/list')).tools.find((entry: { name: string }) => entry.name === tool);
}

async function fixture() {
  const pm = await createUser({ email: 'pm@example.org', role: 'project_manager' });
  const [job] = await db.insert(projects).values({ name: 'Whole home' }).returning();
  const [list] = await db.insert(lists).values({ name: 'Unlinked' }).returning();
  return { pm, manager: await loggedIn(pm.email), jobId: job!.id, projectId: list!.id };
}

it('saves one audited update across concurrent PM and agent edits and retains the revision after clearing', async () => {
  const { pm, manager, jobId, projectId } = await fixture();
  const bot = await token(pm.id, ['projects:write', 'crm:read', 'core:read']);
  expect(await discover(bot)).toMatchObject({
    annotations: { readOnlyHint: false },
    inputSchema: { additionalProperties: false, required: ['accounted', 'ordered', 'processed', 'staged', 'revision'] },
  });
  const input = { jobId, ...dates, revision: 0 };
  const results = await Promise.all([manager.post(path).send(input), call(bot, input)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  const [event] = await db.select().from(auditLog).where(eq(auditLog.action, 'equipment.deadlines'));
  expect(event).toMatchObject({ actorUserId: pm.id, entityId: jobId, after: { ...dates, revision: 1 } });
  expect((await equipmentDeadlines(db, [jobId], [])).get(jobId)).toEqual({ ...dates, revision: 1 });
  const cleared = await rpc(bot, 'tools/call', { name: tool, arguments: { ...input, revision: 1, ...reset } });
  expect(JSON.parse(cleared.content[0].text)).toEqual({ jobId, ...reset, revision: 2 });
  await manager.post(path).send(input).expect(409);
  const admin = await createUser({ email: 'admin@example.org', role: 'admin' });
  const user = await loggedIn(admin.email);
  await user.post(path).send({ projectId, ...dates, revision: 0 }).expect(200, { projectId, ...dates, revision: 1 });
  expect(await equipmentDeadlines(db, [jobId], [projectId])).toEqual(new Map([
    [jobId, { ...reset, revision: 2 }], [projectId, { ...dates, revision: 1 }],
  ]));
  expect(await equipmentDeadlines(db, [], [])).toEqual(new Map());
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'equipment.deadlines'))).toHaveLength(3);
});

it('rejects invalid dates, ambiguous targets, relinked lists and closed jobs', async () => {
  const { manager, jobId, projectId } = await fixture();
  const input = { ...dates, revision: 0 };
  for (const invalid of [{}, { jobId, projectId }, { jobId, accounted: '2027-02-29' }, { jobId, ordered: '0000-01-01' },
    { jobId, staged: undefined }, { jobId, revision: -1 }, { jobId, approved: true }])
    await manager.post(path).send({ ...input, ...invalid }).expect(400);
  await manager.post(path).send({ ...input, jobId: randomUUID() }).expect(404);
  await manager.post(path).send({ ...input, projectId: jobId }).expect(404);
  await manager.post(path).send({ ...input, jobId, revision: 1 }).expect(409);
  await db.update(lists).set({ coreProjectId: jobId });
  await manager.post(path).send({ ...input, projectId }).expect(409);
  await db.update(lists).set({ coreProjectId: null, status: 'Archived' });
  await manager.post(path).send({ ...input, projectId }).expect(409);
  await db.update(projects).set({ status: 'completed' });
  await manager.post(path).send({ ...input, jobId }).expect(409);
  await db.update(projects).set({ status: 'active' });
  await db.insert(jobLifecycle).values({ jobId, stageConfirmations: { complete: { at: new Date().toISOString(), byId: null, byName: 'Team' } } });
  await manager.post(path).send({ ...input, jobId }).expect(409);
  expect(await db.select().from(reminders)).toEqual([]);
});

it('restricts discovery and every write path by role, Projects manage, CRM visibility and both token scopes', async () => {
  const { pm, manager, jobId } = await fixture();
  const tech = await createUser({ email: 'tech@example.org', role: 'technician' });
  const user = await loggedIn(tech.email);
  const input = { jobId, ...dates, revision: 0 };
  await user.post(path).send(input).expect(403);
  for (const auth of [await token(pm.id, ['projects:write']), await token(pm.id, ['projects:read', 'crm:read']),
    await token(tech.id, ['projects:write', 'crm:read'])]) {
    expect(await discover(auth)).toBeUndefined();
    await call(auth, input).expect(403);
    await request(app).post(path).set('Authorization', auth).send(input).expect(403);
  }
  await db.insert(userPermissionOverrides).values({ userId: pm.id, module: 'crm', level: 'none' });
  await manager.post(path).send(input).expect(403);
  await db.delete(userPermissionOverrides);
  await db.insert(userPermissionOverrides).values({ userId: pm.id, module: 'projects', level: 'edit' });
  await manager.post(path).send(input).expect(403);
  expect(await db.select().from(reminders)).toEqual([]);
});
