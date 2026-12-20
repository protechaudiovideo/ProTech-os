import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, mcTasks } from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

it('restricts task discovery and scheduling, preserves the feed and blocks stale edits and question access', async () => {
  const admin = await createUser({ email: 'mc-admin@example.com', role: 'admin' });
  const tech = await createUser({ email: 'mc-tech@example.com', role: 'technician' });
  const session = await loggedIn(admin.email);
  const mint = async (userId: string, scope: string) => (await session.post('/api/admin/tokens')
    .send({ name: 'Board fixture', userId, scopes: [scope] }).expect(201)).body.token as string;
  const rw = await mint(admin.id, 'missioncontrol:write');
  const ro = await mint(admin.id, 'missioncontrol:read');
  const denied = await mint(tech.id, 'missioncontrol:write');
  const rpc = async (t: string, method: string, params = {}) => (await request(app).post('/mcp')
    .set('Authorization', 'Bearer ' + t).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;
  const names = async (t: string) => (await rpc(t, 'tools/list')).tools.map((tool: { name: string }) => tool.name)
    .filter((name: string) => name.startsWith('missioncontrol_')).sort();
  expect(await names(rw)).toEqual(['missioncontrol_list_tasks', 'missioncontrol_update_task']);
  expect(await names(ro)).toEqual(['missioncontrol_list_tasks']);
  expect(await names(denied)).toEqual([]);
  await request(app).get('/api/missioncontrol/questions').set('Authorization', 'Bearer ' + rw).expect(403);

  const tasks = [
    { id: 'install', title: 'Schedule visit', client: 'Demo', priority: 5, note: 'Private note' },
    { id: 'parts', title: 'Collect equipment', client: 'Demo', priority: 2 },
  ];
  const push = () => request(app).post('/api/missioncontrol/tasks').set('Authorization', 'Bearer ' + rw).send({ tasks }).expect(200);
  await push();
  const read = async (args: object) => (await request(app).post('/api/agent/tools/missioncontrol_list_tasks')
    .set('Authorization', 'Bearer ' + ro).send(args).expect(200)).body.result;
  const update = (t: string, args: object) => request(app).post('/api/agent/tools/missioncontrol_update_task')
    .set('Authorization', 'Bearer ' + t).send(args);
  const first = await read({ q: 'demo', limit: 1 });
  expect(first).toMatchObject({ total: 2, nextOffset: 1, tasks: [{ id: 'parts' }] });
  const target = (await read({ offset: 1 })).tasks[0];
  expect(target.id).toBe('install');
  const args = { taskId: target.id, expectedVersion: target.version, priority: 1, due: '2027-02-03' };
  await session.post('/api/agent/tools/missioncontrol_update_task').send(args).expect(403);
  await update(ro, args).expect(403);
  await update(denied, args).expect(403);
  await update(rw, { ...args, note: 'Overwrite' }).expect(400);
  await update(rw, { ...args, priority: 0 }).expect(400);
  await update(rw, { ...args, due: '2027-02-30' }).expect(400);
  await update(rw, { ...args, taskId: 'gone' }).expect(404);
  const result = await rpc(rw, 'tools/call', { name: 'missioncontrol_update_task', arguments: args });
  const saved = JSON.parse(result.content[0].text);
  expect(saved).toMatchObject({ changed: true, task: { id: 'install', due: '2027-02-03T00:00:00.000Z', priority: 1, note: 'Private note' } });
  await update(rw, args).expect(409);
  expect((await read({ taskId: 'install' })).tasks).toEqual([saved.task]);
  expect((await read({ taskId: 'parts' })).tasks).toEqual(first.tasks);
  expect((await session.get('/api/missioncontrol/tasks').expect(200)).body.tasks[0]).not.toHaveProperty('version');
  const logs = await db.select().from(auditLog).where(eq(auditLog.module, 'missioncontrol'));
  expect(logs.map(l => l.action).sort()).toEqual(['task.scheduled', 'tool.missioncontrol_update_task']);
  expect(JSON.stringify(logs)).not.toContain('Private note');
  const clear = { taskId: 'install', expectedVersion: saved.task.version, due: null };
  await update(rw, clear).expect(200);
  expect((await read({ taskId: 'install' })).tasks[0].due).toBeNull();
  await push();
  await update(rw, args).expect(409);
  expect(await db.select().from(mcTasks)).toHaveLength(2);
});
