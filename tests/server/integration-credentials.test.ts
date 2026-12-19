import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { auditLog } from '@shared/schema';
import { consultationSecrets } from '@shared/schema/consultations';
import { resetEnvCache } from '../../server/env';
import { setFirefliesFetch } from '../../server/integrations/fireflies';
import { getConnectionHealth } from '../../server/integrations/health';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const base = '/api/admin/integrations';
const signing = 'local-signature-test-only';
const api = 'local-api-credential-test-only';

beforeEach(async () => {
  for (const name of ['JUSTCALL_WEBHOOK_SECRET', 'FIREFLIES_WEBHOOK_SECRET', 'FIREFLIES_API_KEY', 'SLACK_BOT_TOKEN']) vi.stubEnv(name, undefined);
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'));
  resetEnvCache();
  await resetDb();
  await createUser({ email: 'owner@example.com', role: 'admin' });
});

afterEach(() => {
  setFirefliesFetch(null);
  vi.unstubAllEnvs();
  resetEnvCache();
});

it('restricts setup to admins and does not override environment credentials', async () => {
  await createUser({ email: 'pm@example.com', role: 'project_manager' });
  const pm = await loggedIn('pm@example.com');
  expect((await pm.post(base + '/justcall/secret')).status).toBe(403);
  expect((await pm.put(base + '/fireflies/keys/api').send({ key: api })).status).toBe(403);
  const admin = await loggedIn('owner@example.com');
  vi.stubEnv('JUSTCALL_WEBHOOK_SECRET', signing);
  vi.stubEnv('FIREFLIES_API_KEY', api);
  resetEnvCache();
  expect((await admin.post(base + '/justcall/secret')).status).toBe(409);
  expect((await admin.put(base + '/fireflies/keys/api').send({ key: signing })).status).toBe(409);
  expect(await db.select().from(consultationSecrets)).toHaveLength(0);
});

it('generates one JustCall secret, seals it and never returns it again', async () => {
  const admin = await loggedIn('owner@example.com');
  const created = await admin.post(base + '/justcall/secret');
  expect(created.status).toBe(200);
  const secret = created.body.secret;
  expect(secret).toHaveLength(43);
  expect((await admin.post(base + '/justcall/secret')).status).toBe(409);
  expect((await request(app).post('/api/webhooks/justcall/' + secret).send({})).body.ignored).toBe('switched_off');
  const list = (await admin.get(base)).body;
  expect(list.items).toContainEqual(expect.objectContaining({ key: 'justcall', status: expect.objectContaining({ missing: [] }) }));
  expect(list.items).toContainEqual(expect.objectContaining({ key: 'slack', status: expect.objectContaining({ state: 'off' }) }));
  expect(JSON.stringify([list, await db.select().from(consultationSecrets), await db.select().from(auditLog)])).not.toContain(secret);
});

it('requires signatures for stored Fireflies secrets and accepts retries after upstream errors', async () => {
  const admin = await loggedIn('owner@example.com');
  expect((await admin.put(base + '/fireflies/keys/api').send({ key: api })).status).toBe(200);
  expect((await admin.patch(base + '/fireflies').send({ enabled: true })).body.status.missing).toEqual(['FIREFLIES_WEBHOOK_SECRET']);
  expect((await admin.put(base + '/fireflies/keys/webhook').send({ key: signing })).status).toBe(200);
  const health = await getConnectionHealth(db);
  expect(health.find(row => row.id === 'fireflies')?.status).toBe('configured');
  expect(health.find(row => row.id === 'slack')?.status).toBe('paused');
  const path = '/api/webhooks/fireflies';
  const raw = JSON.stringify({ meeting_id: 'm-123', event: 'meeting.summarized' }, null, 2);
  const signature = 'sha256=' + createHmac('sha256', signing).update(raw).digest('hex');
  let ready = false;
  setFirefliesFetch(async (_, init) => {
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + api);
    return Response.json(ready ? { data: { transcript: { id: 'm-123', summary: { overview: 'Local fixture' } } } } : { errors: [{ message: api }] });
  });
  expect((await request(app).post(path + '/' + signing).send({})).status).toBe(404);
  const send = (body: string) => request(app).post(path).type('json').set('X-Hub-Signature', signature).send(body);
  expect((await send(raw + ' ')).status).toBe(403);
  expect((await send(raw)).status).toBe(500);
  ready = true;
  expect((await send(raw)).body.status).toBe('review');
  expect((await send(raw)).body.status).toBe('duplicate');
  const result = JSON.stringify([(await admin.get(base)).body, await db.select().from(consultationSecrets), await db.select().from(auditLog)]);
  expect(result).not.toContain(signing);
  expect(result).not.toContain(api);
});
