import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { apiTokens, calendarBookings, jobLifecycle, projects, purchaseOrderLines, purchaseOrders, userPermissionOverrides } from '@shared/schema';
import { items, projects as lists } from '@shared/schema/projects';
import { easternDate, type TodayView } from '@shared/today';
import { sha256 } from '../../server/lib/crypto';
import { addDays } from '../../server/purchasing/context';
import { loadMaterials, materialBasis } from '../../server/purchasing/fulfillment-data';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const today = easternDate();
const day = (n: number) => addDays(today, n);
let manager: Awaited<ReturnType<typeof loggedIn>>;
let userId: string;
const cardId = 'upcoming-projects';
beforeEach(async () => {
  await resetDb();
  const pm = await createUser({ email: 'planner@example.org', role: 'project_manager' });
  userId = pm.id;
  manager = await loggedIn(pm.email);
});

async function dashboard() {
  const view: TodayView = (await manager.get('/api/today').expect(200)).body;
  const card = view.cards.find(c => c.id === cardId)!;
  expect(card).toBeDefined();
  expect(card.error).toBeFalsy();
  return card.items;
}

async function project(name: string, days: number) {
  const [job] = await db.insert(projects).values({ name }).returning();
  const [list] = await db.insert(lists).values({ name, coreProjectId: job!.id, projectDate: day(days) }).returning();
  return { jobId: job!.id, projectId: list!.id };
}

it('uses the next Eastern schedule day across lists, visits and bookings and respects clears and closed work', async () => {
  expect(await dashboard()).toEqual([]);
  const early = await project('Window', 1);
  const moved = await project('Moved', 8);
  const cleared = await project('Cleared', 2);
  const closed = await project('Closed', 3);
  await db.update(projects).set({ status: 'completed' }).where(eq(projects.id, closed.jobId));
  await db.insert(jobLifecycle).values([
    { jobId: early.jobId, installStart: day(-1), installEnd: day(1) },
    { jobId: moved.jobId, installStart: day(35) },
    { jobId: cleared.jobId, installDateCleared: true },
  ]);
  await db.insert(lists).values([
    { name: 'Unlinked', projectDate: day(4) }, { name: 'Past', projectDate: day(-1) },
    { name: 'No date' }, { name: 'Closed list', projectDate: day(1), status: 'Archived' },
    { name: 'Sibling', projectDate: day(7), coreProjectId: moved.jobId },
  ]);
  const [job] = await db.insert(projects).values({ name: 'Booking' }).returning();
  const booking = { projectId: job!.id, title: 'Fixture', description: '', eventType: 'project',
    startsAt: new Date(day(8) + 'T01:00:00Z'), endsAt: new Date(day(8) + 'T02:00:00Z') };
  await db.insert(calendarBookings).values([booking, { ...booking, status: 'cancelled', startsAt: new Date(day(2) + 'T14:00:00Z') }]);
  await db.execute(sql`insert into core.field_visits(job_id,room,phase,visit_date,cancelled_at,room_key,plan,fingerprint)
    values(${moved.jobId},'Hall','install',${day(20)},null,'hall','{"materials":[]}', 'test'),
      (${moved.jobId},'Patio','install',${day(4)},now(),'patio','{"materials":[]}', 'test')`);
  const rows = await dashboard();
  expect(rows.map(r => [r.title,r.subtitle])).toEqual([['Window',today],['Unlinked',day(4)],['Booking',day(7)],['Moved',day(20)]]);
  expect(rows[1]?.equipment?.projectId).toBeTruthy();
  expect(rows[2]?.equipment).toMatchObject({ note:'No materials list linked.', status:'overdue' });
  expect(rows[3]?.equipment?.lists).toHaveLength(2);
});

it('keeps requests, partial orders, carrier scans, usable counts and staged quantities separate', async () => {
  const { projectId } = await project('Speaker package', 10);
  const [part] = await db.insert(items).values([
    { projectId, itemName: 'Speaker', qtyRequired: 4, qtyFromLocker: 1, qtyStaged: 1, inBinReady: 'Yes', costPerUnit: '918.22' },
    { projectId, itemName: 'Owner TV', whoSuppliesItem: 'Client', qtyRequired: 1 },
    { projectId, itemName: 'Extra parts and materials', qtyRequired: 1 },
    { projectId, itemName: '[Add part]', qtyRequired: 1 },
    { projectId, itemName: 'Wire ties', itemType: 'Sundries', qtyRequired: 1 },
    { projectId, itemName: 'Dropped', qtyRequired: 0 },
    { projectId, itemName: 'Returned', qtyRequired: 1, lastUpdatedStatus1: 'Returned' },
  ]).returning();
  const [order] = await db.insert(purchaseOrders).values({ projectId, vendor: 'Test', poName: 'Fixture', shipToLabel: 'Shop' }).returning();
  await db.insert(purchaseOrderLines).values({ projectItemId: part!.id, orderId: order!.id, itemName: 'Speaker', quantity: 3 });
  const current = async () => (await dashboard())[0]!.equipment!;
  const stages = async () => (await current()).steps.map(s => s.state);
  expect((await current()).steps.map(s => [s.total,s.complete])).toEqual([[2,2],[1,0],[1,0],[1,0]]);
  expect(await stages()).toEqual(['complete','overdue','waiting','waiting']);
  await db.update(purchaseOrders).set({ status: 'placed' });
  await db.update(purchaseOrderLines).set({ placedQuantity: 2 });
  expect((await current()).steps[1]?.state).toBe('overdue');
  await db.update(purchaseOrderLines).set({ placedQuantity: 3, receivedQuantity: 3 });
  await db.update(items).set({ lastUpdatedStatus1: 'Staples', qtyOrdered: 3 }).where(eq(items.id, part!.id));
  expect(await stages()).toEqual(['complete','complete','waiting','waiting']);
  await db.delete(purchaseOrders);
  await db.update(items).set({ qtyFromLocker: 4, qtyOrdered: 0 }).where(eq(items.id, part!.id));
  expect(await stages()).toEqual(['complete','complete','complete','waiting']);
  await db.update(items).set({ qtyStaged: null }).where(eq(items.id, part!.id));
  expect((await current()).status).toBe('complete');
  expect(JSON.stringify(await current())).not.toMatch(/918\.22|cost|price/i);
});

it('takes the earlier room deadline, checks physical custody and blocks an invalid bench result', async () => {
  const { projectId } = await project('Rack', 20);
  const [part] = await db.insert(items).values({ projectId, itemName: 'Amp', qtyRequired: 1, inBinReady: 'Yes' }).returning();
  const [material] = await loadMaterials(db, { projectId });
  const [room] = (await db.execute<{ id: string }>(sql`
    insert into purchasing.room_requirements(project_id,item_id,room,phase,quantity,basis,lead_days,shipping_days,bench_required)
    values(${projectId},${part!.id},'Hall','install',1,${materialBasis(material!, null).fingerprint},20,3,true) returning id`)).rows;
  const current = async () => (await dashboard())[0]!.equipment!;
  expect((await current()).steps[1]).toMatchObject({ deadline: day(-3), state: 'overdue' });
  await db.execute(sql`insert into purchasing.custody(requirement_id,quantity,state) values(${room!.id},1,'reserved')`);
  expect((await current()).steps.map(s => s.state)).toEqual(['complete','complete','waiting','waiting']);
  await db.execute(sql`update purchasing.custody set state='staged',bench_passed=false`);
  expect((await current()).steps[3]?.complete).toBe(0);
  await db.execute(sql`update purchasing.custody set bench_passed=true`);
  expect((await current()).status).toBe('complete');
});

it('checks every open deadline, refreshes after a save and limits Today and the agent mirror by role and scope', async () => {
  const { jobId, projectId } = await project('Future', 30);
  await db.insert(items).values({ projectId, itemName: 'Camera', qtyRequired: 2 });
  const input = { jobId, accounted: null, ordered: today, processed: null, staged: null, revision: 0 };
  const current = async () => (await dashboard())[0]!.equipment!;
  expect((await current()).status).toBe('waiting');
  await manager.post('/api/today/equipment-deadlines').send(input).expect(200);
  expect(await current()).toMatchObject({ status:'due', revision:1, overrides: { ordered:today } });
  await manager.post('/api/today/equipment-deadlines').send({ ...input, staged: day(-1), revision: 1 }).expect(200);
  expect((await current()).status).toBe('overdue');
  const call = async (id: string, scopes: string[], status: number) => {
    const token = 'ptos_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
    await db.insert(apiTokens).values({ userId:id, name:'Read', tokenHash:sha256(token), tokenPrefix:token.slice(0,12), scopes });
    return request(app).post('/api/agent/tools/core_today').set('Authorization','Bearer ' + token).send({ cards:[cardId] }).expect(status);
  };
  const scopes = ['core:read','projects:read','crm:read'];
  const response = await call(userId,scopes,200);
  expect(response.body.result.cards[0].items[0].equipment).toMatchObject({ status:'overdue', revision:2, canEdit:false, canStage:false });
  await call(userId,scopes.slice(0,2),403);
  const tech = await createUser({ email:'crew@example.org', role:'technician' });
  await call(tech.id,scopes,403);
  await db.insert(userPermissionOverrides).values({ userId, module:'crm', level:'none' });
  expect((await manager.get('/api/today').expect(200)).body.cards.map((c: { id: string }) => c.id)).not.toContain(cardId);
});
