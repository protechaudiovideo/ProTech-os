import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { notificationPreferences, notifications, pushSubscriptions, users } from '@shared/schema';
import { items, folders, locations, alertOutbox, projectDeductionFlags as flags } from '@shared/schema/inventory';
import { projectDeductionSchema } from '@shared/inventory/project-deductions';
import { receiveProjectDeduction, retryProjectDeduction } from '../../server/inventory/integrations/project-deductions';
import { notifyReservationConflict } from '../../server/inventory/integrations/reservation-conflict-notice';
import { setPushSender } from '../../server/platform/notifications';
import { resetEnvCache } from '../../server/env';
import { createUser, db, loggedIn, resetDb } from './helpers';

const ownerEmail = 'owner@example.test';
const sent: { endpoint: string; payload: string; committed: boolean }[] = [];
let owner: string;
function deduct(line = 'test-line') {
  return receiveProjectDeduction(projectDeductionSchema.parse({
    projectItemId: line, eventId: line, projectId: 'request', projectName: 'Private requester',
    actorName: 'Private technician', itemName: 'Private receiver', quantity: 1,
    fromStatus: 'Inventory', toStatus: 'Van',
  }));
}

beforeEach(async () => {
  await resetDb();
  owner = (await createUser({ role: 'admin', email: ownerEmail })).id;
  vi.stubEnv('GAVIN_ALERT_WEBHOOK_URL', undefined);
  vi.stubEnv('GAVIN_ALERT_WEBHOOK_SECRET', undefined);
  vi.stubEnv('DELIVERY_PUSH_PILOT', owner);
  vi.stubEnv('VAPID_PUBLIC_KEY', 'sample-public');
  vi.stubEnv('VAPID_PRIVATE_KEY', 'sample-private');
  resetEnvCache();
  sent.length = 0;
  setPushSender(async (sub, payload) => {
    const [committed] = await db.select({ id: flags.id }).from(flags);
    sent.push({ endpoint: sub.endpoint, payload, committed: !!committed });
    return {};
  });
  await db.insert(pushSubscriptions).values({ userId: owner, endpoint: 'https://push.example/owner', auth: 'test', p256dh: 'test' });
  await db.insert(locations).values({ id: 'projects', name: 'Projects' });
  await db.insert(folders).values({ id: 'held', locationId: 'projects', name: 'Private reservation' });
  await db.insert(items).values({ folderId: 'held', name: 'Private receiver', category: 'equipment', cost: '521.22', quantity: 3 });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); resetEnvCache(); });

it('notifies only the owner after commit, once per new conflict, with no private details or stock changes', async () => {
  const other = await createUser({ role: 'admin', email: 'other@example.test' });
  await db.insert(pushSubscriptions).values({ userId: other.id, endpoint: 'https://push.example/other', auth: 'test', p256dh: 'test' });
  await Promise.all([deduct(), deduct()]);
  await retryProjectDeduction('test-line');
  const [flag] = await db.select().from(flags);
  await notifyReservationConflict(flag.id); // exercise the native dedupe key independently
  const url = '/inventory/reservations?conflict=' + flag.id;
  expect(await db.select().from(notifications)).toMatchObject([
    { userId: owner, kind: 'reserved_conflict', module: 'inventory', data: null, url, pushedAt: expect.any(Date) },
  ]);
  expect(sent).toMatchObject([{ endpoint: 'https://push.example/owner', committed: true }]);
  expect(JSON.parse(sent[0].payload)).toMatchObject({ url });
  expect(sent[0].payload).not.toMatch(/private|521\.22/i);
  expect(await db.select().from(items)).toMatchObject([{ quantity: 3 }]);
  expect(await db.select().from(alertOutbox)).toMatchObject([{ flagId: flag.id, status: 'queued', attempts: 0 }]);

  const path = '/api/inventory/reservation-overview?conflict=' + flag.id;
  const signedIn = await loggedIn(ownerEmail);
  const read = await signedIn.get(path).expect(200);
  expect(read.body.conflict).toEqual({ open: true, folderIds: ['held'] });
  expect(read.text).not.toMatch(/private requester|private technician|private receiver|521\.22/i);
  expect((await (await loggedIn(other.email)).get(path).expect(200)).body.conflict).toBeUndefined();
  await db.update(flags).set({ resolvedAt: new Date() }).where(eq(flags.id, flag.id));
  expect((await signedIn.get(path).expect(200)).body.conflict).toEqual({ open: false, folderIds: [] });
});

it('fails closed for missing, malformed, multiple, non-admin, inactive or pending pilots and never backfills', async () => {
  const technician = await createUser({ role: 'technician', email: 'technician@example.test' });
  const inactive = await createUser({ role: 'admin', active: false, email: 'inactive@example.test' });
  const pending = await createUser({ role: 'admin', email: 'pending@example.test' });
  await db.update(users).set({ authMethod: 'google', inviteAcceptedAt: null }).where(eq(users.id, pending.id));
  const invalid = [undefined, '*', owner + ',' + technician.id, technician.id, inactive.id, pending.id];
  for (const [i, value] of invalid.entries()) {
    vi.stubEnv('DELIVERY_PUSH_PILOT', value);
    await deduct('line-' + i);
  }
  const history = await db.select().from(alertOutbox);
  expect(history).toHaveLength(invalid.length);
  vi.stubEnv('DELIVERY_PUSH_PILOT', owner);
  await retryProjectDeduction('line-0');
  expect(await db.select().from(alertOutbox)).toEqual(history);
  expect(await db.select().from(notifications)).toHaveLength(0);
  expect(sent).toHaveLength(0);
  await deduct('new');
  expect(sent).toHaveLength(1);
});

it('respects both push and in-app preferences', async () => {
  await db.insert(notificationPreferences).values({ userId: owner, category: 'other', push: false });
  await deduct();
  await db.update(notificationPreferences).set({ inApp: false }).where(eq(notificationPreferences.userId, owner));
  await deduct('second');
  expect(await db.select().from(notifications)).toMatchObject([{ userId: owner, pushedAt: null }]);
  expect(sent).toHaveLength(0);
});

it('keeps a conflict blocked when the phone provider fails', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  setPushSender(async () => { throw new Error('private provider details'); });
  expect(await deduct()).toMatchObject({ result: 'needs_review' });
  expect(await retryProjectDeduction('test-line')).toMatchObject({ reason: 'reserved_conflict_open' });
  expect(await db.select().from(items)).toMatchObject([{ quantity: 3 }]);
  expect(await db.select().from(notifications)).toMatchObject([{ pushedAt: null }]);
  expect(JSON.stringify(errors.mock.calls)).not.toContain('private provider details');
});

it('allows the eligible owner to mute reservation alerts without changing a stock decision', async () => {
  const a = await loggedIn(ownerEmail);
  const category = 'event:inventory:reserved_conflict';
  await a.put('/api/notifications/preferences').send({ category, inApp: false }).expect(200);
  expect(await deduct('first-muted')).toMatchObject({ result: 'needs_review' });
  expect(await db.select().from(notifications)).toHaveLength(0);
  expect(sent).toHaveLength(0);
  await a.put('/api/notifications/preferences').send({ category, inApp: true }).expect(200);
  expect(await deduct('second-active')).toMatchObject({ result: 'needs_review' });
  expect(await db.select().from(notifications)).toMatchObject([{ userId: owner, kind: 'reserved_conflict' }]);
  expect(sent).toHaveLength(1);
  expect(await db.select().from(items)).toMatchObject([{ quantity: 3 }]);
});
