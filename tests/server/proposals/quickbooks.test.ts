/**
 * QuickBooks Online sandbox tests.
 * ALL Intuit traffic here is a MOCKED transport (injected ctx.providers.qboFetch).
 * These tests do not prove a real Intuit sandbox round trip.
 */
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../../server/proposals/config';
import type { AppContext } from '../../../server/proposals/context';
import { checkQboConfig, decryptTokenBundle, encryptTokenBundle, buildPreviewQuery, mapInvoice, getConnectionRow, qboCredentials } from '../../../server/proposals/services/quickbooks';
import { qboRequest } from '../../../server/proposals/services/quickbooks/http';
import { api, makeEnv, makeOwner, type TestEnv, type TestOwner , appRequest } from './helpers';

const KEY = randomBytes(32).toString('base64');
const QBO_ENV = {
  QBO_CLIENT_ID: 'TEST-fake-client-id',
  QBO_CLIENT_SECRET: 'TEST-fake-client-secret',
  QBO_REDIRECT_URI: 'http://localhost:8787/api/proposals/quickbooks/callback',
  QBO_TOKEN_ENCRYPTION_KEY: KEY,
};

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  redirect: string | undefined;
}
type Handler = (call: Call) => Promise<Response> | Response;

function json(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', intuit_tid: 'TEST-tid-1' } });
}

/** Fake Intuit endpoints (mock transport). */
class FakeIntuit {
  calls: Call[] = [];
  seq = 0;
  refreshes = 0;
  delayMs = 0;
  companyName = 'TEST Sandbox Company';
  onToken: Handler | null = null;
  onQuery: Handler | null = null;
  onRevoke: Handler | null = null;
  onCompany: Handler | null = null;
  rows: Record<string, unknown[]> = {
    Customer: [{ Id: '1', DisplayName: 'TEST Customer', GivenName: 'Pat', FamilyName: 'Example', Active: true, Balance: 125.5, CurrencyRef: { value: 'USD' }, PrimaryEmailAddr: { Address: 'pat@example.test' } }],
    Item: [{ Id: '7', Name: 'TEST Install Labor', Type: 'Service', UnitPrice: 125, Active: true, Description: 'Hourly install' }],
    Invoice: [{ Id: '9', DocNumber: '1001', CustomerRef: { value: '1', name: 'TEST Customer' }, TotalAmt: 0, Balance: 0, DueDate: '2026-12-01', TxnDate: '2026-11-01' }],
  };

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const call: Call = { url, method: init?.method ?? 'GET', headers, body: typeof init?.body === 'string' ? init.body : '', redirect: init?.redirect };
    this.calls.push(call);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const u = new URL(url);
    if (u.hostname === 'oauth.platform.intuit.com') {
      if (this.onToken) return this.onToken(call);
      const p = new URLSearchParams(call.body);
      if (p.get('grant_type') === 'refresh_token') this.refreshes++;
      this.seq++;
      return json({ access_token: `TEST-at-${this.seq}`, refresh_token: `TEST-rt-${this.seq}`, token_type: 'bearer', expires_in: 3600, x_refresh_token_expires_in: 8640000 });
    }
    if (u.hostname === 'developer.api.intuit.com') {
      if (this.onRevoke) return this.onRevoke(call);
      return new Response('', { status: 200 });
    }
    if (u.hostname === 'sandbox-quickbooks.api.intuit.com') {
      if (u.pathname.includes('/companyinfo/')) {
        if (this.onCompany) return this.onCompany(call);
        return json({ CompanyInfo: { CompanyName: this.companyName } });
      }
      if (u.pathname.endsWith('/query')) {
        if (this.onQuery) return this.onQuery(call);
        const q = u.searchParams.get('query') ?? '';
        const entity = /FROM (\w+)/.exec(q)?.[1] ?? '';
        return json({ QueryResponse: { [entity]: this.rows[entity] ?? [], startPosition: 1, maxResults: 50 } });
      }
    }
    return new Response('not found', { status: 404 });
  };

  of(host: string) {
    return this.calls.filter((c) => new URL(c.url).hostname === host);
  }
  tokenCalls() {
    return this.of('oauth.platform.intuit.com');
  }
}

async function setup(extraEnv: Record<string, string> = {}) {
  const fake = new FakeIntuit();
  const env = await makeEnv({ env: { ...QBO_ENV, ...extraEnv }, providers: { qboFetch: fake.fetch } });
  return { env, fake };
}

async function startConnect(env: TestEnv, owner: TestOwner, body: object = {}) {
  const res = await api(env, owner, 'POST', '/api/quickbooks/connect', body);
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('set-cookie') ?? '';
  const nonce = /fl_qbo_browser=([^;]+)/.exec(setCookie)?.[1] ?? '';
  const state = new URL(res.body.authorizeUrl).searchParams.get('state') ?? '';
  return { res, nonce, state, setCookie };
}

async function callback(env: TestEnv, owner: TestOwner | null, params: Record<string, string>, nonce?: string) {
  const qs = new URLSearchParams(params).toString();
  const cookies = [owner?.cookie, nonce !== undefined ? `fl_qbo_browser=${nonce}` : undefined].filter(Boolean).join('; ');
  const res = await appRequest(env, `/api/quickbooks/callback?${qs}`, { method: 'GET', headers: cookies ? { cookie: cookies } : {} });
  return { status: res.status, location: res.headers.get('location') ?? '' };
}

async function connect(env: TestEnv, owner: TestOwner, realmId = '4620816365000000001') {
  const { nonce, state } = await startConnect(env, owner);
  const cb = await callback(env, owner, { code: 'TEST-auth-code', state, realmId }, nonce);
  expect(cb.location).toBe('/proposals/accounting?qbo=connected');
  return { realmId };
}

describe('QuickBooks configuration and status (mocked transport)', () => {
  it('reports not configured with exact setup info and blocks connect', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const s = await api(env, owner, 'GET', '/api/quickbooks');
    expect(s.status).toBe(200);
    expect(s.body.state).toBe('not_configured');
    expect(s.body.missing).toEqual(['QBO_CLIENT_ID', 'QBO_CLIENT_SECRET', 'QBO_REDIRECT_URI', 'QBO_TOKEN_ENCRYPTION_KEY']);
    expect(s.body.callbackUri).toBe('http://localhost:8787/api/proposals/quickbooks/callback');
    expect(s.body.environment).toBe('sandbox');
    expect(s.body.capabilities.writes).toEqual([]);
    const c = await api(env, owner, 'POST', '/api/quickbooks/connect', {});
    expect(c.status).toBe(503);
    expect(c.body.error.code).toBe('qbo_not_configured');
  });

  it('rejects unsafe redirect URIs and malformed encryption keys', () => {
    const mk = (over: Record<string, string>) => {
      const config = loadConfig({ NODE_ENV: 'test', APP_BASE_URL: 'http://localhost:8787', DATABASE_PATH: ':memory:', ...QBO_ENV, ...over });
      return checkQboConfig({ config } as AppContext);
    };
    expect(mk({}).configured).toBe(true);
    expect(mk({ QBO_REDIRECT_URI: 'http://evil.example/api/proposals/quickbooks/callback' }).configured).toBe(false);
    expect(mk({ QBO_REDIRECT_URI: 'http://localhost:8787/api/other' }).problems.join(' ')).toMatch(/must end with/);
    expect(mk({ QBO_REDIRECT_URI: 'javascript:alert(1)' }).configured).toBe(false);
    expect(mk({ QBO_REDIRECT_URI: 'http://localhost:8787/api/quickbooks/callback?x=1' }).configured).toBe(false);
    expect(mk({ QBO_TOKEN_ENCRYPTION_KEY: randomBytes(16).toString('base64') }).problems.join(' ')).toMatch(/32 random bytes/);
    expect(mk({ QBO_TOKEN_ENCRYPTION_KEY: 'not base64 !!' }).configured).toBe(false);
    const prod = loadConfig({ NODE_ENV: 'production', APP_BASE_URL: 'https://fieldline.example.com', DATABASE_PATH: ':memory:', ...QBO_ENV });
    const prodCheck = checkQboConfig({ config: prod } as AppContext);
    expect(prodCheck.configured).toBe(false);
    expect(prodCheck.problems.join(' ')).toMatch(/https/);
    const prodOk = loadConfig({ NODE_ENV: 'production', APP_BASE_URL: 'https://fieldline.example.com', DATABASE_PATH: ':memory:', ...QBO_ENV, QBO_REDIRECT_URI: 'https://fieldline.example.com/api/proposals/quickbooks/callback' });
    expect(checkQboConfig({ config: prodOk } as AppContext).configured).toBe(true);
  });
});

describe('QuickBooks OAuth (mocked transport)', () => {
  it('builds the authorization URL and binds state to owner and browser cookie', async () => {
    const { env } = await setup();
    const owner = await makeOwner(env);
    const { res, nonce, state, setCookie } = await startConnect(env, owner);
    const u = new URL(res.body.authorizeUrl);
    expect(u.origin + u.pathname).toBe('https://appcenter.intuit.com/connect/oauth2');
    expect(u.searchParams.get('client_id')).toBe('TEST-fake-client-id');
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('scope')).toBe('com.intuit.quickbooks.accounting');
    expect(u.searchParams.get('redirect_uri')).toBe('http://localhost:8787/api/proposals/quickbooks/callback');
    expect(state.length).toBeGreaterThan(30);
    expect(nonce.length).toBeGreaterThan(30);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Path=\/api\/proposals\/quickbooks/); // ProTech OS: under the bridge
    // Only hashes are stored.
    const row = await env.ctx.db.prepare('SELECT * FROM qbo_oauth_states').get() as Record<string, string>;
    expect(JSON.stringify(row)).not.toContain(state);
    expect(JSON.stringify(row)).not.toContain(nonce);
  });

  it('connects, encrypts tokens, never follows redirects and exposes no secrets', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    const { realmId } = await connect(env, owner);
    const [exchange] = fake.tokenCalls();
    expect(exchange.method).toBe('POST');
    expect(exchange.redirect).toBe('manual');
    expect(exchange.headers.authorization).toBe(`Basic ${Buffer.from('TEST-fake-client-id:TEST-fake-client-secret').toString('base64')}`);
    const p = new URLSearchParams(exchange.body);
    expect(p.get('grant_type')).toBe('authorization_code');
    expect(p.get('code')).toBe('TEST-auth-code');
    expect(p.get('redirect_uri')).toBe('http://localhost:8787/api/proposals/quickbooks/callback');
    expect(fake.calls.every((c) => c.redirect === 'manual')).toBe(true);
    const row = (await getConnectionRow(env.ctx, owner.tenantId))!;
    expect(row.realm_id).toBe(realmId);
    expect(row.company_name).toBe('TEST Sandbox Company');
    expect(row.token_ciphertext.startsWith('v1:')).toBe(true);
    expect(row.token_ciphertext).not.toContain('TEST-at-1');
    expect(row.token_ciphertext).not.toContain('TEST-rt-1');
    const s = await api(env, owner, 'GET', '/api/quickbooks');
    expect(s.body.state).toBe('connected');
    expect(s.body.connection.companyName).toBe('TEST Sandbox Company');
    const raw = JSON.stringify(s.body);
    for (const secret of ['TEST-at-1', 'TEST-rt-1', 'TEST-fake-client-secret', 'TEST-fake-client-id', KEY, 'v1:']) expect(raw).not.toContain(secret);
  });

  it('rejects replayed, expired, unknown, cancelled and parameterless callbacks before any exchange', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    // Replay
    const a = await startConnect(env, owner);
    expect((await callback(env, owner, { code: 'c1', state: a.state, realmId: '123' }, a.nonce)).location).toBe('/proposals/accounting?qbo=connected');
    expect((await callback(env, owner, { code: 'c1', state: a.state, realmId: '123' }, a.nonce)).location).toBe('/proposals/accounting?qbo_error=state_replayed');
    // Unknown state
    expect((await callback(env, owner, { code: 'c', state: 'nope', realmId: '123' }, a.nonce)).location).toBe('/proposals/accounting?qbo_error=invalid_state');
    // Missing params
    expect((await callback(env, owner, { state: a.state }, a.nonce)).location).toBe('/proposals/accounting?qbo_error=missing_parameters');
    // Expired
    const b = await startConnect(env, owner, { reconnect: true });
    env.clock.advance(11 * 60_000);
    expect((await callback(env, owner, { code: 'c2', state: b.state, realmId: '123' }, b.nonce)).location).toBe('/proposals/accounting?qbo_error=state_expired');
    // User cancelled at Intuit; the state is consumed.
    const c = await startConnect(env, owner, { reconnect: true });
    expect((await callback(env, owner, { error: 'access_denied', state: c.state }, c.nonce)).location).toBe('/proposals/accounting?qbo_error=access_denied');
    expect((await callback(env, owner, { code: 'c3', state: c.state, realmId: '123' }, c.nonce)).location).toBe('/proposals/accounting?qbo_error=state_replayed');
    // A newer connect cancels an older outstanding state.
    const d1 = await startConnect(env, owner, { reconnect: true });
    const d2 = await startConnect(env, owner, { reconnect: true });
    expect((await callback(env, owner, { code: 'c4', state: d1.state, realmId: '123' }, d1.nonce)).location).toBe('/proposals/accounting?qbo_error=state_cancelled');
    void d2;
    expect(fake.tokenCalls()).toHaveLength(1);
  });

  it('rejects browser and owner mismatches and requires a signed-in session', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    const other = await makeOwner(env, 'Other Owner');
    const a = await startConnect(env, owner);
    expect((await callback(env, owner, { code: 'c', state: a.state, realmId: '1' }, 'wrong-nonce')).location).toBe('/proposals/accounting?qbo_error=browser_mismatch');
    expect((await callback(env, owner, { code: 'c', state: a.state, realmId: '1' })).location).toBe('/proposals/accounting?qbo_error=browser_mismatch');
    expect((await callback(env, other, { code: 'c', state: a.state, realmId: '1' }, a.nonce)).location).toBe('/proposals/accounting?qbo_error=owner_mismatch');
    expect((await callback(env, null, { code: 'c', state: a.state, realmId: '1' }, a.nonce)).location).toBe('/proposals/accounting?qbo_error=session_required');
    expect((await callback(env, owner, { code: 'c', state: a.state, realmId: 'abc' }, a.nonce)).location).toBe('/proposals/accounting?qbo_error=invalid_realm');
    expect(fake.tokenCalls()).toHaveLength(0);
    // The legitimate browser can still finish.
    expect((await callback(env, owner, { code: 'c', state: a.state, realmId: '1' }, a.nonce)).location).toBe('/proposals/accounting?qbo=connected');
    expect(await getConnectionRow(env.ctx, other.tenantId)).toBeNull();
  });

  it('never silently switches companies: connected workspaces must reconnect to the same realm', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    await connect(env, owner, '111');
    const again = await api(env, owner, 'POST', '/api/quickbooks/connect', {});
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('qbo_already_connected');
    const r = await startConnect(env, owner, { reconnect: true });
    const before = fake.tokenCalls().length;
    expect((await callback(env, owner, { code: 'c', state: r.state, realmId: '222' }, r.nonce)).location).toBe('/proposals/accounting?qbo_error=realm_mismatch');
    expect(fake.tokenCalls().length).toBe(before);
    expect((await getConnectionRow(env.ctx, owner.tenantId))!.realm_id).toBe('111');
    const r2 = await startConnect(env, owner, { reconnect: true });
    expect((await callback(env, owner, { code: 'c', state: r2.state, realmId: '111' }, r2.nonce)).location).toBe('/proposals/accounting?qbo=connected');
  });

  it('treats a redirecting token endpoint as a failure (credentials never forwarded)', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    fake.onToken = () => new Response(null, { status: 302, headers: { location: 'https://evil.example/steal' } });
    const a = await startConnect(env, owner);
    expect((await callback(env, owner, { code: 'c', state: a.state, realmId: '1' }, a.nonce)).location).toBe('/proposals/accounting?qbo_error=token_exchange_failed');
    expect(fake.calls.some((c) => c.url.includes('evil.example'))).toBe(false);
    expect(await getConnectionRow(env.ctx, owner.tenantId)).toBeNull();
    // No automatic retry of the authorization-code exchange.
    expect(fake.tokenCalls()).toHaveLength(1);
  });

  it('refuses to send credentials to non-Intuit hosts', async () => {
    const { env } = await setup();
    await expect(qboRequest(env.ctx, 'https://evil.example/v3', { method: 'GET', headers: {} })).rejects.toThrow(/Refusing/);
    await expect(qboRequest(env.ctx, 'http://sandbox-quickbooks.api.intuit.com/v3', { method: 'GET', headers: {} })).rejects.toThrow(/Refusing/);
  });

  it('a disconnect during an in-flight callback prevents reconnection and discards the new grant', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    const a = await startConnect(env, owner);
    let revokedDuringFlight = 0;
    fake.onToken = async () => {
      // Owner disconnects in another tab while the code exchange is in flight.
      const d = await api(env, owner, 'POST', '/api/quickbooks/disconnect', {});
      expect(d.status).toBe(200);
      return json({ access_token: 'TEST-at-late', refresh_token: 'TEST-rt-late', expires_in: 3600 });
    };
    fake.onRevoke = (call) => {
      if (call.body.includes('TEST-rt-late')) revokedDuringFlight++;
      return new Response('', { status: 200 });
    };
    expect((await callback(env, owner, { code: 'c', state: a.state, realmId: '1' }, a.nonce)).location).toBe('/proposals/accounting?qbo_error=connection_cancelled');
    expect(await getConnectionRow(env.ctx, owner.tenantId)).toBeNull();
    expect(revokedDuringFlight).toBe(1);
  });
});

describe('QuickBooks token encryption', () => {
  const bundle = { accessToken: 'TEST-a', refreshToken: 'TEST-r', accessExpiresAt: '2026-11-18T16:00:00.000Z', refreshExpiresAt: null, realmId: '1' };
  it('round-trips and fails on tampering, wrong owner and wrong key', () => {
    const key = randomBytes(32);
    const ct = encryptTokenBundle(key, 'tn_a', bundle);
    expect(ct.startsWith('v1:')).toBe(true);
    expect(decryptTokenBundle(key, 'tn_a', ct)).toEqual(bundle);
    expect(encryptTokenBundle(key, 'tn_a', bundle)).not.toBe(ct); // random IV
    const parts = ct.split(':');
    const flipped = Buffer.from(parts[2], 'base64url');
    flipped[0] ^= 1;
    const tampered = [parts[0], parts[1], flipped.toString('base64url'), parts[3]].join(':');
    expect(() => decryptTokenBundle(key, 'tn_a', tampered)).toThrow(/could not be decrypted/);
    expect(() => decryptTokenBundle(key, 'tn_b', ct)).toThrow(/could not be decrypted/);
    expect(() => decryptTokenBundle(randomBytes(32), 'tn_a', ct)).toThrow(/could not be decrypted/);
    expect(() => decryptTokenBundle(key, 'tn_a', `v2:${parts.slice(1).join(':')}`)).toThrow(/version/);
  });

  it('marks the connection for attention when the key changes', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    await connect(env, owner);
    env.ctx.config.qbo.encryptionKey = randomBytes(32).toString('base64');
    const r = await api(env, owner, 'POST', '/api/quickbooks/data', { entity: 'Customer', page: 1 });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('qbo_reconnect_required');
    expect((await api(env, owner, 'GET', '/api/quickbooks')).body.connection.attention).toBe('token_decrypt_failed');
    expect(fake.of('sandbox-quickbooks.api.intuit.com').filter((c) => c.url.includes('/query'))).toHaveLength(0);
  });
});

describe('QuickBooks token refresh (mocked transport)', () => {
  it('refreshes near expiry, stores the rotated refresh token, and serializes concurrent refresh', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    await connect(env, owner);
    env.clock.advance(3600_000 - 30_000); // within 60 s of expiry
    fake.delayMs = 40;
    const [a, b] = await Promise.all([
      api(env, owner, 'POST', '/api/quickbooks/data', { entity: 'Customer', page: 1 }),
      api(env, owner, 'POST', '/api/quickbooks/data', { entity: 'Item', page: 1 }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(fake.refreshes).toBe(1);
    const refreshCall = fake.tokenCalls().find((c) => c.body.includes('grant_type=refresh_token'))!;
    expect(new URLSearchParams(refreshCall.body).get('refresh_token')).toBe('TEST-rt-1');
    const creds = qboCredentials(env.ctx)!;
    const stored = decryptTokenBundle(creds.key, owner.tenantId, (await getConnectionRow(env.ctx, owner.tenantId))!.token_ciphertext);
    expect(stored.refreshToken).toBe('TEST-rt-2');
    expect(stored.accessToken).toBe('TEST-at-2');
    const queries = fake.calls.filter((c) => c.url.includes('/query'));
    expect(queries.every((q) => q.headers.authorization === 'Bearer TEST-at-2')).toBe(true);
    expect((await getConnectionRow(env.ctx, owner.tenantId))!.refresh_lock_id).toBeNull();
  });

  it('invalid_grant requires reconnecting but keeps the record', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    await connect(env, owner);
    env.clock.advance(3600_000);
    fake.onToken = () => json({ error: 'invalid_grant' }, 400);
    const r = await api(env, owner, 'POST', '/api/quickbooks/data', { entity: 'Customer', page: 1 });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('qbo_reconnect_required');
    const s = await api(env, owner, 'GET', '/api/quickbooks');
    expect(s.body.state).toBe('attention');
    expect(s.body.connection.attention).toBe('reconnect_required');
  });

  it('ambiguous refresh failures keep the existing connection and tokens', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    await connect(env, owner);
    const before = (await getConnectionRow(env.ctx, owner.tenantId))!.token_ciphertext;
    env.clock.advance(3600_000);
    fake.onToken = () => {
      throw new TypeError('fetch failed');
    };
    const r = await api(env, owner, 'POST', '/api/quickbooks/data', { entity: 'Customer', page: 1 });
    expect(r.status).toBe(502);
    expect(r.body.error.retryable).toBe(true);
    const row = (await getConnectionRow(env.ctx, owner.tenantId))!;
    expect(row.token_ciphertext).toBe(before);
    expect(row.status).toBe('attention');
    expect(row.last_error).toBe('refresh_failed');
    expect(row.refresh_lock_id).toBeNull();
    // Recovery: next successful refresh restores the connected state.
    fake.onToken = null;
    const ok = await api(env, owner, 'POST', '/api/quickbooks/data', { entity: 'Customer', page: 1 });
    expect(ok.status).toBe(200);
    expect((await getConnectionRow(env.ctx, owner.tenantId))!.status).toBe('connected');
  });
});

describe('QuickBooks read previews (mocked transport)', () => {
  it('sends only the allowlisted query and maps safe fields', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    const { realmId } = await connect(env, owner);
    const r = await api(env, owner, 'POST', '/api/quickbooks/data', { entity: 'Customer', page: 3 });
    expect(r.status).toBe(200);
    const q = fake.calls.find((c) => c.url.includes('/query'))!;
    const u = new URL(q.url);
    expect(q.method).toBe('GET');
    expect(u.origin).toBe('https://sandbox-quickbooks.api.intuit.com');
    expect(u.pathname).toBe(`/v3/company/${realmId}/query`);
    expect(u.searchParams.get('query')).toBe('SELECT * FROM Customer STARTPOSITION 101 MAXRESULTS 50');
    expect(u.searchParams.get('minorversion')).toBe('75');
    expect(r.body.rows[0]).toEqual({
      id: '1',
      name: 'TEST Customer',
      company: '',
      contact: 'Pat Example',
      email: 'pat@example.test',
      phone: '',
      status: 'Active',
      balanceCents: 12550,
      currency: 'USD',
    });
    expect(r.body.pageSize).toBe(50);
    expect(r.body.hasMore).toBe(false);
    expect(r.body.note).toMatch(/not imported/);
    // No write-capable requests were ever sent to the accounting API.
    expect(fake.of('sandbox-quickbooks.api.intuit.com').every((c) => c.method === 'GET')).toBe(true);
  });

  it('validates entity and page against the allowlist', async () => {
    const { env } = await setup();
    const owner = await makeOwner(env);
    await connect(env, owner);
    for (const body of [{ entity: 'Account', page: 1 }, { entity: 'Customer; DELETE', page: 1 }, { entity: 'Customer', page: 0 }, { entity: 'Customer', page: 201 }, { entity: 'Customer', page: 1.5 }]) {
      const r = await api(env, owner, 'POST', '/api/quickbooks/data', body);
      expect(r.status).toBe(422);
    }
    expect(buildPreviewQuery('Invoice', 1)).toBe('SELECT * FROM Invoice STARTPOSITION 1 MAXRESULTS 50');
    expect(() => buildPreviewQuery('Account' as 'Invoice', 1)).toThrow();
    expect(() => buildPreviewQuery('Invoice', 201)).toThrow();
  });

  it('surfaces Fault objects returned with HTTP 200 instead of an empty table', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    await connect(env, owner);
    fake.onQuery = () => json({ Fault: { Error: [{ Message: 'Query parser error', Detail: 'secret-ish detail', code: '4000' }], type: 'ValidationFault' }, time: 'x' }, 200);
    const r = await api(env, owner, 'POST', '/api/quickbooks/data', { entity: 'Item', page: 1 });
    expect(r.status).toBe(502);
    expect(r.body.error.code).toBe('qbo_fault');
    expect(r.body.error.message).toMatch(/ValidationFault 4000/);
    expect(JSON.stringify(r.body)).not.toContain('secret-ish detail');
    fake.onQuery = () => json({ Fault: { Error: [{ code: '3200' }], type: 'AuthenticationFault' } }, 401);
    const auth = await api(env, owner, 'POST', '/api/quickbooks/data', { entity: 'Item', page: 1 });
    expect(auth.body.error.code).toBe('qbo_reconnect_required');
    fake.onQuery = () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } });
    const redir = await api(env, owner, 'POST', '/api/quickbooks/data', { entity: 'Item', page: 1 });
    expect(redir.status).toBe(502);
    fake.onQuery = () => json({ unexpected: true });
    expect((await api(env, owner, 'POST', '/api/quickbooks/data', { entity: 'Item', page: 1 })).body.error.code).toBe('qbo_invalid_response');
  });

  it('requires a connection and denies other tenants', async () => {
    const { env } = await setup();
    const owner = await makeOwner(env);
    const other = await makeOwner(env, 'Other');
    await connect(env, owner);
    const r = await api(env, other, 'POST', '/api/quickbooks/data', { entity: 'Customer', page: 1 });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('qbo_not_connected');
    expect((await api(env, null, 'POST', '/api/quickbooks/data', { entity: 'Customer', page: 1 })).status).toBe(401);
    expect((await api(env, other, 'GET', '/api/quickbooks')).body.connection).toBeNull();
  });

  it('labels invoice status conservatively (zero total is not "Paid")', () => {
    expect(mapInvoice({ TotalAmt: 0, Balance: 0 }, '2026-11-18').status).toBe('Zero total');
    expect(mapInvoice({ TotalAmt: 100, Balance: 0 }, '2026-11-18').status).toBe('Paid');
    expect(mapInvoice({ TotalAmt: 100, Balance: 40, DueDate: '2026-11-01' }, '2026-11-18').status).toBe('Overdue');
    expect(mapInvoice({ TotalAmt: 100, Balance: 40, DueDate: '2026-12-01' }, '2026-11-18').status).toBe('Open');
    expect(mapInvoice({ TotalAmt: 100.1, Balance: 40, CurrencyRef: { value: 'CAD' } }, '2026-11-18')).toMatchObject({ totalCents: 10010, currency: 'CAD' });
    expect(mapInvoice({}, '2026-11-18')).toMatchObject({ status: 'Unknown', currency: null, totalCents: null });
  });
});

describe('QuickBooks disconnect (mocked transport)', () => {
  it('revokes and removes only after confirmed revocation', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    await connect(env, owner);
    fake.onRevoke = () => json({ error: 'server' }, 500);
    const fail = await api(env, owner, 'POST', '/api/quickbooks/disconnect', {});
    expect(fail.status).toBe(502);
    expect(fail.body.error.code).toBe('qbo_revoke_failed');
    expect(await getConnectionRow(env.ctx, owner.tenantId)).not.toBeNull();
    expect((await api(env, owner, 'GET', '/api/quickbooks')).body.connection.attention).toBe('revoke_failed');
    fake.onRevoke = null;
    const ok = await api(env, owner, 'POST', '/api/quickbooks/disconnect', {});
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ disconnected: true, revoked: true, wasConnected: true });
    const revoke = fake.of('developer.api.intuit.com').at(-1)!;
    expect(revoke.url).toBe('https://developer.api.intuit.com/v2/oauth2/tokens/revoke');
    expect(revoke.method).toBe('POST');
    expect(JSON.parse(revoke.body)).toEqual({ token: 'TEST-rt-1' });
    expect(revoke.headers.authorization).toMatch(/^Basic /);
    expect(await getConnectionRow(env.ctx, owner.tenantId)).toBeNull();
    expect((await api(env, owner, 'GET', '/api/quickbooks')).body.state).toBe('ready');
  });

  it('can explicitly remove locally when revocation cannot be confirmed', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    await connect(env, owner);
    fake.onRevoke = () => {
      throw new TypeError('network down');
    };
    expect((await api(env, owner, 'POST', '/api/quickbooks/disconnect', {})).status).toBe(502);
    const local = await api(env, owner, 'POST', '/api/quickbooks/disconnect', { removeLocalOnly: true });
    expect(local.body).toEqual({ disconnected: true, revoked: false, wasConnected: true });
    expect(await getConnectionRow(env.ctx, owner.tenantId)).toBeNull();
  });

  // Cross-origin writes: refused by ProTech OS before the bridge (proposals-module.test.ts).
});
