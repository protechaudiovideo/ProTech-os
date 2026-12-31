import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { auditLog } from '@shared/schema';
import { projectAccounts, projects } from '@shared/schema/projects';
import { resetEnvCache } from '../../server/env';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const details = { service: 'Example Music', username: 'private@example.test', signInNote: 'Private reminder' };
const password = '  synth! @/string 🧰  ';
const creds = { ...details, password };
const url = (id: string) => '/api/projects/projects/' + id + '/accounts';

beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  await resetDb();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function setup() {
  const owner = await createUser({ email: 'owner@example.test', role: 'admin' });
  const admin = await loggedIn(owner.email);
  const [a, b] = await db.insert(projects).values([{ name: 'West' }, { name: 'East' }]).returning();
  return { admin, owner, pid: a!.id, base: url(a!.id), other: url(b!.id) };
}

it('seals all account fields and only returns one password on an audited request for the right project', async () => {
  const { admin, pid, base, other } = await setup();
  const { body: row } = await admin.post(base).send(creds).expect(201);
  expect(row).toEqual({ ...details, id: expect.any(String), version: 1, hasPassword: true });
  const list = await admin.get(base).expect(200);
  expect(list.headers['cache-control']).toContain('no-store');
  expect(list.body).toEqual({ enabled: true, accounts: [row] });
  const path = '/' + row.id + '/reveal';
  await admin.get(other + path).expect(404);
  const reveal = await admin.get(base + path).expect(200);
  expect(reveal.headers['cache-control']).toContain('no-store');
  expect(reveal.body).toEqual({ password, version: 1 });
  const audits = await db.select().from(auditLog);
  expect(audits.map(v => v.action)).toEqual(expect.arrayContaining(['project_account.created', 'project_account.revealed']));
  const safe = JSON.stringify([audits, await db.select().from(projectAccounts), (await admin.get('/api/projects/projects/' + pid).expect(200)).body]);
  for (const value of Object.values(creds)) expect(safe).not.toContain(value);
});

it('allows username-only, password-only and federated accounts, prevents conflicts and preserves an omitted password', async () => {
  const { admin, base, other } = await setup();
  await admin.post(base).send({ service: 'Example' }).expect(400);
  await admin.post(base).send({ service: 'Example', signInNote: 'Sign in with Google' }).expect(201);
  await admin.post(base).send({ service: 'Example', username: 'viewer@example.test' }).expect(201);
  await admin.post(base).send({ service: 'Device', password }).expect(201);
  const { body: row } = await admin.post(base).send(creds).expect(201);
  await admin.post(base).send({ ...creds, service: ' example MUSIC ', password: 'changed' }).expect(409);
  const path = '/' + row.id;
  await admin.patch(other + path).send({ ...details, version: 1 }).expect(404);
  await admin.patch(base + path).send({ ...details, version: 1, service: 'Updated' }).expect(200);
  await admin.get(base + path + '/reveal').expect(200, { version: 2, password });
  await admin.patch(base + path).send({ ...creds, version: 1 }).expect(409);
  await admin.delete(base + path).send({ version: 1 }).expect(409);
  const cleared = await admin.patch(base + path).send({ ...details, version: 2, password: '' }).expect(200);
  expect(cleared.body.hasPassword).toBe(false);
  await admin.delete(base + path).send({ version: 3 }).expect(200);
  await admin.get(base + path + '/reveal').expect(404);
});

it('denies staff without admin, including editors, and limits admin tokens to counts', async () => {
  const { admin, owner, base, pid } = await setup();
  const pm = await createUser({ email: 'manager@example.test', role: 'project_manager' });
  const editor = await loggedIn(pm.email);
  const { body: row } = await admin.post(base).send(creds).expect(201);
  await admin.post(base).send({ service: 'Other', username: details.username }).expect(201);
  const path = base + '/' + row.id;
  await editor.get(base).expect(403);
  await editor.get(path + '/reveal').expect(403);
  await editor.post(base).send(creds).expect(403);
  await editor.patch(path).send({ ...creds, version: 1 }).expect(403);
  await editor.delete(path).send({ version: 1 }).expect(403);
  const tool = 'projects_account_status';
  for (const userId of [owner.id, pm.id]) {
    const token = (await admin.post('/api/admin/tokens').send({ name: 'Reader', userId, scopes: ['projects:read', 'projects:write'] })).body.token;
    const auth = 'Bearer ' + token;
    await request(app).get(path + '/reveal').set('Authorization', auth).expect(403);
    await request(app).get(base).set('Authorization', auth).expect(403);
    await request(app).post(base).set('Authorization', auth).send(creds).expect(403);
    const list = (await request(app).get('/api/agent/tools').set('Authorization', auth).expect(200)).body;
    expect(list.some((v: { name: string }) => v.name === tool)).toBe(userId === owner.id);
    const status = await request(app).post('/api/agent/tools/' + tool).set('Authorization', auth)
      .send({ projectId: pid }).expect(userId === owner.id ? 200 : 403);
    if (userId === owner.id) expect(status.body.result).toEqual({ enabled: true, total: 2, withPassword: 1 });
  }
});

it('never falls back to unencrypted writes when the key is missing', async () => {
  const { admin, base } = await setup();
  vi.stubEnv('DATA_ENCRYPTION_KEY', undefined);
  resetEnvCache();
  await admin.get(base).expect(200, { accounts: [], enabled: false });
  await admin.post(base).send(creds).expect(503);
  expect(await db.select().from(projectAccounts)).toHaveLength(0);
});

it('serializes simultaneous inserts and binds each password to its account and project', async () => {
  const { admin, base, other } = await setup();
  const pair = await Promise.all([admin.post(base).send(creds), admin.post(base).send(creds)]);
  expect(pair.map(r => r.status).sort()).toEqual([201, 409]);
  const target = (await admin.post(other).send({ ...creds, password: 'other' }).expect(201)).body.id;
  const [source] = await db.select().from(projectAccounts).where(eq(projectAccounts.id, pair.find(r => r.status === 201)!.body.id));
  await db.update(projectAccounts).set({ sealedPassword: source!.sealedPassword }).where(eq(projectAccounts.id, target));
  const rejected = await admin.get(other + '/' + target + '/reveal').expect(503);
  expect(rejected.text).not.toContain(password);
});
