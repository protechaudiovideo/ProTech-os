import { expect, it } from 'vitest';
import request from 'supertest';
import { app, createUser, loggedIn, resetDb } from './helpers';

it('protects proposal outcomes and separates labor visibility from proposal-only administration', async () => {
  await resetDb();
  const owner = await createUser({ email: 'owner@example.com', role: 'admin' });
  const pm = await createUser({ email: 'pm@example.com', role: 'project_manager' });
  const path = '/api/proposals/os/consultations/performance';
  const ownerApp = await loggedIn(owner.email);
  await request(app).get(path).expect(401);
  await (await loggedIn(pm.email)).get(path).expect(403);
  const limited = (await ownerApp.post('/api/admin/tokens')
    .send({ userId: owner.id, name: 'Private weekly scope test', scopes: ['proposals:write'] }).expect(201)).body.token;
  const restricted = await request(app).get(path).set('Authorization', 'Bearer ' + limited).expect(200);
  expect(restricted.body.field).toBeNull();
  const r = await ownerApp.get(path).expect(200);
  expect(r.headers['cache-control']).toContain('no-store');
  expect(r.body).toMatchObject({
    learning: { tracked: 0, weekly: { reviewed: 0 }, recent: [] },
    field: { items: [], total: 0 },
  });
});
