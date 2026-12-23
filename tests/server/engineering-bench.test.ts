import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import {
  auditLog,
  customers,
  engineeringSettings,
  inboxItems,
  notifications,
  purchaseOrders,
  purchaseOrderLines,
  users,
} from '@shared/schema';
import type { BenchTask } from '@shared/engineering-tests';
import { environment } from '../../server/engineering/settings';
import { setProposalsContext } from '../../server/proposals';
import { resetEnvCache } from '../../server/env';
import { receiveOrder } from '../../server/purchasing/orders';
import { computeReadiness } from '../../server/lifecycle/readiness';
import { app, db, resetDb, createUser, loggedIn } from './helpers';

beforeEach(async () => {
  vi.stubEnv('PROTECH_OWNER_USER_ID', undefined);
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 4).toString('base64'));
  vi.stubEnv('APP_URL', 'https://os.example.test');
  resetEnvCache();
  setProposalsContext(undefined);
  await resetDb();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

const base = '/api/engineering/tests';
const result = (outcome = 'passed') => ({
  action: 'result',
  outcome,
  conditions: 'Firmware 1.2, test rig',
  observations: ['Backplate aligned'],
});
async function fixture(audio = false) {
  const owner = await createUser({ email: 'owner@example.test', role: 'admin' });
  const actor = await loggedIn(owner.email);
  await db.insert(engineeringSettings).values({ environment: environment(), approverId: owner.id });
  const [c] = await db
    .insert(customers)
    .values({ displayName: 'Example Home', email: 'client@example.test' })
    .returning();
  const {
    body: { quoteId },
  } = await actor.post('/api/proposals/os/proposals').send({ customerId: c.id, name: 'Den' }).expect(201);
  const save = async (command: unknown) =>
    actor
      .post('/api/proposals/workspace')
      .send({ command, revision: (await actor.get('/api/proposals/workspace').expect(200)).body.revision })
      .expect(200);
  const line = {
    id: 'unit',
    quantity: 2,
    name: audio ? 'Episode Lynk' : 'Wall mount',
    category: audio ? 'Audio' : 'Mount',
    system: audio ? 'Audio' : 'Video',
    manufacturer: audio ? 'Episode' : 'Fixture',
    model: audio ? 'EA-300-LYNK' : 'A12',
    location: 'Den',
    priceCents: 22000,
    costCents: 10000,
    laborHours: 1,
  };
  await save({
    type: 'quote.save',
    quoteId,
    patch: {
      lines: [line],
      scope: audio ? 'Play Control4 whole house audio wirelessly in the Den.' : 'Attach in the Den.',
    },
  });
  await actor
    .post('/api/proposals/os/quotes/' + quoteId + '/apply-rules')
    .send({})
    .expect(200);
  const review = '/api/proposals/os/engineering/quotes/' + quoteId;
  const create = async (critical: boolean) => {
    const quoteRevision = (await actor.get(review).expect(200)).body.context.quoteRevision;
    await actor
      .post(base)
      .send({
        quoteId,
        quoteRevision,
        title: 'Verify fit',
        critical,
        lineIds: ['unit'],
        steps: [{ action: 'Fit the panel', expected: 'Backplate aligns' }],
      })
      .expect(201);
  };
  const read = async (s = '?quoteId=' + quoteId, a = actor): Promise<BenchTask[]> =>
    (await a.get(base + s).expect(200)).body.tasks;
  const update = (task: BenchTask, input: unknown, a = actor) =>
    a.post(base + '/' + task.id).send({ revision: task.revision, input });
  const link = '/api/client-portal/proposals/' + quoteId + '/link';
  const accept = async () => {
    const path = '/api/proposals/proposals';
    const expectedFingerprint = (await actor.get(path + '?quoteId=' + quoteId).expect(200)).body.current.fingerprint;
    const {
      body: { publication },
    } = await actor.post(path).send({ quoteId, expectedFingerprint, action: 'present' }).expect(201);
    await actor
      .post(path + '/' + publication.id + '/accept')
      .send({ expectedFingerprint, acknowledgeOffline: true, approverName: 'Client Test', note: 'Approved by phone' })
      .expect(200);
    const {
      rows: [job],
    } = await db.execute<{ id: string; item: string; list: string }>(
      sql`select h.core_project_id as id,l.item_id as item,h.materials_project_id as list from proposals.job_handoffs h join core.engineering_material_links l using(quote_id) where h.quote_id=${quoteId}`,
    );
    expect(job).toBeDefined();
    return job;
  };
  return { actor, owner, quoteId, read, review, create, update, link, save, accept, line };
}

it('generates stable proposal-linked tests for the intended Control4 signal path and blocks presentation, including copies', async () => {
  const { actor, quoteId, read, review, link, save } = await fixture(true);
  const check = async () => {
    const {
      body: { revision },
    } = await actor.get(review).expect(200);
    await actor.post(review).send({ revision, notes: '', answers: {}, research: false }).expect(200);
  };
  await check();
  await check();
  const tasks = await read();
  expect(tasks.filter((t) => t.title === 'Source selection')).toHaveLength(1);
  expect(tasks.find((t) => t.title === 'Audio transport')).toMatchObject({
    critical: true,
    resolved: false,
    steps: [{ expected: expect.stringContaining('remote amplifier') }],
  });
  await actor.post(link).send({}).expect(409);
  const copy = (await save({ type: 'quote.duplicate', quoteId })).body.selectedId;
  expect((await read('?quoteId=' + copy)).length).toBe(tasks.length);
  await actor
    .post('/api/client-portal/proposals/' + copy + '/link')
    .send({})
    .expect(409);
});

it('blocks existing client links after a failed retest, preserves attempts and prevents stale writes', async () => {
  const { actor, read, create, update, link } = await fixture();
  await create(true);
  const [task] = await read();
  await actor.post(link).send({}).expect(409);
  await update(task, result()).expect(200);
  await update(task, result()).expect(409);
  const {
    body: { url },
  } = await actor.post(link).send({}).expect(200);
  const path = '/api/public' + new URL(url).pathname;
  await request(app).get(path).expect(200);
  await update((await read())[0], result('failed')).expect(200);
  expect((await read())[0].history).toHaveLength(2);
  const hidden = await request(app).get(path).expect(409);
  expect(JSON.stringify(hidden.body)).not.toContain('Backplate');
  await request(app)
    .post(path + '/accept')
    .send({ signerName: 'Example Person' })
    .expect(409);
});

it('assigns a technician, activates once on full cumulative actual receipt and reopens a job after partial results', async () => {
  const { read, create, update, accept } = await fixture();
  await create(false);
  const tech = await createUser({ role: 'technician', email: 'tech@example.test' });
  const tester = await loggedIn(tech.email);
  const [task] = await read();
  await update(task, { action: 'assign', assignee: tech.id }).expect(200);
  const job = await accept();
  const [order] = await db
    .insert(purchaseOrders)
    .values({ poName: 'Fixture', shipToLabel: 'NextFab', vendor: 'Test', status: 'placed', projectId: job.list })
    .returning();
  const [line] = await db
    .insert(purchaseOrderLines)
    .values({ orderId: order.id, itemName: 'Wall mount', projectItemId: job.item, quantity: 2 })
    .returning();
  const receive = (quantity: number) =>
    receiveOrder(db, order.id, [{ lineId: line.id, quantity }], { kind: 'person', name: 'Tester' });
  await receive(1);
  await receive(1);
  expect((await read())[0].activeAt).toBeNull();
  await update((await read())[0], result(), tester).expect(409);
  await receive(2);
  const mine = await read('?mine=true', tester);
  expect(mine).toHaveLength(1);
  expect(mine[0].activeAt).toBeTruthy();
  expect(mine[0].orders).toEqual([]);
  await update(mine[0], result(), tester).expect(200);
  expect((await computeReadiness(db, job.id)).blockers.join(' ')).not.toContain('Engineering');
  await update((await read())[0], result('partial'), tester).expect(200);
  expect((await computeReadiness(db, job.id)).blockers.join(' ')).toContain('Engineering · Verify fit · partial');
  expect((await read('?materialsId=' + job.list))[0].outcome).toBe('partial');
});

const testCart = {
  action: 'request',
  quantity: 2,
  lineId: 'unit',
  vendor: 'Private Supply',
  terms: 'Unopened',
  purpose: 'Verify clearance',
  totalCents: 1,
  returnBy: '2099-12-31',
};

it('separates the signed-in company owner from the administrator managing Engineering research', async () => {
  const { actor: research, quoteId, owner: approver, read, create, update } = await fixture();
  await create(false);
  const company = await createUser({ email: 'company@example.test', role: 'admin' });
  const owner = await loggedIn(company.email);
  vi.stubEnv('PROTECH_OWNER_USER_ID', company.id);
  await db.update(engineeringSettings).set({ monthlyLimit: 18 });
  const original = await db.select().from(engineeringSettings);
  await update((await read())[0], testCart).expect(200);
  const [task] = await read();
  const orderId = task.orders[0].id;
  const approve = { action: 'order', orderId, decision: 'approve' };
  await update(task, approve, research).expect(403);
  await update(task, { ...approve, decision: 'decline' }, research).expect(403);
  const view = base + '?quoteId=' + quoteId;
  expect((await research.get(view).expect(200)).body).toMatchObject({
    owner: true,
    purchaseOwner: false,
    buyer: true,
  });
  expect((await owner.get(view).expect(200)).body).toMatchObject({
    owner: false,
    purchaseOwner: true,
    buyer: true,
  });
  const notices = () => db.select().from(notifications).where(eq(notifications.kind, 'engineering.test'));
  expect(await notices()).toMatchObject([{ userId: company.id }]);
  await update(task, approve, owner).expect(200);
  const [approved] = await read();
  expect(approved.orders[0]).toMatchObject({ status: 'approved', approvedBy: company.id });
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'engineering.test.order'))).toMatchObject([
    { actorUserId: company.id, after: { orderId, decision: 'approve' } },
  ]);
  await update(approved, { ...approve, decision: 'claim' }, research).expect(200);
  const [claimed] = await read();
  const placed = { ...approve, decision: 'placed', reference: 'Private receipt' };
  await update(claimed, placed, owner).expect(403);
  await update(claimed, placed, research).expect(200);
  vi.stubEnv('PROTECH_OWNER_USER_ID', 'unresolved');
  await update((await read())[0], { ...approve, decision: 'received', quantity: 2 }, research).expect(200);
  await update((await read())[0], result('failed'), research).expect(200);
  expect((await notices()).map((n) => n.userId)).toContain(approver.id);
  expect((await read())[0].orders[0]).toMatchObject({
    status: 'received',
    approvedBy: company.id,
    placedRef: 'Private receipt',
  });
  expect(await db.select().from(engineeringSettings)).toEqual(original);
  expect(await db.select().from(purchaseOrders)).toHaveLength(0);
});

it('holds ambiguous, inactive, unaccepted or changed ownership without overwriting the original cart', async () => {
  const { owner, read, update, create } = await fixture();
  await create(false);
  const alternate = await createUser({ role: 'admin', email: 'alternate@example.test' });
  const other = await loggedIn(alternate.email);
  const pm = await loggedIn((await createUser({ role: 'project_manager', email: 'buyer@example.test' })).email);
  const [initial] = await read();
  await update(initial, testCart, pm).expect(409);
  vi.stubEnv('PROTECH_OWNER_USER_ID', 'malformed');
  await update(initial, testCart, pm).expect(409);
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner.id);
  await db.update(engineeringSettings).set({ approverId: null });
  await update(initial, testCart, pm).expect(409);
  expect(await db.select().from(inboxItems).where(eq(inboxItems.handler, 'engineering.purchase'))).toHaveLength(0);
  await db.update(engineeringSettings).set({ approverId: alternate.id });
  await update(initial, testCart, pm).expect(200);
  const [requested] = await read();
  const orderId = requested.orders[0].id;
  const decision = (decision: string) => ({ action: 'order', orderId, decision });
  vi.stubEnv('PROTECH_OWNER_USER_ID', undefined);
  await update(requested, decision('approve')).expect(403);
  await update(requested, decision('decline'), other).expect(403);
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner.id);
  await update(requested, decision('approve'), pm).expect(403);
  await update(requested, decision('approve')).expect(200);
  const [approved] = await read();
  for (const state of [
    { isActive: false },
    { isActive: true, authMethod: 'password' as const, inviteAcceptedAt: null },
  ]) {
    await db.update(users).set(state).where(eq(users.id, owner.id));
    await update(approved, decision('claim'), pm).expect(403);
    expect((await read(undefined, pm))[0].orders[0].approvalHold).toMatch(/confirm the active company owner/i);
  }
  await db.update(users).set({ authMethod: null }).where(eq(users.id, owner.id));
  vi.stubEnv('PROTECH_OWNER_USER_ID', alternate.id);
  await update(approved, decision('claim'), pm).expect(403);
  const [held] = await read(undefined, pm);
  expect(held.orders[0].approvalHold).toMatch(/current company owner did not approve/i);
  expect(held.revision).toBe(approved.revision);
  expect(held.history).toEqual(approved.history);
  await update(approved, decision('decline')).expect(403);
  await update(approved, decision('decline'), other).expect(200);
  await update((await read())[0], testCart, pm).expect(200);
  const [fresh] = await read();
  expect(fresh.orders).toMatchObject([
    { id: orderId, approvedBy: owner.id, status: 'declined' },
    { status: 'requested' },
  ]);
  expect(fresh.orders[1].approvedBy).toBeUndefined();
  expect(fresh.orders[1].id).not.toEqual(orderId);
});

it('reports scoped test purchase holds through MCP without exposing carts or accepting an Inbox decision', async () => {
  const { actor, owner, create, update, read, quoteId } = await fixture();
  const name = 'proposals_test_purchases';
  const mint = async (scopes: string[], userId = owner.id) =>
    'Bearer ' +
    (await actor.post('/api/admin/tokens').send({ name: 'Test purchase review', scopes, userId }).expect(201)).body
      .token;
  const scopes = ['proposals:write', 'purchasing:read', 'missioncontrol:write'];
  const bearer = await mint(scopes);
  const rpc = (token: string, method: string, params = {}) =>
    request(app)
      .post('/mcp')
      .set('Authorization', token)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method, params });
  const tool = async (token: string) =>
    (await rpc(token, 'tools/list').expect(200)).body.result.tools.find((t: { name: string }) => t.name === name);
  const call = (token: string, data: object = { quoteId }) =>
    request(app)
      .post('/api/agent/tools/' + name)
      .set('Authorization', token)
      .send(data);
  const tech = await createUser({ role: 'technician', email: 'tech@example.test' });
  const pm = await createUser({ role: 'project_manager', email: 'buyer@example.test' });
  const buyer = await mint(scopes, pm.id);
  expect(await tool(bearer)).toMatchObject({
    annotations: { readOnlyHint: true },
    inputSchema: { additionalProperties: false },
  });
  for (const token of [
    await mint(['proposals:write']),
    await mint(['proposals:read', 'purchasing:read']),
    await mint(scopes, tech.id),
  ]) {
    expect(await tool(token)).toBeUndefined();
    await call(token).expect(403);
  }
  await call(bearer, { quoteId, decision: 'approve' }).expect(400);
  await call(bearer, { quoteId: 'unknown' }).expect(404);
  expect((await call(bearer).expect(200)).body.result).toMatchObject({ counts: { requested: 0 }, held: 0 });
  await create(false);
  await update((await read())[0], testCart).expect(200);
  const [task] = await read();
  const input = { action: 'order', orderId: task.orders[0].id, decision: 'approve' };
  const [item] = await db.select().from(inboxItems).where(eq(inboxItems.handler, 'engineering.purchase'));
  const bot = (path: string) => request(app).post(path).set('Authorization', bearer);
  await bot(base + '/' + task.id)
    .send({ revision: task.revision, input })
    .expect(403);
  await bot('/api/agent/tools/inbox_answer').send({ id: item.id, answer: 'approve' }).expect(403);
  await actor
    .post('/api/inbox/' + item.id + '/answer')
    .send({ answer: 'approve' })
    .expect(403);
  await actor
    .post('/api/missioncontrol/answer')
    .send({ question_id: 'inbox:' + item.id, answer: 'approve' })
    .expect(403);
  expect((await actor.get('/api/inbox/' + item.id).expect(200)).body.status).toBe('open');
  expect((await call(buyer).expect(200)).body.result).toMatchObject({ counts: { requested: 1 }, held: 0 });
  await update(task, input).expect(200);
  const [approved] = await read();
  vi.stubEnv('PROTECH_OWNER_USER_ID', pm.id);
  const response = (await call(buyer).expect(200)).body.result;
  expect(response).toMatchObject({
    counts: { approved: 1 },
    held: 1,
    reasons: [expect.stringMatching(/active company owner/)],
  });
  const mcp = (await rpc(bearer, 'tools/call', { name, arguments: { quoteId } }).expect(200)).body.result;
  expect(JSON.parse(mcp.content[0].text)).toEqual(response);
  for (const value of [
    'Private Supply',
    'Verify clearance',
    'Unopened',
    'totalCents',
    owner.id,
    task.id,
    input.orderId,
  ])
    expect(mcp.content[0].text).not.toContain(value);
  expect((await read())[0].revision).toBe(approved.revision);
  expect(await db.select().from(purchaseOrders)).toHaveLength(0);
});

it('keeps even a penny test order internal, rechecks the owner at claim and placement and reconciles units', async () => {
  const { read, create, update, accept, owner } = await fixture();
  await create(false);
  const other = await createUser({ email: 'other@example.test', role: 'admin' });
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner.id);
  const editor = await loggedIn(other.email);
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner.id);
  const run = async (input: unknown, status = 200, a = editor) =>
    update((await read())[0], input, a).expect(status);
  await run(testCart);
  const task = async () => (await read())[0];
  let orderId = (await task()).orders[0].id;
  const order = (decision: string, extra = {}) => ({ action: 'order', orderId, decision, ...extra });
  await run(order('claim'), 403);
  await run(order('approve'), 403);
  const ben = await loggedIn(owner.email);
  await run(order('decline'), 200, ben);
  expect((await task()).resolved).toBe(false);
  await run(testCart);
  orderId = (await task()).orders[1].id;
  await run(order('approve'), 200, ben);
  await run(order('claim', { totalCents: 2 }), 400);
  await run(order('claim'));
  vi.stubEnv('PROTECH_OWNER_USER_ID', other.id);
  await run(order('placed', { reference: 'Fake' }), 403);
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner.id);
  await run(order('placed', { reference: 'Fake' }));
  await run(order('received', { quantity: 1 }));
  await run(order('received', { quantity: 1 }), 409);
  expect((await task()).activeAt).toBeNull();
  await run(order('received', { quantity: 2 }));
  expect((await task()).activeAt).toBeTruthy();
  await run(result());
  const job = await accept();
  const [first, second] = (await task()).units;
  await run({ action: 'dispose', unitId: first.id, disposition: 'returned', destination: 'Return receipt' });
  await run({ action: 'dispose', unitId: second.id, disposition: 'allocated', destination: job.item }, 200, ben);
  expect((await task()).orders[1].status).toBe('closed');
  expect((await db.execute(sql`select qty_from_locker from projects.items where id=${job.item}`)).rows).toEqual([
    { qty_from_locker: 1 },
  ]);
  expect(await db.select().from(purchaseOrders)).toHaveLength(0);
});

it('does not spend stock promised to another project, and puts checked out units back exactly once', async () => {
  const { read, create, update } = await fixture();
  await db.execute(sql`insert into inventory.locations(id,name) values ('stock','Warehouse'),('jobs','Projects')`);
  await db.execute(
    sql`insert into inventory.folders(id,location_id,name) values ('s','stock','Stock'),('j','jobs','Reserved')`,
  );
  await db.execute(
    sql`insert into inventory.items(id,folder_id,name,category,quantity,barcode) values ('one','s','Wall mount','equipment',2,'A12'),('elsewhere','j','Wall mount','equipment',3,'A12')`,
  );
  await db.execute(sql`insert into projects.projects(id,name) values ('other','Other job')`);
  await db.execute(
    sql`insert into projects.items(id,project_id,item_name,model_part_sku,qty_required,last_updated_status_1) values ('promised','other','Wall mount','A12',1,'Inventory')`,
  );
  await create(false);
  const [task] = await read();
  expect(task.availability[0].stock).toEqual([expect.objectContaining({ id: 'one', free: 1 })]);
  const reserve = { action: 'reserve', lineId: 'unit', source: 'stock', reference: 'one', quantity: 1 };
  await update(task, { ...reserve, reference: 'elsewhere' }).expect(409);
  await update(task, { ...reserve, quantity: 2 }).expect(409);
  await update(task, reserve).expect(200);
  const [held] = await read();
  expect(held.activeAt).toBeNull();
  await update(held, { ...reserve, source: 'loaner', reference: 'Demo 2' }).expect(200);
  const [ready] = await read();
  expect(ready.activeAt).toBeTruthy();
  const dispose = { action: 'dispose', unitId: ready.units[0].id, disposition: 'stock', destination: 'one' };
  await update(ready, dispose).expect(200);
  await update((await read())[0], dispose).expect(409);
  await update((await read())[0], result()).expect(409);
  expect((await db.execute(sql`select quantity from inventory.items where id='one'`)).rows).toEqual([{ quantity: 2 }]);
});

it('invalidates passes on changed equipment and requires the owner to attest to an actual redesign', async () => {
  const { read, create, update, save, line, quoteId, actor, link } = await fixture();
  await create(true);
  const redesign = { action: 'redesign', note: 'Different mounting method verified on site.' };
  await update((await read())[0], redesign).expect(409);
  await update((await read())[0], result()).expect(200);
  await save({ type: 'quote.save', quoteId, patch: { lines: [{ ...line, model: 'B34' }] } });
  const [changed] = await read();
  expect(changed).toMatchObject({ stale: true, resolved: false });
  await actor.post(link).send({}).expect(409);
  const other = await loggedIn((await createUser({ email: 'other@example.test', role: 'admin' })).email);
  await update(changed, redesign, other).expect(403);
  await update(changed, redesign).expect(200);
  expect((await read())[0].resolved).toBe(true);
});

it('shows a signal-path pass only for the tested intent and only until a failed retest', async () => {
  const { actor, review, read, update } = await fixture(true);
  const check = async (notes: string) => {
    const {
      body: { revision },
    } = await actor.get(review).expect(200);
    await actor.post(review).send({ revision, notes, answers: {}, research: false }).expect(200);
  };
  const state = async () =>
    (await actor.get(review).expect(200)).body.result.findings.find(
      (f: { title: string }) => f.title === 'Audio transport',
    ).status;
  const task = async () => (await read()).find((t) => t.title === 'Audio transport')!;
  await check('');
  await update(await task(), result()).expect(200);
  expect(await state()).toBe('verified');
  await update(await task(), result('failed')).expect(200);
  expect(await state()).toBe('testing_required');
  await update(await task(), result()).expect(200);
  await check('Wireless audio from Control4 in two zones.');
  expect(await state()).toBe('testing_required');
});
