import { eq, sql } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { purchaseOrders, purchaseReturns, purchaseShipments } from '@shared/schema';
import { packages, users } from '@shared/schema/protrack';
import { storage } from '../../../server/protrack/storage';
import { ensurePackage } from '../../../server/purchasing/tracking';
import { createUser, db, resetDb } from '../helpers';

beforeEach(resetDb);

it('leaves new shipment notes empty and hides only the exact linked order template on older parcels', async () => {
  await db.insert(users).values({ email: 'receiver@example.test', role: 'admin' });
  const [order] = await db.insert(purchaseOrders).values({
    vendor: 'UniFi', vendorOrderNumber: 'A12', poName: 'Shop', shipToLabel: 'Workshop',
  }).returning();
  const [shipment] = await db.insert(purchaseShipments).values({
    orderId: order.id, trackingNumber: '1Z999AA10123456781',
  }).returning();
  const id = (await ensurePackage(db, order, shipment))!;
  expect(await db.select().from(packages)).toMatchObject([{ id, description: null }]);

  const generated = 'UniFi order A12';
  await db.update(packages).set({ description: generated }).where(eq(packages.id, id));
  expect(await storage.getActivePackages()).toMatchObject([{ id, description: null }]);
  expect(await storage.getPackage(id)).toMatchObject({ description: null });
  expect(await storage.updatePackage(id, { status: 'processed' })).toMatchObject({ description: null });
  expect((await storage.getProcessedPackagesPage({ offset: 0, limit: 10 })).packages).toMatchObject([{ id, description: null }]);
  expect(await db.select().from(packages)).toMatchObject([{ id, description: generated }]);

  const instruction = generated + '\nBring directly to site. Do not leave at the shop.';
  await storage.updatePackage(id, { description: instruction });
  expect(await storage.getPackage(id)).toMatchObject({ description: instruction });
  await ensurePackage(db, order, shipment);
  expect(await storage.getPackages()).toMatchObject([{ id, description: instruction }]);
});

it('checks both return templates against their own sources and keeps unlinked and edited notes', async () => {
  const actor = await createUser({ email: 'staff@example.test', role: 'admin' });
  const [user] = await db.insert(users).values({ email: actor.email }).returning();
  const [legacy, native, manual] = await db.insert(packages).values(
    ['Return to Parts · RMA XYZ', 'repair shipment', 'repair shipment'].map((description, i) => ({
      userId: user.id, carrier: 'ups' as const, trackingNumber: '1Z999AA1012345678' + i, isReturn: true, description,
    })),
  ).returning();
  await db.insert(purchaseReturns).values({ itemName: 'Keypad', packageId: legacy.id, vendor: 'Parts', rmaNumber: 'XYZ' });
  await db.execute(sql`insert into purchasing.native_returns (requested_by, source, details, package_id)
    values (${actor.id}, 'app', '{"purpose":"repair"}', ${native.id})`);
  const notes = (await storage.getReturnPackages()).map(p => [p.id, p.description]);
  expect(Object.fromEntries(notes)).toEqual({ [legacy.id]: null, [native.id]: null, [manual.id]: manual.description });
  const instruction = 'Return to Parts · RMA XYZ. Keep the shipping label with the box.';
  await storage.updatePackage(legacy.id, { description: instruction });
  expect(await storage.getPackage(legacy.id)).toMatchObject({ description: instruction });
});
