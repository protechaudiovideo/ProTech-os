import { eq, sql } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { automationFirings, inboxItems, jobLifecycle, notifications, projects, purchaseOrders } from '@shared/schema';
import { items, projects as lists } from '@shared/schema/projects';
import { runTimingReminders } from '../../server/automations/timing';
import { computeReadiness } from '../../server/lifecycle/readiness';
import { addDays, localDate } from '../../server/lifecycle/store';
import { loadMaterials, materialBasis } from '../../server/purchasing/fulfillment-data';
import { createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

async function job() {
  const owner = await createUser({ role: 'admin', email: 'timing@fixture.test' });
  const [project] = await db.insert(projects).values({ name: 'Room checks' }).returning();
  const jobId = project!.id;
  const install = addDays(localDate(), 8);
  await db.insert(jobLifecycle).values({ jobId, installStart: install }).returning();
  const [list] = await db.insert(lists).values({ name: 'Room materials', coreProjectId: jobId }).returning();
  const run = async (days: number) => (await runTimingReminders(db, addDays(install, -days))).fired;
  return { owner, jobId, projectId: list!.id, install, run };
}

it('keeps uncertain quantities visible for the install without asking anyone to order or treating them as shipments', async () => {
  const { owner, jobId, projectId, install, run } = await job();
  await db.insert(items).values([
    { projectId, itemName: 'Held amplifier', qtyRequired: 1, lastUpdatedStatus1: 'Staples', costPerUnit: '927.35' },
    { projectId, itemName: 'Owner mount', qtyRequired: 1, whoSuppliesItem: 'Client' },
    { projectId, itemName: 'Extra Parts & Materials', qtyRequired: 1 },
    { projectId, itemName: 'Reserved switch', qtyRequired: 1 },
    { projectId, itemName: 'Received receiver', qtyRequired: 1 },
    { projectId, itemName: 'Bench controller', qtyRequired: 1 },
    { projectId, itemName: 'Site courier', qtyRequired: 1 },
  ]);
  const states = new Map([
    ['Reserved switch', 'reserved'],
    ['Received receiver', 'received'],
    ['Bench controller', 'usable'],
    ['Site courier', ''],
  ]);
  for (const m of await loadMaterials(db, { projectId })) {
    const state = states.get(m.item);
    if (state == null) continue;
    const courier = state
      ? null
      : JSON.stringify({ eta: install, receiver: 'Fixture receiver', fallback: 'Private depot pickup' });
    const [room] = (
      await db.execute<{ id: string }>(sql`
      insert into purchasing.room_requirements(project_id,item_id,room,phase,quantity,basis,bench_required,courier)
      values(${projectId},${m.itemId},'Hall','install',1,${materialBasis(m, null).fingerprint},${state === 'usable'},${courier}::jsonb) returning id`)
    ).rows;
    if (state)
      await db.execute(
        sql`insert into purchasing.custody(requirement_id,quantity,state) values(${room!.id},1,${state})`,
      );
  }
  const readiness = await computeReadiness(db, jobId);
  expect(readiness.lines.find((l) => l.name === 'Held amplifier')).toMatchObject({
    onHand: 0,
    staged: false,
    ready: false,
  });
  expect(readiness.lines.find((l) => l.name === 'Bench controller')?.hold).toMatch(/bench/i);
  expect((await run(4)).courier_check).toBe(0);
  expect((await run(2)).recheck).toBe(0);
  expect(await run(1)).toEqual({ courier_check: 0, recheck: 0, missing_tomorrow: 1 });
  expect((await run(1)).missing_tomorrow).toBe(0);
  const [item] = await db.select().from(inboxItems);
  expect(item?.title).toBe('Verify equipment for tomorrow: Room checks (6 lines)');
  const office = await loggedIn(owner.email);
  const result = (await office.post('/api/agent/tools/inbox_get').send({ id: item!.id }).expect(200)).body.result;
  for (const name of ['Held amplifier', 'Owner mount', ...states.keys()]) expect(result.body).toContain('1 × ' + name);
  expect(result.body).not.toMatch(/927\.35|private depot|extra parts|on the way|not ordered|0 ×/i);
  expect(await db.select().from(purchaseOrders)).toHaveLength(0);
  expect(await db.select().from(automationFirings)).toHaveLength(1);
});

it('reminds separately about unordered and in-transit quantities but counts a split line once tomorrow', async () => {
  const { projectId, run } = await job();
  await db
    .insert(items)
    .values({ projectId, itemName: 'Speaker', qtyRequired: 5, qtyOrdered: 2, lastUpdatedStatus1: 'Ordered' });
  expect((await run(4)).courier_check).toBe(1);
  expect((await run(2)).recheck).toBe(1);
  const note = async (kind: string) =>
    (await db.select().from(notifications).where(eq(notifications.kind, kind)))[0]!.body;
  expect(await note('automation_courier')).toContain('3 × Speaker');
  expect(await note('automation_recheck')).toContain('2 × Speaker');
  expect((await run(1)).missing_tomorrow).toBe(1);
  const [item] = await db.select().from(inboxItems);
  expect(item?.title).toBe('Missing for tomorrow: Room checks (1 line)');
  expect(item?.body).toMatch(/3 × Speaker.*2 × Speaker/);
});

it('retains the tracking reminder for legacy orders without asserting an unknown shipment count', async () => {
  const { jobId, projectId, run } = await job();
  await db.insert(items).values({ projectId, itemName: 'Legacy panel', qtyRequired: 7, lastUpdatedStatus1: 'Ordered' });
  expect((await computeReadiness(db, jobId)).lines[0]).toMatchObject({ inTransit: 0, short: 7, ready: false });
  expect((await run(4)).courier_check).toBe(0);
  expect((await run(2)).recheck).toBe(1);
  const [note] = await db.select().from(notifications).where(eq(notifications.kind, 'automation_recheck'));
  expect(note?.body).toContain('Confirm delivery quantities for Legacy panel');
  expect(note?.body).not.toMatch(/×|not received/i);
  expect((await run(1)).missing_tomorrow).toBe(1);
  const [item] = await db.select().from(inboxItems);
  expect(item?.title).toBe('Verify equipment for tomorrow: Room checks (1 line)');
  expect(item?.body).not.toContain('Still on the way');
});
