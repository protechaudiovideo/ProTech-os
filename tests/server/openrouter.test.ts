import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { routerDefaults, routerModels } from '@shared/openrouter';
import { resetEnvCache } from '../../server/env';
import { researchProduct } from '../../server/openrouter/research';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const path = '/api/admin/openrouter';
const key = 'sk-or-v1-' + 'a'.repeat(64);
const settings = { ...routerDefaults, enabled: true };
const source = 'https://store.ui.com/us/en/products/uvc-g6-turret';
const sample = 'UniFi G6 Turret White UVC-G6-Turret-W';
const reply = (url = source) =>
  Response.json({
    model: routerModels[0],
    usage: { cost: 0.0009 },
    choices: [
      {
        message: {
          content: JSON.stringify({
            manufacturer: 'UniFi',
            sku: 'UVC-G6-Turret-W',
            name: 'G6 Turret White',
            description: 'Outdoor camera',
            priceCents: 17900,
          }),
          annotations: [{ url_citation: { url } }],
        },
      },
    ],
  });
async function searchReply(url = source) {
  const data = await reply().json();
  return Response.json({
    usage: data.usage, model: data.model,
    output: [
      { type: 'openrouter:web_search', status: 'completed', action: { sources: [{ type: 'url', url }] } },
      { type: 'message', content: [{ type: 'output_text', text: data.choices[0].message.content, annotations: [] }] },
    ],
  });
}
const provider = vi.fn(async (url: string, _init?: RequestInit) => {
  if (url.endsWith('/key')) return Response.json({ data: { usage: 0, limit_remaining: 23 } });
  if (url.endsWith('/credits')) return Response.json({ data: { total_credits: 15, total_usage: 2 } });
  if (url.endsWith('/auth/keys')) return Response.json({ key });
  if (url.endsWith('/responses')) return searchReply();
  if (url.endsWith('/chat/completions')) return reply();
  throw Error('Unknown request');
});
const posts = () =>
  provider.mock.calls
    .filter(([url]) => url.endsWith('/chat/completions') || url.endsWith('/responses'))
    .map(([, init]) => JSON.parse(String(init?.body)));

async function fixture() {
  const admin = await createUser({ email: 'admin@example.com', role: 'admin' });
  const session = await loggedIn(admin.email);
  const connect = () => session.put(path).send({ settings, apiKey: key }).expect(200);
  return { admin, session, connect };
}

beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubGlobal('fetch', provider);
  resetEnvCache();
  await resetDb();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  provider.mockClear();
  resetEnvCache();
});

it('requires admin, verifies and encrypts the key, isolates production and disconnects locally', async () => {
  const { session, connect } = await fixture();
  const staff = await loggedIn(
    (await createUser({ role: 'project_manager', email: 'manager@example.com' })).email,
  );
  await staff.get(path).expect(403);
  await staff
    .post(path + '/test')
    .send({ requestId: randomUUID() })
    .expect(403);
  await session.put(path).send({ settings }).expect(400);
  const response = await connect();
  expect(response.text).not.toContain(key);
  expect(response.body).toMatchObject({ settings, connected: true, creditsCents: 1300, remainingCents: 2300 });
  const saved = (await db.execute<{ sealed_key: string }>(sql`select sealed_key from core.openrouter_settings`))
    .rows[0]!;
  expect(saved.sealed_key.split('.')).toHaveLength(3);
  expect(saved.sealed_key).not.toContain(key);
  vi.stubEnv('VERCEL_ENV', 'production');
  expect((await session.get(path).expect(200)).body.connected).toBe(false);
  vi.stubEnv('VERCEL_ENV', 'preview');
  provider.mockResolvedValueOnce(Response.json({ data: { usage: 0, is_management_key: true } }));
  await session.put(path).send({ settings, apiKey: key }).expect(400);
  expect(
    (
      await session
        .post(path + '/check')
        .send({})
        .expect(200)
    ).body.connected,
  ).toBe(true);
  expect((await session.delete(path).expect(200)).body).toMatchObject({
    settings: routerDefaults,
    connected: false,
    creditsCents: null,
  });
  expect(provider.mock.calls.every(([url]) => url.endsWith('/key') || url.endsWith('/credits'))).toBe(true);
});

it('ties OAuth code exchange to the signed-in browser, state and PKCE verifier', async () => {
  const { session } = await fixture();
  const start = async () =>
    new URL(
      (
        await session
          .post(path + '/connect')
          .send({})
          .expect(200)
      ).body.url,
    ).searchParams;
  await start();
  const wrong = await session.get(path + '/callback?code=xyz&state=no').expect(302);
  expect(wrong.headers.location).toContain('connection=error');
  expect(provider).not.toHaveBeenCalled();
  const grant = await start();
  expect(grant.get('limit')).toBe('25');
  const link = path + '/callback?code=xyz&state=' + grant.get('state');
  const callback = await session.get(link).expect(302);
  expect(callback.headers.location).toContain('connection=success');
  const { code, code_verifier } = JSON.parse(String(provider.mock.calls[0]![1]?.body));
  expect(code).toBe('xyz');
  expect(createHash('sha256').update(code_verifier).digest('base64url')).toBe(grant.get('code_challenge'));
  expect((await session.get(link).expect(302)).headers.location).toContain('connection=error');
  expect((await session.get(path).expect(200)).body).toMatchObject({ connected: true, settings });
});

it('keeps public product requests short and isolated, reuses results, and rejects fake sources', async () => {
  const { session, connect } = await fixture();
  await connect();
  const lookup = (query: string, requestId = randomUUID()) =>
    session.post(path + '/research').send({ query, requestId });
  for (const query of [
    'ask user@example.com',
    'phone 215-555-1212',
    key,
    'Customer Address 135 Main Street',
    'https://example.com',
  ])
    await lookup(query).expect(400);
  const id = randomUUID();
  const {
    body: { run },
  } = await lookup(sample, id).expect(200);
  expect(run).toMatchObject({
    status: 'completed',
    costMicros: 900,
    result: { priceCents: 17900, sources: [source] },
  });
  expect((await lookup(sample, id)).body.run.id).toBe(run.id);
  await lookup('Different product', id).expect(409);
  const cached = await researchProduct(db, {
    query: sample.toLowerCase(),
    signal: new AbortController().signal,
    estimateId: 'private-estimate',
  });
  expect(cached).toEqual(run.result);
  expect(posts()).toHaveLength(1);
  expect(posts()[0]).toMatchObject({
    provider: { zdr: true, data_collection: 'deny' },
    tools: [{ type: 'openrouter:web_search', parameters: { max_results: 3, max_uses: 1, engine: 'exa' } }],
  });
  expect(posts()[0].input).toBe(sample);
  expect(posts()[0].include).toContain('web_search_call.action.sources');
  expect(posts()[0].store).toBe(false);
  provider.mockResolvedValueOnce(await searchReply('javascript:alert(1)'));
  expect((await lookup('G6 Bullet')).body.run).toMatchObject({ status: 'failed', result: null, costMicros: 900 });
  expect((await session.get(path)).body).toMatchObject({ spentMicros: 1800, taskSpentMicros: { products: 1800 } });
});

it('reserves the budget atomically and holds charges with missing receipts', async () => {
  const { session, connect } = await fixture();
  await connect();
  await session
    .put(path)
    .send({ settings: { ...settings, monthlyLimitCents: 1 } })
    .expect(200);
  await session
    .post(path + '/test')
    .send({ requestId: randomUUID(), models: routerModels })
    .expect(400);
  expect(posts()).toHaveLength(0);
  expect((await session.get(path)).body.history).toHaveLength(0);
  provider.mockRejectedValueOnce(Error('timeout with ' + key));
  const run = () => session.post(path + '/test').send({ requestId: randomUUID() });
  const attempts = await Promise.all([run(), run()]);
  expect(attempts.map((r) => r.status).sort()).toEqual([200, 400]);
  expect(posts()).toHaveLength(1);
  const status = await session.get(path).expect(200);
  expect(status.text).not.toContain(key);
  expect(status.body).toMatchObject({
    spentMicros: 0,
    reservedMicros: 10000,
    history: [{ status: 'failed', costMicros: null }],
  });
  await session
    .put(path)
    .send({
      settings: {
        ...settings,
        assignments: { ...settings.assignments, tests: { ...settings.assignments.tests, limitCents: 1 } },
      },
    })
    .expect(200);
  await run().expect(400);
});

it('uses saved fallback or an explicit model comparison without search; MCP read scopes cannot spend', async () => {
  const { admin, session, connect } = await fixture();
  await connect();
  const token = async (scope: string) =>
    (
      await session
        .post('/api/admin/tokens')
        .send({ userId: admin.id, name: 'Research ' + scope, scopes: [scope] })
        .expect(201)
    ).body.token;
  const call = (token: string, name: string, body: object) =>
    request(app)
      .post('/api/agent/tools/proposals_openrouter_' + name)
      .set('Authorization', 'Bearer ' + token)
      .send(body);
  const read = await token('proposals:read');
  await call(read, 'status', {}).expect(200);
  for (const restricted of [read, await token('core:read')]) {
    await call(restricted, 'test', { requestId: randomUUID() }).expect(403);
    await call(restricted, 'research_product', { requestId: randomUUID(), query: sample }).expect(403);
  }
  const write = await token('proposals:write');
  await call(write, 'test', { requestId: randomUUID(), prompt: 'arbitrary' }).expect(400);
  await session
    .put(path)
    .send({
      settings: {
        ...settings,
        assignments: {
          ...settings.assignments,
          tests: { ...settings.assignments.tests, fallback: routerModels[1] },
        },
      },
    })
    .expect(200);
  await call(write, 'test', { requestId: randomUUID() }).expect(200);
  expect(posts()[0].models).toEqual(routerModels);
  const comparison = { requestId: randomUUID(), models: routerModels };
  for (let i = 0; i < 2; i++)
    expect(
      (
        await session
          .post(path + '/test')
          .send(comparison)
          .expect(200)
      ).body.runs,
    ).toHaveLength(2);
  expect(
    posts()
      .slice(1)
      .map((p) => p.model),
  ).toEqual(routerModels);
  expect(posts().every((p) => !p.tools)).toBe(true);
});

it('does not trust model links, preserves real search URLs and charges only the recorded cost', async () => {
  const { session, connect } = await fixture();
  await connect();
  const lookup = async (query: string, sku: string) => {
    const text = JSON.stringify({ manufacturer: 'UniFi', name: 'Camera', description: 'Camera kit',
      priceCents: 12500, sku, sources: ['https://untrusted.example.com'] });
    provider.mockResolvedValueOnce(Response.json({ id: 'gen-fixture', model: routerModels[0], output: [
      { type: 'message', content: [{ type: 'output_text', text }] },
    ] })).mockResolvedValueOnce(Response.json({ data: { total_cost: 0.007 } }));
    const response = await session.post(path + '/research').send({ query, requestId: randomUUID() }).expect(200);
    return response.body.run;
  };
  expect(await lookup('UniFi AI Theta camera', 'UVC-AI-Theta-Pro')).toMatchObject({ status: 'failed', costMicros: 7000 });
  expect(await lookup('UniFi AI Theta camera', 'UVC-AI-Theta')).toMatchObject({
    status: 'completed', costMicros: 7000, result: { priceCents: null, sources: [expect.stringContaining('https://store.ui.com/')] },
  });
});
