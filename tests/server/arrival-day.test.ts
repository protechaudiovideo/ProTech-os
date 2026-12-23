import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { apiTokens, purchaseOrderLines, purchaseOrders, purchaseShipments } from '@shared/schema';
import { items, projects } from '@shared/schema/projects';
import { packages, users } from '@shared/schema/protrack';
import { easternDate } from '@shared/today';
import { loadPrincipal } from '../../server/access/permissions';
import { sha256 } from '../../server/lib/crypto';
import { trackingAlerts } from '../../server/protrack/monitoring';
import { suppliers } from '../../server/purchasing/fulfillment-data';
import { loadToday } from '../../server/today/registry';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

async function receiver() {
  const { id } = await createUser({ email: 'warehouse@example.test', name: 'Lab', role: 'project_manager' });
  const principal = (await loadPrincipal(db, id))!;
  const [account] = await db.insert(users).values({ coreUserId: id }).returning();
  const parcel = (name: string, values: Partial<typeof packages.$inferInsert>) => ({
    userId: account!.id, name, carrier: 'ups' as const, trackingNumber: randomUUID(), ...values,
  });
  return { principal, parcel };
}

it.each([
  ['2026-12-23', '04:59:59', '05:00:00'],
  ['2026-07-10', '03:59:59', '04:00:00'],
  ['2026-03-08', '04:59:59', '05:00:00'],
  ['2026-11-01', '03:59:59', '04:00:00'],
])('uses the Eastern business day on %s independent of session time zone', async (date, prior, next) => {
  const { principal, parcel } = await receiver();
  const at = (time: string) => new Date(date + 'T' + time + 'Z');
  const eta = at('00:00:00');
  const yesterday = new Date(eta.getTime() - 86400000 + (20 * 3600 + 36 * 60 + 35) * 1000);
  await db.insert(packages).values([
    parcel('Yesterday afternoon', { status: 'delivered', actualDelivery: yesterday }),
    parcel('Stale ETA', { status: 'delivered', actualDelivery: at(prior), estimatedDelivery: eta }),
    parcel('Missing proof', { status: 'delivered', estimatedDelivery: eta }),
    parcel('Arrived', { status: 'delivered', actualDelivery: at(next), estimatedDelivery: yesterday }),
    parcel('Untimed', { status: 'pending', estimatedDelivery: eta }),
    parcel('Noon', { status: 'in_transit', estimatedDelivery: at('12:00:00') }),
    parcel('Timed', { status: 'in_transit', estimatedDelivery: at(prior) }),
    parcel('On truck', { status: 'out_for_delivery' }),
    parcel('Issue', { status: 'exception', estimatedDelivery: eta }),
    parcel('Return', { status: 'delivered', actualDelivery: at(next), isReturn: true }),
    parcel('Filed', { status: 'in_transit', estimatedDelivery: eta, isArchived: true }),
    ...(['processed', 'canceled', 'picked_up'] as const).map(status => parcel(status, { status, estimatedDelivery: eta })),
  ]);
  for (const zone of ['UTC', 'America/New_York', 'Asia/Tokyo']) {
    await db.transaction(async tx => {
      await tx.execute(sql`select set_config('TimeZone', ${zone}, true)`);
      const card = (await loadToday(tx, principal, at(next), ['packages'])).cards[0]!;
      expect(card).toMatchObject({ count: 5, tone: 'attention' });
      expect(card.items[0]).toMatchObject({ title: 'Issue', badge: 'Problem' });
      expect(card.items.map(item => item.title).sort()).toEqual(['Arrived', 'Issue', 'Noon', 'On truck', 'Untimed']);
      const previous = (await loadToday(tx, principal, at(prior), ['packages'])).cards[0]!;
      expect(previous.count).toBe(4);
      expect(previous.items.find(i => i.title === 'Yesterday afternoon')).toMatchObject({ badge: 'Delivered' });
      expect(previous.items.find(i => i.title === 'Stale ETA')).toMatchObject({ badge: 'Delivered' });
    });
  }
});

it('keeps full counts for the office and scoped tools without exposing the whole queue', async () => {
  const { principal, parcel } = await receiver();
  const estimatedDelivery = new Date(easternDate() + 'T00:00:00Z');
  await db.insert(packages).values([
    ...Array.from({ length: 51 }, (_, i) => parcel('Receiver ' + i, { status: 'pending', estimatedDelivery })),
    ...Array.from({ length: 52 }, (_, i) => parcel('Exception ' + i, { status: 'exception' })),
    parcel('Returning', { status: 'exception', isReturn: true }),
  ]);
  const screen = (await (await loggedIn(principal.email)).get('/api/today').expect(200)).body.cards.find((v: { id: string }) => v.id === 'packages');
  expect(screen).toMatchObject({ count: 51, summary: '52 packages with a carrier problem' });
  expect(screen.items).toHaveLength(8);
  expect(screen.items.every((v: { badge: string }) => v.badge === 'Problem')).toBe(true);
  async function token(scopes: string[]) {
    const secret = 'ptos_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
    await db.insert(apiTokens).values({ name: 'Fixture', tokenHash: sha256(secret), tokenPrefix: secret.slice(0, 12), userId: principal.userId, scopes });
    return 'Bearer ' + secret;
  }
  const args = { cards: ['packages'] };
  const reader = await token(['core:read', 'protrack:read']);
  const mirror = (await request(app).post('/api/agent/tools/core_today').set('Authorization', reader).send(args).expect(200)).body.result;
  expect(mirror).toMatchObject({ cards: [screen], unavailable: [] });
  const result = (await request(app).post('/mcp').set('Authorization', reader).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'core_today', arguments: args } }).expect(200)).body.result;
  expect(JSON.parse(result.content[0].text)).toEqual(mirror);
  await request(app).post('/api/agent/tools/core_today').set('Authorization', await token(['core:read'])).send(args).expect(403);
});

it('keeps the latest supplier date by business day across split shipments', async () => {
  const [project] = await db.insert(projects).values({ name: 'Screening room' }).returning();
  const [line] = await db.insert(items).values({ projectId: project!.id, itemName: 'Subwoofer', qtyRequired: 3 }).returning();
  const [order] = await db.insert(purchaseOrders).values({ projectId: project!.id, vendor: 'Lab', poName: 'Testing', shipToLabel: 'Warehouse', status: 'shipped' }).returning();
  await db.insert(purchaseOrderLines).values({ orderId: order!.id, projectItemId: line!.id, itemName: 'Subwoofer', quantity: 3 });
  const shipment = (stamp: string) => ({ orderId: order!.id, trackingNumber: randomUUID(), estimatedDelivery: new Date(stamp) });
  await db.insert(purchaseShipments).values([shipment('2026-12-22T22:36Z'), shipment('2026-12-23T02:30Z')]);
  for (const zone of ['UTC', 'America/Los_Angeles', 'Asia/Tokyo']) {
    await db.transaction(async tx => {
      await tx.execute(sql`select set_config('TimeZone', ${zone}, true)`);
      expect((await suppliers(tx, [line!.id]))[0]?.eta).toBe('2026-12-22');
    });
  }
  await db.insert(purchaseShipments).values(shipment('2026-12-23T00:00Z'));
  expect((await suppliers(db, [line!.id]))[0]?.eta).toBe('2026-12-23');
});
it('flags a late timed estimate in Eastern time and leaves today’s untimed shipment alone', async () => {
  const { parcel } = await receiver();
  const day = easternDate();
  const [timed] = await db.insert(packages).values([
    parcel('Last night', { status: 'in_transit', estimatedDelivery: new Date(day + 'T02:00:00Z') }),
    parcel('Due today', { status: 'in_transit', estimatedDelivery: new Date(day + 'T00:00:00Z') }),
    parcel('Delivered', { status: 'delivered', estimatedDelivery: new Date(day + 'T02:00:00Z') }),
  ]).returning();
  expect(await trackingAlerts(db)).toMatchObject([{ id: timed!.id, reason: 'Past estimated delivery' }]);
});
