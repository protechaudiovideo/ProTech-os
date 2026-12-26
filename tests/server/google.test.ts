import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { mfaChallenges, mfaFactors, oauthStates, sessions, users } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { setTokenExchange } from '../../server/auth/google';
import { randomToken, sha256 } from '../../server/lib/crypto';
import { agent, createUser, db, loggedIn, resetDb, TEST_PASSWORD } from './helpers';

const CLIENT_ID = 'test-client.apps.googleusercontent.com';

function idToken(claims: Record<string, unknown>) {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'RS256' })}.${enc(claims)}.signature`;
}

/** Fake Google: answers the token exchange with whatever claims the test sets. */
let nextClaims: (nonce: string) => Record<string, unknown>;
let exchanged: URLSearchParams | undefined;

beforeAll(() => {
  process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
  process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
  resetEnvCache();
});
afterAll(() => {
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  resetEnvCache();
});

beforeEach(async () => {
  await resetDb();
  exchanged = undefined;
  setTokenExchange(async (body) => {
    exchanged = body;
    return { id_token: idToken(nextClaims(currentNonce)) };
  });
});

let currentNonce = '';

/** Check the browser's auth state immediately after the callback. */
async function signInWithGoogle(claims: (nonce: string) => Record<string, unknown>) {
  const a = agent();
  const start = await a.get('/api/auth/google/start');
  expect(start.status).toBe(302);
  const url = new URL(start.headers.location!);
  currentNonce = url.searchParams.get('nonce')!;
  nextClaims = claims;
  const cb = await a.get(`/api/auth/google/callback?code=abc&state=${url.searchParams.get('state')}`);
  const state = await a.get('/api/auth/state').expect(200);
  expect(state.body.challenge).toBeNull();
  if (cb.headers.location === '/') expect(state.body.user).toBeTruthy();
  else expect(state.body.user).toBeNull();
  return { a, cb, url };
}

const good = (email: string, sub = 'google-sub-1') => (nonce: string) => ({
  iss: 'https://accounts.google.com', aud: CLIENT_ID, sub, exp: Math.floor(Date.now() / 1000) + 300, nonce, email, email_verified: true,
});

describe('Sign in with Google', () => {
  it('sends people to Google with state, nonce and a PKCE challenge, storing only a hash of the state', async () => {
    const { url } = await signInWithGoogle(good('nobody@example.com'));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')).toBe('openid email profile');
    expect(url.searchParams.get('redirect_uri')).toMatch(/\/api\/auth\/google\/callback$/);
    expect(exchanged?.get('code_verifier')).toBeTruthy();
    expect(exchanged?.get('client_secret')).toBe('test-secret');
  });

  it('links a pre-policy account by verified email and issues a Google session without ProTech MFA', async () => {
    const u = await createUser({ email: 'Tech@Example.com', role: 'technician' });
    await db.update(users).set({ passwordHash: null }).where(eq(users.id, u.id));
    const { a, cb } = await signInWithGoogle(good('tech@example.com'));
    expect(cb.status).toBe(302);
    expect(cb.headers.location).toBe('/');
    expect((await a.get('/api/auth/me').expect(200)).body.id).toBe(u.id);
    expect(await db.select().from(sessions)).toMatchObject([{
      userId: u.id, googleVerifiedAt: expect.any(Date), mfaVerifiedAt: null, passwordExpiresAt: null,
    }]);
    expect(await db.select().from(mfaChallenges)).toHaveLength(0);
    expect(await db.select().from(mfaFactors)).toHaveLength(0);
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    expect(row!.googleSub).toBe('google-sub-1');
  });

  it('keeps MFA on password sign-in when the same user signs in directly with Google', async () => {
    const u = await createUser({ email: 'tech@example.com', role: 'technician' });
    await loggedIn(u.email);
    const { a, cb } = await signInWithGoogle(good(u.email));
    expect(cb.headers.location).toBe('/');
    expect((await a.get('/api/auth/me').expect(200)).body.id).toBe(u.id);

    const password = agent();
    await password.post('/api/auth/login').send({ email: u.email, password: TEST_PASSWORD }).expect(200, { mfaRequired: true });
    await password.get('/api/auth/me').expect(401);
    expect((await password.get('/api/auth/state')).body.challenge.mode).toBe('verify');
  });

  it('after linking, matches by Google account even if the Google email changes', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
    await signInWithGoogle(good('tech@example.com', 'sub-x'));
    const { a, cb } = await signInWithGoogle(good('renamed@gmail.com', 'sub-x'));
    expect(cb.headers.location).toBe('/');
    expect((await a.get('/api/auth/me')).body.email).toBe('tech@example.com');
  });

  it('never creates an account: an unknown Google email is refused (decision D-07)', async () => {
    const { cb } = await signInWithGoogle(good('stranger@gmail.com'));
    expect(cb.headers.location).toBe('/login?error=google_no_account');
    expect(await db.select().from(users)).toHaveLength(0);
  });

  it('refuses deactivated users', async () => {
    await createUser({ email: 'gone@example.com', role: 'technician', active: false });
    const { cb } = await signInWithGoogle(good('gone@example.com'));
    expect(cb.headers.location).toBe('/login?error=google_no_account');
  });

  it('refuses an email Google has not verified', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const { cb } = await signInWithGoogle((nonce) => ({ ...good('tech@example.com')(nonce), email_verified: false }));
    expect(cb.headers.location).toBe('/login?error=google_unverified');
  });

  it('refuses a token for another app, a wrong nonce or an expired token', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
    for (const bad of [
      (n: string) => ({ ...good('tech@example.com')(n), aud: 'someone-else' }),
      (n: string) => ({ ...good('tech@example.com')(n), nonce: `${n}x` }),
      (n: string) => ({ ...good('tech@example.com')(n), exp: Math.floor(Date.now() / 1000) - 10 }),
      (n: string) => ({ ...good('tech@example.com')(n), iss: 'https://evil.example' }),
    ]) {
      const { cb } = await signInWithGoogle(bad);
      expect(cb.headers.location).toBe('/login?error=google_failed');
    }
    const [row] = await db.select().from(users);
    expect(row!.googleSub).toBeNull();
  });

  it('requires the browser that began sign-in before creating a Google session', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const start = await agent().get('/api/auth/google/start');
    const url = new URL(start.headers.location!);
    currentNonce = url.searchParams.get('nonce')!;
    nextClaims = good('tech@example.com');
    const other = agent();
    const cb = await other.get('/api/auth/google/callback?code=abc&state=' + url.searchParams.get('state'));
    expect(cb.headers.location).toBe('/login?error=google_expired');
    expect(exchanged).toBeUndefined();
    await other.get('/api/auth/me').expect(401);
  });

  it('preserves Google verification on a mixed account when the password changes', async () => {
    const user = await createUser({ email: 'tech@example.com', role: 'technician' });
    const { a } = await signInWithGoogle(good(user.email));
    await a.post('/api/auth/password').send({ current: TEST_PASSWORD, next: 'Different Password!2' }).expect(200);
    await a.get('/api/auth/me').expect(200);
    expect(await db.select().from(sessions)).toMatchObject([{
      userId: user.id, googleVerifiedAt: expect.any(Date), mfaVerifiedAt: null, passwordExpiresAt: null,
    }]);
  });

  it('a state works once', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const a = agent();
    const start = await a.get('/api/auth/google/start');
    const url = new URL(start.headers.location!);
    currentNonce = url.searchParams.get('nonce')!;
    nextClaims = good('tech@example.com');
    const state = url.searchParams.get('state')!;
    expect((await a.get(`/api/auth/google/callback?code=abc&state=${state}`)).headers.location).toBe('/');
    expect((await a.get(`/api/auth/google/callback?code=abc&state=${state}`)).headers.location).toBe('/login?error=google_expired');
    expect(await db.select().from(oauthStates).where(eq(oauthStates.stateHash, sha256(state)))).toHaveLength(0);
  });

  it('reports a cancelled Google screen plainly', async () => {
    const res = await agent().get('/api/auth/google/callback?error=access_denied&state=x');
    expect(res.headers.location).toBe('/login?error=google_cancelled');
  });

  it('an admin can unlink a Google account', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const u = await createUser({ email: 'tech@example.com', role: 'technician' });
    await signInWithGoogle(good('tech@example.com'));
    const admin = await loggedIn('admin@example.com');
    const list = (await admin.get('/api/admin/users')).body as Array<{ id: string; googleLinked: boolean }>;
    expect(list.find((x) => x.id === u.id)!.googleLinked).toBe(true);
    await admin.post(`/api/admin/users/${u.id}/google-unlink`);
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    expect(row!.googleSub).toBeNull();
  });

  it('reports whether Google sign-in is available', async () => {
    expect((await agent().get('/api/auth/state')).body.googleEnabled).toBe(true);
  });
});

describe('iPhone Google sign-in', () => {
  const callback = 'com.protechaudiovideo.os.owner.d7164a21://google/complete';
  const finish = '/api/auth/google/ios/finish';
  const email = 'ios@example.com';

  async function begin() {
    const browser = agent();
    const verifier = randomToken();
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const start = await browser.get('/api/auth/google/start').query({ ios_challenge: challenge }).expect(302);
    const google = new URL(start.headers.location!);
    expect(google.origin).toBe('https://accounts.google.com');
    expect(google.searchParams.get('redirect_uri')).toMatch(/\/api\/auth\/google\/callback$/);
    expect(google.searchParams.get('code_challenge')).not.toBe(challenge);
    currentNonce = google.searchParams.get('nonce')!;
    nextClaims = good(email);
    const state = google.searchParams.get('state')!;
    return { browser, verifier, state };
  }

  async function authorize() {
    const { browser, verifier, state } = await begin();
    const cb = await browser.get('/api/auth/google/callback').query({ state, code: 'abc' }).expect(302);
    const code = new URL(cb.headers.location!).searchParams.get('code');
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cb.headers.location).toBe(`${callback}?code=${code}`);
    await browser.get('/api/auth/me').expect(401);
    expect(await db.select().from(sessions)).toHaveLength(0);
    return { code: code!, verifier };
  }

  it('creates a verified session only in the app and redeems the handoff once, even in a race', async () => {
    const user = await createUser({ email, role: 'technician' });
    const proof = await authorize();
    const [row] = await db.select().from(oauthStates).where(eq(oauthStates.stateHash, sha256(proof.code)));
    expect(row).toMatchObject({ purpose: 'ios_complete', userId: user.id });
    expect(JSON.stringify(row)).not.toContain(proof.verifier);
    const clients = [agent(), agent()];
    const replies = await Promise.all(clients.map(client => client.post(finish).send(proof)));
    expect(replies.map(r => r.status).sort()).toEqual([204, 401]);
    for (const [i, reply] of replies.entries()) {
      if (reply.status === 204) {
        expect(reply.get('Set-Cookie')?.some(c => /^pt_session=.+;.*HttpOnly/i.test(c))).toBe(true);
        expect((await clients[i].get('/api/auth/me').expect(200)).body.id).toBe(user.id);
      } else await clients[i].get('/api/auth/me').expect(401);
    }
    expect(await db.select().from(sessions)).toMatchObject([{ userId: user.id, googleVerifiedAt: expect.any(Date) }]);
    await agent().post(finish).send(proof).expect(401);
  });

  it('rejects malformed app requests and never treats ordinary Google state as an app handoff', async () => {
    await agent().get('/api/auth/google/start?ios_challenge=invalid').expect(400);
    await agent().post(finish).send({ code: 'abc', verifier: randomToken() }).expect(400);
    const browser = agent();
    const start = await browser.get('/api/auth/google/start').expect(302);
    const google = new URL(start.headers.location!);
    const state = google.searchParams.get('state')!;
    await agent().post(finish).send({ code: state, verifier: randomToken() }).expect(401);
    await createUser({ email, role: 'technician' });
    currentNonce = google.searchParams.get('nonce')!;
    nextClaims = good(email);
    const cb = await browser.get('/api/auth/google/callback').query({ state, code: 'abc' }).expect(302);
    expect(cb.headers.location).toBe('/');
    await browser.get('/api/auth/me').expect(200);
  });

  it('returns cancellation, cookie mismatch and unknown-account errors to the app without signing in', async () => {
    const cancel = await begin();
    const denied = await cancel.browser.get('/api/auth/google/callback').query({ state: cancel.state, error: 'access_denied' });
    expect(denied.headers.location).toBe(`${callback}?error=google_cancelled`);
    const wrong = await agent().get('/api/auth/google/callback').query({ state: (await begin()).state, code: 'abc' });
    expect(wrong.headers.location).toBe(`${callback}?error=google_expired`);
    expect(exchanged).toBeUndefined();
    const unknown = await begin();
    const refused = await unknown.browser.get('/api/auth/google/callback').query({ state: unknown.state, code: 'abc' });
    expect(refused.headers.location).toBe(`${callback}?error=google_no_account`);
    expect(await db.select().from(oauthStates).where(eq(oauthStates.purpose, 'ios_complete'))).toHaveLength(0);
    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it('rejects a mismatched app verifier, expired code or account disabled before redemption', async () => {
    const user = await createUser({ email, role: 'technician' });
    const client = agent();
    const mismatch = await authorize();
    await client.post(finish).send({ ...mismatch, verifier: randomToken() }).expect(401);
    const expired = await authorize();
    await db.update(oauthStates).set({ expiresAt: new Date(0) }).where(eq(oauthStates.stateHash, sha256(expired.code)));
    await client.post(finish).send(expired).expect(401);
    const disabled = await authorize();
    await db.update(users).set({ isActive: false }).where(eq(users.id, user.id));
    await client.post(finish).send(disabled).expect(401);
    await client.get('/api/auth/me').expect(401);
    expect(await db.select().from(sessions)).toHaveLength(0);
  });
});

describe('Google sign-in not set up', () => {
  it('hides the button and refuses to start', async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    resetEnvCache();
    try {
      expect((await agent().get('/api/auth/state')).body.googleEnabled).toBe(false);
      expect((await agent().get('/api/auth/google/start')).headers.location).toBe('/login?error=google_failed');
    } finally {
      process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
      resetEnvCache();
    }
  });
});
