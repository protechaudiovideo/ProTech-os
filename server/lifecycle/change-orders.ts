import { assertChangeBench } from '../engineering/bench-sync';
// Change orders (plan 5.5 "stop the leak", LIF-040..049).
//  - One rolling draft per job (a partial unique index keeps it to one). Field captures (photo + note), the daily
//    report's scope changes, bots (MCP change_order_add_item) and Purchasing (orders outside the accepted scope)
//    all add to it, with duplicates removed (a dedupe key per job) and no catch-all "extra parts" line.
//  - Labor is billed at the change-order rate from the business rules ($125/hr per technician, D-41).
//  - A credit needs a recorded promise (what was promised, by whom, when).
//  - "Send" locks the draft as "Ready for Ben" (nothing goes to the client) and the next capture opens a new
//    draft. Ben approves it (then it is ready to send, with a PDF) or sends it back (its lines return to the
//    draft). A person marks it sent to the client.
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { clientDocuments, changeOrderItems, changeOrders, type ChangeOrder, type ChangeOrderItem } from '@shared/schema';
import { changeOrderTotals, isCatchAll, lineAmountCents, normText, type CoItemKind, type CoSource } from '@shared/lifecycle';
import type { Db } from '../db';
import { badRequest, conflict, notFound } from '../lib/http';
import { getBusinessRule } from '../rules/store';

export interface AddItemInput {
  jobId: string;
  kind: CoItemKind;
  description: string;
  quantity?: number;
  unitPriceCents?: number | null;
  technicians?: number | null;
  hours?: number | null;
  creditCents?: number | null;
  promiseNote?: string | null;
  promisedBy?: string | null;
  promisedOn?: string | null;
  note?: string | null;
  photoFileId?: string | null;
  source: CoSource;
  sourceRef?: string | null;
  /** Same key on the same job is stored once. Bots, reports and Purchasing get one from the text when not given. */
  dedupeKey?: string | null;
  by: { userId: string | null; name: string };
}

export async function changeOrderRateCents(db: Db): Promise<number> {
  return (await getBusinessRule(db, 'laborRates')).changeOrderPerTechCents;
}

/** The job's open draft, made when first needed (numbered after the job's last change order). */
export async function getOrCreateDraft(db: Db, jobId: string): Promise<ChangeOrder> {
  const [existing] = await db.select().from(changeOrders).where(and(eq(changeOrders.jobId, jobId), eq(changeOrders.status, 'draft')));
  if (existing) return existing;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`change-order:${jobId}`}))`);
    const [again] = await tx.select().from(changeOrders).where(and(eq(changeOrders.jobId, jobId), eq(changeOrders.status, 'draft')));
    if (again) return again;
    const [{ n }] = (await tx.execute(sql`select coalesce(max(seq), 0)::int + 1 as n from core.change_orders where job_id = ${jobId}`)).rows as Array<{ n: number }>;
    const [row] = await tx.insert(changeOrders).values({ jobId, seq: Number(n), status: 'draft' }).returning();
    return row!;
  });
}

function validate(input: AddItemInput) {
  const description = input.description.trim();
  if (!description) throw badRequest('Describe the change.');
  if (input.kind !== 'note' && isCatchAll(description)) throw badRequest('Name the item or the work. A catch-all line like “extra parts” is not allowed on a change order.', 'catch_all');
  if (input.kind === 'credit') {
    if (!input.promiseNote?.trim() || !input.promisedBy?.trim()) throw badRequest('A credit needs the promise recorded: what was promised and who promised it.', 'credit_needs_promise');
  }
  if (input.kind === 'labor' && input.technicians != null && input.technicians < 1) throw badRequest('Labor needs at least one technician.');
  return description;
}

/** Adds a line to the job's draft. Returns the existing line (deduped: true) when the same key was added before. */
export async function addChangeOrderItem(db: Db, input: AddItemInput): Promise<{ item: ChangeOrderItem; changeOrder: ChangeOrder; deduped: boolean }> {
  const description = validate(input);
  const autoKey = ['bot', 'purchasing', 'daily_report'].includes(input.source) ? `${input.source}:${input.kind}:${normText(description)}` : null;
  const dedupeKey = input.dedupeKey?.trim() || autoKey;
  if (dedupeKey) {
    const [dupe] = await db.select().from(changeOrderItems).where(and(eq(changeOrderItems.jobId, input.jobId), eq(changeOrderItems.dedupeKey, dedupeKey)));
    if (dupe) {
      const [co] = await db.select().from(changeOrders).where(eq(changeOrders.id, dupe.changeOrderId));
      return { item: dupe, changeOrder: co!, deduped: true };
    }
  }
  const draft = await getOrCreateDraft(db, input.jobId);
  const [item] = await db.insert(changeOrderItems).values({
    changeOrderId: draft.id, jobId: input.jobId, kind: input.kind, description, quantity: input.quantity ?? 1,
    unitPriceCents: input.kind === 'equipment' || input.kind === 'scope' ? input.unitPriceCents ?? null : null,
    technicians: input.kind === 'labor' ? input.technicians ?? null : null, hours: input.kind === 'labor' ? input.hours ?? null : null,
    creditCents: input.kind === 'credit' ? input.creditCents ?? null : null,
    promiseNote: input.kind === 'credit' ? input.promiseNote?.trim() ?? null : null, promisedBy: input.kind === 'credit' ? input.promisedBy?.trim() ?? null : null,
    promisedOn: input.kind === 'credit' ? input.promisedOn ?? null : null,
    note: input.note?.trim() || null, photoFileId: input.photoFileId ?? null, source: input.source, sourceRef: input.sourceRef ?? null, dedupeKey,
    createdById: input.by.userId, createdByName: input.by.name,
  }).onConflictDoNothing().returning();
  if (!item) {
    // Lost a race to the same key.
    const [dupe] = await db.select().from(changeOrderItems).where(and(eq(changeOrderItems.jobId, input.jobId), eq(changeOrderItems.dedupeKey, dedupeKey!)));
    const [co] = await db.select().from(changeOrders).where(eq(changeOrders.id, dupe!.changeOrderId));
    return { item: dupe!, changeOrder: co!, deduped: true };
  }
  await db.update(changeOrders).set({ updatedAt: new Date() }).where(eq(changeOrders.id, draft.id));
  return { item, changeOrder: draft, deduped: false };
}

export async function loadChangeOrder(db: Db, id: string) {
  const [co] = await db.select().from(changeOrders).where(eq(changeOrders.id, id));
  if (!co) throw notFound('No such change order.');
  return co;
}

export const activeItems = (db: Db, coId: string) =>
  db.select().from(changeOrderItems).where(and(eq(changeOrderItems.changeOrderId, coId), isNull(changeOrderItems.removedAt))).orderBy(asc(changeOrderItems.createdAt));

export interface ItemPatch { description?: string; quantity?: number; unitPriceCents?: number | null; technicians?: number | null; hours?: number | null; creditCents?: number | null; promiseNote?: string | null; promisedBy?: string | null; promisedOn?: string | null; note?: string | null }

/** Edit a line while its change order is a draft or waiting for Ben. */
export async function updateChangeOrderItem(db: Db, itemId: string, patch: ItemPatch) {
  const [item] = await db.select().from(changeOrderItems).where(eq(changeOrderItems.id, itemId));
  if (!item || item.removedAt) throw notFound('No such line.');
  const co = await loadChangeOrder(db, item.changeOrderId);
  if (!['draft', 'ready'].includes(co.status)) throw conflict('This change order is already decided; lines can no longer change.', 'locked');
  const next = { ...item, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as ChangeOrderItem;
  validate({ ...next, kind: next.kind as CoItemKind, source: next.source as CoSource, by: { userId: null, name: '' } });
  const [after] = await db.update(changeOrderItems).set({
    description: next.description.trim(), quantity: next.quantity, unitPriceCents: next.unitPriceCents, technicians: next.technicians, hours: next.hours,
    creditCents: next.creditCents, promiseNote: next.promiseNote, promisedBy: next.promisedBy, promisedOn: next.promisedOn, note: next.note,
  }).where(eq(changeOrderItems.id, itemId)).returning();
  return { before: item, after: after! };
}

/** Takes a line off a draft (kept in the table, marked removed). */
export async function removeChangeOrderItem(db: Db, itemId: string, userId: string | null) {
  const [item] = await db.select().from(changeOrderItems).where(eq(changeOrderItems.id, itemId));
  if (!item || item.removedAt) throw notFound('No such line.');
  const co = await loadChangeOrder(db, item.changeOrderId);
  if (!['draft', 'ready'].includes(co.status)) throw conflict('This change order is already decided; lines can no longer change.', 'locked');
  await db.update(changeOrderItems).set({ removedAt: new Date(), removedById: userId }).where(eq(changeOrderItems.id, itemId));
  return item;
}

export async function totalsFor(db: Db, co: ChangeOrder) {
  const items = await activeItems(db, co.id);
  const rate = co.laborRateCents ?? (await changeOrderRateCents(db));
  return { items, rate, ...changeOrderTotals(items, rate) };
}

/** "Send": lock the draft as Ready for Ben. Every line must be priced; credits carry their promise already. */
export async function lockForApproval(db: Db, coId: string, userId: string) {
  const co = await loadChangeOrder(db, coId);
  if (co.status !== 'draft') throw conflict('Only a draft can be sent for approval.', 'not_draft');
  const { items, rate, unpriced } = await totalsFor(db, co);
  const billable = items.filter((i) => i.kind !== 'note');
  if (!billable.length) throw badRequest('Add at least one line before sending.', 'empty');
  if (unpriced) throw badRequest(`${unpriced} line${unpriced === 1 ? ' needs' : 's need'} a price (or technicians and hours) before sending.`, 'unpriced');
  const [after] = await db.update(changeOrders).set({ status: 'ready', readyAt: new Date(), readyById: userId, laborRateCents: rate, updatedAt: new Date() })
    .where(and(eq(changeOrders.id, coId), eq(changeOrders.status, 'draft'))).returning();
  if (!after) throw conflict('Someone else already sent it.', 'not_draft');
  return after;
}

export async function decideChangeOrder(db: Db, coId: string, decision: 'approve' | 'decline', userId: string, note: string | null) {
  const co = await loadChangeOrder(db, coId);
  if (co.status !== 'ready') throw conflict('Only a change order waiting for approval can be approved or sent back.', 'not_ready');
  const [after] = await db.update(changeOrders).set({ status: decision === 'approve' ? 'approved' : 'declined', decidedAt: new Date(), decidedById: userId, decisionNote: note, updatedAt: new Date() })
    .where(and(eq(changeOrders.id, coId), eq(changeOrders.status, 'ready'))).returning();
  if (!after) throw conflict('Someone else already decided it.', 'not_ready');
  if (decision === 'decline') {
    // Its lines go back on the job's draft, so nothing is lost.
    const items = await activeItems(db, coId);
    if (items.length) {
      const draft = await getOrCreateDraft(db, co.jobId);
      await db.update(changeOrderItems).set({ changeOrderId: draft.id }).where(and(eq(changeOrderItems.changeOrderId, coId), isNull(changeOrderItems.removedAt)));
    }
  }
  return after;
}

export async function markChangeOrderSent(db: Db, coId: string, userId: string) {
  await assertChangeBench(db, coId);
  const [after] = await db.update(changeOrders).set({ status: 'sent', sentAt: new Date(), sentById: userId, updatedAt: new Date() })
    .where(and(eq(changeOrders.id, coId), eq(changeOrders.status, 'approved'))).returning();
  if (!after) throw conflict('Only an approved change order can be marked sent.', 'not_approved');
  return after;
}

export interface CoLineView {
  id: string; kind: string; description: string; quantity: number; technicians: number | null; hours: number | null; note: string | null;
  photoUrl: string | null; source: string; createdByName: string | null; createdAt: string;
  promise: { note: string; by: string; on: string | null } | null;
  unitPriceCents?: number | null; creditCents?: number | null; amountCents?: number | null;
}
export interface CoView {
  id: string; seq: number; status: string; title: string | null; readyAt: string | null; decidedAt: string | null; decisionNote: string | null; sentAt: string | null;
  field?: ChangeOrder['field'];
  fixedPrice?: boolean;
  clientSigned?: boolean;
  clientDeclined?: boolean;
  lines: CoLineView[];
  laborRateCents?: number; totalCents?: number; unpriced?: number;
}

/** The job's change orders, newest first; prices and totals only for people who see money. */
export async function listChangeOrders(db: Db, jobId: string, money: boolean, canReviewField = false): Promise<CoView[]> {
  const cos = await db.select().from(changeOrders).where(eq(changeOrders.jobId, jobId)).orderBy(desc(changeOrders.seq));
  const defaultRate = money ? await changeOrderRateCents(db) : 0;
  const docs = cos.length ? await db.select({ changeOrderId: clientDocuments.changeOrderId,
    signedAt: clientDocuments.signedAt, acceptedAt: clientDocuments.acceptedAt, declinedAt: clientDocuments.declinedAt })
    .from(clientDocuments).where(and(eq(clientDocuments.jobId, jobId), eq(clientDocuments.kind, 'change_order'))) : [];
  const byOrder = new Map(docs.map(d => [d.changeOrderId, d]));
  const out: CoView[] = [];
  for (const co of cos) {
    const items = await activeItems(db, co.id);
    if (co.status === 'declined' && !items.length && !money) continue;
    const rate = co.laborRateCents ?? defaultRate;
    const t = money ? changeOrderTotals(items, rate) : null;
    const doc = byOrder.get(co.id);
    out.push({
      ...(co.field && { fixedPrice: true, ...(money && canReviewField && { field: co.field }) }),
      ...(doc && { clientSigned: !!(doc.signedAt && doc.acceptedAt && !doc.declinedAt), clientDeclined: !!doc.declinedAt }),
      id: co.id, seq: co.seq, status: co.status, title: co.title, readyAt: co.readyAt?.toISOString() ?? null, decidedAt: co.decidedAt?.toISOString() ?? null,
      decisionNote: co.decisionNote, sentAt: co.sentAt?.toISOString() ?? null,
      lines: items.map((i) => ({
        id: i.id, kind: i.kind, description: i.description, quantity: i.quantity, technicians: i.technicians, hours: i.hours, note: i.note,
        photoUrl: i.photoFileId ? `/api/files/${i.photoFileId}` : null, source: i.source, createdByName: i.createdByName, createdAt: i.createdAt.toISOString(),
        promise: i.kind === 'credit' && i.promiseNote ? { note: i.promiseNote, by: i.promisedBy ?? '', on: i.promisedOn } : null,
        ...(money ? { unitPriceCents: i.unitPriceCents, creditCents: i.creditCents, amountCents: lineAmountCents(i, rate) } : {}),
      })),
      ...(t ? { laborRateCents: rate, totalCents: t.totalCents, unpriced: t.unpriced } : {}),
    });
  }
  return out;
}

/** Change orders not yet sent to the client: drafts with lines, waiting for Ben, approved but not sent. */
export async function unsentChangeOrderSummaries(db: Db) {
  const rows = (await db.execute(sql`select co.id, co.job_id, co.seq, co.status, p.name as job_name, c.display_name as customer_name,
      (select count(*)::int from core.change_order_items i where i.change_order_id = co.id and i.removed_at is null) as lines
    from core.change_orders co join core.projects p on p.id = co.job_id left join core.customers c on c.id = p.customer_id
    where co.status in ('draft', 'ready', 'approved') order by co.updated_at, co.id`)).rows as Array<Record<string, unknown>>;
  return rows.filter((r) => Number(r.lines) > 0).map(r => ({
    id: String(r.id), jobId: String(r.job_id), seq: Number(r.seq), status: String(r.status),
    jobName: String(r.job_name), customerName: (r.customer_name as string | null) ?? null, lines: Number(r.lines),
  }));
}

// Office totals are not needed by the agent queue. Keep price calculations out of that read path.
export async function unsentChangeOrders(db: Db) {
  const list = await unsentChangeOrderSummaries(db);
  const out = [];
  for (const r of list) {
    const co = await loadChangeOrder(db, r.id);
    const t = await totalsFor(db, co);
    out.push({ ...r, status: co.status, totalCents: t.totalCents, unpriced: t.unpriced });
  }
  return out;
}
