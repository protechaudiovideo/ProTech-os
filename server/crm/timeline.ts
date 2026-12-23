import { sql, type SQL } from 'drizzle-orm';
import { seesFinances } from '@shared/money';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { timelineEvents } from '@shared/schema';
import type { Db } from '../db';

export const TIMELINE_KINDS = ['note', 'text', 'email', 'call', 'document', 'proposal', 'project', 'lead', 'signature', 'link'] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];

// Some financial activity titles include amounts and invoice numbers. Apply
// this at the source, before counts, order, limits or read-only previews.
export function timelineVisibility(p: Principal, field: SQL = sql`${timelineEvents.module}`) {
  if (p.via !== 'device' && seesFinances(p) && hasScope(p, 'balances', 'view')) return sql`true`;
  return sql`coalesce(${field}, '') not in ('money', 'balances', 'billing', 'payments')`;
}

/** Adds one event to a customer's timeline. With a sourceRef, the same event is stored once. */
export async function addTimeline(
  db: Db,
  e: { customerId: string; kind: TimelineKind; title: string; body?: string | null; occurredAt?: Date; projectId?: string | null; module?: string; sourceRef?: string; actorUserId?: string | null },
) {
  const [row] = await db
    .insert(timelineEvents)
    .values({
      customerId: e.customerId, kind: e.kind, title: e.title, body: e.body ?? null, occurredAt: e.occurredAt ?? new Date(),
      projectId: e.projectId ?? null, module: e.module ?? 'crm', sourceRef: e.sourceRef ?? null, actorUserId: e.actorUserId ?? null,
    })
    .onConflictDoNothing()
    .returning();
  return row ?? null;
}
