import { afterEach, expect, it, vi } from 'vitest';
import { appSettings, packages, trackingEvents, users } from '@shared/schema/protrack';
import { resetEnvCache } from '../../server/env';
import { sampleDelivery } from '../../server/protrack/delivery-message';
import { resetProtrackApp } from '../../server/protrack';
import { createUser, db, loggedIn, resetDb } from './helpers';

// Keep the real notification and Web Push formatting paths. Only the transport is fake.
const { push } = vi.hoisted(() => ({
  push: vi.fn(async (_subscription: { endpoint: string }, _payload: string) => ({ statusCode: 201 })),
}));
vi.mock('web-push', () => ({ sendNotification: push }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
  resetProtrackApp();
});

it('delivers a synthetic in-transit package through Package Track and sends one matching phone and feed alert', async () => {
  const host = new URL(process.env.DATABASE_URL!).hostname;
  if (process.env.NODE_ENV !== 'test' || process.env.VERCEL_ENV || !['127.0.0.1', 'localhost', '[::1]'].includes(host)) {
    throw new Error('This fixture requires a local test database.');
  }
  const outbound = vi.fn(async () => { throw new Error('Unexpected external request'); });
  vi.stubGlobal('fetch', outbound);
  vi.stubEnv('VAPID_PUBLIC_KEY', 'test-public');
  vi.stubEnv('VAPID_PRIVATE_KEY', 'test-private');
  resetEnvCache();
  await resetDb();
  resetProtrackApp();

  const owner = await createUser({ email: 'receiver@example.test', role: 'admin' });
  const a = await loggedIn(owner.email);
  const endpoint = 'https://push.example.test/fake-phone';
  await a.post('/api/notifications/push/subscribe').set('User-Agent', 'iPhone')
    .send({ endpoint, keys: { p256dh: 'test', auth: 'test' } }).expect(200);
  await db.insert(appSettings).values({ id: 'default', slackNotificationsEnabled: true, slackDeliveredNotifications: true });
  const [receiver] = await db.insert(users).values({ coreUserId: owner.id, email: owner.email, role: 'admin' }).returning();
  const name = '[TEST] UniFi U7 Pro Wi-Fi 7 Access Point with Ceiling Mount';
  const trackingNumber = 'TEST-PT-001';
  const [pkg] = await db.insert(packages).values({
    userId: receiver.id, status: 'in_transit', name, trackingNumber, carrier: 'ups', poNumber: 'TEST-001',
  }).returning();
  expect((await a.get('/api/notifications').expect(200)).body.items).toHaveLength(0);
  expect(push).not.toHaveBeenCalled();

  const deliver = () => a.patch(`/api/protrack/packages/${pkg.id}/status`).send({ status: 'delivered' }).expect(200);
  const first = await deliver();
  expect(first.body).toMatchObject({ id: pkg.id, status: 'delivered', actualDelivery: expect.any(String) });
  expect((await deliver()).body.actualDelivery).toBe(first.body.actualDelivery);
  expect(await db.select().from(trackingEvents)).toMatchObject([{ packageId: pkg.id, status: 'delivered' }]);
  const feed = (await a.get('/api/notifications').expect(200)).body;
  expect(feed).toMatchObject({ unread: 1, items: [{
    userId: owner.id, module: 'protrack', kind: 'delivered', title: '📦 Package Tracking - Delivered',
    url: '/protrack', pushedAt: expect.any(String), data: { packageId: pkg.id, trackingNumber, status: 'delivered' },
  }] });
  const [{ id, title, body, url }] = feed.items;
  expect({ title, body }).toEqual(sampleDelivery(new Date(first.body.actualDelivery)));
  expect(body).toMatch(/^\[TEST\] UniFi U7 Pro Wi-Fi 7 Access Point with Ceiling Mount\nNextFab - [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M$/);
  expect(push).toHaveBeenCalledTimes(1);
  const [subscription, payload] = push.mock.calls[0];
  expect(subscription.endpoint).toBe(endpoint);
  expect(JSON.parse(payload)).toMatchObject({ id, title, body, url, badge: 1 });
  expect(outbound).not.toHaveBeenCalled();
});
