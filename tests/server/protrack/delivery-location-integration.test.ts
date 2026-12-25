import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { customers, properties, purchaseOrderLines, purchaseOrders, purchaseShipments } from '@shared/schema';
import { projects } from '@shared/schema/projects';
import { packages, users } from '@shared/schema/protrack';
import { loadDeliveryLocator } from '../../../server/protrack/delivery-location';
import { storage } from '../../../server/protrack/storage';
import { ensurePackage } from '../../../server/purchasing/tracking';
import { db, resetDb } from '../helpers';

beforeEach(resetDb);

it('matches active project sites and nonbilling client addresses from shipping mail', async () => {
  const [customer] = await db.insert(customers).values({ displayName: 'Client' }).returning();
  await db.insert(properties).values([
    { customerId: customer.id, address1: '55 Oak Street', postalCode: '19106' },
    { customerId: customer.id, address1: '22 Main St', isBilling: true },
  ]);
  await db.insert(projects).values({ name: 'Job', siteAddress: '5 West Lake Road, Philadelphia, PA 19125' });
  const locate = await loadDeliveryLocator(db);
  expect(locate('Ship to: 55 Oak St, Philadelphia, PA 19106')).toBe('On site');
  expect(locate('Ship to: 22 Main Street')).toBeUndefined();
  expect(locate('Ship to: 5 W Lake Rd')).toBe('On site');
});

it('fills missing details on an exact parcel match and preserves explicit changes and returns', async () => {
  const [user] = await db.insert(users).values({ email: 'receiver@example.test' }).returning();
  const [order] = await db.insert(purchaseOrders).values({
    vendor: 'Amazon', poName: 'Workshop', shipToKind: 'site', shipToLabel: "Pat's House",
  }).returning();
  await db.insert(purchaseOrderLines).values({ orderId: order.id, itemName: 'Wall mount', quantity: 2 });
  for (const [index, changes] of [
    { name: 'Amazon order #123-1234567-1234567' },
    { name: 'Ceiling mount', nameManuallyEdited: true, deliveryLocation: "Ben's house", poNumber: 'Corrected' },
    { name: 'Return', isReturn: true, deliveryLocation: 'Amazon' },
  ].entries()) {
    const trackingNumber = '1Z999AA1012345678' + index;
    const [pkg] = await db.insert(packages).values({
      userId: user.id, trackingNumber, carrier: 'ups', status: 'in_transit', ...changes,
    }).returning();
    const [shipment] = await db.insert(purchaseShipments).values({ orderId: order.id, trackingNumber }).returning();
    expect(await ensurePackage(db, order, shipment)).toBe(pkg.isReturn ? null : pkg.id);
    const [result] = await db.select().from(packages).where(eq(packages.id, pkg.id));
    expect(result).toMatchObject(index === 0 ? {
      name: '(2) Wall mount', poNumber: 'Workshop', deliveryLocation: 'On site', status: 'in_transit',
    } : pkg);
  }
});

it('prevents Purchasing from restoring a permanently deleted shipment but preserves the purchase and other parcels', async () => {
  await db.insert(users).values({ email: 'receiver@example.test', role: 'admin' });
  const [order] = await db.insert(purchaseOrders).values({
    vendor: 'Parts', poName: 'Office', shipToKind: 'site', shipToLabel: 'Site',
  }).returning();
  const [first, second] = await db.insert(purchaseShipments).values([
    { orderId: order.id, trackingNumber: '1Z999AA10123456781' },
    { orderId: order.id, trackingNumber: '1Z999AA10123456782' },
  ]).returning();
  const id = await ensurePackage(db, order, first);
  expect(id).toBeTruthy();
  await storage.deletePackage(id!);
  expect(await ensurePackage(db, order, first)).toBeNull();
  expect(await ensurePackage(db, order, second)).toBeTruthy();
  expect(await db.select().from(packages)).toMatchObject([{ trackingNumber: second.trackingNumber }]);
  expect(await db.select().from(purchaseShipments)).toHaveLength(2);
});
