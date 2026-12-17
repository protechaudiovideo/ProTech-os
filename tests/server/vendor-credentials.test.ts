// Vendor logins are write-only. Connection checks run against the local fake portals only.
import type { Server } from 'node:http';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, balancePayments, balanceState, rolePermissions, roles } from '@shared/schema';
import { runSite } from '../../server/balances/runner';
import { acquireLease, getSite, releaseLease } from '../../server/balances/store';
import { resetEnvCache } from '../../server/env';
import { FAKE_LOGIN, resetFake, state } from '../fake-portals';
import { balanceEnv, startFakePortals } from './balances-helpers';
import { agent, createUser, db, loggedIn, resetDb } from './helpers';

const url = '/api/balances/credentials';
const partner = `${url}/snapone`;
const replacement = { username: 'other-dealer@example.test', password: 'portal-only-test-password' };
const stored = () => db.select().from(balanceState).where(eq(balanceState.key, 'credentials:snapone'));
let server: Server;
let base: string;
let admin: ReturnType<typeof agent>;

beforeAll(async () => {
  ({ server, base } = await startFakePortals());
});

beforeEach(async () => {
  await resetDb();
  resetFake();
  vi.unstubAllEnvs();
  balanceEnv(base);
  await createUser({ email: 'admin@protech.test', role: 'admin' });
  admin = await loggedIn('admin@protech.test');
});

afterAll(() => {
  server.close();
  vi.unstubAllEnvs();
  resetEnvCache();
});

function expectPrivate(value: unknown) {
  const text = JSON.stringify(value);
  for (const login of [FAKE_LOGIN, replacement]) {
    expect(text).not.toContain(login.username);
    expect(text).not.toContain(login.password);
  }
}

describe('Settings – Vendor Credentials', () => {
  it('requires an administrator even when the user can manage Account Balances', async () => {
    const [role] = await db.insert(roles).values({ key: 'finance', name: 'Finance', isAdmin: false }).returning();
    await db.insert(rolePermissions).values({ roleId: role!.id, module: 'balances', level: 'manage' });
    await createUser({ email: 'finance@protech.test', role: 'finance' });
    const finance = await loggedIn('finance@protech.test');
    await finance.get('/api/balances').expect(200);
    await agent().get(url).expect(401);
    await finance.get(url).expect(403);
    await finance.put(partner).send(replacement).expect(403);
    await finance.delete(partner).expect(403);
    await finance.post(`${partner}/test`).send({}).expect(403);
    expect(await stored()).toHaveLength(0);
    expect(state.logins.snapone).toBe(0);
  });

  it('only returns configuration metadata, encrypts both fields and restores the environment on removal', async () => {
    const before = await admin.get(url).expect(200);
    expect(before.headers['cache-control']).toContain('no-store');
    expect(before.body.encryptionReady).toBe(true);
    expect(before.body.sites).toHaveLength(3);
    for (const id of ['snapav', 'snapone', 'origin']) {
      expect(before.body.sites).toContainEqual(expect.objectContaining({ id, source: 'environment', hasEnvironment: true, configured: true }));
    }
    const saved = await admin.put(partner).send(replacement).expect(200);
    const list = await admin.get(url).expect(200);
    for (const response of [saved, list]) {
      expect(response.body.sites).toContainEqual(expect.objectContaining({
        id: 'snapone', source: 'saved', hasEnvironment: true, configured: true, updatedAt: expect.any(String),
      }));
    }
    const [row] = await stored();
    expect(row?.value).toEqual(expect.any(String));
    const cleared = await admin.delete(partner).expect(200);
    expect(cleared.body.sites).toContainEqual(expect.objectContaining({ id: 'snapone', source: 'environment', configured: true }));
    expect(await stored()).toHaveLength(0);
    const audit = await db.select().from(auditLog).where(eq(auditLog.module, 'balances'));
    expect(audit.length).toBeGreaterThanOrEqual(2);
    expectPrivate([row, before.body, saved.body, list.body, cleared.body, audit]);
    expect(JSON.stringify([saved.body, list.body, audit])).not.toContain(row!.value as string);
    expect(state.logins.snapone).toBe(0);
  });

  it('rejects unknown vendors, incomplete pairs and overlong inputs without saving them', async () => {
    await admin.put(`${url}/other`).send(replacement).expect(404);
    await admin.delete(`${url}/other`).expect(404);
    await admin.post(`${url}/other/test`).send({}).expect(404);
    for (const change of [{ username: '  ' }, { password: '' }, { username: 'x'.repeat(321) }, { password: 'x'.repeat(1025) }]) {
      const invalid = await admin.put(partner).send({ ...replacement, ...change }).expect(400);
      expectPrivate(invalid.body);
    }
    expect(await stored()).toHaveLength(0);
  });

  it('will not save without encryption or silently use another account if decryption fails', async () => {
    balanceEnv(base, { DATA_ENCRYPTION_KEY: '' });
    expect((await admin.get(url).expect(200)).body.encryptionReady).toBe(false);
    await admin.put(partner).send(replacement).expect(400);
    expect(await stored()).toHaveLength(0);
    balanceEnv(base);
    await admin.put(partner).send(replacement).expect(200);
    balanceEnv(base, { DATA_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64') });
    const list = await admin.get(url).expect(200);
    expect(list.body.sites).toContainEqual(expect.objectContaining({ id: 'snapone', source: 'unreadable', configured: false, hasEnvironment: true }));
    expectPrivate(list.body);
    await admin.post(`${partner}/test`).send({}).expect(400);
    expect(state.logins.snapone).toBe(0);
  });

  it('cannot replace, delete or test credentials while a payment holds the same vendor lease', async () => {
    const site = `${url}/origin`;
    await admin.put(site).send(replacement).expect(200);
    expect(await acquireLease(db, 'origin', 'payment', 'test-owner')).toBe(true);
    try {
      await admin.put(site).send(FAKE_LOGIN).expect(409);
      await admin.delete(site).expect(409);
      await admin.post(`${site}/test`).send({}).expect(409);
      expect((await getSite(db, 'origin')).lockedBy).toBe('test-owner');
      expect(state.logins.origin).toBe(0);
    } finally {
      await releaseLease(db, 'origin', 'test-owner');
    }
  });

  it('honors the saved pair over a working environment login even when the vendor refuses it', async () => {
    await admin.put(partner).send(replacement).expect(200);
    const check = await admin.post(`${partner}/test`).send({}).expect(200);
    expect(check.body.status).toBe('error');
    expectPrivate(check.body);
    expect(state.logins.snapone).toBe(1);
    expect((await getSite(db, 'snapone')).hold).toBe('login_refused');
    await admin.delete(partner).expect(200);
    const retry = await admin.post(`${partner}/test`).send({}).expect(200);
    expect(retry.body.status).toBe('ok');
    expect(state.logins.snapone).toBe(2);
    expect((await getSite(db, 'snapone')).hold).toBeNull();
  });

  it('makes a missing Partner Store account usable by scheduled reads and tests the login afresh without paying', async () => {
    balanceEnv(base, { SNAPONE_USERNAME: '', SNAPONE_PASSWORD: '' });
    await admin.post(`${partner}/test`).send({}).expect(400);
    await admin.put(partner).send(FAKE_LOGIN).expect(200);
    const dashboard = await admin.get('/api/balances').expect(200);
    expect(dashboard.body.sites).toContainEqual(expect.objectContaining({ id: 'snapone', configured: true }));
    expectPrivate(dashboard.body);
    expect((await runSite(db, 'snapone', { trigger: 'schedule' })).status).toBe('ok');
    expect((await getSite(db, 'snapone')).sessionSealed).toBeTruthy();
    expect(state.logins.snapone).toBe(1);
    const test = await admin.post(`${partner}/test`).send({}).expect(200);
    expect(test.body.status).toBe('ok');
    expectPrivate(test.body);
    expect(state.logins.snapone).toBe(2);
    expect(state.submissions).toHaveLength(0);
    expect(await db.select().from(balancePayments)).toHaveLength(0);
    await admin.put(partner).send(replacement).expect(200);
    expect(await getSite(db, 'snapone')).toMatchObject({ sessionSealed: null, data: null, fetchedAt: null, loginAttempts: 2 });
    const cleared = await admin.delete(partner).expect(200);
    expect(cleared.body.sites).toContainEqual(expect.objectContaining({ id: 'snapone', source: 'missing', configured: false }));
  });
});
