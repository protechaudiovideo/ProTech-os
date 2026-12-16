import { expect, it } from 'vitest';
import request from 'supertest';
import { userPermissionOverrides } from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

it('keeps the operations lookup credential isolated from other APIs, writes, and raw modules', async () => {
  await resetDb();
  const email = 'operations-admin@example.test';
  const user = await createUser({ role: 'technician', email: 'operations@example.test' });
  await createUser({ role: 'admin', email });
  const admin = await loggedIn(email);
  const issue = (scopes: string[]) => admin.post('/api/admin/tokens').send({
    name: 'ProTech OS operations', userId: user.id, scopes,
  });
  await issue(['operations:read', 'core:read']).expect(400);
  await issue(['operations:read', 'inventory:write']).expect(400);
  const token = (await issue(['operations:read']).expect(201)).body.token;
  const auth = 'Bearer ' + token;
  const rpc = (method: string, params = {}) => request(app).post('/mcp').set('Authorization', auth)
    .set('Accept', 'application/json, text/event-stream').send({ jsonrpc: '2.0', id: 1, method, params });
  const list = async () => (await rpc('tools/list').expect(200)).body.result.tools.map((x: { name: string }) => x.name).sort();
  expect(await list()).toEqual(['inventory_stock_status','projects_readiness_status','protrack_delivery_status']);
  for (const path of ['/api/agent/tools', '/api/notifications', '/api/auth/me']) {
    await request(app).get(path).set('Authorization', auth).expect(403);
  }
  for (const name of ['projects_get_project', 'protrack_create_package', 'core_release_notes']) {
    const response = await rpc('tools/call', { name, arguments: {} });
    expect(response.body.result?.isError || !!response.body.error).toBe(true);
  }
  await db.insert(userPermissionOverrides).values({userId: user.id, module: 'inventory', level: 'none'});
  expect(await list()).toEqual(['projects_readiness_status','protrack_delivery_status']);
});
