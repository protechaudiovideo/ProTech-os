import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiTokens, auditLog, engineeringReviews, engineeringRuns, engineeringSettings } from '@shared/schema';
import { consultationSecrets } from '@shared/schema/consultations';
import { resetEnvCache } from '../../server/env';
import { sha256 } from '../../server/lib/crypto';
import { seal } from '../../server/lib/seal';
import { allowance } from '../../server/engineering/allowance';
import { environment, publicSettings, utcMonth } from '../../server/engineering/settings';
import { app, createUser, db, resetDb } from './helpers';

const name = 'proposals_research_status';
const scopes = ['proposals:write', 'projects:read', 'crm:read'];
const secret = 'sk-PRIVATE-synthetic-only';
const call = (token: string, input = {}) => request(app).post('/api/agent/tools/' + name)
  .set('Authorization', token).send(input);
const rpc = (token: string, method: string, params = {}) => request(app).post('/mcp')
  .set('Authorization', token).set('Accept', 'application/json, text/event-stream')
  .send({ jsonrpc: '2.0', id: 1, method, params });

async function token(userId: string, permissions = scopes) {
  const value = 'ptos_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  await db.insert(apiTokens).values({ name: 'PRIVATE', userId, scopes: permissions,
    tokenHash: sha256(value), tokenPrefix: value.slice(0, 12) });
  return 'Bearer ' + value;
}

let owner: string;
let auth: string;
beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 4).toString('base64'));
  vi.stubEnv('VERCEL_ENV', 'research-status-test');
  vi.stubEnv('PROTECH_OWNER_USER_ID', undefined);
  resetEnvCache();
  await resetDb();
  owner = (await createUser({ role: 'admin', email: 'private-owner@example.test' })).id;
  auth = await token(owner);
  await db.insert(engineeringSettings).values({ environment: environment(), approverId: owner,
    enabled: true, auto: true, monthlyLimit: 2, sealedKey: seal(secret) });
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('No outbound requests'); }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
});

it('requires all shared scopes, an unambiguous operations owner and the actual allowance owner', async () => {
  const list = async (bearer: string) => (await rpc(bearer, 'tools/list').expect(200)).body.result.tools
    .find((t: { name: string }) => t.name === name);
  expect(await list(auth)).toMatchObject({ annotations: { readOnlyHint: true }, inputSchema: { additionalProperties: false } });
  const pm = await createUser({ role: 'project_manager', email: 'private-manager@example.test' });
  for (const denied of [
    await token(pm.id), await token(owner, ['proposals:read', 'projects:read', 'crm:read']),
    await token(owner, ['proposals:write', 'projects:read']), await token(owner, ['proposals:write', 'crm:read']),
  ]) {
    expect(await list(denied)).toBeUndefined();
    await call(denied).expect(403);
  }
  await call(auth, { enable: true }).expect(400);
  await call(auth).expect(200);
  const other = await createUser({ role: 'admin', email: 'admin2@example.test' });
  await call(auth).expect(403);
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner);
  await call(await token(other.id)).expect(403);
  await call(auth).expect(200);
  await db.update(engineeringSettings).set({ approverId: other.id });
  await call(auth).expect(403);
  await db.update(engineeringSettings).set({ approverId: null });
  await call(auth).expect(403);
  expect(fetch).not.toHaveBeenCalled();
});

it('uses the real allowance meter, counts only actionable extras and keeps estimate fees separate and incomplete', async () => {
  const env = environment();
  await db.execute(sql`
    insert into proposals.tenants(id,name,company,created_at,updated_at)
      values ('protech','PRIVATE','{}','today','today'),('other','PRIVATE','{}','today','today');
    insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at) values ('c','protech','PRIVATE',1,'today','today');
    insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at)
      values ('o','protech','c','PRIVATE','proposal',1,'today','today');
    insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
      values ('q','protech','o','PRIVATE',1,'open','','{"title":"PRIVATE"}',1,'today','today');
  `);
  const pending = { tenantId: 'protech', quoteId: 'q', authorId: owner, fingerprint: 'PRIVATE', quoteRev: 1,
    status: 'local' as const, result: { requirements: [], findings: [], warnings: [] }, allowanceStatus: 'pending' as const,
    allowanceEnvironment: env, allowanceMonth: utcMonth(), allowanceRequestedAt: new Date() };
  await db.insert(engineeringReviews).values([
    { ...pending, visibility: 'PRIVATE' },
    { ...pending, visibility: 'previous', allowanceMonth: '2000-01' },
    { ...pending, visibility: 'other', allowanceEnvironment: 'other' },
    { ...pending, visibility: 'approved', allowanceStatus: 'approved' },
    { ...pending, visibility: 'queued', status: 'queued' },
  ]);
  const run = { environment: env, model: 'PRIVATE', quoteId: 'q' };
  await db.insert(engineeringRuns).values([
    { ...run, id: randomUUID(), outcome: 'failed' },
    { ...run, id: randomUUID(), outcome: 'started' },
    { ...run, id: randomUUID(), outcome: 'completed', extra: true },
    { ...run, id: randomUUID(), model: 'local-cache' },
    { ...run, id: randomUUID(), startedAt: new Date(0) },
    { ...run, id: randomUUID(), environment: 'other' },
  ]);
  await db.execute(sql`insert into proposals.estimate_runs
    (tenant_id,kind,source_id,request_id,status,started_at,cost_micros,report,error) values
    ('protech','native','PRIVATE',gen_random_uuid(),'completed',now(),120000,'{"engineering":{"costCents":350}}',null),
    ('protech','studio','blind:PRIVATE',gen_random_uuid(),'failed',now(),4000,null,'PRIVATE'),
    ('protech','studio','PRIVATE',gen_random_uuid(),'running',now(),null,null,null),
    ('other','native','PRIVATE',gen_random_uuid(),'completed',now(),990000,null,null),
    ('protech','studio','PRIVATE',gen_random_uuid(),'completed','2000-01-01',770000,null,null),
    ('protech','studio','PRIVATE',gen_random_uuid(),'completed','2099-01-01',770000,null,null)`);
  const current = await publicSettings(db), approvals = await allowance(db, owner);
  expect(current.used).toBe(2);
  expect(approvals.pending).toHaveLength(1);
  const snapshot = async () => ({
    runs: await db.select().from(engineeringRuns),
    estimates: (await db.execute(sql`select * from proposals.estimate_runs order by id`)).rows,
    settings: await db.select().from(engineeringSettings),
    reviews: await db.select().from(engineeringReviews),
    audit: await db.select().from(auditLog),
    secrets: await db.select().from(consultationSecrets),
  });
  const before = await snapshot();
  const result = (await call(auth).expect(200)).body.result;
  const response = await rpc(auth, 'tools/call', { name, arguments: {} }).expect(200);
  expect(JSON.parse(response.body.result.content[0].text)).toEqual(result);
  expect(result).toEqual({
    utcMonth: utcMonth(),
    engineering: {
      enabled: true, automatic: true, connectionConfigured: true, standardAttempts: current.used,
      monthlyAttemptLimit: current.monthlyLimit, remainingStandardAttempts: 0, extraAttempts: approvals.extraUsed,
      pendingExtraRequests: approvals.pending.length, standardGate: 'at_limit',
    },
    estimating: {
      connectionConfigured: false, attempts: 3, running: 1, incompleteReceipts: 2, recordedCostUsdMicros: 124000,
      monthlyLimitUsdMicros: null, remainingUsdMicros: null, costGate: 'unverified',
    },
    guidance: expect.stringContaining('before paid work'),
  });
  expect(result.engineering.extraAttempts).toBe(1);
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE|example\.test|https?:|sk-|[0-9a-f]{8}-/i);
  expect(await snapshot()).toEqual(before);
  expect(fetch).not.toHaveBeenCalled();
});

it('separates paused and missing access from attempts remaining, and never assumes an estimating balance', async () => {
  const sealed = seal(secret);
  await db.insert(consultationSecrets).values({ key: 'openai_sales_key', sealed, hash: sha256(sealed) });
  await db.update(engineeringSettings).set({ enabled: false, sealedKey: null });
  const read = async () => (await call(auth).expect(200)).body.result;
  expect(await read()).toMatchObject({
    engineering: { enabled: false, standardGate: 'paused', remainingStandardAttempts: 2, connectionConfigured: true },
    estimating: { connectionConfigured: true, attempts: 0, recordedCostUsdMicros: null, remainingUsdMicros: null },
  });
  await db.update(engineeringSettings).set({ enabled: true });
  expect((await read()).engineering.standardGate).toBe('below_limit');
  await db.update(engineeringSettings).set({ sealedKey: 'invalid-sealed-value' });
  expect((await read()).engineering).toMatchObject({ standardGate: 'missing_connection', connectionConfigured: false });
  await db.update(consultationSecrets).set({ hash: null });
  expect((await read()).estimating.connectionConfigured).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});
