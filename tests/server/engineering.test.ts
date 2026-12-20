import { quoteLineSchema } from '@shared/proposals/schemas';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { auditLog, customers, engineeringReviews, engineeringRuns, engineeringSettings } from '@shared/schema';
import { readTechnicalPage } from '../../server/engineering/notion';
import { engineeringTick, runResearch } from '../../server/engineering/worker';
import { reserve } from '../../server/engineering/settings';
import { resetEnvCache } from '../../server/env';
import { setProposalsContext } from '../../server/proposals';
import { createUser, db, loggedIn, resetDb } from './helpers';

const base = '/api/proposals/os/engineering';
const setup = { apiKey: 'sk-synthetic-research-only', enabled: true, monthlyLimit: 1, auto: false };
beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
  resetEnvCache();
  setProposalsContext(undefined);
  await resetDb();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function fixture() {
  const email = 'owner@example.test';
  await createUser({ email, role: 'admin' });
  const actor = await loggedIn(email);
  const [customer] = await db.insert(customers).values({ displayName: 'Home' }).returning();
  const {
    body: { quoteId },
  } = await actor.post('/api/proposals/os/proposals').send({ customerId: customer.id, name: 'Theater' }).expect(201);
  const workspace = async () => (await actor.get('/api/proposals/workspace').expect(200)).body;
  const line = {
    id: 'screen',
    name: 'TV',
    manufacturer: 'Sony',
    model: 'XR75',
    quantity: 1,
    location: 'Den',
    priceCents: 80000,
    costCents: 50000,
  };
  async function save(scope: string, priceCents = line.priceCents) {
    await actor
      .post('/api/proposals/workspace')
      .send({
        revision: (await workspace()).revision,
        command: {
          type: 'quote.save',
          quoteId,
          patch: { lines: [{ ...line, priceCents }], scope },
        },
      })
      .expect(200);
  }
  await save('Wall mount the TV in the den.');
  const url = base + '/quotes/' + quoteId;
  const read = async () => (await actor.get(url).expect(200)).body;
  const edit = { revision: (await read()).revision, notes: 'Keep the outlet accessible.', answers: {}, research: false };
  const externalSave = (scope: string) =>
    db.execute(sql`update proposals.quotes set
    content=jsonb_set(content::jsonb,'{scope}',to_jsonb(${scope}::text))::text, rev=rev+1 where id=${quoteId}`);
  return { actor, url, workspace, read, edit, save, externalSave, quoteId };
}

it('keeps advisory edits private and protects the saved design and the engineer’s answers', async () => {
  const { actor, url, workspace, read, edit, externalSave } = await fixture();
  const before = await workspace();
  const initial = await read();
  expect(initial.context.jobId).toBeNull();
  expect(JSON.stringify(initial)).not.toMatch(/priceCents|costCents/);
  await actor
    .post(url)
    .send({ ...edit, research: true })
    .expect(409);
  const { body: review } = await actor.post(url).send(edit).expect(200);
  const f = review.result.findings.find((x: { title: string }) => x.title === 'Pair each TV with its mount');
  expect(f).toBeTruthy();
  await actor.post(url).send(edit).expect(409);
  const answers = { [f.id]: 'The client already owns the mount.' };
  const response = await actor
    .post(url)
    .send({ ...edit, answers, revision: review.revision })
    .expect(200);
  expect(response.body.answers).toEqual(answers);
  expect((await read()).answers).toEqual(answers);
  expect((await workspace()).quotes).toEqual(before.quotes);
  expect((await actor.get(base + '/reviews').expect(200)).body.reviews).toHaveLength(1);
  await externalSave('Use the table stand.');
  expect(await read()).toMatchObject({ stale: true, answers: {} });
  await actor
    .post(url)
    .send({ ...edit, revision: response.body.revision })
    .expect(409);
  await db.update(engineeringReviews).set({ nextCheck: new Date(0) });
  await engineeringTick(db);
  expect(await read()).toMatchObject({ stale: false, notes: edit.notes, status: 'local' });
});

it('refreshes an initiated review when the proposal editor saves changes', async () => {
  const { actor, url, read, edit, save } = await fixture();
  const { body: initial } = await actor.post(url).send(edit).expect(200);
  await save('Use the table stand.');
  await vi.waitFor(async () => {
    const updated = await read();
    expect(updated).toMatchObject({ stale: false, notes: edit.notes, status: 'local' });
    expect(updated.reviewedAt).not.toEqual(initial.reviewedAt);
    expect(updated.context.quoteRevision).toBeGreaterThan(initial.context.quoteRevision);
  });
});

it('restricts research and settings to the right staff and caps concurrent paid reservations', async () => {
  const { actor, url } = await fixture();
  await createUser({ email: 'crew@example.test', role: 'technician' });
  const crew = await loggedIn('crew@example.test');
  for (const path of [url, base + '/reviews', base + '/products/x']) await crew.get(path).expect(403);
  await createUser({ email: 'manager@example.test', role: 'project_manager' });
  const manager = await loggedIn('manager@example.test');
  await manager
    .put(base + '/settings')
    .send(setup)
    .expect(403);
  expect((await manager.get(base + '/reviews')).body.settings).toBeUndefined();
  const response = await actor
    .put(base + '/settings')
    .send(setup)
    .expect(200);
  expect(response.body.keyConfigured).toBe(true);
  const keys = await Promise.all([reserve(db, randomUUID()), reserve(db, randomUUID())]);
  expect(keys.filter(Boolean)).toHaveLength(1);
  expect(
    JSON.stringify([response.body, await db.select().from(engineeringSettings), await db.select().from(auditLog)]),
  ).not.toContain(setup.apiKey);
});

it('claims online research once, suppresses stale results, and never sends a proposal', async () => {
  const { actor, url, read, edit, externalSave } = await fixture();
  await actor.post(url).send(edit).expect(200);
  await actor
    .put(base + '/settings')
    .send(setup)
    .expect(200);
  const [pending] = await db.update(engineeringReviews).set({ status: 'queued' }).returning();
  const mock = vi.fn(async () => {
    await externalSave('The requirement changed during research.');
    return Response.json({
      status: 'completed',
      usage: { input_tokens: 240, output_tokens: 30 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: '{"items":[]}' }] }],
    });
  });
  vi.stubGlobal('fetch', mock);
  await Promise.all([runResearch(db, pending.id), runResearch(db, pending.id)]);
  expect(mock).toHaveBeenCalledTimes(1);
  expect(await db.select().from(engineeringRuns)).toMatchObject([{ outcome: 'superseded' }]);
  expect(await read()).toMatchObject({ stale: true, researchEnabled: false });
  expect((await db.execute(sql`select status from proposals.quotes`)).rows).toEqual([{ status: 'open' }]);
});

it('fails safely on API errors, keeps local checks and does not leak the response', async () => {
  const { actor, url, read, edit } = await fixture();
  await actor.post(url).send(edit).expect(200);
  await actor
    .put(base + '/settings')
    .send(setup)
    .expect(200);
  const [pending] = await db.update(engineeringReviews).set({ status: 'queued' }).returning();
  vi.stubGlobal('fetch', async () => new Response('private vendor detail', { status: 500 }));
  await runResearch(db, pending.id);
  const result = await read();
  expect(result.status).toBe('failed');
  expect(JSON.stringify(result)).not.toContain('private vendor detail');
  expect(result.result.findings.length).toBeGreaterThan(0);
  await db.execute(sql`delete from proposals.quotes where id=${pending.quoteId}`);
  expect(await db.select().from(engineeringReviews).where(eq(engineeringReviews.id, pending.id))).toHaveLength(0);
  expect(await db.select().from(engineeringRuns)).toHaveLength(1);
});

it('reads only the approved Notion section, rejecting incomplete sources', async () => {
  const id = 'a'.repeat(32);
  const block = (type: string, plain_text: string) => ({
    type,
    parent: { page_id: id },
    last_edited_time: '2026-12-01',
    has_children: false,
    [type]: { rich_text: [{ plain_text }] },
  });
  const results = [
    block('paragraph', 'private'),
    block('heading_2', 'ProTech OS approved engineering rules'),
    block('paragraph', 'Verify EQ.'),
    block('heading_2', 'History'),
    block('paragraph', 'old'),
  ];
  expect((await readTechnicalPage(id, 'test', async () => Response.json({ has_more: false, results }))).text).toBe(
    'Verify EQ.',
  );
  await expect(readTechnicalPage(id, 'test', async () => Response.json({ has_more: true, results }))).rejects.toThrow();
});

it('indexes only current, catalog-linked research without private notes', async () => {
  const { actor, url, read, edit, quoteId } = await fixture();
  await db.execute(sql`insert into proposals.products (id,tenant_id,name,sku,sku_norm,manufacturer,manufacturer_norm,model,
    supplier,pricing_status,search_text,created_at,updated_at) values
    ('screen-product','protech','TV','XR75','xr75','Sony','sony','XR75','Shop','verified','tv','2026-01-01','2026-01-01')`);
  await db.execute(sql`update proposals.quotes set content=jsonb_set(content::jsonb,'{lines,0,productId}',
    to_jsonb('screen-product'::text))::text,rev=rev+1 where id=${quoteId}`);
  await actor
    .post(url)
    .send({ ...edit, revision: (await read()).revision })
    .expect(200);
  await actor
    .put(base + '/settings')
    .send(setup)
    .expect(200);
  const [pending] = await db.update(engineeringReviews).set({ status: 'queued' }).returning();
  const cited = 'https://www.sony.com/support/manual.pdf';
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const web = !!JSON.parse(String(init.body)).tools;
    const answer = web
      ? {
          findings: [
            {
              part: 0,
              title: 'Check spacers',
              url: cited,
              excerpt: 'XR75 requires an additional spacer',
              detail: 'Check the specified spacer.',
              result: 'potential_conflict',
              nextStep: 'Confirm mounting depth.',
              alternatives: [],
            },
          ],
        }
      : { items: [] };
    return Response.json({
      status: 'completed',
      usage: { input_tokens: 500, output_tokens: 50 },
      output: [
        ...(web
          ? [{ type: 'web_search_call', status: 'completed', action: { sources: [{ type: 'url', url: cited }] } }]
          : []),
        { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] },
      ],
    });
  });
  await runResearch(db, pending.id);
  expect((await read()).status).toBe('completed');
  const catalog = async () => (await actor.get(base + '/products/screen-product').expect(200)).body.lessons;
  const lessons = await catalog();
  expect(lessons).toMatchObject([{ configuration: 'Sony XR75', title: 'Check spacers', evidence: [{ url: cited }] }]);
  expect(JSON.stringify(lessons)).not.toContain(edit.notes);
  await db.execute(sql`update proposals.products set model='XR85' where id='screen-product'`);
  expect(await catalog()).toEqual([]);
});

it('flags a previous mismatch on another proposal only for the exact product pair', async () => {
  const { actor, url, read, edit, quoteId } = await fixture();
  const lines = [
    {
      id: 'screen',
      productId: 'screen',
      name: 'TV',
      location: 'Den',
      manufacturer: 'Sony',
      model: 'XR75',
      sku: 'XR75',
      description: 'VESA 400x400',
      quantity: 1,
    },
    {
      id: 'wall',
      productId: 'wall',
      name: 'Wall mount',
      location: 'Den',
      manufacturer: 'Sanus',
      model: 'M1',
      sku: 'M1',
      description: 'VESA 200x200',
      quantity: 1,
    },
  ];
  for (const line of lines)
    await db.execute(sql`insert into proposals.products (id,tenant_id,name,sku,sku_norm,manufacturer,manufacturer_norm,model,
    supplier,pricing_status,search_text,created_at,updated_at) values
    (${line.id},'protech',${line.name},${line.sku},${line.sku.toLowerCase()},${line.manufacturer},${line.manufacturer.toLowerCase()},${line.model},'Shop','verified','tv','2026-01-01','2026-01-01')`);
  const update = (id: string) =>
    db.execute(
      sql`update proposals.quotes set content=jsonb_set(content::jsonb,'{lines}',${JSON.stringify(lines.map((l) => quoteLineSchema.parse(l)))}::jsonb)::text,rev=rev+1 where id=${id}`,
    );
  await update(quoteId);
  await actor
    .post(url)
    .send({ ...edit, revision: (await read()).revision })
    .expect(200);
  const [customer] = await db.insert(customers).values({ displayName: 'Another home' }).returning();
  const {
    body: { quoteId: another },
  } = await actor.post('/api/proposals/os/proposals').send({ customerId: customer.id, name: 'Lounge' }).expect(201);
  lines[1].description = 'VESA 400x400';
  await update(another);
  const check = async () =>
    (await actor.get(base + '/quotes/' + another).expect(200)).body.result.findings.find(
      (f: { title: string }) => f.title === 'VESA pattern',
    );
  expect(await check()).toMatchObject({
    status: 'needs_information',
    critical: true,
    nextStep: expect.stringContaining('previous mismatch'),
  });
  lines[1].model = 'M2';
  await update(another);
  expect(await check()).toMatchObject({ status: 'verified' });
});

const provider = () =>
  Response.json({
    status: 'completed',
    usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 500 }, output_tokens: 100 },
    output: [{ type: 'message', content: [{ type: 'output_text', text: '{"items":[]}' }] }],
  });
async function fullBudget() {
  const f = await fixture();
  const settings = { ...setup, monthlyLimit: 50, auto: true };
  await f.actor
    .put(base + '/settings')
    .send(settings)
    .expect(200);
  await db.insert(engineeringRuns).values(
    Array.from({ length: 50 }, () => ({
      id: randomUUID(),
      environment: process.env.VERCEL_ENV || process.env.NODE_ENV || 'local',
      model: 'gpt-6.3-astra',
      outcome: 'completed',
      incomplete: false,
      costMicros: 1000,
    })),
  );
  const mock = vi.fn(async () => provider());
  vi.stubGlobal('fetch', mock);
  await f.actor.post(f.url).send(f.edit).expect(200);
  await vi.waitFor(async () => expect((await f.read()).allowanceStatus).toBe('pending'));
  const overview = async () => (await f.actor.get(base + '/reviews').expect(200)).body;
  const data = await overview();
  expect(data.settings.used).toBe(50);
  expect(data.allowance.pending).toHaveLength(1);
  expect(data.allowance.owner).toBe(true);
  expect(mock).not.toHaveBeenCalled();
  const path = base + '/allowance/' + data.allowance.pending[0].id;
  const decide = (decision = 'approve-once') => f.actor.post(path).send({ decision });
  return { ...f, mock, settings, overview, path, decide };
}

it('holds run 51 until the owner approves once, without changing the recurring limit', async () => {
  const { mock, read, path, settings, overview, decide } = await fullBudget();
  await createUser({ email: 'other@example.test', role: 'admin' });
  const other = await loggedIn('other@example.test');
  expect((await other.get(base + '/reviews')).body.allowance).toMatchObject({ owner: false, pending: [] });
  await other.post(path).send({ decision: 'approve-once' }).expect(403);
  await other
    .post(base + '/connections/sample')
    .send({ confirm: 'paid-web-test' })
    .expect(403);
  await other
    .put(base + '/settings')
    .send({ ...settings, monthlyLimit: 500 })
    .expect(403);
  expect(mock).not.toHaveBeenCalled();
  const attempts = await Promise.all([decide(), decide()]);
  expect(attempts.map((a) => a.status).sort()).toEqual([200, 409]);
  await vi.waitFor(async () => expect((await read()).status).toBe('completed'));
  expect(mock).toHaveBeenCalledTimes(1);
  expect(await overview()).toMatchObject({
    settings: { used: 50, monthlyLimit: 50 },
    allowance: { extraUsed: 1, pending: [] },
    usage: { estimatedUsd: 0.0582, cachedTokens: 500, incomplete: 0 },
  });
  await decide().expect(409);
});

it('prevents rejected, expired, or superseded requests from spending credits', async () => {
  const { mock, decide, read, url, actor, edit, externalSave } = await fullBudget();
  await decide('decline').expect(200);
  await decide().expect(409);
  expect((await read()).allowanceStatus).toBe('declined');
  await actor
    .post(url)
    .send({ ...edit, revision: (await read()).revision })
    .expect(200);
  await db.update(engineeringReviews).set({ allowanceStatus: 'pending', allowanceMonth: '2020-01' });
  await decide().expect(409);
  await db.execute(sql`update core.engineering_reviews set allowance_month=to_char(now() at time zone 'UTC','YYYY-MM')`);
  await externalSave('The installation changed.');
  await decide().expect(200);
  await vi.waitFor(async () => expect((await db.select().from(engineeringReviews))[0].status).toBe('failed'));
  expect(mock).not.toHaveBeenCalled();
});

it('delays rapid design changes, ignores an identical recheck and saves partial spend when validation fails', async () => {
  const { actor, edit, url, read, save } = await fixture();
  await actor
    .put(base + '/settings')
    .send({ ...setup, monthlyLimit: 50, auto: true })
    .expect(200);
  const mock = vi.fn(async () => provider());
  vi.stubGlobal('fetch', mock);
  await actor.post(url).send(edit).expect(200);
  await vi.waitFor(async () => expect((await read()).status).toBe('completed'));
  await actor
    .post(url)
    .send({ ...edit, revision: (await read()).revision })
    .expect(200);
  const before = (await read()).reviewedAt;
  await save('Wall mount the TV in the den.', 98700);
  await db.update(engineeringReviews).set({ nextCheck: new Date(0) });
  await engineeringTick(db);
  expect(await read()).toMatchObject({ reviewedAt: before, status: 'completed', stale: false });
  expect(mock).toHaveBeenCalledTimes(1);
  for (const scope of ['New depth requirement.', 'The TV will be recessed.']) {
    await save(scope);
    await vi.waitFor(async () => expect(await read()).toMatchObject({ stale: false, status: 'queued' }));
  }
  await engineeringTick(db);
  expect(mock).toHaveBeenCalledTimes(1);
  mock.mockImplementationOnce(async () =>
    Response.json({
      status: 'completed',
      usage: { input_tokens: 300, output_tokens: 20 },
      output: [],
    }),
  );
  await db.update(engineeringReviews).set({ nextCheck: new Date(0) });
  await engineeringTick(db);
  expect((await read()).status).toBe('failed');
  expect(mock).toHaveBeenCalledTimes(2);
  expect((await actor.get(base + '/reviews')).body.usage).toMatchObject({ estimatedUsd: 0.0114, incomplete: 1 });
});
