import { sql } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import request from 'supertest';
import type { EngineeringReview } from '@shared/engineering';
import { customers, engineeringDecisions, engineeringSettings, inboxItems } from '@shared/schema';
import { environment } from '../../server/engineering/settings';
import { setProposalsContext } from '../../server/proposals';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  setProposalsContext(undefined);
  await resetDb();
});

async function fixture() {
  const owner = await createUser({ email: 'owner@example.test', role: 'admin' });
  const actor = await loggedIn(owner.email);
  await db.insert(engineeringSettings).values({ environment: environment(), approverId: owner.id });
  const [customer] = await db.insert(customers).values({ displayName: 'Park residence' }).returning();
  const {
    body: { quoteId },
  } = await actor.post('/api/proposals/os/proposals').send({ customerId: customer.id, name: 'Den' }).expect(201);
  const path = '/api/proposals/workspace';
  const workspace = async () => (await actor.get(path).expect(200)).body;
  const run = async (command: unknown) =>
    (
      await actor
        .post(path)
        .send({ command, revision: (await workspace()).revision })
        .expect(200)
    ).body.selectedId;
  const lines = [];
  for (const [i, model, description] of [
    [0, 'T75', 'VESA 400 x 300 mm. Weight 45 lb.'],
    [1, 'F20', 'VESA 200 x 200 mm. Rated load 80 lb.'],
    [2, 'F40', 'VESA 400 x 300 mm. Rated load 90 lb.'],
  ] as const) {
    const product = {
      manufacturer: 'Vista',
      name: i ? 'Fixed TV wall mount' : '75 inch TV',
      category: i ? 'TV mounts' : 'TV',
      model,
      sku: model,
      description,
      laborHours: 1,
      priceCents: [200000, 14900, 19900][i],
      costCents: [120000, 9000, 12000][i],
      taxable: true,
      pricingStatus: 'verified',
    };
    const productId = await run({ type: 'product.save', product });
    if (i !== 2)
      lines.push({ ...product, id: 'line' + i, productId, quantity: 1, system: 'Video', location: 'Theater' });
  }
  await run({ type: 'quote.save', quoteId, patch: { lines, scope: 'Wall mount the TV in the theater.' } });
  const url = '/api/proposals/os/engineering/quotes/' + quoteId;
  const read = async (a = actor) => (await a.get(url).expect(200)).body as EngineeringReview;
  const preview = await read();
  await actor.post(url).send({ revision: preview.revision, notes: '', answers: {}, research: false }).expect(200);
  const post = (view: EngineeringReview, action: string, extra = {}, a = actor) =>
    a.post(url + '/corrections').send({ action, token: view.corrections!.token, revision: view.revision, ...extra });
  const quote = async () => (await workspace()).quotes.find((q: { id: string }) => q.id === quoteId);
  const review = await read();
  const payload = { id: review.corrections!.suggestions[0].id, confirmed: true };
  return { read, review, preview, actor, post, payload, quote, quoteId, url, run };
}

it('previews without edits, applies once, rechecks the design and undoes exactly the changed lines', async () => {
  const { quote, preview, review, post, payload, read } = await fixture();
  expect(preview.corrections!.suggestions[0].action).toBe('preview');
  const original = await quote();
  expect(original.lines[1].model).toBe('F20');
  await post(review, 'apply', { id: payload.id }).expect(400);
  await post(review, 'apply', { ...payload, priceCents: 1 }).expect(400);
  const results = await Promise.all([post(review, 'apply', payload), post(review, 'apply', payload)]);
  expect(results.map((r) => r.status).sort(), JSON.stringify(results.map((r) => r.body))).toEqual([200, 409]);
  const changed = await quote();
  expect(changed.lines[1].model).toBe('F40');
  expect(changed.lines[0]).toEqual(original.lines[0]);
  const corrected = await read();
  expect(corrected.result.findings.find((f) => f.title === 'VESA pattern')?.status).toBe('verified');
  expect(corrected.corrections!.undo).toBeDefined();
  await post(corrected, 'undo', { id: corrected.corrections!.undo!.id, confirmed: true }).expect(200);
  expect((await quote()).lines).toEqual(original.lines);
  expect((await read()).corrections!.suggestions).toHaveLength(0);
  expect((await db.select().from(engineeringDecisions)).map((d) => d.action).sort()).toEqual(['apply', 'undo']);
});

it('refuses another administrator and stale decisions, routes to Inbox and applies only the exact owner decision', async () => {
  const { review, read, post, payload, quote } = await fixture();
  await post(review, 'presented').expect(200);
  await post(review, 'apply', payload).expect(409);
  const protectedView = await read();
  const other = await createUser({ email: 'other@example.test', role: 'admin' });
  const editor = await loggedIn(other.email);
  const theirs = await read(editor);
  expect(theirs.corrections).toMatchObject({ owner: false, status: 'protected' });
  await post(theirs, 'apply', payload, editor).expect(403);
  await post(theirs, 'request', { id: payload.id }, editor).expect(200);
  await post(theirs, 'request', { id: payload.id }, editor).expect(409);
  expect((await db.select().from(inboxItems)).map((r) => r.status)).toEqual(['open']);
  await post(protectedView, 'apply', payload).expect(409);
  expect((await quote()).lines[1].model).toBe('F20');
  await post(await read(), 'apply', payload).expect(200);
  expect((await quote()).lines[1].model).toBe('F40');
  expect((await read()).corrections!.undo).toBeUndefined();
  expect((await db.select().from(inboxItems)).map((r) => r.status)).toEqual(['answered']);
});

it('rejects revised catalog prices, edited quotes and attempts from a bot with proposal access', async () => {
  const { review, read, actor, post, payload, url, run, quoteId } = await fixture();
  const bot = await createUser({ email: 'bot@example.test', role: 'project_manager' });
  const token = (
    await actor
      .post('/api/admin/tokens')
      .send({ name: 'Bot', userId: bot.id, scopes: ['proposals:read', 'proposals:write'] })
  ).body.token;
  expect(token).toBeTruthy();
  await request(app)
    .post(url + '/corrections')
    .set('Authorization', 'Bearer ' + token)
    .send({ ...payload, action: 'apply', token: review.corrections!.token, revision: review.revision })
    .expect(403);
  await db.execute(sql`update proposals.products set price_cents=54000 where model='F40'`);
  await post(review, 'apply', payload).expect(409);
  const fresh = await read();
  await run({ type: 'quote.save', quoteId, patch: { title: 'New title' } });
  await post(fresh, 'apply', { ...payload, id: fresh.corrections!.suggestions[0].id }).expect(409);
  expect(await db.select().from(engineeringDecisions)).toHaveLength(0);
});

it('keeps manual evidence private, distinct from verification and tied to this design', async () => {
  const { read, review, post, run, quoteId, quote } = await fixture();
  const id = review.result.findings.find((f) => f.title === 'Hardware and clearance')!.id;
  const evidence = 'The sample plate overlaps the outlet.';
  await post(review, 'manual-test', { id, outcome: 'failed', evidence: 'x' }).expect(400);
  await post(review, 'manual-test', { id, outcome: 'failed', evidence }).expect(200);
  const updated = await read();
  expect(updated.corrections!.history[0].test).toMatchObject({ evidence, current: true, outcome: 'failed' });
  expect(updated.result.findings.find((f) => f.id === id)?.status).toBe('needs_information');
  expect(JSON.stringify(await quote())).not.toContain(evidence);
  await run({ type: 'quote.save', quoteId, patch: { scope: 'Install the TV elsewhere.' } });
  expect((await read()).corrections!.history[0].test?.current).toBe(false);
});

it('holds during a claim and prepares a follow-up without changing a placed order', async () => {
  const { read, post, quoteId, review, payload } = await fixture();
  const { projects, purchaseOrders } = await import('@shared/schema');
  const [job] = await db.insert(projects).values({ name: 'Theater' }).returning();
  await db.execute(
    sql`update proposals.opportunities set core_project_id=${job.id} where id=(select opportunity_id from proposals.quotes where id=${quoteId})`,
  );
  await db.execute(
    sql`insert into projects.projects(id,name,core_project_id) values ('materials','Theater',${job.id})`,
  );
  const [order] = await db
    .insert(purchaseOrders)
    .values({ projectId: 'materials', status: 'claimed', vendor: 'Example', poName: 'PO', shipToLabel: 'Shop' })
    .returning();
  await post(review, 'apply', payload).expect(409);
  expect((await read()).corrections!.status).toBe('uncertain');
  await db.execute(sql`update purchasing.orders set status='placed',placed_at=now() where id=${order.id}`);
  const url = '/api/proposals/os/engineering/quotes/' + quoteId;
  const actor = await loggedIn('owner@example.test');
  await actor
    .post(url)
    .send({ revision: (await read()).revision, notes: '', answers: {}, research: false })
    .expect(200);
  const reviewed = await read();
  expect(reviewed.corrections).toMatchObject({ owner: true, status: 'protected' });
  await post(reviewed, 'apply', { id: reviewed.corrections!.suggestions[0].id, confirmed: true }).expect(200);
  expect((await db.select().from(purchaseOrders)).map((o) => o.status)).toEqual(['placed']);
  expect((await db.select().from(inboxItems)).map((i) => i.body)).toEqual([expect.stringContaining('F20 → Vista F40')]);
});

it('the regular proposal agent cannot edit a protected open copy through its own tool', async () => {
  const { actor, review, post, quoteId, run } = await fixture();
  const bot = await createUser({ email: 'editor@example.test', role: 'project_manager' });
  const token = (
    await actor
      .post('/api/admin/tokens')
      .send({ name: 'Proposal writer', userId: bot.id, scopes: ['proposals:read', 'proposals:write'] })
  ).body.token;
  await post(review, 'presented').expect(200);
  const copyId = await run({ type: 'quote.duplicate', quoteId });
  const workspace = (await actor.get('/api/proposals/workspace')).body;
  const read = await request(app)
    .post('/api/agent/tools/proposals_proposal')
    .set('Authorization', 'Bearer ' + token)
    .send({ quoteId: copyId })
    .expect(200);
  expect(read.body.result.editable).toBe(false);
  const result = await request(app)
    .post('/api/agent/tools/proposals_edit_proposal')
    .set('Authorization', 'Bearer ' + token)
    .send({
      quoteId: copyId,
      summary: 'Unreviewed change',
      revision: workspace.revision,
      requestId: 'edit-protected-copy-01',
    });
  expect(result.status, JSON.stringify(result.body)).toBe(409);
  expect(JSON.stringify(result.body)).toMatch(/owner review|quote_protected/);
  expect((await actor.get('/api/proposals/workspace')).body.quotes).toEqual(workspace.quotes);
});
