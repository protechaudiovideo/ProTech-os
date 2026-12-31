import { it } from 'vitest';
import assert from 'node:assert/strict';
import { PgDialect } from 'drizzle-orm/pg-core';
import { pushConfigured } from '../../server/platform/notifications';
import '../../server/platform/notification-tools';
import { agentRestRoutes } from '../../server/platform/mcp';
import type { Db } from '../../server/db';

it('limits notification metadata to the caller and explicitly scoped modules', async () => {
  const dialect = new PgDialect();
  const queries: unknown[][] = [];
  const db = { select(fields?: object) {
    if (fields) assert.deepEqual(Object.keys(fields).sort(), ['createdAt','id','kind','readAt']);
    return { from: () => ({ where: (q: Parameters<typeof dialect.sqlToQuery>[0]) => {
      queries.push(dialect.sqlToQuery(q).params);
      return fields ? { orderBy: () => ({ limit: () => ({ offset: () => [] }) }) } : [];
    } }) };
  } } as unknown as Db;
  const run = agentRestRoutes(db).stack.find(l => l.route?.path === '/tools/:name')!.route!.stack[0]!.handle as Function;
  const principal = { userId: 'me', via: 'token', access: { inventory: 'view', balances: 'manage' }, scopes: ['core:read','inventory:read'] };
  const call = async (name: string, body: object) => {
    let result: { category: string }[] = [];
    await run({ principal, params: { name }, body }, { json(v: { result: typeof result }) { result = v.result; } });
    return result;
  };
  await assert.rejects(call('core_notifications', { module: 'balances' }));
  await assert.rejects(call('core_notifications', { module: 'inventory', userId: 'other' }));
  await assert.rejects(call('core_notifications', { module: '__proto__' }));
  await call('core_notifications', { module: 'inventory', unreadOnly: true });
  const prefs = await call('core_notification_preferences', {});
  assert.deepEqual(queries, [['me', 'inventory'], ['me']]);
  assert.deepEqual(prefs.map(p => p.category), ['low_stock','other']);
  assert.deepEqual(await call('core_notification_preferences', { includeDeliveryInfo: true }), {
    categories: prefs, channels: { inApp: true, webPushConfigured: pushConfigured(), nativeIOSPushSupported: false }, deviceEnrollment: 'unknown',
  });
  await assert.rejects(call('core_notification_preferences', { includeDeliveryInfo: true, userId: 'other' }));
  const view = await call('core_notification_preferences', { includeApps: true }) as unknown as import('@shared/notifications').NotificationPreferencesView;
  assert.deepEqual(view.apps.map(a => a.module), ['feedback', 'inventory']);
  assert.ok(view.apps.find(a => a.module === 'inventory')?.events.some(e => e.category === 'event:inventory:reserved_conflict'));
  await assert.rejects(call('core_notification_preferences', { includeApps: true, enabled: false }));
});
