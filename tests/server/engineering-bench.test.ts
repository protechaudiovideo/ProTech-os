import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { customers, engineeringSettings, purchaseOrders, purchaseOrderLines } from '@shared/schema';
import type { BenchTask } from '@shared/engineering-tests';
import { environment } from '../../server/engineering/settings';
import { setProposalsContext } from '../../server/proposals';
import { resetEnvCache } from '../../server/env';
import { receiveOrder } from '../../server/purchasing/orders';
import { computeReadiness } from '../../server/lifecycle/readiness';
import { app, db, resetDb, createUser, loggedIn } from './helpers';

beforeEach(async () => {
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

it('keeps even a penny test order internal, rechecks the owner at claim and placement and reconciles units', async () => {
  const { read, create, update, accept, owner } = await fixture();
  await create(false);
  const other = await createUser({ email: 'other@example.test', role: 'admin' });
  const editor = await loggedIn(other.email);
  const cart = {
    action: 'request',
    quantity: 2,
    lineId: 'unit',
    vendor: 'Vendor',
    terms: 'Unopened',
    purpose: 'Verify clearance',
    totalCents: 1,
    returnBy: '2099-12-31',
  };
  const run = async (input: unknown, status = 200, a = editor) => update((await read())[0], input, a).expect(status);
  await run(cart);
  const task = async () => (await read())[0];
  let orderId = (await task()).orders[0].id;
  const order = (decision: string, extra = {}) => ({ action: 'order', orderId, decision, ...extra });
  await run(order('claim'), 403);
  await run(order('approve'), 403);
  const ben = await loggedIn(owner.email);
  await run(order('decline'), 200, ben);
  expect((await task()).resolved).toBe(false);
  await run(cart);
  orderId = (await task()).orders[1].id;
  await run(order('approve'), 200, ben);
  await run(order('claim', { totalCents: 2 }), 400);
  await run(order('claim'));
  await db.update(engineeringSettings).set({ approverId: other.id });
  await run(order('placed', { reference: 'Fake' }), 403);
  await db.update(engineeringSettings).set({ approverId: owner.id });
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
