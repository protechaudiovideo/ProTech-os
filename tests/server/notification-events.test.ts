import { expect, it } from 'vitest';
import { notificationPreferences, notifications, users } from '@shared/schema';
import type { NotificationPreferencesView } from '@shared/notifications';
import type { Principal } from '../../server/access/permissions';
import type { Db } from '../../server/db';
import { eventFor, notificationEvents, notificationSettings } from '../../server/platform/notification-events';
import { notificationRoutes, notify, notifyInApp, sendPrivateTestNotification } from '../../server/platform/notifications';

// The real routes and dispatch logic, with delivery disabled and no credentials.
// The backing store is deliberately scoped to this test only.
function fixture() {
  type Row = Pick<typeof notificationPreferences.$inferSelect, 'userId' | 'category' | 'inApp' | 'push'>;
  const rows: Row[] = [];
  const sent: (typeof notifications.$inferInsert)[] = [];
  const p: Principal = { userId: 'me', name: 'Me', email: 'me@example.test', roleId: 'role', roleName: 'Staff',
    via: 'session', isAdmin: false, access: {
    inventory: 'edit', protrack: 'view', photos: 'view', projects: 'edit', timeclock: 'view', crm: 'none',
  } };
  const db = {
    select: () => ({ from: (table: unknown) => ({ where: () => {
      if (table === users) return [{ id: p.userId }];
      if (table === notificationPreferences) return rows;
      return [];
    } }) }),
    insert: (table: unknown) => ({ values: (value: Row | typeof sent) => {
      if (table === notifications && Array.isArray(value)) {
        sent.push(...value);
        return { onConflictDoNothing: () => ({ returning: () => value }) };
      }
      if (table !== notificationPreferences || Array.isArray(value)) throw Error('unexpected write');
      return { onConflictDoUpdate: ({ set }: { set: Partial<Row> }) => {
        const saved = rows.find(row => row.category === value.category && value.userId === row.userId);
        if (saved) Object.assign(saved, set);
        else rows.push(value);
      } };
    } }),
  } as unknown as Db;
  const routes = notificationRoutes(db);
  const put = routes.stack.find(l => l.route?.path === '/preferences' && l.route.stack[0]?.method === 'put')!.route!.stack[0]!.handle as Function;
  async function save(body: object) {
    let updated!: NotificationPreferencesView;
    await put({ principal: p, body }, { json(result: NotificationPreferencesView) { updated = result; } });
    return updated;
  }
  const send = (module: string, kind: string, preferenceKind?: string, category?: string) =>
    notify(db, { module, kind, category, preferenceKind, title: 'Sample', userIds: [p.userId] });
  return { db, rows, sent, p, save, send };
}

it('has one setting per event, including existing aliases and private tests', () => {
  expect(new Set(notificationEvents.map(e => e.category)).size).toBe(notificationEvents.length);
  for (const event of notificationEvents) {
    for (const kind of [event.kind, ...event.aliases]) expect(eventFor(event.module, kind)).toBe(event);
  }
  expect(eventFor('protrack', 'picked_up')).toEqual(eventFor('protrack', 'pickup'));
  expect(eventFor('protrack', 'test')).toEqual(eventFor('protrack', 'delivered'));
  expect(eventFor('inventory', 'test')).toEqual(eventFor('inventory', 'reserved_conflict'));
  expect(eventFor('crm', 'invoice_approval')?.app).toBe('invoices');
  expect(eventFor('crm', 'payment_received')?.app).toBe('payments');
  expect(eventFor('crm', 'daily_report')?.app).toBe('projects');
  for (const kind of ['feedback.reply', 'feedback.live', 'feedback.planned', 'feedback.blocked']) {
    expect(eventFor('feedback', kind)?.pushSupported).toBe(false);
  }
});

it('preserves old opt-outs, isolates subtypes and restores choices on unmute', async () => {
  const { db, p, send, save, sent } = fixture();
  await save({ category: 'other', inApp: false, push: false });
  const photo = 'event:protrack:photo';
  const read = async () => (await notificationSettings(db, p)).apps.find(a => a.module === 'protrack')!;
  expect((await read()).events.find(e => e.category === photo)).toMatchObject({ inApp: false, push: false });
  await save({ category: photo, push: true });
  expect(await send('protrack', 'photo')).toBe(0);
  await save({ category: photo, inApp: true });
  expect(await send('protrack', 'photo')).toBe(1);
  expect(await send('protrack', 'processed')).toBe(0);
  expect(await send('protrack', 'package_exception', undefined, 'package_exception')).toBe(1);
  await save({ module: 'protrack', enabled: false });
  expect((await read()).enabled).toBe(false);
  expect(await send('protrack', 'photo')).toBe(0);
  expect(await send('protrack', 'package_exception', undefined, 'package_exception')).toBe(0);
  expect(await sendPrivateTestNotification(db, p, 'package')).toMatchObject({ ok: false });
  expect(await sendPrivateTestNotification(db, p, 'general')).toMatchObject({ ok: true, pushed: false });
  await save({ module: 'protrack', enabled: true });
  expect((await read()).events.find(e => e.category === photo)).toMatchObject({ inApp: true, push: true });
  expect(await send('protrack', 'photo')).toBe(1);
  expect(await send('protrack', 'processed')).toBe(0);
  expect(sent.map(n => n.kind)).toEqual(['photo', 'package_exception', 'test', 'photo']);
});

it('applies the same stock switch to immediate and scheduled checks while keeping other alerts separate', async () => {
  const { db, p, send, save } = fixture();
  p.access.inventory = 'manage';
  await save({ category: 'other', inApp: false });
  expect(await send('inventory', 'low_stock', undefined, 'low_stock')).toBe(1);
  expect(await send('inventory', 'alert', 'low_stock')).toBe(0);
  const low = (await notificationSettings(db, p)).apps.find(a => a.module === 'inventory')?.events.find(e => e.category === 'event:inventory:low_stock');
  expect(low).toMatchObject({ description: expect.stringContaining('Immediate alerts are currently off'), inApp: true, push: false });
  await save({ category: 'event:inventory:low_stock', inApp: false });
  await save({ category: 'other', inApp: true });
  expect(await send('inventory', 'low_stock', undefined, 'low_stock')).toBe(0);
  expect(await send('inventory', 'alert', 'low_stock')).toBe(0);
  expect(await send('inventory', 'alert', 'ordered')).toBe(1);
  expect(await send('inventory', 'alert', 'low_wire')).toBe(1);
  await save({ category: 'event:timeclock:clock-request', inApp: false });
  expect(await send('timeclock', 'clock-event', 'clock-request')).toBe(0);
  expect(await send('timeclock', 'clock-event')).toBe(1);
  await save({ module: 'inventory', enabled: false });
  expect(await send('inventory', 'alert', 'low_wire')).toBe(0);
  expect(await send('inventory', 'test')).toBe(0);
  expect(await send('timeclock', 'clock-event')).toBe(1);
});

it('filters unavailable apps and restricted events, rejects unsupported writes and keeps feedback private', async () => {
  const { db, p, save, rows } = fixture();
  p.access.service = 'view';
  const { apps } = await notificationSettings(db, p);
  expect(apps.map(a => a.module)).toEqual(['conduit', 'feedback', 'inventory', 'protrack', 'projects', 'service', 'timeclock']);
  expect(apps.find(a => a.module === 'conduit')?.events).toEqual([]);
  expect(apps.flatMap(a => a.events).map(e => e.category)).not.toContain('event:service:service_billing_approval');
  for (const body of [{ module: 'conduit', enabled: true }, { module: 'accounting', enabled: false },
    { category: 'event:service:service_billing_approval', inApp: true }, { category: 'balances', push: true },
    { category: 'app:inventory', inApp: false }]) await expect(save(body)).rejects.toMatchObject({ status: 403 });
  const feedback = 'event:feedback:feedback.reply';
  for (const body of [{ category: feedback, push: true }, { module: 'inventory', enabled: false, userId: 'someone' },
    { category: feedback }, { category: feedback, inApp: true, enabled: false }]) await expect(save(body)).rejects.toMatchObject({ status: 400 });
  expect(rows).toEqual([]);
  await save({ category: feedback, inApp: false });
  expect(await notifyInApp(db, { module: 'feedback', kind: 'feedback.reply', title: 'Sample', userIds: ['me'] })).toBe(0);
});
