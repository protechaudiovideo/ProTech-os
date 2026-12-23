import { eq } from 'drizzle-orm';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { saveBusinessRule } from '../../server/rules/store';
import { installationLines } from '../../server/money/installed';
import request from 'supertest';
import { expect, it } from 'vitest';
import { customers, jobLifecycle, projects } from '@shared/schema';
import { items, projects as lists } from '@shared/schema/projects';
import { computeReadiness, lineReadiness, quantityBlockers } from '../../server/lifecycle/readiness';
import { localDate } from '../../server/lifecycle/store';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

it('keeps the extra parts allowance in the estimate and out of physical counts and closeout', async () => {
  await resetDb();
  const admin = await createUser({ role: 'admin', email: 'lead@counts.test' });
  await saveBusinessRule(db, 'proposalPricing', {
    ...DEFAULT_BUSINESS_RULES.proposalPricing, extraPartsLabel: 'Hardware allowance',
  }, admin.id);
  const [job] = await db.insert(projects).values({ name: 'Panel work', dtoolsStage: 'Accepted' }).returning();
  const [list] = await db.insert(lists).values({ name: 'Parts', coreProjectId: job!.id }).returning();
  const projectId = list!.id;
  const labels = ['Extra Parts & Materials', 'Extra parts', '  Hardware   allowance ', 'Extra parts kit for TV'];
  await db.insert(items).values(labels.map(itemName => ({
    projectId, itemName, qtyRequired: 1, lastUpdatedStatus1: 'NextFab',
  })));
  const view = await computeReadiness(db, job!.id);
  expect(view.totals).toMatchObject({ lines: 1, short: 1, toVerify: 1 });
  expect(view.lines.map(l => l.name)).toEqual(['Extra parts kit for TV']);
  expect(view.pullList.flatMap(p => p.items.map(i => i.name))).toEqual(['Extra parts kit for TV']);
  const closeout = await installationLines(db, job!.id);
  expect(closeout.rows.map(r => r.line.item_name)).toEqual(['Extra parts kit for TV']);
  expect(await db.select().from(items).where(eq(items.projectId, projectId))).toHaveLength(4);
});

it('treats an uncounted place or shipment as a verification, and keeps real partial quantities separate', () => {
  for (const status of ['Staples', 'Next Fab', 'Locker', 'VAN', 'on-site', 'On Site', 'Onsite', 'Inventory', 'Received', 'Delivered', 'ordered', 'In Transit', 'Couriered']) {
    expect(lineReadiness({ qty_required: 3, status }), status).toMatchObject({
      verifyQuantity: true, ready: false, short: 3, onHand: 0, inTransit: 0,
    });
  }
  for (const status of ['Customer supplied', 'Customer-provided', 'Provided by client']) {
    expect(lineReadiness({ status, qty_required: 2 }), status).toMatchObject({ verifyQuantity: true, ready: false });
  }
  expect(lineReadiness({ who_supplies_item: 'Customer', qty_required: 2 })).toMatchObject({
    status: 'Client Supplied', verifyQuantity: true, short: 2, onHand: 0,
  });
  const partial = lineReadiness({ item_name: 'Visor', status: 'Onsite', qty_required: 3, qty_staged: 1, in_bin_ready: 'Yes' });
  expect(partial).toMatchObject({ short: 2, onHand: 1, verifyQuantity: false, ready: false });
  expect(quantityBlockers([partial], true).join(' ')).not.toMatch(/not ordered/i);
  expect(lineReadiness({ status: 'Onsite', qty_required: 3, qty_staged: 3 })).toMatchObject({
    short: 0, verifyQuantity: false, ready: true,
  });
  expect(lineReadiness({ status: 'Ordered', qty_required: 3, qty_ordered: 2 })).toMatchObject({
    inTransit: 2, short: 1, verifyQuantity: false, ready: false,
  });
  expect(lineReadiness({ status: 'Client-Supplied', qty_required: 3, qty_staged: 1 })).toMatchObject({
    short: 2, onHand: 1, verifyQuantity: true, ready: false,
  });
  expect(lineReadiness({ status: 'Not Ordered', who_supplies_item: 'Client', qty_required: 1 })).toMatchObject({
    status: 'Client Supplied', short: 1, verifyQuantity: true, ready: false,
  });
});

it('separates location-only lines from delivery and actual shortages on the job, Today’s field plan and both agent transports', async () => {
  await resetDb();
  const owner = await createUser({ role: 'admin', email: 'office@counts.test' });
  const tech = await createUser({ role: 'technician', email: 'crew@counts.test' });
  const office = await loggedIn(owner.email);
  const worker = await loggedIn(tech.email);
  const [client] = await db.insert(customers).values({ displayName: 'Fixture homeowner' }).returning();
  const [job] = await db.insert(projects).values({ customerId: client!.id, name: 'Test equipment', dtoolsStage: 'Accepted' }).returning();
  const jobId = job!.id, date = localDate();
  await db.insert(jobLifecycle).values({ jobId, installStart: date, crewUserIds: [tech.id] });
  const [list] = await db.insert(lists).values({ name: 'Room list', coreProjectId: jobId }).returning();
  const projectId = list!.id;
  const entries = [
    ['Onsite', 37], ['Inventory', 3], ['Client Supplied', 4], ['Staples', 5], ['Ordered', 2], ['In Transit', 3],
  ] as const;
  await db.insert(items).values(entries.flatMap(([status, count]) => Array.from({ length: count }, (_, i) => {
    const partialOrder = status === 'Onsite' && i === 0;
    return {
      projectId, itemName: `Equipment ${status} ${i}`, qtyRequired: partialOrder ? 10 : 1, costPerUnit: '967.42',
      lastUpdatedStatus1: status, qtyOrdered: partialOrder || ['Ordered', 'In Transit'].includes(status) ? 1 : null,
    };
  })));
  const totals = { lines: 54, ready: 0, short: 49, toVerify: 49, inTransit: 5 };
  const summary = await computeReadiness(db, jobId);
  expect(summary).toMatchObject({ totals, ready: false });
  expect(summary.blockers.join(' ')).toContain('Verify quantities on 49 lines');
  expect(summary.blockers.join(' ')).not.toMatch(/not ordered|lines short/i);
  expect(summary.lines.filter(l => l.verifyQuantity)).toHaveLength(49);
  // One of ten ordered is not evidence of how many are already on site.
  const uncertain = summary.lines.find(line => line.required === 10)!;
  expect(uncertain).toMatchObject({ short: 10, onHand: 0, verifyQuantity: true, ready: false });
  const { body: { token: purchasing } } = await office.post('/api/admin/tokens')
    .send({ name: 'Buyer check', userId: owner.id, scopes: ['purchasing:read'] }).expect(201);
  const demand = async () => {
    const res = await request(app).post('/api/agent/tools/purchasing_queue').set('Authorization', 'Bearer ' + purchasing)
      .send({ projectId }).expect(200);
    return res.body.result.items[0].demand;
  };
  expect(await demand()).toEqual([]);
  const [partial] = await db.insert(items).values({ projectId, itemName: 'Missing brackets', qtyRequired: 3,
    lastUpdatedStatus1: 'Onsite', qtyInstalled: 1 }).returning();
  const [provided] = await db.insert(items).values({ projectId, itemName: 'Client bracket', qtyRequired: 2,
    lastUpdatedStatus1: 'Not Ordered', whoSuppliesItem: 'Client', qtyStaged: 1 }).returning();
  const [missing] = await db.insert(items).values({ projectId, itemName: 'Wall plate', qtyRequired: 1, lastUpdatedStatus1: 'Not Ordered' }).returning();
  const combined = { ...totals, lines: 57, short: 52, toVerify: 50 };
  const staff = (await worker.get('/api/lifecycle/jobs/' + jobId + '/readiness').expect(200)).body;
  expect(staff).toMatchObject({ totals: combined, ready: false });
  expect(staff.lines).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: provided!.id, status: 'Client Supplied', short: 1, verifyQuantity: true }),
    expect.objectContaining({ id: partial!.id, short: 2, verifyQuantity: false }),
    expect.objectContaining({ id: missing!.id, short: 1, verifyQuantity: false }),
  ]));
  const { body: { token } } = await office.post('/api/admin/tokens').send({ name: 'Field check', userId: tech.id, scopes: ['crm:read'] }).expect(201);
  const call = async (name: string, args: object) => {
    const { body } = await request(app).post('/mcp').set('Authorization', 'Bearer ' + token)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }).expect(200);
    expect(body.result?.isError ?? false).toBe(false);
    const text = body.result.content[0].text;
    expect(text).not.toMatch(/967\.42|costPerUnit|whoSuppliesItem|supplierPrice/i);
    return JSON.parse(text);
  };
  expect((await call('job_readiness', { jobId })).totals).toEqual(combined);
  const life = await call('job_lifecycle_get', { jobId });
  expect(life.readiness.totals).toEqual(combined);
  expect(life.readiness.notReady.filter((l: {verifyQuantity: boolean}) => l.verifyQuantity)).toHaveLength(50);
  expect(life.readiness.blockers.join(' ')).toContain('Verify quantities on 50 lines');
  expect(life.readiness.blockers.join(' ')).toContain('2 lines short');
  const day = await call('job_my_day', { date });
  expect(day.jobs.find((j: {id: string}) => j.id === jobId).readiness.totals).toEqual(combined);
  const mirrored = await request(app).post('/api/agent/tools/job_readiness').set('Authorization','Bearer ' + token).send({ jobId }).expect(200);
  expect(mirrored.body.result.totals).toEqual(combined);
  await db.update(items).set({ qtyStaged: 2 }).where(eq(items.id, provided!.id));
  const counted = await call('job_readiness', { jobId });
  expect(counted.totals).toEqual({ ...combined, ready: 1, short: 51, toVerify: 49 });
  expect(counted.ready).toBe(false);
  await office.patch('/api/projects/items/' + uncertain.id).send({ qtyStaged: 1 }).expect(200);
  const afterCount = await call('job_readiness', { jobId });
  expect(afterCount.lines.find((line: { id: string }) => line.id === uncertain.id)).toMatchObject({
    short: 9, onHand: 1, verifyQuantity: false, ready: false,
  });
  expect(await demand()).toContainEqual(expect.objectContaining({
    projectItemId: uncertain.id, needed: 9, toOrder: 9,
  }));
});
