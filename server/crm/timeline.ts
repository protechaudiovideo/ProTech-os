import { timelineEvents } from '@shared/schema';
import type { Db } from '../db';

export const TIMELINE_KINDS = ['note', 'text', 'email', 'call', 'document', 'proposal', 'project', 'lead', 'signature', 'link'] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];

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
