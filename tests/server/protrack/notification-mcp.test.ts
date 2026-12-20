import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { auditLog, notificationPreferences, notifications, pushSubscriptions, userPermissionOverrides } from '@shared/schema';
import { appSettings, packages, users as protrackUsers } from '@shared/schema/protrack';
import { resetEnvCache } from '../../../server/env';
import { setPushSender } from '../../../server/platform/notifications';
import { app, createUser, db, loggedIn, resetDb } from '../helpers';
import { botTokens, listTools } from '../projects/bot-tools';

const name = 'protrack_send_test_delivery_notification';
const mirror = '/api/agent/tools/' + name;
const sent: string[] = [];
const post = (token: string, path: string) => request(app).post(path).set('Authorization', 'Bearer ' + token);

async function call(token: string, args: object = {}) {
  const { body } = await post(token, '/mcp').set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }).expect(200);
  return { isError: !!body.error || !!body.result?.isError, text: body.error?.message ?? body.result?.content[0].text };
}

beforeEach(async () => {
  await resetDb();
  vi.stubEnv('VAPID_PUBLIC_KEY', 'sample-public');
  vi.stubEnv('VAPID_PRIVATE_KEY', 'sample-private');
  resetEnvCache();
  sent.length = 0;
  setPushSender(async ({ endpoint }) => {
    sent.push(endpoint);
    return {};
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

it('requires a write token and current Package Track edit access, keeping the UI route session-only', async () => {
  const { bot, mint } = await botTokens('Test owner', 'technician');
  const writer = await mint(['protrack:write']);
  const reader = await mint(['protrack:read']);
  expect(await listTools(writer)).toContainEqual(expect.objectContaining({ name }));
  expect(await listTools(reader)).not.toContainEqual(expect.objectContaining({ name }));
  expect((await call(reader)).isError).toBe(true);
  await post(reader, mirror).send({}).expect(403);
  await post(writer, '/api/notifications/test').send({ kind: 'package' }).expect(403);
  await (await loggedIn(bot.email)).post(mirror).send({}).expect(403);
  await db.insert(userPermissionOverrides).values({ userId: bot.id, module: 'protrack', level: 'view' });
  expect(await listTools(writer)).not.toContainEqual(expect.objectContaining({ name }));
  await post(writer, mirror).send({}).expect(403);
  expect(await db.select().from(notifications)).toHaveLength(0);
});

it('rejects recipient and content overrides on both transports before any side effect', async () => {
  const { mint } = await botTokens();
  const token = await mint(['protrack:write']);
  for (const args of [{ userId: 'another-user' }, { title: 'Custom text', body: 'Custom body' }]) {
    expect((await call(token, args)).isError).toBe(true);
    await post(token, mirror).send(args).expect(400);
  }
  expect(await db.select().from(notifications)).toHaveLength(0);
  expect(sent).toEqual([]);
});

it('keeps alert switches and the token owner’s preferences in force', async () => {
  const { bot, mint } = await botTokens();
  const token = await mint(['protrack:write']);
  await db.insert(appSettings).values({ id: 'default', slackDeliveredNotifications: false });
  expect(await call(token)).toMatchObject({ isError: true, text: expect.stringContaining('Delivery alerts are off') });
  await db.update(appSettings).set({ slackDeliveredNotifications: true });
  await db.insert(notificationPreferences).values({ userId: bot.id, category: 'other', inApp: false });
  const { body } = await post(token, mirror).send({}).expect(200);
  expect(body.result).toMatchObject({ ok: false, pushed: false, accepted: 0, reason: expect.stringMatching(/In the app/) });
  expect(await db.select().from(notifications)).toHaveLength(0);
  expect(sent).toEqual([]);
});

it('sends the fixed sample privately, reports counts and audits the bot without touching the team or packages', async () => {
  const { bot, mint } = await botTokens();
  const token = await mint(['protrack:write']);
  const teammate = await createUser({ email: 'teammate@example.com', role: 'admin' });
  const ownerEndpoint = 'https://push.example/owner';
  const keys = { p256dh: 'sample', auth: 'sample' };
  await db.insert(pushSubscriptions).values([
    { userId: bot.id, endpoint: ownerEndpoint, ...keys },
    { userId: teammate.id, endpoint: 'https://push.example/team', ...keys },
  ]);
  const result = await call(token);
  expect(result.isError).toBe(false);
  expect(JSON.parse(result.text)).toEqual({ ok: true, pushed: true, accepted: 1, expired: 0, failed: 0 });
  expect(sent).toEqual([ownerEndpoint]);
  expect(await db.select().from(notifications)).toMatchObject([{
    userId: bot.id, module: 'protrack', kind: 'test', url: '/protrack', pushedAt: expect.any(Date),
    title: '📦 Package Tracking - Delivered', body: expect.stringMatching(/^\[TEST\] UniFi .*\nNextFab - /),
  }]);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'tool.' + name))).toMatchObject([{
    actorKind: 'bot', actorUserId: bot.id, module: 'protrack', after: {},
  }]);
  expect(await db.select().from(packages)).toHaveLength(0);
  expect(await db.select().from(protrackUsers)).toHaveLength(0);
});
