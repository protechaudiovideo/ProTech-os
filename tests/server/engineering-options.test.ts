import { afterEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { quoteLineSchema } from '@shared/proposals/schemas';
import { customers } from '@shared/schema';
import * as checks from '../../server/engineering/options';
import { resetEnvCache } from '../../server/env';
import { setProposalsContext } from '../../server/proposals';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { agentApi, api, makeEnv, makeOwner, run, scaffoldQuote, ws } from './proposals/helpers';

const tv = quoteLineSchema.parse({
  id: 'screen',
  name: '75" TV',
  manufacturer: 'Sample',
  model: 'Screen75',
  quantity: 1,
  priceCents: 200000,
  costCents: 150000,
  laborHours: 2,
  location: 'Den',
  description: 'VESA 400 x 300. Weight 60 lb.',
});
const mount = quoteLineSchema.parse({
  id: 'arm',
  name: 'Wall mount',
  manufacturer: 'Sample',
  model: 'A12',
  quantity: 1,
  priceCents: 30000,
  costCents: 20000,
  location: 'Den',
  description: 'VESA 200 x 200. Max load 40 kg.',
  optional: true,
  selected: false,
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetEnvCache();
});

it('checks selectable pairs, including two unselected options, and keeps uncertain facts advisory', () => {
  const test = (lines: (typeof tv)[]) => checks.unsafeOption({ lines });
  expect(test([tv, mount])).toContain('VESA');
  expect(test([{ ...tv, optional: true, selected: false }, mount])).toContain('VESA');
  expect(
    test([
      { ...tv, optional: true },
      { ...mount, optional: false },
    ]),
  ).toContain('VESA');
  expect(test([tv, { ...mount, description: 'VESA 400 x 300. Max load 20 kg.' }])).toContain('20 kg');
  expect(test([tv, { ...mount, description: 'VESA 400 x 300. Max load 40 kg.' }])).toBeUndefined();
  expect(test([tv, { ...mount, description: 'Max VESA 500 x 500' }])).toBeUndefined();
  expect(test([tv, { ...mount, model: '' }])).toBeUndefined();
  expect(test([tv, { ...mount, location: 'Office' }])).toBeUndefined();
  expect(test([tv, { ...tv, id: 'screen2' }, mount])).toBeUndefined();
  expect(
    test([
      { ...tv, optional: true, optionGroup: 'A' },
      { ...mount, optionGroup: 'A' },
    ]),
  ).toBeUndefined();
  expect(
    test([
      { ...tv, optionGroup: 'A' },
      { ...mount, optionGroup: 'A' },
    ]),
  ).toContain('required item');
});

it('allows private capture but blocks Present across server entry points before changing the proposal', async () => {
  const env = await makeEnv();
  const owner = await makeOwner(env);
  const { quoteId } = await scaffoldQuote(env, owner);
  await run(env, owner, { type: 'quote.save', quoteId, patch: { lines: [tv, mount] } });
  const list = await api(env, owner, 'GET', '/api/proposals?quoteId=' + quoteId);
  const body = { quoteId, expectedFingerprint: list.body.current.fingerprint };
  expect((await api(env, owner, 'POST', '/api/proposals', { ...body, action: 'capture' })).status).toBe(201);
  const result = await api(env, owner, 'POST', '/api/proposals', { ...body, action: 'present' });
  expect(result).toMatchObject({ status: 409, body: { error: { code: 'unsafe_option' } } });
  expect(
    (await agentApi(env, owner.agentToken, 'POST', '/api/proposals', { ...body, action: 'present' })).status,
  ).toBeGreaterThanOrEqual(400);
  expect((await ws(env, owner)).quotes[0].status).toBe('open');
});

it('blocks new links and prevents legacy unsafe offers being selected or signed without exposing internal findings', async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 4).toString('base64'));
  vi.stubEnv('APP_URL', 'https://os.example.test');
  resetEnvCache();
  setProposalsContext(undefined);
  await resetDb();
  const owner = await createUser({ email: 'owner@example.test', role: 'admin' });
  const actor = await loggedIn(owner.email);
  const [customer] = await db
    .insert(customers)
    .values({ displayName: 'Example Home', email: 'home@example.test' })
    .returning();
  const {
    body: { quoteId },
  } = await actor.post('/api/proposals/os/proposals').send({ customerId: customer.id, name: 'Den' }).expect(201);
  const {
    body: { revision },
  } = await actor.get('/api/proposals/workspace').expect(200);
  await actor
    .post('/api/proposals/workspace')
    .send({ command: { type: 'quote.save', quoteId, patch: { lines: [tv, mount] } }, revision })
    .expect(200);
  await actor
    .post('/api/proposals/os/quotes/' + quoteId + '/apply-rules')
    .send({})
    .expect(200);
  const link = '/api/client-portal/proposals/' + quoteId + '/link';
  await actor.post(link).send({}).expect(409);
  // Represent a pre-upgrade link, then exercise the current public handlers.
  const legacy = vi.spyOn(checks, 'unsafeOption').mockReturnValue(undefined);
  const {
    body: { url },
  } = await actor.post(link).send({}).expect(200);
  legacy.mockRestore();
  const path = '/api/public' + new URL(url).pathname;
  const detail = await request(app).get(path).expect(200);
  expect(detail.body).toMatchObject({ state: 'withdrawn', choices: null, canSign: false });
  expect(detail.body.reason).not.toMatch(/VESA|Engineering|cost|margin/);
  const choices = { options: ['o1'], plan: null };
  await request(app)
    .post(path + '/price')
    .send({ choices })
    .expect(409);
  await request(app)
    .post(path + '/accept')
    .send({ choices, signerName: 'Example Person' })
    .expect(409);
  expect((await db.execute(sql`select * from proposals.signature_requests`)).rows).toHaveLength(0);
  expect((await db.execute(sql`select status from proposals.quotes where id=${quoteId}`)).rows).toEqual([
    { status: 'presented' },
  ]);
});
