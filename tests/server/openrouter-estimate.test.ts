import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { routerDefaults, routerModels } from '@shared/openrouter';
import { resetEnvCache } from '../../server/env';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { routerStatus, saveSettings, usage } from '../../server/openrouter/settings';
import { seal } from '../../server/lib/seal';

const name = 'proposals_openrouter_estimate_test';
const path = '/api/agent/tools/' + name;
const key = 'sk-or-v1-' + 'a'.repeat(64);
const settings = { ...routerDefaults, enabled: true, zdr: false };
const answers = { base: [3,0,0,1,0,0,2,1], optional: [0,1,0,0,0,0,1,0], existing: [0,0,1,0,2,0,0,0] };
const reply = (model: string, data: unknown = answers, cost: number | null = 0.0001234) =>
  Response.json({ model, usage: { cost }, choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(data) } }] });
const provider = vi.fn(async (_url: string, init: RequestInit) => {
  const { model } = JSON.parse(String(init.body));
  return reply(model, model === routerModels[0] ? answers : { ...answers, base: [3,1,1,1,0,1,2,1] });
});
let admin: Awaited<ReturnType<typeof loggedIn>>;
let userId: string;
beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubGlobal('fetch', provider);
  resetEnvCache();
  await resetDb();
  userId = (await createUser({ email: 'admin@example.test', role: 'admin' })).id;
  admin = await loggedIn('admin@example.test');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  provider.mockClear();
  resetEnvCache();
});
async function connect() {
  // Seed a private test database. No key validation or external calls.
  await saveSettings(db, routerDefaults);
  await db.execute(sql`update core.openrouter_settings set sealed_key=${seal(key)}`);
  await saveSettings(db, settings);
}
const paid = () => ({ requestId: randomUUID(), confirmPaid: true, models: [...routerModels] });

it('requires admin manage, rejects extra fields and uses only local readiness until paid confirmation', async () => {
  const staff = await loggedIn((await createUser({ email: 'staff@example.test', role: 'project_manager' })).email);
  await staff.post(path).send(paid()).expect(403);
  const token = async (scope: string) => 'Bearer ' +
    (await admin.post('/api/admin/tokens').send({ name: 'Selection', userId, scopes: [scope] }).expect(201)).body.token;
  const limited = await token('proposals:read'), allowed = await token('proposals:write');
  await request(app).post(path).set('Authorization', limited).send(paid()).expect(403);
  const list = async (auth: string) => (await request(app).post('/mcp')
    .set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' }).expect(200)).body.result.tools.map((t: { name: string }) => t.name);
  expect(await list(limited)).not.toContain(name);
  expect(await list(allowed)).toContain(name);
  expect((await admin.post(path).send({}).expect(200)).body.result).toMatchObject({ status: 'disabled', paidRunStarted: false });
  await admin.post(path).send(paid()).expect(400);
  await connect();
  for (const args of [{ transcript: 'private' }, { query: 'free prompt' }, { fixture: 'custom' },
    { models: ['bad'] }, { models: [routerModels[0], routerModels[0]] }, { confirmPaid: true },
    { requestId: 'x', confirmPaid: true }, { confirmPaid: 'true' }])
    await admin.post(path).send(args).expect(400);
  const check = await request(app).post(path).set('Authorization', allowed).send({ models: routerModels }).expect(200);
  expect(check.body.result).toMatchObject({ status: 'ready', remainingMicros: 5000000, reserveMicros: 20000, paidRunStarted: false });
  expect(check.text).not.toContain(key);
  expect(provider).not.toHaveBeenCalled();
  expect((await routerStatus(db)).history).toHaveLength(0);
});

it('scores every device across all choices, forces ZDR and prevents repeat charges or changed requests', async () => {
  await connect();
  const args = paid();
  const run = async () => (await admin.post(path).send(args).expect(200)).body.result;
  const result = await run();
  expect(result).toMatchObject({ paidRunStarted: true, expected: answers, runs: [
    { model: routerModels[0], costMicros: 124, score: { matched: 8 } },
    { model: routerModels[1], costMicros: 124, score: { matched: 5 } },
  ] });
  args.models.reverse();
  const again = await run();
  expect(again.paidRunStarted).toBe(false);
  expect(again.runs[0]).toMatchObject({ id: result.runs[0].id, reused: true, score: { matched: 8 } });
  await admin.post(path).send({ ...args, models: [routerModels[0]] }).expect(409);
  expect(provider).toHaveBeenCalledTimes(2);
  for (const [url, params] of provider.mock.calls) {
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    const body = JSON.parse(String(params.body));
    expect(body).toMatchObject({ store: false, max_tokens: 512, provider: { data_collection: 'deny', zdr: true, allow_fallbacks: false },
      response_format: { type: 'json_schema', json_schema: { strict: true } } });
    expect(body.tools).toBeUndefined();
    expect(body.models).toBeUndefined();
    expect(JSON.parse(body.messages[1].content)).toEqual({ products: result.products, examples: result.examples });
    expect(String(params.body)).not.toContain(args.requestId);
    expect(String(params.body)).not.toContain(key);
    expect(Buffer.byteLength(String(params.body))).toBeLessThanOrEqual(4096);
  }
  const status = await routerStatus(db);
  expect(status.history).toHaveLength(2);
  expect(status.history.every(item => item.result === null)).toBe(true);
  expect(status.taskSpentMicros).toEqual({ products: 0, tests: 248 });
  expect(status.settings).toEqual(settings);
});

it('rolls back paired charges under either cap and holds lost receipts against future tests', async () => {
  await connect();
  for (const value of [
    { ...settings, monthlyLimitCents: 1 },
    { ...settings, assignments: { ...settings.assignments, tests: { ...settings.assignments.tests, limitCents: 1 } } },
  ]) {
    await saveSettings(db, value);
    expect((await admin.post(path).send({ models: routerModels }).expect(200)).body.result.status).toBe('budget');
    await admin.post(path).send(paid()).expect(400);
    expect((await routerStatus(db)).history).toHaveLength(0);
  }
  expect(provider).not.toHaveBeenCalled();
  provider.mockResolvedValueOnce(reply(routerModels[0], { ...answers, unsafe: 'private reply' }, null));
  const args = { confirmPaid: true, requestId: randomUUID() };
  const check = await admin.post(path).send(args).expect(200);
  expect(check.body.result.runs[0]).toMatchObject({ status: 'failed', score: null, costMicros: null });
  expect(check.text).not.toContain('private reply');
  expect(await usage(db)).toMatchObject({ reservedMicros: 10000, taskSpentMicros: { tests: 10000 } });
  await admin.post(path).send(args).expect(200);
  await admin.post(path).send({ ...args, requestId: randomUUID() }).expect(400);
  expect(provider).toHaveBeenCalledTimes(1);
});
