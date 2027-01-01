import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { customers, projects as jobs, purchaseOrders } from '@shared/schema';
import { projects } from '@shared/schema/projects';
import { getJobSummary } from '../../server/spine/summary';
import { createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

it('shows pre-link orders once through their materials list without rebinding or approving anything', async () => {
  const owner = await createUser({ role: 'admin', email: 'buyer@example.test' });
  const buyer = await loggedIn(owner.email);
  const [client] = await db.insert(customers).values({ displayName: 'Example client' }).returning();
  const [job, other] = await db.insert(jobs).values([
    { name: 'Network', customerId: client!.id }, { name: 'Audio', customerId: client!.id },
  ]).returning();
  const [list] = await db.insert(projects).values({ name: 'Equipment' }).returning();
  const base = { vendor: 'Distributor', poName: 'Equipment', shipToLabel: 'Warehouse', projectId: list!.id };
  await db.insert(purchaseOrders).values([
    { ...base, status: 'approved' }, { ...base, status: 'approved' },
    { ...base, status: 'cancelled' }, { ...base, projectId: null, coreProjectId: job!.id },
  ]);
  const orders = () => db.select().from(purchaseOrders).orderBy(purchaseOrders.id);
  const before = await orders();
  const count = async (id: string) => (await getJobSummary(db, id))!.counts.orders;
  expect(await count(job!.id)).toBe(1);
  await db.update(projects).set({ coreProjectId: job!.id }).where(eq(projects.id, list!.id));
  const summary = await buyer.post('/api/agent/tools/crm_get_job_summary').send({ jobId: job!.id }).expect(200);
  expect(summary.body.result.counts.orders).toBe(3);
  expect(await count(other!.id)).toBe(0);
  expect(await orders()).toEqual(before);

  const [history] = await db.insert(projects).values({
    name: 'Field copy', status: 'Completed', historyOfId: list!.id, historyJobId: job!.id,
  }).returning();
  await db.insert(purchaseOrders).values([
    { ...base, coreProjectId: job!.id }, // same identity through both paths
    { ...base, coreProjectId: other!.id }, // conflict, counts on neither job
    { ...base, projectId: history!.id, coreProjectId: job!.id },
    { ...base, projectId: history!.id },
  ]);
  const final = await orders();
  expect(await count(job!.id)).toBe(4);
  expect(await count(other!.id)).toBe(0);
  expect(await orders()).toEqual(final);
});
