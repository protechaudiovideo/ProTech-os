// What the client has in front of them (CLP-030..033): one row per proposal version or change order with when it
// was sent, first opened, how often viewed, signed, accepted or declined and paid; Ben is told at each step and it
// all goes on the customer's timeline.
import { and, eq, sql } from 'drizzle-orm';
import { clientDocuments, type ClientDocKind, type ClientDocument } from '@shared/schema';
import type { Db } from '../../db';
import { addTimeline } from '../../crm/timeline';
import { notify } from '../../platform/notifications';
import { adminIds } from '../../lifecycle/approvals';

export async function findDocument(db: Db, kind: ClientDocKind, refId: string): Promise<ClientDocument | null> {
  const [row] = await db.select().from(clientDocuments).where(and(eq(clientDocuments.kind, kind), eq(clientDocuments.refId, refId)));
  return row ?? null;
}

export async function upsertDocument(db: Db, input: { kind: ClientDocKind; refId: string; changeOrderId?: string | null; jobId: string; customerId: string | null; title: string }): Promise<ClientDocument> {
  const [row] = await db
    .insert(clientDocuments)
    .values({ kind: input.kind, refId: input.refId, changeOrderId: input.changeOrderId ?? null, jobId: input.jobId, customerId: input.customerId, title: input.title.slice(0, 300) })
    .onConflictDoUpdate({ target: [clientDocuments.kind, clientDocuments.refId], set: { jobId: input.jobId, customerId: input.customerId, title: input.title.slice(0, 300), updatedAt: new Date() } })
    .returning();
  return row!;
}

export async function updateDocument(db: Db, id: string, patch: Partial<typeof clientDocuments.$inferInsert>): Promise<ClientDocument> {
  const [row] = await db.update(clientDocuments).set({ ...patch, updatedAt: new Date() }).where(eq(clientDocuments.id, id)).returning();
  return row!;
}

const KIND_WORD: Record<string, string> = { proposal: 'Proposal', change_order: 'Change order' };

export type Step = 'viewed' | 'signed' | 'accepted' | 'declined' | 'paid';

const STEP_TITLE: Record<Step, (d: ClientDocument) => string> = {
  viewed: (d) => `The client opened ${d.kind === 'proposal' ? 'the proposal' : 'the change order'}: ${d.title}`,
  signed: (d) => `${KIND_WORD[d.kind]} signed: ${d.title}`,
  accepted: (d) => `${KIND_WORD[d.kind]} accepted: ${d.title}`,
  declined: (d) => `Change order declined by the client: ${d.title}`,
  paid: (d) => `${d.kind === 'proposal' ? 'Deposit' : 'Change order'} paid: ${d.title}`,
};

/** The notification service checks current price and payment access for admins and the sender. */
export async function notifyStep(db: Db, d: ClientDocument, step: Step, body?: string) {
  const ids = new Set(await adminIds(db));
  if (d.sentById) ids.add(d.sentById);
  await notify(db, {
    userIds: [...ids], module: 'proposals', kind: `client_${step}`, title: STEP_TITLE[step](d), body,
    url: d.kind === 'proposal' ? `/proposals/quotes/${encodeURIComponent(d.refId)}?tab=protech` : `/projects/${d.jobId}?tab=change-orders`,
    dedupeKey: `client-portal:${d.id}:${step}`,
  });
}

// Keep the historical (module, sourceRef) pair stable on retries. CRM uses
// this step, rather than text matching, to withhold payments and scope prices.
type PortalTimelineKey = Step | `choices:${string}` | `sent:${string}` | `declined:${number}` | `reminder:${string}`;
export async function timeline(db: Db, d: ClientDocument, key: PortalTimelineKey, title: string, body?: string | null, actorUserId?: string | null) {
  if (!d.customerId) return;
  await addTimeline(db, { customerId: d.customerId, projectId: d.jobId, kind: d.kind === 'proposal' ? 'proposal' : 'document', module: 'proposals', sourceRef: `client-portal:${d.id}:${key}`, title, body: body ?? null, actorUserId: actorUserId ?? null });
}

/**
 * The client opened the document. The first open notifies Ben and goes on the timeline; every open counts. Opens by
 * a signed-in ProTech OS person (checking the link) are not counted.
 */
export async function recordView(db: Db, d: ClientDocument, opts: { staff: boolean }): Promise<ClientDocument> {
  if (opts.staff) return d;
  const now = new Date();
  const [row] = await db
    .update(clientDocuments)
    .set({ viewCount: sql`${clientDocuments.viewCount} + 1`, lastViewedAt: now, firstViewedAt: sql`coalesce(${clientDocuments.firstViewedAt}, ${now})`, updatedAt: now })
    .where(eq(clientDocuments.id, d.id))
    .returning();
  if (!d.firstViewedAt) {
    await timeline(db, row!, 'viewed', STEP_TITLE.viewed(row!));
    await notifyStep(db, row!, 'viewed');
  }
  return row!;
}

/** The status line for ProTech OS screens. */
export function documentStatus(d: ClientDocument | null) {
  if (!d) return null;
  const iso = (v: Date | null) => v?.toISOString() ?? null;
  return {
    id: d.id, kind: d.kind, title: d.title,
    firstSentAt: iso(d.firstSentAt), lastSentAt: iso(d.lastSentAt), firstViewedAt: iso(d.firstViewedAt), lastViewedAt: iso(d.lastViewedAt), viewCount: d.viewCount,
    remindersSent: d.remindersSent, signedAt: iso(d.signedAt), signerName: d.signerName, acceptedAt: iso(d.acceptedAt), declinedAt: iso(d.declinedAt), declineReason: d.declineReason,
    // Finance-authorized status reads attach ledger evidence. Send and link responses do not.
    paidAt: null,
  };
}
