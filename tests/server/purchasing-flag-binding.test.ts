import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { customers, jobFlags, projects as jobs, purchaseOrders, purchaseRequests } from '@shared/schema';
import { items, projects } from '@shared/schema/projects';
import { loadJob, loadJobs } from '../../server/purchasing/context';
import { isDepositCleared } from '../../server/purchasing/requests';
import { refreshAllShortages } from '../../server/purchasing/watch';
import { createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
});

async function fixture(linked = false) {
  const admin = await createUser({ role: 'admin', email: 'buyer@example.test' });
  const buyer = await loggedIn(admin.email);
  const [client] = await db.insert(customers).values({ displayName: 'Test client' }).returning();
  const [original, next] = await db
    .insert(jobs)
    .values([
      { name: 'Original', customerId: client!.id, dtoolsStage: 'Discovery' },
      { name: 'New job', customerId: client!.id, dtoolsStage: 'Accepted' },
    ])
    .returning();
  const [list] = await db
    .insert(projects)
    .values({
      name: 'Equipment',
      projectDate: '2032-10-30',
      coreProjectId: linked ? original!.id : null,
    })
    .returning();
  const projectId = list!.id;
  await buyer
    .post('/api/purchasing/jobs/' + projectId + '/flags')
    .send({ accepted: true, depositCleared: true, expectedCoreProjectId: linked ? original!.id : null,
      expectedCustomerId: linked ? client!.id : null })
    .expect(200);
  const originalFlags = await db.select().from(jobFlags);
  // Simulate the stored link after reassignment. The read must be safe
  // regardless of how the original list came to be attached.
  const attach = (coreProjectId: string | null) =>
    db.update(projects).set({ coreProjectId }).where(eq(projects.id, projectId));
  const read = () => loadJob(db, projectId);
  const queue = () => buyer.post('/api/agent/tools/purchasing_queue').send({ projectId });
  return { buyer, projectId, original: original!.id, next: next!.id, attach, originalFlags, read, queue };
}

it('keeps both flags on a standalone list but cannot use either to release a newly linked job', async () => {
  const f = await fixture();
  expect(await f.read()).toMatchObject({ accepted: true, depositCleared: true, coreProjectId: null });
  expect((await f.queue().expect(200)).body.result.items).toMatchObject([{ depositCleared: true }]);
  await f.attach(f.original);
  expect(await f.read()).toMatchObject({
    accepted: false,
    depositCleared: false,
    depositClearedByName: null,
    flags: null,
  });
  expect(await loadJobs(db)).toEqual([]);
  await f.queue().expect(404);
  expect(await isDepositCleared(db, { coreProjectId: f.original })).toBe(false);
  await f.attach(null);
  expect(await f.read()).toMatchObject({ accepted: true, depositCleared: true, coreProjectId: null });
  expect(await db.select().from(jobFlags)).toEqual(f.originalFlags);
});

it('refuses a fresh cart on an accepted job until that job has its own deposit evidence', async () => {
  const f = await fixture();
  await f.attach(f.next);
  await db
    .insert(items)
    .values({
      projectId: f.projectId,
      itemName: 'Fixture speaker',
      modelPartSku: 'TEST-2',
      costPerUnit: '100.00',
      vendor: 'B&H',
      qtyRequired: 1,
    });
  expect(await refreshAllShortages(db)).toBe(1);
  const [request] = await db.select().from(purchaseRequests);
  expect(request).toMatchObject({ coreProjectId: f.next });
  const prepare = () => f.buyer.post('/api/purchasing/orders/prepare').send({ requestIds: [request!.id] });
  const attempt = await prepare();
  expect(attempt.status).toBe(409);
  expect(attempt.text).toMatch(/deposit/i);
  expect(await db.select().from(purchaseOrders)).toEqual([]);
  expect(await f.read()).toMatchObject({ accepted: true, depositCleared: false, depositClearedByName: null });
  expect((await f.queue().expect(200)).body.result.items).toMatchObject([{ depositCleared: false }]);
  expect(await isDepositCleared(db, { coreProjectId: f.next })).toBe(false);
  await f.buyer
    .post('/api/lifecycle/jobs/' + f.next + '/stages/deposit_cleared/confirm')
    .send({ note: 'Payment confirmed for this job' })
    .expect(200);
  expect(await isDepositCleared(db, { coreProjectId: f.next })).toBe(true);
  expect((await prepare().expect(201)).body.orders).toMatchObject([{ status: 'approved' }]);
  expect(await db.select().from(jobFlags)).toEqual(f.originalFlags);
});

it('retains genuine job confirmations when restored and never transfers them within the same customer', async () => {
  const f = await fixture(true);
  expect(await f.read()).toMatchObject({ accepted: true, depositCleared: true });
  await f.attach(f.next);
  expect(await f.read()).toMatchObject({
    accepted: true,
    depositCleared: false,
    depositClearedByName: null,
    flags: null,
  });
  await f.attach(null);
  expect(await f.read()).toMatchObject({ accepted: false, depositCleared: false });
  await f.attach(f.original);
  expect(await f.read()).toMatchObject({
    accepted: true,
    depositCleared: true,
    depositClearedByName: expect.any(String),
  });
  expect(await db.select().from(jobFlags)).toEqual(f.originalFlags);
});

it('preserves earlier decisions when someone tries to clear the newly linked job from Purchasing', async () => {
  const f = await fixture();
  await f.attach(f.next);
  const update = (body: object) => f.buyer.post('/api/purchasing/jobs/' + f.projectId + '/flags').send(body);
  await update({ depositCleared: false, expectedCoreProjectId: null, expectedCustomerId: null }).expect(409);
  const customerId = (await f.read())!.customer!.id;
  await update({ depositCleared: true, expectedCoreProjectId: f.next, expectedCustomerId: customerId }).expect(409);
  await update({ accepted: false }).expect(409);
  expect(await db.select().from(jobFlags)).toEqual(f.originalFlags);
  expect((await f.read())!.depositCleared).toBe(false);
});

it('rejects a stale payer or job even with no manual decisions on record and can reuse a scheduling row', async () => {
  const f = await fixture();
  await db.update(jobFlags).set({ acceptedAt: null, acceptedByName: null, depositClearedAt: null,
    depositClearedByName: null, lastInstallDate: '2032-11-01' }).where(eq(jobFlags.projectId, f.projectId));
  const empty = await db.select().from(jobFlags);
  await f.attach(f.next);
  const customerId = (await f.read())!.customer!.id;
  const update = (job: string | null, customer: string | null) => f.buyer.post('/api/purchasing/jobs/' + f.projectId + '/flags')
    .send({ depositCleared: true, expectedCoreProjectId: job, expectedCustomerId: customer });
  await update(null, null).expect(409);
  await update(f.original, customerId).expect(409);
  await update(f.next, null).expect(409);
  await update(f.next, f.next).expect(409);
  expect(await db.select().from(jobFlags)).toEqual(empty);
  expect((await update(f.next, customerId).expect(200)).body).toMatchObject({ depositCleared: true, coreProjectId: f.next });
  expect((await f.read())!.depositCleared).toBe(true);
  expect(await db.select().from(jobFlags)).toMatchObject([{
    coreProjectId: f.next, lastInstallDate: '2032-11-01', depositCustomerId: customerId, acceptedAt: null,
  }]);
});

it('refuses to change a confirmed payer with an earlier or incomplete request, including a retraction', async () => {
  const f = await fixture(true);
  const original = (await f.read())!.customer!.id;
  const [other] = await db.insert(customers).values({ displayName: 'Different payer' }).returning();
  await db.update(jobs).set({ customerId: other!.id }).where(eq(jobs.id, f.original));
  const update = (body: object) => f.buyer.post('/api/purchasing/jobs/' + f.projectId + '/flags').send(body);
  for (const depositCleared of [true, false]) {
    await update({ depositCleared }).expect(409);
    await update({ depositCleared, expectedCoreProjectId: f.original }).expect(409);
    await update({ depositCleared, expectedCustomerId: other!.id }).expect(409);
    await update({ depositCleared, expectedCoreProjectId: f.original, expectedCustomerId: original }).expect(409);
  }
  expect(await db.select().from(jobFlags)).toEqual(f.originalFlags);
  expect((await f.read())!.depositCleared).toBe(false);
  await update({ depositCleared: true, expectedCoreProjectId: f.original, expectedCustomerId: other!.id }).expect(200);
  expect((await f.read())!.depositCleared).toBe(true);
});

it('requires complete job and customer context for first manual confirmation and for moving a legacy import', async () => {
  const f = await fixture(true);
  const update = (body: object) => f.buyer.post('/api/purchasing/jobs/' + f.projectId + '/flags').send(body);
  await db.delete(jobFlags).where(eq(jobFlags.projectId, f.projectId));
  await update({ depositCleared: true }).expect(409);
  await update({ accepted: true }).expect(409);
  await db.update(jobs).set({ dtoolsId: 'same-import' }).where(eq(jobs.id, f.original));
  await db.update(projects).set({ dtoolsProjectId: 'same-import' }).where(eq(projects.id, f.projectId));
  await update({ depositCleared: true }).expect(409);
  expect(await db.select().from(jobFlags)).toEqual([]);
});

it('restricts legacy clearance to the first decision on an unchanged pair from the same D-Tools import', async () => {
  const admin = await createUser({ role: 'admin', email: 'legacy@example.test' });
  const buyer = await loggedIn(admin.email);
  const [client] = await db.insert(customers).values({ displayName: 'Original customer' }).returning();
  const [job] = await db.insert(jobs).values({ name: 'Legacy', dtoolsId: 'import-1', dtoolsStage: 'Accepted',
    customerId: client!.id }).returning();
  const [list] = await db.insert(projects).values({ name: 'Legacy', coreProjectId: job!.id, dtoolsProjectId: 'import-1' }).returning();
  const update = () => buyer.post('/api/purchasing/jobs/' + list!.id + '/flags');
  const oldRequest = { depositCleared: true };
  await update().set('Sec-Fetch-Site', 'same-origin').send(oldRequest).expect(409);
  await update().send({ depositCleared: false }).expect(409);
  await update().send({ ...oldRequest, expectedCoreProjectId: job!.id }).expect(409);
  expect(await db.select().from(jobFlags)).toEqual([]);
  await update().send(oldRequest).expect(200);
  const stored = await db.select().from(jobFlags);
  expect(stored).toMatchObject([{ depositCustomerId: client!.id, coreProjectId: job!.id }]);
  await update().send(oldRequest).expect(409);
  expect(await db.select().from(jobFlags)).toEqual(stored);
  await update().send({ depositCleared: false, expectedCoreProjectId: job!.id, expectedCustomerId: client!.id }).expect(200);
  await update().send(oldRequest).expect(409);
  expect((await loadJob(db, list!.id))!.depositCleared).toBe(false);
});
