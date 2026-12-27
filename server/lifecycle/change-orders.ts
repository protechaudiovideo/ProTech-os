import { assertChangeBench } from '../engineering/bench-sync';
// Change orders (plan 5.5 "stop the leak", LIF-040..049).
//  - One rolling draft per job (a partial unique index keeps it to one). Field captures (photo + note), the daily
//    report's scope changes, bots (MCP change_order_add_item) and Purchasing (orders outside the accepted scope)
//    all add to it, with duplicates removed (a dedupe key per job) and no catch-all "extra parts" line.
//  - New orders lock the per-technician rate with a two-person billing limit. Existing orders retain their original unit and rate.
//  - A credit needs a recorded promise (what was promised, by whom, when).
//  - "Send" locks the draft as "Ready for Ben" (nothing goes to the client) and the next capture opens a new
//    draft. Ben approves it (then it is ready to send, with a PDF) or sends it back (its lines return to the
//    draft). A person marks it sent to the client.
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { clientDocuments, changeOrderItems, changeOrders, type ChangeOrder, type ChangeOrderItem } from '@shared/schema';
import { changeOrderTotals, isCatchAll, lineAmountCents, normText, type CoItemKind, type CoSource } from '@shared/lifecycle';
import type { Db } from '../db';
import { CHANGE_ORDER_TECH_RATE_CENTS, type ChangeReview } from '@shared/field-change';
import { getOperationsOwnerId } from '../access/owner';
import { addTimeline } from '../crm/timeline';
import { jobOr404 } from './store';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { getBusinessRule } from '../rules/store';

export interface AddItemInput {
  jobId: string;
  kind: CoItemKind;
  review?: ChangeReview;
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

export const changeLaborUnit = (co: Pick<ChangeOrder, 'laborUnit' | 'field'>) =>
  co.laborUnit ?? (co.field ? 'elapsed_crew_hour' : 'technician_hour');

/** Fallback for pre-policy office drafts only. */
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
    const [row] = await tx.insert(changeOrders).values({ jobId, seq: Number(n), status: 'draft', laborUnit: 'capped_technician_hour', laborRateCents: CHANGE_ORDER_TECH_RATE_CENTS }).returning();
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

// All office and field mutations serialize on the same job, including nested report transactions.
export async function lockChangeJob(db: Db, jobId: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'change-order:' + jobId}))`);
}

/** New decisions bind the reviewed change to the current client and site.
 * Legacy orders can lack this snapshot and still require an active customer. */
export async function currentChangeSite(db: Db, co: Pick<ChangeOrder,'jobId'|'reviewedSite'>) {
  const [site] = (await db.execute<{customerId:string;propertyId:string|null}>(sql`select p.customer_id as "customerId", p.property_id as "propertyId"
    from core.projects p join core.customers c on c.id=p.customer_id
    where p.id=${co.jobId} and c.is_active and c.removed_at is null and c.merged_into_id is null
      and lower(coalesce(p.status,'')) not in ('cancelled','canceled','deleted','archived','lost')
      and (p.property_id is null or exists (select 1 from core.properties s where s.id=p.property_id and s.customer_id=p.customer_id))
    for share of p,c`)).rows;
  if (!site || (co.reviewedSite && (site.customerId !== co.reviewedSite.customerId || site.propertyId !== co.reviewedSite.propertyId))) {
    throw conflict('The customer or site changed. Check this change order against the correct job before proceeding.');
  }
  return site;
}

async function withLine<T>(db: Db, itemId: string, apply: (tx: Db) => Promise<T>) {
  return db.transaction(async tx => {
    const [ref] = await tx.select({ jobId: changeOrderItems.jobId }).from(changeOrderItems).where(eq(changeOrderItems.id, itemId));
    if (!ref) throw notFound('No such line.');
    await lockChangeJob(tx, ref.jobId);
    return apply(tx);
  });
}

async function withOrder<T>(db: Db, coId: string, apply: (tx: Db) => Promise<T>) {
  return db.transaction(async tx => {
    const co = await loadChangeOrder(tx, coId);
    await lockChangeJob(tx, co.jobId);
    return apply(tx);
  });
}

/** Adds a line to the job's draft. Returns the existing line (deduped: true) when the same key was added before. */
export async function addChangeOrderItem(db: Db, input: AddItemInput): Promise<{ item: ChangeOrderItem; changeOrder: ChangeOrder; deduped: boolean }> {
  return db.transaction(async tx => {
    await lockChangeJob(tx, input.jobId);
    return insertItem(tx, input);
  });
}

async function insertItem(db: Db, input: AddItemInput) {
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
  let draft = await getOrCreateDraft(db, input.jobId);
  // A cleared draft is hidden from the office. Its next capture starts a fresh quote.
  if ((draft.laborUnit !== 'capped_technician_hour' || draft.laborRateCents !== CHANGE_ORDER_TECH_RATE_CENTS) && !(await activeItems(db, draft.id)).length) {
    [draft] = await db.update(changeOrders).set({ laborUnit: 'capped_technician_hour', laborRateCents: CHANGE_ORDER_TECH_RATE_CENTS })
      .where(eq(changeOrders.id, draft.id)).returning();
  }
  if (draft.laborUnit === 'capped_technician_hour' && input.kind === 'labor' && input.technicians == null) {
    throw badRequest('Enter the number of technicians for this labor line.');
  }
  const [item] = await db.insert(changeOrderItems).values({
    changeOrderId: draft.id, jobId: input.jobId, review: input.review, kind: input.kind, description, quantity: input.quantity ?? 1,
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

export interface ItemPatch { review?: ChangeReview; description?: string; quantity?: number; unitPriceCents?: number | null; technicians?: number | null; hours?: number | null; creditCents?: number | null; promiseNote?: string | null; promisedBy?: string | null; promisedOn?: string | null; note?: string | null }

/** Once submitted, return the order for changes before editing. */
export async function updateChangeOrderItem(db: Db, itemId: string, patch: ItemPatch, userId?: string) {
  return withLine(db, itemId, tx => updateLine(tx, itemId, patch, userId));
}

async function updateLine(db: Db, itemId: string, patch: ItemPatch, userId?: string) {
  const [item] = await db.select().from(changeOrderItems).where(eq(changeOrderItems.id, itemId));
  if (!item || item.removedAt) throw notFound('No such line.');
  const co = await loadChangeOrder(db, item.changeOrderId);
  if (co.status !== 'draft' || co.field) throw conflict('Return this change order to the draft before editing.', 'locked');
  const next = { ...item, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as ChangeOrderItem;
  if (co.laborUnit === 'capped_technician_hour' && item.kind === 'labor' && next.technicians == null) {
    throw badRequest('Enter the number of technicians for this labor line.');
  }
  const clearsHold = item.review && patch.review &&
    ((item.review.ourMistake && !patch.review.ourMistake) || (item.review.exception !== 'standard' && patch.review.exception === 'standard'));
  if (clearsHold && (!userId || await getOperationsOwnerId(db) !== userId)) throw conflict('Ben must clear an existing scope or mistake flag.');
  validate({ ...next, review: next.review ?? undefined, kind: next.kind as CoItemKind, source: next.source as CoSource, by: { userId: null, name: '' } });
  const [after] = await db.update(changeOrderItems).set({
    description: next.description.trim(), review: next.review, quantity: next.quantity, unitPriceCents: next.unitPriceCents, technicians: next.technicians, hours: next.hours,
    creditCents: next.creditCents, promiseNote: next.promiseNote, promisedBy: next.promisedBy, promisedOn: next.promisedOn, note: next.note,
  }).where(eq(changeOrderItems.id, itemId)).returning();
  return { before: item, after: after! };
}

/** Takes a line off a draft (kept in the table, marked removed). */
export async function removeChangeOrderItem(db: Db, itemId: string, userId: string | null) {
  return withLine(db, itemId, tx => removeLine(tx, itemId, userId));
}

async function removeLine(db: Db, itemId: string, userId: string | null) {
  const [item] = await db.select().from(changeOrderItems).where(eq(changeOrderItems.id, itemId));
  if (!item || item.removedAt) throw notFound('No such line.');
  const co = await loadChangeOrder(db, item.changeOrderId);
  if (co.status !== 'draft' || co.field) throw conflict('Return this change order to the draft before editing.', 'locked');
  await db.update(changeOrderItems).set({ removedAt: new Date(), removedById: userId }).where(eq(changeOrderItems.id, itemId));
  return item;
}

export async function totalsFor(db: Db, co: ChangeOrder) {
  const items = await activeItems(db, co.id);
  const rate = co.laborRateCents ?? (await changeOrderRateCents(db));
  const totals = changeOrderTotals(items, rate, changeLaborUnit(co));
  return { items, rate, ...totals, totalCents: co.field?.kind === 'courtesy' ? 0 : totals.totalCents };
}

/** "Send": lock the draft as Ready for Ben. Every line must be priced; credits carry their promise already. */
export async function lockForApproval(db: Db, coId: string, userId: string) {
  return withOrder(db, coId, tx => submitDraft(tx, coId, userId));
}

async function submitDraft(db: Db, coId: string, userId: string) {
  const co = await loadChangeOrder(db, coId);
  if (co.status !== 'draft') throw conflict('Only a draft can be sent for approval.', 'not_draft');
  const { items, rate, unpriced } = await totalsFor(db, co);
  const billable = items.filter((i) => i.kind !== 'note');
  if (!billable.length) throw badRequest('Add at least one line before sending.', 'empty');
  if (unpriced) throw badRequest(`${unpriced} line${unpriced === 1 ? ' needs' : 's need'} a price or labor details before sending.`, 'unpriced');
  if (billable.some(line => !line.review)) throw badRequest('Record who requested each change and whether we made a mistake before review.', 'review_required');
  const reviewedSite = await currentChangeSite(db, co);
  const [after] = await db.update(changeOrders).set({ reviewedSite, status: 'ready', readyAt: new Date(), readyById: userId, laborRateCents: rate, updatedAt: new Date() })
    .where(and(eq(changeOrders.id, coId), eq(changeOrders.status, 'draft'))).returning();
  if (!after) throw conflict('Someone else already sent it.', 'not_draft');
  return after;
}

export async function decideChangeOrder(db: Db, coId: string, decision: 'approve' | 'decline', userId: string, note: string | null) {
  return withOrder(db, coId, tx => decideLocked(tx, coId, decision, userId, note));
}

async function decideLocked(db: Db, coId: string, decision: 'approve' | 'decline', userId: string, note: string | null) {
  if ((await getOperationsOwnerId(db)) !== userId) throw forbidden('Only the company owner can decide this change. Check the owner account.');
  const co = await loadChangeOrder(db, coId);
  if (co.status !== 'ready') throw conflict('Only a change order waiting for approval can be approved or sent back.', 'not_ready');
  if (decision === 'approve') await currentChangeSite(db, co);
  const courtesy = co.field?.kind === 'courtesy';
  const [after] = await db.update(changeOrders).set({ status: decision === 'approve' ? courtesy ? 'courtesy' : 'approved' : 'declined', decidedAt: new Date(), decidedById: userId, decisionNote: note, updatedAt: new Date() })
    .where(and(eq(changeOrders.id, coId), eq(changeOrders.status, 'ready'))).returning();
  if (!after) throw conflict('Someone else already decided it.', 'not_ready');
  if (decision === 'approve' && courtesy) {
    const job = await jobOr404(db, co.jobId);
    if (!job.customerId) throw conflict('Reconnect the customer before recording a courtesy.');
    await addTimeline(db, { customerId: job.customerId, projectId: job.id, module: 'lifecycle', kind: 'note',
      sourceRef: 'courtesy:' + co.id, title: 'Courtesy work · no charge', body: co.field!.description, actorUserId: userId });
  }
  if (decision === 'decline' && !co.field) {
    // Its lines go back on the job's draft, so nothing is lost.
    const items = await activeItems(db, coId);
    if (items.length) {
      const draft = await getOrCreateDraft(db, co.jobId);
      // Returning lines must never change the price of either set of labor.
      if (items.some(i => i.kind === 'labor') && (changeLaborUnit(co) !== changeLaborUnit(draft) || co.laborRateCents !== draft.laborRateCents)) {
        if ((await activeItems(db, draft.id)).some(i => i.kind === 'labor')) {
          throw conflict('Finish the current draft before returning labor with a different rate or billing unit.');
        }
        await db.update(changeOrders).set({ laborUnit: changeLaborUnit(co), laborRateCents: co.laborRateCents }).where(eq(changeOrders.id, draft.id));
      }
      await db.update(changeOrderItems).set({ changeOrderId: draft.id }).where(and(eq(changeOrderItems.changeOrderId, coId), isNull(changeOrderItems.removedAt)));
    }
  }
  return after;
}

export async function markChangeOrderSent(db: Db, coId: string, userId: string, source: 'manual' | 'portal' = 'manual') {
  return withOrder(db, coId, async tx => {
    const co = await loadChangeOrder(tx, coId);
    await currentChangeSite(tx, co);
    await assertChangeBench(tx, coId);
    const links = await tx.execute(sql`select 1 from proposals.change_order_links where lifecycle_change_order_id = ${coId} limit 1`);
    if (links.rowCount) throw conflict('This change already has a proposal. Review it there before sharing another document.');
    // The lifecycle's sent state locks the scope for signing. Only the manual
    // action attests to a send here. Portal delivery supplies its own receipt.
    return markSent(tx, coId, source === 'manual' ? userId : null);
  });
}

async function markSent(db: Db, coId: string, userId: string | null) {
  const [after] = await db.update(changeOrders).set({ status: 'sent', sentAt: userId ? new Date() : null, sentById: userId, updatedAt: new Date() })
    .where(and(eq(changeOrders.id, coId), eq(changeOrders.status, 'approved'))).returning();
  if (!after) throw conflict('Only an approved change order can be marked sent.', 'not_approved');
  return after;
}

export interface CoLineView {
  id: string; kind: string; description: string; quantity: number; technicians: number | null; hours: number | null; note: string | null;
  photoUrl: string | null; source: string; createdByName: string | null; createdAt: string;
  review?: ChangeReview | null;
  reviewComplete: boolean;
  promise: { note: string; by: string; on: string | null } | null;
  unitPriceCents?: number | null; creditCents?: number | null; amountCents?: number | null;
}
export interface CoView {
  laborUnit: ReturnType<typeof changeLaborUnit>;
  id: string; seq: number; status: string; title: string | null; readyAt: string | null; decidedAt: string | null; decisionNote: string | null; sentAt: string | null;
  field?: ChangeOrder['field'];
  fixedPrice?: boolean;
  courtesy?: boolean;
  sourceReview?: ChangeReview;
  scopeAccepted: boolean;
  sourceItemId?: string;
  revisedById?: string;
  privateEquipmentCostCents?: number | null;
  clientSigned?: boolean;
  clientDeclined?: boolean;
  lines: CoLineView[];
  laborRateCents?: number; totalCents?: number; unpriced?: number;
}

/** The job's change orders, newest first; prices and totals only for people who see money. */
export async function listChangeOrders(db: Db, jobId: string, money: boolean, canReviewField = false, owner = false): Promise<CoView[]> {
  const cos = await db.select().from(changeOrders).where(eq(changeOrders.jobId, jobId)).orderBy(desc(changeOrders.seq));
  const defaultRate = money ? await changeOrderRateCents(db) : 0;
  const job = await jobOr404(db, jobId);
  const docs = cos.length ? await db.select({ changeOrderId: clientDocuments.changeOrderId,
    customerId: clientDocuments.customerId, acceptedTotalCents: clientDocuments.acceptedTotalCents, refId: clientDocuments.refId, signedAt: clientDocuments.signedAt, acceptedAt: clientDocuments.acceptedAt, declinedAt: clientDocuments.declinedAt })
    .from(clientDocuments).where(and(eq(clientDocuments.jobId, jobId), eq(clientDocuments.kind, 'change_order'))) : [];
  const byOrder = new Map(docs.filter(d => job.customerId && d.customerId === job.customerId && d.changeOrderId === d.refId).map(d => [d.changeOrderId, d]));
  const revisions = new Map(cos.flatMap(c => c.field?.revisionOf ? [[c.field.revisionOf, c.id] as const] : []));
  const out: CoView[] = [];
  for (const co of cos) {
    const items = await activeItems(db, co.id);
    if (co.status === 'declined' && !items.length && !money) continue;
    if (co.status === 'draft' && !items.length) continue;
    if (!canReviewField && co.field?.kind === 'courtesy') continue;
    const rate = co.laborRateCents ?? defaultRate;
    const laborUnit = changeLaborUnit(co);
    const t = money ? changeOrderTotals(items, rate, laborUnit) : null;
    const doc = byOrder.get(co.id);
    const scopeAccepted = !!(doc?.signedAt && doc.acceptedAt && !doc.declinedAt && doc.acceptedTotalCents != null && co.status === 'sent');
    const costs = co.fieldCosts;
    const [source] = co.field?.sourceItemId && money && canReviewField ?
      await db.select({review:changeOrderItems.review}).from(changeOrderItems)
        .where(and(eq(changeOrderItems.jobId,job.id),eq(changeOrderItems.id,co.field.sourceItemId))) : [];
    out.push({
      laborUnit, scopeAccepted,
      ...(source?.review && { sourceReview: source.review }),
      ...(co.field?.kind === 'courtesy' && { courtesy: true }),
      ...(co.field?.sourceItemId && { sourceItemId: co.field.sourceItemId }),
      ...(revisions.has(co.id) && { revisedById: revisions.get(co.id) }),
      ...(money && owner && costs?.length && { privateEquipmentCostCents: costs.every(c => c.unitCostCents != null) ?
        costs.reduce((sum, c) => sum + c.quantity * c.unitCostCents!, 0) : null }),
      ...(co.field && { fixedPrice: true, ...(money && canReviewField && { field: co.field }) }),
      ...(doc && { clientSigned: scopeAccepted, clientDeclined: !!doc.declinedAt }),
      id: co.id, seq: co.seq, status: co.status, title: co.title, readyAt: co.readyAt?.toISOString() ?? null, decidedAt: co.decidedAt?.toISOString() ?? null,
      decisionNote: money ? co.decisionNote : null, sentAt: co.sentAt?.toISOString() ?? null,
      lines: items.map((i) => ({
        id: i.id, kind: i.kind, description: !money && /[$€£]|\b(?:USD|dollars?|cents?)\b/i.test(i.description) ? '[Description contains pricing]' : i.description,
        quantity: i.quantity, technicians: i.technicians, hours: i.hours, note: money ? i.note : null,
        reviewComplete: !!(i.review ?? co.field?.review),
        ...(money && canReviewField && { review: i.review }),
        photoUrl: i.photoFileId ? `/api/files/${i.photoFileId}` : null, source: i.source, createdByName: i.createdByName, createdAt: i.createdAt.toISOString(),
        promise: money && i.kind === 'credit' && i.promiseNote ? { note: i.promiseNote, by: i.promisedBy ?? '', on: i.promisedOn } : null,
        ...(money ? { unitPriceCents: i.unitPriceCents, creditCents: i.creditCents, amountCents: lineAmountCents(i, rate, laborUnit) } : {}),
      })),
      ...(t ? { laborRateCents: rate, totalCents: scopeAccepted ? doc!.acceptedTotalCents! : co.field?.kind === 'courtesy' ? 0 : t.totalCents, unpriced: t.unpriced } : {}),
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
