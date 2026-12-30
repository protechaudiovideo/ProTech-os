import { beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { auditLogs, packages, trackingEvents, users } from '@shared/schema/protrack';
import { checkHandoffs, reconcileHandoffs, type Handoff } from '../../../server/protrack/handoff-repair';
import { db, resetDb } from '../helpers';

beforeEach(resetDb);
async function fixture(tracking: string): Promise<Handoff> {
  const [user] = await db.insert(users).values({ id: randomUUID() }).returning();
  const [row] = await db.insert(packages).values({ userId: user.id, name: 'Sensor', carrier: 'ups',
    trackingNumber: tracking, status: 'delivered', photos: ['original'], poNumber: 'Office' }).returning();
  return { id: row.id, tracking, carrier: row.carrier, name: 'Sensor', status: 'delivered', archived: false,
    by: user.id, location: 'van', eventId: randomUUID(), at: '2026-12-22T19:03:00.032Z' };
}

it('rejects arbitrary payloads and restores only the original staff event once', async () => {
  const item = await fixture('1Z111');
  expect(() => checkHandoffs(Array(31).fill(item))).toThrow(/reviewed/);
  expect(await reconcileHandoffs(db, [item], false)).toMatchObject({ pending: 1, restored: 0 });
  expect(await db.select().from(auditLogs)).toHaveLength(0);
  const results = await Promise.all([true, true].map(commit => reconcileHandoffs(db, [item], commit)));
  expect(results.map(r => r.restored).sort()).toEqual([0, 1]);
  expect(await db.select().from(packages)).toMatchObject([{ status: 'processed', processedBy: item.by,
    processedLocation: 'van', photos: ['original'], poNumber: 'Office' }]);
  expect(await db.select().from(trackingEvents)).toMatchObject([{ id: item.eventId, timestamp: new Date(item.at) }]);
  expect(await db.select().from(auditLogs)).toMatchObject([{ action: 'process', userId: item.by, createdAt: new Date(item.at) }]);
  await db.update(packages).set({ status: 'delivered', processedBy: null, processedLocation: null });
  await expect(reconcileHandoffs(db, [item], true)).rejects.toThrow(/changed/);
});

it('does not alter any package when one identity, technician, status or return flag conflicts', async () => {
  const a = await fixture('1Z112'), b = await fixture('1Z113');
  for (const changed of [{ tracking: '1Z114' }, { by: 'unknown' }, { name: 'New' }])
    await expect(reconcileHandoffs(db, [a, { ...b, ...changed }], true)).rejects.toThrow(/changed/);
  await db.update(packages).set({ isReturn: true }).where(eq(packages.id, b.id));
  await expect(reconcileHandoffs(db, [a, b], true)).rejects.toThrow(/changed/);
  await db.update(packages).set({ isReturn: false, status: 'canceled' }).where(eq(packages.id, b.id));
  await expect(reconcileHandoffs(db, [a, b], true)).rejects.toThrow(/changed/);
  expect(await db.select().from(auditLogs)).toHaveLength(0);
  expect(await db.select().from(trackingEvents)).toHaveLength(0);
  expect((await db.select().from(packages).where(eq(packages.id, a.id)))[0].status).toBe('delivered');
});
