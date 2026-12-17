// Local database only. Fake the two external services at their usual injection points.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { accountLinks, auditLog, users } from '@shared/schema';
import { loadPrincipal } from '../../server/access/permissions';
import { setTokenExchange } from '../../server/auth/google';
import { resetEnvCache } from '../../server/env';
import { sha256 } from '../../server/lib/crypto';
import { setEmailSender, type EmailMessage } from '../../server/platform/email';
import { agent, completeMfa, createUser, db, loggedIn, resetDb, roleId } from './helpers';

const email = 'invitee@example.com';
const password = 'Test password for invitation 1!';
const clientId = 'invite-tests.apps.googleusercontent.com';
let admin: ReturnType<typeof agent>;
const send = vi.fn(async (_message: EmailMessage, _key: string) => ({ ok: true, status: 200 }));

beforeEach(async () => {
  vi.stubEnv('GOOGLE_CLIENT_ID', clientId);
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'fake-client-secret');
  vi.stubEnv('APP_URL', 'https://os.example.com');
  vi.stubEnv('INVITE_EMAIL_ENABLED', 'false');
  vi.stubEnv('INVITE_FROM_EMAIL', 'team@example.com');
  vi.stubEnv('OUTBOUND_ENABLED', 'false');
  resetEnvCache();
  setEmailSender({ send, status: async () => ({ ok: true }) });
  setTokenExchange(async () => ({ error: 'no mock token' }));
  await resetDb();
  await createUser({ email: 'owner@example.com', role: 'admin' });
  admin = await loggedIn('owner@example.com');
});

afterEach(() => {
  setEmailSender(undefined);
  send.mockReset();
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function invite(authMethod: 'google' | 'password', sendEmail = false) {
  const res = await admin.post('/api/admin/users').send({
    name: 'Example Manager', email: 'Invitee@Example.com', roleId: await roleId('project_manager'), authMethod, sendEmail,
  });
  expect(res.status).toBe(201);
  return res.body as { id: string; link?: string; delivery: string };
}

function tokenOf(url: string) {
  expect(url).toMatch(/^https:\/\/os\.example\.com\/account\/[A-Za-z0-9_-]+$/);
  return new URL(url).pathname.slice('/account/'.length);
}

async function status(id: string) {
  const res = await admin.get('/api/admin/users');
  expect(res.status).toBe(200);
  return res.body.find((row: { id: string }) => row.id === id);
}

// Leave a round trip open so tests can expire, replace or revoke its grant.
async function startGoogle(token?: string) {
  const browser = agent();
  const start = token
    ? await browser.post('/api/auth/google/invite').send({ token })
    : await browser.get('/api/auth/google/start');
  expect(start.status).toBe(token ? 200 : 302);
  const url = new URL(token ? start.body.url : start.headers.location!);
  if (token) expect(url.href).not.toContain(token);
  const callback = '/api/auth/google/callback?code=test-code&state=' + url.searchParams.get('state');
  async function finish(address = email, verified = true, session = browser) {
    const claims = {
      iss: 'https://accounts.google.com', aud: clientId, sub: 'subject-test',
      exp: Math.floor(Date.now() / 1000) + 300, nonce: url.searchParams.get('nonce'),
      email: address, email_verified: verified,
    };
    setTokenExchange(async () => ({ id_token: 'test.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture' }));
    return (await session.get(callback)).headers.location;
  }
  return { browser, finish };
}

it('emails the invited address and requires Google verification and MFA before granting access', async () => {
  vi.stubEnv('INVITE_EMAIL_ENABLED', 'true');
  resetEnvCache();
  const result = await invite('google', true);
  expect(result.delivery).toBe('sent');
  expect(result.link).toBeUndefined();
  expect(send).toHaveBeenCalledTimes(1);
  const [message, key] = send.mock.calls[0]!;
  expect(message.to).toBe(email);
  expect(key).toMatch(/^account-invite-/);
  const token = tokenOf(message.text.match(/https:\/\/[^\s]+/)![0]);
  const [link] = await db.select().from(accountLinks);
  expect(link!.tokenHash).toBe(sha256(token));
  expect(JSON.stringify(await db.select().from(auditLog))).not.toContain(token);
  expect(await status(result.id)).toMatchObject({ inviteStatus: 'pending', authMethod: 'google', googleLinked: false });
  expect(await loadPrincipal(db, result.id, 'token')).toBeNull();
  expect((await agent().get('/api/auth/link/' + token)).body).toMatchObject({ authMethod: 'google', email });
  expect((await agent().post('/api/auth/link/' + token).send({ password })).status).toBe(404);
  expect(await (await startGoogle()).finish()).toBe('/login?error=google_no_account');
  expect(await (await startGoogle(token)).finish('owner@example.com')).toBe('/login?error=google_invite');
  expect(await (await startGoogle(token)).finish(email, false)).toBe('/login?error=google_unverified');
  expect(await (await startGoogle(token)).finish(email, true, agent())).toBe('/login?error=google_invite');
  expect(await loadPrincipal(db, result.id)).toBeNull();

  const flow = await startGoogle(token);
  expect(await flow.finish('Invitee@Example.com')).toBe('/');
  expect((await flow.browser.get('/api/auth/me')).status).toBe(401);
  await completeMfa(flow.browser);
  expect((await flow.browser.get('/api/auth/me')).body).toMatchObject({
    id: result.id, role: 'Project Manager', authMethod: 'google', isAdmin: false,
    access: { projects: 'manage', proposals: 'edit', balances: 'none' },
  });
  expect((await flow.browser.get('/api/admin/users')).status).toBe(403);
  expect(await status(result.id)).toMatchObject({ inviteStatus: null, googleLinked: true, hasPassword: false });
  expect(await flow.finish()).toBe('/login?error=google_expired');
  expect((await agent().post('/api/auth/google/invite').send({ token })).status).toBe(404);
  expect((await admin.post(`/api/admin/users/${result.id}/link`).send({})).status).toBe(400);
  expect((await admin.post(`/api/admin/users/${result.id}/google-unlink`).send({})).status).toBe(400);
  expect(await (await startGoogle()).finish('different@example.com')).toBe('/login?error=google_no_account');
  const returning = await startGoogle();
  expect(await returning.finish()).toBe('/');
  expect((await returning.browser.get('/api/auth/state')).body.challenge.mode).toBe('verify');
  await completeMfa(returning.browser);
  expect((await returning.browser.get('/api/auth/me')).body.id).toBe(result.id);
});

it('allows password acceptance only once, applies role changes and preserves password-only access through a reset', async () => {
  const { id, link, delivery } = await invite('password', true);
  expect(delivery).toBe('held');
  expect(send).not.toHaveBeenCalled();
  const token = tokenOf(link!);
  expect((await agent().post('/api/auth/google/invite').send({ token })).status).toBe(404);
  expect((await agent().post('/api/auth/login').send({ email, password })).status).toBe(401);
  expect((await admin.patch('/api/admin/users/' + id).send({ roleId: await roleId('technician') })).status).toBe(200);
  const path = '/api/auth/link/' + token;
  expect((await agent().post(path).send({ password: 'weak' })).status).toBe(400);
  const results = await Promise.all([agent(), agent()].map(a => a.post(path).send({ password })));
  expect(results.map(r => r.status).sort()).toEqual([200, 404]);
  const user = await loggedIn(email, password);
  expect((await user.get('/api/auth/me')).body).toMatchObject({ authMethod: 'password', access: { projects: 'edit', proposals: 'none' } });
  expect(await (await startGoogle()).finish()).toBe('/login?error=google_no_account');
  const reset = await admin.post(`/api/admin/users/${id}/link`).send({});
  expect(reset.body.purpose).toBe('reset');
  const resetToken = tokenOf(reset.body.link);
  expect((await agent().post('/api/auth/google/invite').send({ token: resetToken })).status).toBe(404);
  const browser = agent();
  const resetPath = '/api/auth/link/' + resetToken;
  await browser.post(resetPath).send({ password }).expect(400);
  await browser.post(resetPath).send({ password: 'New test password 2!' }).expect(200);
  expect((await user.get('/api/auth/me')).status).toBe(401);
  expect((await browser.get('/api/auth/me')).status).toBe(401);
  expect((await browser.get('/api/auth/state')).body.challenge.mode).toBe('verify');
  await completeMfa(browser);
  expect((await browser.get('/api/auth/me')).body).toMatchObject({ id, authMethod: 'password' });
  expect(await (await startGoogle()).finish()).toBe('/login?error=google_no_account');
});

it('rechecks the exact Google grant after replacement, revocation, expiry and deactivation', async () => {
  const { id, link } = await invite('google');
  const endpoint = '/api/admin/users/' + id;
  const reissue = async () => tokenOf((await admin.post(endpoint + '/link').send({})).body.link);
  const old = await startGoogle(tokenOf(link!));
  const next = await reissue();
  expect(await old.finish()).toBe('/login?error=google_invite');
  const revoked = await startGoogle(next);
  expect((await admin.post(endpoint + '/revoke-invite').send({})).status).toBe(200);
  expect((await status(id)).inviteStatus).toBe('revoked');
  expect(await revoked.finish()).toBe('/login?error=google_invite');
  const expired = await startGoogle(await reissue());
  await db.update(accountLinks).set({ expiresAt: new Date(Date.now() - 60000) }).where(eq(accountLinks.userId, id));
  expect((await status(id)).inviteStatus).toBe('expired');
  expect(await expired.finish()).toBe('/login?error=google_invite');
  const disabled = await startGoogle(await reissue());
  expect((await admin.patch(endpoint).send({ isActive: false })).status).toBe(200);
  expect(await disabled.finish()).toBe('/login?error=google_invite');
  const [user] = await db.select().from(users).where(eq(users.id, id));
  expect(user).toMatchObject({ googleSub: null, inviteAcceptedAt: null, passwordHash: null });
});
