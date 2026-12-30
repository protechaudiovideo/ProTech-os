import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { apiTokens, auditLog } from '@shared/schema';
import { sha256 } from '../../server/lib/crypto';
import { agent, createUser, db, loggedIn, resetDb, TEST_PASSWORD } from './helpers';

const path = '/api/auth/iphone-lock';
const email = 'tech@example.test';
const changes = () => db.select().from(auditLog).where(eq(auditLog.action, 'account.iphone_lock_changed'));

beforeEach(resetDb);

async function expectLock(browser: ReturnType<typeof agent>, value: string) {
  const me = await browser.get('/api/auth/me').expect(200);
  const state = await browser.get('/api/auth/state').expect(200);
  expect(me.body.iphoneLock).toBe(value);
  expect(state.body.user.iphoneLock).toBe(value);
}

it('defaults to immediate and applies each choice across the signed-in user’s devices only', async () => {
  const tech = await createUser({ email, role: 'technician' });
  const other = await createUser({ email: 'other@example.test', role: 'technician' });
  const phone = await loggedIn(email);
  const second = await loggedIn(email);
  const teammate = await loggedIn(other.email);
  await expectLock(phone, 'immediate');
  for (const iphoneLock of ['fiveMinutes', 'off', 'immediate']) {
    await phone.patch(path).send({ iphoneLock }).expect(200, { iphoneLock });
    await expectLock(phone, iphoneLock);
    await expectLock(second, iphoneLock);
    await expectLock(teammate, 'immediate');
  }
  const rows = await changes();
  expect(rows).toHaveLength(3);
  for (const row of rows) {
    expect(row).toMatchObject({ module: 'core', actorUserId: tech.id, entity: 'user', entityId: tech.id });
  }
  expect(rows.map(row => row.after)).toEqual(expect.arrayContaining([
    { iphoneLock: 'off' }, { iphoneLock: 'immediate' }, { iphoneLock: 'fiveMinutes' },
  ]));
});

it('rejects invalid timers and attempts to set another user’s preference even by an admin', async () => {
  await createUser({ email, role: 'admin' });
  const other = await createUser({ email: 'other@example.test', role: 'technician' });
  const admin = await loggedIn(email);
  for (const body of [{}, { iphoneLock: null }, { iphoneLock: false }, { iphoneLock: '15m' }, { iphoneLock: 'off', userId: other.id }]) {
    await admin.patch(path).send(body).expect(400);
  }
  await expectLock(admin, 'immediate');
  await expectLock(await loggedIn(other.email), 'immediate');
  expect(await changes()).toHaveLength(0);
});

it('requires a verified session and hides the preference from bearer tokens', async () => {
  const tech = await createUser({ email, role: 'technician' });
  const browser = agent();
  await browser.patch(path).send({ iphoneLock: 'off' }).expect(401);
  await browser.post('/api/auth/login').send({ email, password: TEST_PASSWORD }).expect(200);
  await browser.patch(path).send({ iphoneLock: 'off' }).expect(401);
  const token = 'ptos_test_iphone_lock';
  await db.insert(apiTokens).values({
    name: 'Test agent', tokenPrefix: token.slice(0, 8), tokenHash: sha256(token), scopes: ['*'], userId: tech.id,
  });
  const bot = agent();
  const bearer = 'Bearer ' + token;
  await bot.patch(path).set('Authorization', bearer).send({ iphoneLock: 'off' }).expect(403);
  const me = await bot.get('/api/auth/me').set('Authorization', bearer).expect(200);
  const state = await bot.get('/api/auth/state').set('Authorization', bearer).expect(200);
  expect(me.body).not.toHaveProperty('iphoneLock');
  expect(state.body.user).not.toHaveProperty('iphoneLock');
  await expectLock(await loggedIn(email), 'immediate');
  expect(await changes()).toHaveLength(0);
});
