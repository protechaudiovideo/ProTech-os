import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { customers, properties, projects as jobs, purchaseOrders } from '@shared/schema';
import { items, projects } from '@shared/schema/projects';
import { loadJob } from '../../server/purchasing/context';
import { claimOrder } from '../../server/purchasing/orders';
import { createUser, db, loggedIn, resetDb } from './helpers';

it('requires the assigned property and checks the same destination again at claim time', async () => {
  await resetDb();
  const user = await createUser({ role: 'admin', email: 'site-check@example.test' });
  const buyer = await loggedIn(user.email);
  const [client, other] = await db.insert(customers).values([
    { displayName: 'Test client' }, { displayName: 'Other client' },
  ]).returning();
  const [job] = await db.insert(jobs).values({ name: 'Home', customerId: client!.id, dtoolsStage: 'Accepted' }).returning();
  const [list] = await db.insert(projects).values({
    name: 'Install', coreProjectId: job!.id, siteAddress: 'Unverified list text', projectDate: '2032-10-30',
  }).returning();
  const projectId = list!.id;
  await db.insert(items).values({ projectId, itemName: 'Araknis 310 Switch', brand: 'Araknis',
    modelPartSku: 'AN-310-SW-R-24', qtyRequired: 2, costPerUnit: '300.00', itemType: 'Equipment' });
  const [foreign, site] = await db.insert(properties).values([
    { customerId: other!.id, address1: '9 Wrong St' },
    { customerId: client!.id, address1: '15 Elm St', address2: 'Unit A', city: 'Philadelphia', state: 'PA', postalCode: '19103' },
  ]).returning();
  const address = async () => (await loadJob(db, projectId))?.siteAddress;
  expect(await address()).toBeNull();
  await db.update(jobs).set({ propertyId: foreign!.id }).where(eq(jobs.id, job!.id));
  expect(await address()).toBeNull();
  await db.update(jobs).set({ propertyId: site!.id }).where(eq(jobs.id, job!.id));
  expect(await address()).toMatchObject({ line1: '15 Elm St', line2: 'Unit A' });
  await buyer.post(`/api/purchasing/jobs/${projectId}/flags`).send({
    depositCleared: true, expectedCoreProjectId: job!.id, expectedCustomerId: client!.id,
  }).expect(200);
  const block = (await buyer.get(`/api/purchasing/to-order/${projectId}`).expect(200)).body;
  const [order] = (await buyer.post('/api/purchasing/orders/prepare')
    .send({ requestIds: [block.requests[0].id], shipTo: 'site' }).expect(201)).body.orders;
  expect(order).toMatchObject({ status: 'approved', shipToKind: 'site', shipToAddress: { line2: 'Unit A' } });
  await db.update(properties).set({ address2: 'Unit B' }).where(eq(properties.id, site!.id));
  await expect(claimOrder(db, order.id, { key: 'test', name: 'Test' })).rejects.toThrow(/installation site/);
  expect((await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, order.id)))[0]).toMatchObject({
    status: 'approved', shipToAddress: { line2: 'Unit A' },
  });
});
