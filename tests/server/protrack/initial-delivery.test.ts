import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { users } from '@shared/schema/protrack';
import { resetProtrackApp } from '../../../server/protrack';
import * as notifications from '../../../server/protrack/notify';
import { reconcileScanResults } from '../../../server/protrack/scan';
import { storage } from '../../../server/protrack/storage';
import * as tracking from '../../../server/protrack/tracking';
import { app, createUser, db, loggedIn, resetDb } from '../helpers';
import { botTokens } from '../projects/bot-tools';

const delivered = new Date('2026-12-22T20:36:00Z');
const eta = new Date('2026-12-23T12:00:00Z');
const parcel = { trackingNumber: '1ZTEST000000000001', carrier: 'ups' } as const;
const result: tracking.TrackingResult = {
  status: 'delivered', estimatedDelivery: eta, currentLocation: 'Philadelphia',
  events: [
    { status: 'unknown', timestamp: new Date('2026-12-23T08:10:00Z'), description: 'Details updated' },
    { status: 'delivered', timestamp: delivered, description: 'Delivered' },
  ],
};

beforeEach(async () => {
  await resetDb();
  resetProtrackApp();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('External requests are disabled')));
  vi.spyOn(tracking, 'fetchTrackingData').mockResolvedValue(result);
  vi.spyOn(notifications, 'sendPackageStatusNotification').mockResolvedValue();
  vi.spyOn(notifications, 'sendNewPackageNotification').mockResolvedValue(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('uses the delivered scan on manual entry, preserving the ETA and scan history separately', async () => {
  const user = await createUser({ email: 'receiver@example.test', role: 'technician' });
  const tech = await loggedIn(user.email);
  const { body } = await tech.post('/api/protrack/packages').send({ ...parcel, actualDelivery: eta }).expect(201);
  expect(body).toMatchObject({
    status: 'delivered', actualDelivery: delivered.toISOString(), estimatedDelivery: eta.toISOString(),
    currentLocation: 'Philadelphia', isArchived: false, fromEmail: false,
  });
  expect((await storage.getPackage(body.id))?.actualDelivery).toEqual(delivered);
  expect(await storage.getTrackingEvents(body.id)).toMatchObject([
    { status: 'delivered', timestamp: delivered }, { status: 'unknown', timestamp: result.events[0]!.timestamp },
  ]);
  expect(tracking.fetchTrackingData).toHaveBeenCalledTimes(1);
  expect(notifications.sendPackageStatusNotification).toHaveBeenCalledTimes(1);
  expect(notifications.sendNewPackageNotification).toHaveBeenCalledTimes(1);
});

it('uses lookup time only for a confirmed delivery without a delivery scan', async () => {
  const user = await createUser({ email: 'receiver@example.test', role: 'technician' });
  const tech = await loggedIn(user.email);
  vi.mocked(tracking.fetchTrackingData)
    .mockResolvedValueOnce({ ...result, status: 'in_transit', events: [] })
    .mockResolvedValueOnce({ ...result, events: [] });
  const incoming = await tech.post('/api/protrack/packages').send(parcel).expect(201);
  expect(incoming.body).toMatchObject({ status: 'in_transit', actualDelivery: null });
  const before = Date.now();
  const arrived = await tech.post('/api/protrack/packages').send({ ...parcel, trackingNumber: '1ZTEST000000000002' }).expect(201);
  const actual = Date.parse(arrived.body.actualDelivery);
  expect(actual).toBeGreaterThanOrEqual(before);
  expect(actual).toBeLessThanOrEqual(Date.now());
});

it('applies the same delivered scan through the authorized MCP tool and denies read-only tokens before lookup', async () => {
  const { mint } = await botTokens('Receiver', 'technician');
  const create = (token: string) => request(app).post('/api/agent/tools/protrack_create_package')
    .set('Authorization', 'Bearer ' + token).send(parcel);
  const reader = await mint(['protrack:read']);
  await create(reader).expect(403);
  expect(tracking.fetchTrackingData).not.toHaveBeenCalled();
  const writer = await mint(['protrack:write']);
  const catalog = await request(app).get('/api/agent/tools').set('Authorization', 'Bearer ' + writer).expect(200);
  expect(catalog.body).toContainEqual(expect.objectContaining({
    name: 'protrack_create_package', access: 'write', description: expect.stringContaining('carrier delivery scan time'),
  }));
  const { body } = await create(writer).expect(200);
  const dates = { status: 'delivered', actualDelivery: delivered.toISOString(), estimatedDelivery: eta.toISOString() };
  expect(body.result).toMatchObject(dates);
  for (const name of ['protrack_get_package', 'protrack_list_packages']) {
    expect(catalog.body).toContainEqual(expect.objectContaining({
      name, access: 'read', description: expect.stringMatching(/midnight UTC.*Eastern time.*precedence/),
    }));
    const single = name === 'protrack_get_package';
    const res = await request(app).post('/api/agent/tools/' + name).set('Authorization', 'Bearer ' + reader)
      .send(single ? { id: body.result.id } : { search: parcel.trackingNumber }).expect(200);
    expect(single ? res.body.result : res.body.result.items[0]).toMatchObject(dates);
  }
  expect(tracking.fetchTrackingData).toHaveBeenCalledTimes(1);
});

it.each([parcel, { carrier: 'fedex', trackingNumber: '123456789012' } as const])(
  'archives a new $carrier email import using the actual carrier delivery, even after a delayed scan',
  async box => {
    const [owner] = await db.insert(users).values({ email: 'receiver@example.test' }).returning();
    await reconcileScanResults(owner!.id, {
      packages: [{ ...box, emailSubject: 'Order shipped', emailDate: new Date('2026-12-21T10:00:00Z'), status: 'shipped' }],
      cancelledOrders: new Set(),
    });
    const pkg = await storage.getPackageByTrackingNumber(box.trackingNumber);
    expect(pkg).toMatchObject({ isArchived: true, fromEmail: true, status: 'delivered', actualDelivery: delivered, estimatedDelivery: eta });
    expect(tracking.fetchTrackingData).toHaveBeenCalledTimes(1);
  },
);

it('keeps the delivery email date when there is no carrier response', async () => {
  vi.mocked(tracking.fetchTrackingData).mockResolvedValue(null);
  const [owner] = await db.insert(users).values({ email: 'receiver@example.test' }).returning();
  await reconcileScanResults(owner!.id, {
    packages: [{ ...parcel, emailSubject: 'Delivered', emailDate: delivered, status: 'delivered' }],
    cancelledOrders: new Set(),
  });
  expect(await storage.getPackageByTrackingNumber(parcel.trackingNumber)).toMatchObject({ actualDelivery: delivered, isArchived: true });
});
