import { sql } from 'drizzle-orm';
import request from 'supertest';
import { expect, it } from 'vitest';
import { purchaseOrderLines, purchaseOrders } from '@shared/schema';
import { recordManualPayment, voidManualPayment } from '../../server/money/payments';
import { setProposalsContext } from '../../server/proposals';
import { workRelease } from '../../server/projects/accepted-plan';
import { loadJob } from '../../server/purchasing/context';
import { claimOrder, readyOrders } from '../../server/purchasing/orders';
import { isDepositCleared } from '../../server/purchasing/requests';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

it('keeps the accepted BOM, rack draft, technician tasks and purchasing gate in sync without ordering', async () => {
  await resetDb();
  setProposalsContext(undefined);
  const admin = await createUser({ role: 'admin', email: 'handoff@example.test' });
  const session = await loggedIn(admin.email);
  const run = async (command: object) => {
    const { revision } = (await session.get('/api/proposals/workspace').expect(200)).body;
    const res = await session.post('/api/proposals/workspace').send({ command, revision });
    expect(res.status, res.text.slice(0, 200)).toBe(200);
    return res.body.selectedId as string;
  };
  const clientId = await run({ type: 'client.save', client: { name: 'Planning', email: 'plan@example.test' } });
  const opportunityId = await run({ type: 'opportunity.create', clientId, name: 'Equipment plan' });
  const quoteId = await run({ type: 'quote.create', opportunityId });
  await db.execute(sql`insert into proposals.products(id,tenant_id,name,sku,sku_norm,supplier,pricing_status,created_at,updated_at)
    values ('owned','protech','Existing display','TV','tv','Client supplied','verified','today','today')`);
  await run({ type: 'quote.save', quoteId, patch: { lines: [
    { id: 'enclosure', sku: 'RACK-16U', model: 'Panel cabinet', name: '16U floor rack', quantity: 1, laborHours: 1, priceCents: 80000, location: 'Utility' },
    { id: 'gateway', sku: 'UDM-PRO', model: 'Dream Machine Pro', manufacturer: 'Ubiquiti', name: 'UniFi Dream Machine Pro', quantity: 1, laborHours: 1, priceCents: 45000, location: 'Utility' },
    { id: 'owner', sku: 'TV', productId: 'owned', name: 'Existing display', quantity: 1, laborHours: 1, priceCents: 0, location: 'Den' },
    { id: 'allow', sku: 'PARTS', name: 'Extra parts', ruleKey: 'extra_parts', quantity: 1, priceCents: 10000 },
    { id: 'option', name: 'New speaker', quantity: 1, optional: true, selected: false, priceCents: 5000 },
  ] } });
  const expectedFingerprint = (await session.get('/api/proposals/proposals?quoteId=' + quoteId).expect(200)).body.current.fingerprint;
  const published = await session.post('/api/proposals/proposals').send({ quoteId, expectedFingerprint, action: 'present' }).expect(201);
  await session.post('/api/proposals/proposals/' + published.body.publication.id + '/accept')
    .send({ expectedFingerprint, approverName: 'Example', acknowledgeOffline: true, note: 'Confirmed' }).expect(200);
  const [h] = (await db.execute(sql`select * from proposals.job_handoffs where quote_id = ${quoteId}`)).rows;
  const listId = String(h!.materials_project_id), job = String(h!.core_project_id), projectId = String(h!.project_id);
  const tool = async (name: string, args: object) =>
    (await session.post('/api/agent/tools/' + name).send(args).expect(200)).body.result;
  const inspect = async () => (await tool('proposals_handoff', { projectId })).handoff;
  const handoff = await inspect();
  expect(handoff).toMatchObject({ equipmentLines: 3, equipmentReview: { status: 'match' }, planning: {
    technician: { workRelease: 'pending_deposit', tasks: 3 },
    purchasing: { depositCleared: false },
    rack: { status: 'Draft created' },
  } });
  expect(handoff.planning.rack.ids).toHaveLength(1);
  const queue = async () => (await tool('purchasing_queue', { projectId: listId })).items[0];
  const demand = await queue();
  expect(demand.depositCleared).toBe(false);
  expect(demand.demand.map((x: { partNumber: string }) => x.partNumber).sort()).toEqual(['RACK-16U', 'UDM-PRO']);
  expect(await db.select().from(purchaseOrders)).toHaveLength(0);
  const token = (await session.post('/api/admin/tokens').send({ userId: admin.id, name: 'Proposal reader', scopes: ['proposals:read'] }).expect(201)).body.token;
  const limited = await request(app).post('/api/agent/tools/proposals_handoff')
    .set('Authorization', 'Bearer ' + token).send({ projectId }).expect(200);
  expect(limited.body.result.handoff).not.toHaveProperty('planning');
  expect(limited.body.result.handoff).not.toHaveProperty('equipmentReview');
  await session.post('/api/proposals/os/projects/' + projectId + '/handoff').send({}).expect(200);
  expect((await inspect()).planning).toEqual(handoff.planning);

  // Reused manual checklists cannot bypass release. No account of a deposit
  // can authorize work after that payment has been voided.
  await db.execute(sql`update projects.technician_checklists set id = 'manual-plan' where project_id = ${listId}`);
  expect(await workRelease(db, listId)).toBe('pending_deposit');
  const [deposit] = (await db.execute(sql`select id, amount_cents from core.invoice_milestones
    where job_id = ${job} and trigger = 'acceptance' and archived_at is null`)).rows;
  const pay = () => recordManualPayment(db, {
    method: 'check', milestoneId: String(deposit!.id), amountCents: Number(deposit!.amount_cents), userId: admin.id,
  });
  const first = await pay();
  expect((await inspect()).planning.technician.workRelease).toBe('released');
  expect((await queue()).depositCleared).toBe(true);
  // Simulate an approved, unplaced order before the reversal.
  const [order] = await db.insert(purchaseOrders).values({
    projectId: listId, coreProjectId: job, vendor: 'Supplier', poName: 'Pending equipment', status: 'approved',
    shipToLabel: 'Warehouse', paymentNote: '',
  }).returning();
  await db.insert(purchaseOrderLines).values({ orderId: order!.id, itemName: 'Router', quoted: true, quantity: 1 });
  const actor = { key: 'test', name: 'Test' };
  // A legacy approval with no verifiable line remains held, even after settlement.
  expect(await readyOrders(db, actor)).toHaveLength(0);
  await expect(claimOrder(db,order!.id,actor)).rejects.toThrow(/source requests/);
  await voidManualPayment(db, first.id, admin.id, 'Returned check');
  expect((await inspect()).planning.technician.workRelease).toBe('pending_deposit');
  expect(await isDepositCleared(db, { coreProjectId: job })).toBe(false);
  expect(await isDepositCleared(db, { projectId: listId })).toBe(false);
  expect((await loadJob(db, listId))?.depositCleared).toBe(false);
  expect(await readyOrders(db, actor)).toHaveLength(0);
  await expect(claimOrder(db, order!.id, actor)).rejects.toThrow(/deposit/);
  await pay();
  expect((await queue()).depositCleared).toBe(true);
  await expect(claimOrder(db,order!.id,actor)).rejects.toThrow(/source requests/);
});
