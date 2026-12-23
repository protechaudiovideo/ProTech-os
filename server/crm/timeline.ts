import { sql, type SQL } from 'drizzle-orm';
import { canReadFinances, canReadScopePrices } from '../access/financial-activity';
import type { Principal } from '../access/permissions';
import { timelineEvents } from '@shared/schema';
import type { Db } from '../db';

export const TIMELINE_KINDS = ['note', 'text', 'email', 'call', 'document', 'proposal', 'project', 'lead', 'signature', 'link'] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];

// Portal payments and scope changes share the same module. The immutable
// source key identifies the step even for old rows and custom titles.
const eventColumns = { module: sql`${timelineEvents.module}`, ref: sql`${timelineEvents.sourceRef}` };
const portal = (ref: SQL) => sql`coalesce(${ref}, '') like 'client-portal:%'`;
const step = (ref: SQL) => sql`split_part(${ref}, ':', 3)`;

/** Apply before aggregation and limits, also on previews and customer links. Unknown steps stay private. */
export function timelineVisibility(p: Principal | null, fields = eventColumns) {
  if (p && canReadFinances(p)) return sql`true`;
  return sql`(coalesce(${fields.module}, '') not in ('money', 'balances', 'billing', 'payments')
    and (not (${portal(fields.ref)}) or ${step(fields.ref)} in ('accepted','signed','choices','declined','sent','viewed','reminder')))`;
}

/** A field tech needs the approval and job context. A document's title, body
 * and provider reference may carry a total or private delivery details. */
export function timelineContent(p: Principal | null) {
  const { kind, title, body, sourceRef } = timelineEvents;
  if (p && canReadScopePrices(p)) return { title, body, sourceRef };
  const ref = eventColumns.ref;
  const isPortal = portal(ref);
  return {
    title: sql<string>`case when ${isPortal} then
      (case when ${kind} = 'document' then 'Change order' else 'Proposal' end) ||
      (case ${step(ref)}
        when 'accepted' then ' accepted' when 'signed' then ' signed'
        when 'choices' then ' options updated' when 'declined' then ' declined'
        when 'viewed' then ' opened' when 'sent' then ' delivery update'
        when 'reminder' then ' follow-up review' else ' updated' end)
      else ${title} end`,
    body: sql<string | null>`case when not (${isPortal}) then ${body} end`,
    sourceRef: sql<string | null>`case when not (${isPortal}) then ${sourceRef} end`,
  };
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
