import { createHash } from 'node:crypto';
import { asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { auditLogs, packages, trackingEvents, users } from '@shared/schema/protrack';
import type { Db } from '../db';
import { conflict, forbidden } from '../lib/http';
import { storageLocationLabel } from './transitions';

// Only the reviewed Dec 28 snapshot handoffs independently matched to processing
// receipts. The batch itself stays outside Git. No arbitrary writes or imports.
const reviewed = '1ee2a2a2b9b482642bb35fb5d62cc6b5fd97d9fe928bc89e05a7273bfa634fcd';
export const handoff = z.object({
  id: z.string().uuid(), tracking: z.string(), carrier: z.string(), name: z.string(),
  status: z.enum(['pending', 'in_transit', 'delivered']), archived: z.boolean(),
  by: z.string(), location: z.string(), eventId: z.string().uuid(), at: z.string().datetime(),
}).strict();
export type Handoff = z.infer<typeof handoff>;

export function checkHandoffs(items: Handoff[]) {
  if (createHash('sha256').update(JSON.stringify(items)).digest('hex') !== reviewed)
    throw forbidden('Only the reviewed handoff records can be reconciled.');
}

// Keep this separate from normal processing. It restores a recorded event and
// the original person, never a new photo count, delivery or processing alert.
export function reconcileHandoffs(db: Db, items: Handoff[], confirm: boolean) {
  return db.transaction(async tx => {
    const ids = items.map(i => i.id);
    const rows = await tx.select().from(packages).where(inArray(packages.id, ids)).orderBy(asc(packages.id)).for('update');
    const people = await tx.select({ id: users.id }).from(users).where(inArray(users.id, items.map(i => i.by)));
    const history = await tx.select().from(trackingEvents).where(inArray(trackingEvents.packageId, ids));
    const pending: Handoff[] = [];
    for (const item of items) {
      const row = rows.find(p => p.id === item.id);
      const events = history.filter(e => e.packageId === item.id && e.status === 'processed');
      if (!row || row.isReturn || row.trackingNumber !== item.tracking || row.carrier !== item.carrier ||
          row.name !== item.name || !people.some(u => u.id === item.by))
        throw conflict('Package identity, return flag or technician changed.');
      if (row.status === 'processed' && row.processedBy === item.by && row.processedLocation === item.location &&
          events.some(e => e.id === item.eventId && e.timestamp.toISOString() === item.at)) continue;
      if (row.status !== item.status || row.isArchived !== item.archived || row.processedBy !== null ||
          row.processedLocation !== null || events.length)
        throw conflict('A package handoff changed. Review the records again.');
      pending.push(item);
    }
    if (confirm && pending.length) {
      for (const item of pending) {
        await tx.update(packages).set({ status: 'processed', processedBy: item.by,
          processedLocation: item.location, lastUpdated: new Date() }).where(eq(packages.id, item.id));
      }
      await tx.insert(trackingEvents).values(pending.map(i => ({
        id: i.eventId, packageId: i.id, status: 'processed' as const, timestamp: new Date(i.at),
        description: 'Processed - stored in ' + storageLocationLabel(i.location),
      })));
      await tx.insert(auditLogs).values(pending.map(i => ({
        userId: i.by, entityId: i.id, entityType: 'package', action: 'process' as const,
        details: 'Original ProTrack handoff reconciled from recorded history', createdAt: new Date(i.at),
      })));
    }
    return { matched: items.length, alreadyRestored: items.length - pending.length,
      pending: confirm ? 0 : pending.length, restored: confirm ? pending.length : 0 };
  });
}
