import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { notifications, pushSubscriptions, userPermissionOverrides } from '@shared/schema';
import { appSettings, packages } from '@shared/schema/protrack';
import { resetEnvCache } from '../../server/env';
import { notify, setPushSender } from '../../server/platform/notifications';
import { agent, createUser, db, loggedIn, resetDb } from './helpers';

const email = 'receiver@example.com';
const test = '/api/notifications/test';
const status = '/api/notifications/push/status';
const history = '/api/notifications/package-delivery';
const keys = { p256dh: 'sample', auth: 'sample' };
const endpoint = 'https://push.example/registered';
const sent: string[] = [];
let account: Awaited<ReturnType<typeof createUser>>;

beforeEach(async () => {
  await resetDb();
  account = await createUser({ email, role: 'project_manager' });
  vi.stubEnv('VAPID_PUBLIC_KEY', 'sample-public');
  vi.stubEnv('VAPID_PRIVATE_KEY', 'sample-private');
  resetEnvCache();
  sent.length = 0;
  setPushSender(async (sub) => {
    sent.push(sub.endpoint);
    if (sub.endpoint.endsWith('/failed')) throw new Error('private provider response');
    return { gone: sub.endpoint.endsWith('/expired') };
  });
});
afterEach(() => { vi.unstubAllEnvs(); resetEnvCache(); });

it('tests only the signed-in person’s package alert and reports real outcomes without creating packages', async () => {
  const a = await loggedIn(email);
  const b = await createUser({ email: 'other@example.com', role: 'admin' });
  await db.insert(pushSubscriptions).values([
    ...[endpoint, 'https://push.example/expired', 'https://push.example/failed'].map(url => ({ userId: account.id, endpoint: url, ...keys })),
    { userId: b.id, endpoint: 'https://push.example/other', ...keys },
  ]);
  const result = await a.post(test).send({ kind: 'package' }).expect(200);
  expect(result.body).toMatchObject({ pushed: true, accepted: 1, failed: 1, expired: 1 });
  expect(result.text).not.toMatch(/push\.example|private provider response/);
  expect(sent).toHaveLength(3);
  expect(sent).not.toContain('https://push.example/other');
  expect(await db.select().from(packages)).toHaveLength(0);
  expect(await db.select().from(notifications)).toMatchObject([
    { userId: account.id, module: 'protrack', kind: 'test', url: '/protrack', pushedAt: expect.any(Date),
      title: '📦 Package Tracking - Delivered',
      body: expect.stringMatching(/^\[TEST\] UniFi U7 Pro Wi-Fi 7 Access Point with Ceiling Mount\nNextFab - [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M$/) },
  ]);
  const subs = await db.select().from(pushSubscriptions);
  expect(subs.filter(s => s.lastSuccessAt).map(s => s.endpoint)).toEqual([endpoint]);
  expect(subs.some(s => s.endpoint.endsWith('/expired'))).toBe(false);
});

it('does not mistake a local device registration for a different user’s subscription', async () => {
  const a = await loggedIn(email);
  const other = await createUser({ email: 'other@example.com', role: 'admin' });
  await a.post('/api/notifications/push/subscribe').send({ endpoint, keys }).expect(200);
  await a.post(status).send({ endpoint }).expect(200, { registered: true });
  const b = await loggedIn(other.email);
  await b.post(status).send({ endpoint }).expect(200, { registered: false });
  await b.post(test).send({ userId: account.id }).expect(400);
  await agent().post(test).send({}).expect(401);
  expect(sent).toEqual([]);
});

it('respects team switches and Package Track access', async () => {
  const a = await loggedIn(email);
  await db.insert(appSettings).values({ id: 'default', slackDeliveredNotifications: false });
  await a.post(test).send({ kind: 'package' }).expect(409);
  await db.update(appSettings).set({ slackDeliveredNotifications: true, slackNotificationsEnabled: false });
  await a.post(test).send({ kind: 'package' }).expect(409);
  await db.insert(userPermissionOverrides).values({ userId: account.id, module: 'protrack', level: 'none' });
  await a.post(test).send({ kind: 'package' }).expect(403);
  expect(await db.select().from(notifications)).toHaveLength(0);
});

it('keeps delivery controls and user preferences in force and never reports a false success', async () => {
  const a = await loggedIn(email);
  expect((await a.post(test).send({})).body).toMatchObject({ accepted: 0, pushed: false, reason: expect.stringMatching(/No devices/) });
  await a.post('/api/notifications/push/subscribe').send({ endpoint, keys }).expect(200);
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubEnv('DELIVERY_PUSH_PILOT', account.id);
  resetEnvCache();
  expect((await a.post(test).send({ kind: 'package' })).body).toMatchObject({ accepted: 0, pushed: false, reason: expect.stringMatching(/paused/) });
  await a.put('/api/notifications/preferences').send({ category: 'other', push: false }).expect(200);
  expect((await a.post(test).send({ kind: 'package' })).body).toMatchObject({ pushed: false, reason: expect.stringMatching(/Enable Phone/) });
  await a.put('/api/notifications/preferences').send({ category: 'other', inApp: false }).expect(200);
  expect((await a.post(test).send({ kind: 'package' })).body).toMatchObject({ ok: false, pushed: false, reason: expect.stringMatching(/In the app/) });
  // A deliberate general test checks the device, never overriding rollout controls.
  expect((await a.post(test).send({})).body).toMatchObject({ ok: true, pushed: false, reason: expect.stringMatching(/paused/) });
  expect(sent).toEqual([]);
});

it('excludes cloned preview registrations and delivers only a new live package event, once', async ({ onTestFinished }) => {
  const { sql } = await import('drizzle-orm');
  const { integrationSettings } = await import('@shared/schema');
  const { sendSlackNotification } = await import('../../server/protrack/notify');
  const a = await loggedIn(email);
  await a.post('/api/notifications/push/subscribe').set('User-Agent', 'iPhone').send({ endpoint, keys }).expect(200);
  // This synthetic registration date must not turn the one-time launch test
  // into a retry when the push suite happens to run first.
  await db.execute(sql`create table if not exists drizzle.live_snapshot
    (id int primary key, prepared_at timestamptz default now(), files_verified_at timestamptz)`);
  const prior = (await db.execute<{ stamp: string }>(sql`select prepared_at::text stamp from drizzle.live_snapshot where id=1`)).rows[0];
  onTestFinished(async () => {
    if (prior) await db.execute(sql`update drizzle.live_snapshot set prepared_at=${prior.stamp}::timestamptz where id=1`);
    else await db.execute(sql`delete from drizzle.live_snapshot where id=1`);
  });
  await db.execute(sql`insert into drizzle.live_snapshot (id, prepared_at) values (1,now())
    on conflict (id) do update set prepared_at=now()`);
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('LIVE_DATABASE_URL', process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL);
  vi.stubEnv('DELIVERY_PUSH_PILOT', account.id);
  resetEnvCache();
  await db.insert(integrationSettings).values({ key: 'delivery:production:push', enabled: true });
  await a.post(status).send({ endpoint }).expect(200, { registered: false });
  expect((await a.get(history).expect(200)).body.enrolledAt).toBeNull();
  expect((await a.post(test).send({ kind: 'package' })).body).toMatchObject({ accepted: 0 });
  const phone = 'https://push.example/live';
  await a.post('/api/notifications/push/subscribe').set('User-Agent', 'iPhone').send({ endpoint: phone, keys }).expect(200);
  await a.post(status).send({ endpoint: phone }).expect(200, { registered: true });
  const event = { status: 'delivered' as const, carrier: 'ups', packageName: 'Local fixture', trackingNumber: 'mock-only' };
  expect(await sendSlackNotification(event)).toBe(true);
  expect(await sendSlackNotification(event)).toBe(false);
  expect(sent).toEqual([phone]);
  const result = await a.get(history).expect(200);
  expect(result.body).toEqual({ enrolledAt: expect.any(String), inAppAt: expect.any(String), pushAcceptedAt: expect.any(String) });
  expect(sent).toEqual([phone]);
});

it('only shows the latest real delivery since this account’s most recent phone registration', async () => {
  const a = await loggedIn(email);
  const b = await createUser({ email: 'other@example.com', role: 'admin' });
  const old = new Date('2026-01-01T00:00:00Z');
  const enrolledAt = new Date('2026-01-02T00:00:00Z');
  const latest = new Date('2026-01-04T00:00:00Z');
  const event = { userId: account.id, module: 'protrack', kind: 'delivered', title: 'Private title' };
  await db.insert(pushSubscriptions).values([
    { userId: account.id, endpoint, ...keys, userAgent: 'iPhone', createdAt: enrolledAt },
    { userId: account.id, endpoint: 'https://push.example/desktop', ...keys, userAgent: 'Desktop', createdAt: latest },
  ]);
  await db.insert(notifications).values([
    { ...event, createdAt: old, pushedAt: old },
    { ...event, kind: 'test', createdAt: latest, pushedAt: latest },
    { ...event, userId: b.id, createdAt: latest, pushedAt: latest },
    { ...event, module: 'other', createdAt: latest, pushedAt: latest },
  ]);
  await a.get(history).expect(200, { enrolledAt: enrolledAt.toISOString(), inAppAt: null, pushAcceptedAt: null });
  await db.insert(notifications).values([
    { ...event, createdAt: new Date('2026-01-03T00:00:00Z'), pushedAt: new Date('2026-01-03T00:00:01Z') },
    { ...event, createdAt: latest },
  ]);
  const res = await a.get(history).expect(200);
  expect(res.body).toEqual({ enrolledAt: enrolledAt.toISOString(), inAppAt: latest.toISOString(), pushAcceptedAt: null });
  expect(res.headers['cache-control']).toContain('no-store');
  expect(sent).toEqual([]);
  await agent().get(history).expect(401);
  await db.insert(userPermissionOverrides).values({ userId: account.id, module: 'protrack', level: 'none' });
  await a.get(history).expect(403);
});

it('a personal app mute isolates recipients, survives reload and restores per-event push rules', async () => {
  const a = await loggedIn(email);
  const b = await createUser({ email: 'coworker@example.test', role: 'project_manager' });
  const preferences = '/api/notifications/preferences';
  const emit = (kind: string) => notify(db, { userIds: [account.id, b.id], module: 'protrack', kind, title: 'Package' });
  await a.post('/api/notifications/push/subscribe').send({ endpoint, keys }).expect(200);
  await a.put(preferences).send({ category: 'event:protrack:delivered', push: false }).expect(200);
  await a.put(preferences).send({ category: 'event:protrack:pickup', inApp: false }).expect(200);
  await a.put(preferences).send({ module: 'protrack', enabled: false }).expect(200);
  await a.put(preferences).send({ module: 'protrack', enabled: true, userId: b.id }).expect(400);
  await a.put(preferences).send({ module: 'payments', enabled: true }).expect(403);
  await a.put(preferences).send({ category: 'event:feedback:feedback.reply', push: true }).expect(400);
  expect((await a.get(preferences).expect(200)).body.apps).toContainEqual(expect.objectContaining({ module: 'protrack', enabled: false }));
  expect(await emit('delivered')).toBe(1);
  expect(await emit('photo')).toBe(1);
  expect(sent).toEqual([]);
  expect((await db.select().from(notifications)).every(n => n.userId === b.id)).toBe(true);
  await a.put(preferences).send({ module: 'protrack', enabled: true }).expect(200);
  expect(await emit('delivered')).toBe(2);
  expect(await emit('picked_up')).toBe(1);
  expect(sent).toEqual([]);
  expect(await emit('photo')).toBe(2);
  expect(sent).toEqual([endpoint]);
});
