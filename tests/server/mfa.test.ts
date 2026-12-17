import { beforeEach, expect, test } from 'vitest';
import { eq } from 'drizzle-orm';
import { mfaChallenges, mfaFactors, sessions, users } from '@shared/schema';
import { agent, createUser, db, resetDb, TEST_PASSWORD } from './helpers';
import { PASSWORD_LIFETIME, passwordExpiry, passwordProblem } from '../../server/auth/password';
import { totp } from '../../server/auth/totp';
import { sha256 } from '../../server/lib/crypto';

const email = 'mfa@example.invalid';
const next = 'New pass phrase!1234';
const otp = (secret: string) => totp(secret, Math.floor(Date.now() / 30000));

beforeEach(async () => {
  await resetDb();
  await createUser({ email, role: 'technician' });
});

async function begin(password = TEST_PASSWORD) {
  const a = agent();
  const login = await a.post('/api/auth/login').send({ email, password }).expect(200);
  expect(login.body).toEqual({ mfaRequired: true });
  const state = await a.get('/api/auth/state?enroll=1').expect(200);
  expect(state.headers['cache-control']).toContain('no-store');
  expect(state.body.user).toBeNull();
  return { a, ...state.body.challenge as { secret?: string; mode: string; passwordChangeRequired: boolean } };
}
async function enroll() {
  const { a, secret } = await begin();
  const code = otp(secret!);
  const res = await a.post('/api/auth/mfa').send({ code }).expect(200);
  expect(res.body.recoveryCodes).toHaveLength(8);
  expect(res.headers['cache-control']).toContain('no-store');
  return { a, secret: secret!, code, codes: res.body.recoveryCodes as string[] };
}
test('only the enrolling browser may request the key and no key or recovery code is stored in plaintext', async () => {
  const { a, secret } = await begin();
  expect((await agent().get('/api/auth/state?enroll=1')).body.challenge).toBeNull();
  expect((await a.get('/api/auth/state')).body.challenge.secret).toBeUndefined();
  expect((await db.select().from(mfaChallenges))[0].pendingSecret).not.toContain(secret!);
  await a.get('/api/auth/me').expect(401);
  const res = await a.post('/api/auth/mfa').send({ code: otp(secret!) }).expect(200);
  const [saved] = await db.select().from(mfaFactors);
  expect(saved.secret).not.toContain(secret!);
  expect(saved.recoveryHashes).not.toContain(res.body.recoveryCodes[0]);
  expect((await a.get('/api/auth/state?enroll=1')).body.challenge).toBeNull();
  expect((await begin()).secret).toBeUndefined();
});
test('concurrent first enrollments do not overwrite each other and a TOTP cannot be replayed', async () => {
  const first = await begin(), second = await begin();
  const code = otp(first.secret!);
  await first.a.post('/api/auth/mfa').send({ code }).expect(200);
  await second.a.post('/api/auth/mfa').send({ code: otp(second.secret!) }).expect(401);
  const login = await begin();
  await login.a.post('/api/auth/mfa').send({ code }).expect(400);
  await login.a.get('/api/auth/me').expect(401);
  await login.a.post('/api/auth/mfa').send({ code: totp(first.secret!, Math.floor(Date.now()/30000)+1) }).expect(200);
});
test('concurrent recovery attempts consume a code exactly once', async () => {
  const { codes } = await enroll();
  const x = await begin(), y = await begin();
  const results = await Promise.all([x,y].map(b => b.a.post('/api/auth/mfa').send({code:codes[0]})));
  expect(results.map(r=>r.status).sort()).toEqual([200,400]);
});
test('replacement proves the new key before revoking old codes and sessions', async () => {
  const { a, codes, secret } = await enroll();
  const b = await begin();
  await b.a.post('/api/auth/mfa').send({code: codes[0], replaceAuthenticator:true}).expect(200, {mfaRequired:true});
  await b.a.get('/api/auth/me').expect(401);
  await a.get('/api/auth/me').expect(200);
  const key = (await b.a.get('/api/auth/state?enroll=1')).body.challenge.secret;
  expect(key).not.toBe(secret);
  const changed = await b.a.post('/api/auth/mfa').send({ code: otp(key) }).expect(200);
  expect(changed.body.recoveryCodes).toHaveLength(8);
  await a.get('/api/auth/me').expect(401);
  await (await begin()).a.post('/api/auth/mfa').send({code:codes[1]}).expect(400);
});
test('old sessions and canceled, expired or deactivated challenges do not grant access', async () => {
  const [user] = await db.select().from(users);
  await db.insert(sessions).values({ id:sha256('legacy'),userId:user.id,expiresAt:new Date(Date.now()+60000) });
  await agent().get('/api/auth/me').set('Cookie','pt_session=legacy').expect(401);
  const x = await begin();
  await x.a.post('/api/auth/logout').expect(200);
  await x.a.post('/api/auth/mfa').send({code:otp(x.secret!)}).expect(401);
  const y = await begin();
  await db.update(mfaChallenges).set({expiresAt:new Date(0)});
  await y.a.post('/api/auth/mfa').send({code:otp(y.secret!)}).expect(401);
  const z = await begin();
  await db.update(users).set({isActive:false}).where(eq(users.id,user.id));
  await z.a.post('/api/auth/mfa').send({code:otp(z.secret!)}).expect(401);
});
test('MFA failure throttle persists across correct-password attempts', async () => {
  const { a } = await begin();
  for(let i=0;i<8;i++) await a.post('/api/auth/mfa').send({code:'invalid'}).expect(400);
  const b = await begin();
  await b.a.post('/api/auth/mfa').send({code:otp(b.secret!)}).expect(429);
});
test('passwords of unknown age or 365 days old require rotation with MFA before granting access', async () => {
  expect(passwordExpiry(new Date(0)).getTime()).toBe(365*86400000);
  expect(passwordProblem('abcdefghijk!')).toBeNull();
  expect(passwordProblem('abcdefghij!')).toBeTruthy();
  expect(passwordProblem('abcdefghijk ')).toBeTruthy();
  await db.update(users).set({passwordChangedAt:null});
  const b = await begin();
  expect(b.passwordChangeRequired).toBe(true);
  const code = otp(b.secret!);
  for (const newPassword of [undefined,'aaaaa','no special character',TEST_PASSWORD]) {
    await b.a.post('/api/auth/mfa').send({code,newPassword}).expect(400);
  }
  await b.a.get('/api/auth/me').expect(401);
  await b.a.post('/api/auth/mfa').send({code:'bad',newPassword:next}).expect(400);
  await b.a.post('/api/auth/mfa').send({code,newPassword:next}).expect(200);
  await agent().post('/api/auth/login').send({email,password:TEST_PASSWORD}).expect(401);
  expect((await begin(next)).passwordChangeRequired).toBe(false);
  await db.update(users).set({passwordChangedAt:new Date(Date.now()-PASSWORD_LIFETIME)});
  expect((await begin(next)).passwordChangeRequired).toBe(true);
  await db.update(sessions).set({passwordExpiresAt:new Date(0)});
  await b.a.get('/api/auth/me').expect(401);
});

test('a pre-release Google setup cannot display a key or create an authenticated session', async () => {
  const { a, secret } = await begin();
  await db.update(mfaChallenges).set({ method: 'google' });
  const state = await a.get('/api/auth/state?enroll=1').expect(200);
  expect(state.body.challenge).toBeNull();
  await a.post('/api/auth/mfa').send({ code: otp(secret!) }).expect(401);
  await a.get('/api/auth/me').expect(401);
  expect(await db.select().from(mfaFactors)).toHaveLength(0);
});
