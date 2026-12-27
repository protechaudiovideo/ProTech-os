import { isDeepStrictEqual } from 'node:util';
import { and, asc, eq, gt, ilike, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { changeOrderItems, changeOrders, clientDocuments, products, projects, timelineEvents } from '@shared/schema';
import { CHANGE_ORDER_TECH_RATE_CENTS, fieldPrice, needsOwnerReview, type FieldChangeInput } from '@shared/field-change';
import { isCatchAll } from '@shared/lifecycle';
import type { Db } from '../db';
import { audit } from '../core/audit';
import { addTimeline } from '../crm/timeline';
import { badRequest, conflict } from '../lib/http';
import { currentPrincipal } from '../access/middleware';
import { requestChangeOrderApproval } from './approvals';
import { currentChangeSite, lockChangeJob, totalsFor } from './change-orders';
import type { JobRef } from './store';

const eligible = and(eq(products.isActive, true), sql`${products.isDiscontinued} is not true`,
  sql`${products.isClientSupplied} is not true`, gt(products.unitPriceCents, 0), lte(products.unitPriceCents, 100_000_000));

export async function fieldProducts(db: Db, q: string) {
  const term = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
  const rows = await db.select({ id: products.id, name: products.name, model: products.model,
    part: products.partNumber, price: products.unitPriceCents }).from(products)
    .where(and(eligible, or(ilike(products.name, term), ilike(products.model, term), ilike(products.partNumber, term), ilike(products.brand, term))))
    .orderBy(asc(products.name), asc(products.id)).limit(25);
  return rows.map(p => ({ id: p.id, name: p.name, sku: p.model || p.part || '', priceCents: p.price! }));
}

export function signedFor(jobId: string) {
  return and(eq(clientDocuments.jobId, jobId), eq(clientDocuments.kind, 'change_order'),
    isNotNull(clientDocuments.acceptedTotalCents), isNotNull(clientDocuments.acceptedAt), isNotNull(clientDocuments.signedAt), isNull(clientDocuments.declinedAt));
}

export async function issueFieldChange(db: Db, req: Request, job: JobRef, input: FieldChangeInput) {
  const p = currentPrincipal(req);
  const customerId = job.customerId;
  if (!customerId) throw conflict('Link a customer to this job first.');
  const free = input.kind === 'courtesy';

  if (isCatchAll(input.description)) throw badRequest('Describe the specific work or equipment.');
  if (input.kind === 'correction' && !input.review.ourMistake) throw badRequest('A ProTech correction must be marked as our mistake.');
  if (!!input.sourceItemId !== !!input.sourceDescription) throw badRequest('Reopen the original change item before converting it.');
  if (input.discountCents && !input.reason) throw badRequest('Explain the discount for the office.');
  if ((input.kind === 'extension') !== !!input.parentId) throw badRequest('Choose the signed change this additional work belongs to.');
  const ids = input.items.map(i => i.productId);
  if (new Set(ids).size !== ids.length) throw badRequest('Use one quantity per product.');

  return db.transaction(async tx => {
    // The office draft allocator takes this same lock. Retries and concurrent office captures cannot share a number.
    await lockChangeJob(tx, job.id);
    const [current] = await tx.select().from(projects).where(eq(projects.id, job.id)).for('share');
    if (current?.customerId !== customerId) throw conflict('The customer changed. Reopen the job.');
    const reviewedSite = await currentChangeSite(tx, { jobId: job.id, reviewedSite: null });
    const sourceRef = 'field-change:' + job.id + ':' + input.requestId;
    const [prior] = await tx.select().from(changeOrders).where(and(eq(changeOrders.jobId, job.id),
      sql`${changeOrders.field} ->> 'requestId' = ${input.requestId}`));
    const retryConflict = () => conflict('This request has already been used. Refresh the job and review the existing change.');
    if (prior) {
      if (prior.readyById !== p.userId || !isDeepStrictEqual(prior.field, input)) throw retryConflict();
      // Replays of a prior quote must use its locked amount, including pre-policy discounts.
      const stored = await totalsFor(tx, prior);
      return { coId: prior.id, seq: prior.seq, totalCents: stored.totalCents, status: prior.status, repeated: true };
    }
    const [note] = await tx.select().from(timelineEvents).where(and(eq(timelineEvents.module, 'lifecycle'), eq(timelineEvents.sourceRef, sourceRef)));
    if (note) {
      if (!free || note.actorUserId !== p.userId || note.body !== input.description) throw retryConflict();
      return { coId: null, seq: null, totalCents: 0, repeated: true };
    }
    if ((input.minutes || input.separateTrip) && input.technicians == null) throw badRequest('Enter the number of technicians for this visit.');
    const { totalCents } = fieldPrice(input);
    const { billableMinutes, totalCents: fullPrice } = fieldPrice({ ...input, kind: 'addition', discountCents: 0 });
    if (free && (input.discountCents || !input.reason || !fullPrice)) throw badRequest('Record the work, equipment or time and the reason for this proposed courtesy.');
    if (fullPrice > 2_147_483_647) throw badRequest('Check the equipment quantities and crew time.');
    if (!free && (!input.schedule || totalCents <= 0 || totalCents > 2_147_483_647)) throw badRequest('Check the schedule and enter a positive total, or record a courtesy note.');
    let sourceReview: FieldChangeInput['review'] | null = null;
    if (input.revisionOf) {
      // A returned field quote is revised as a complete fixed price. Never move its
      // labor into the office draft or reprice the source quote.
      const [old] = await tx.select().from(changeOrders).where(and(eq(changeOrders.jobId, job.id), eq(changeOrders.id, input.revisionOf)));
      const [next] = await tx.select({ id: changeOrders.id }).from(changeOrders).where(and(eq(changeOrders.jobId, job.id),
        sql`${changeOrders.field} ->> 'revisionOf' = ${input.revisionOf}`));
      if (old) await currentChangeSite(tx, old);
      const [refusal] = old?.status === 'sent' ? await tx.select({ id: clientDocuments.id }).from(clientDocuments).where(and(
        eq(clientDocuments.jobId,job.id),eq(clientDocuments.customerId,customerId),eq(clientDocuments.kind,'change_order'),
        eq(clientDocuments.changeOrderId,old.id),eq(clientDocuments.refId,old.id),isNotNull(clientDocuments.declinedAt),
        isNull(clientDocuments.signedAt),isNull(clientDocuments.acceptedAt))).for('share') : [];
      if (!old?.field || (old.status !== 'declined' && !refusal) || next || old.field.sourceItemId !== input.sourceItemId ||
        old.field.parentId !== input.parentId || old.field.sourceDescription !== input.sourceDescription) {
        throw conflict('Only the latest returned field change can be revised. Reopen it from the job.');
      }
    } else if (input.sourceItemId) {
      const [source] = await tx.select({ line: changeOrderItems, order: changeOrders }).from(changeOrderItems)
        .innerJoin(changeOrders, eq(changeOrders.id, changeOrderItems.changeOrderId))
        .where(and(eq(changeOrderItems.id, input.sourceItemId), eq(changeOrderItems.jobId, job.id), eq(changeOrders.jobId, job.id)))
        .for('update');
      if (!source || source.order.status !== 'draft' || source.order.field || source.line.kind !== 'scope' || source.line.removedAt ||
        source.line.unitPriceCents != null || source.line.description !== input.sourceDescription) {
        throw conflict('The source is no longer the same open, unpriced scope item. Refresh before quoting it.');
      }
      // Reclassifying a protected office issue cannot bypass its owner's decision.
      sourceReview = source.line.review;
      await currentChangeSite(tx, source.order);
      const projected = await tx.execute(sql`select 1 from proposals.change_order_links where lifecycle_change_order_id = ${source.order.id} limit 1`);
      if (projected.rowCount) throw conflict('This item is already linked to a proposal. Reconcile the office draft first.');
      await tx.update(changeOrderItems).set({ removedAt: new Date(), removedById: p.userId }).where(eq(changeOrderItems.id, source.line.id));
      await tx.update(changeOrders).set({ updatedAt: new Date() }).where(eq(changeOrders.id, source.order.id));
    }
    if (input.parentId) {
      const [parent] = await tx.select({ id: clientDocuments.id }).from(clientDocuments)
        .innerJoin(changeOrders, eq(changeOrders.id, clientDocuments.changeOrderId))
        .where(and(signedFor(job.id), eq(changeOrders.jobId, job.id), eq(changeOrders.status, 'sent'), eq(clientDocuments.customerId, customerId),
          eq(clientDocuments.changeOrderId, input.parentId), eq(clientDocuments.refId, input.parentId))).for('share');
      if (!parent) throw conflict('Choose a change already signed by this client for this job.');
    }
    const catalog = ids.length ? await tx.select().from(products).where(and(eligible, inArray(products.id, ids))).for('share') : [];
    const equipment = input.items.map(item => {
      const product = catalog.find(row => row.id === item.productId);
      if (!product || product.unitPriceCents !== item.unitPriceCents) throw conflict('A catalog item or price changed. Remove it and select it again.', 'catalog_changed');
      return { kind: 'equipment', description: product.name, quantity: item.quantity, unitPriceCents: item.unitPriceCents, sourceRef: product.id };
    });
    const review = needsOwnerReview(input, sourceReview) || !!input.revisionOf;
    const fieldCosts = input.items.map(item => ({ productId: item.productId, quantity: item.quantity,
      unitCostCents: catalog.find(product => product.id === item.productId)?.unitCostCents ?? null }));
    const [{ seq }] = await tx.select({ seq: sql<number>`coalesce(max(${changeOrders.seq}), 0)::int + 1` }).from(changeOrders).where(eq(changeOrders.jobId, job.id));
    const now = new Date();
    const [co] = await tx.insert(changeOrders).values({ jobId: job.id, seq, title: 'Change order ' + seq, status: review ? 'ready' : 'approved', reviewedSite, fieldCosts,
      decidedById: review ? null : p.userId, decidedAt: review ? null : now, readyById: p.userId, readyAt: now, field: input, laborUnit: 'capped_technician_hour', laborRateCents: CHANGE_ORDER_TECH_RATE_CENTS }).returning();
    const common = { changeOrderId: co.id, jobId: job.id, source: 'field', createdById: p.userId, createdByName: p.name };
    await tx.insert(changeOrderItems).values([
      { ...common, kind: 'note', description: input.description },
      ...equipment.map(item => ({ ...common, ...item })),
      ...(billableMinutes ? [{ ...common, kind: 'labor', description: 'Installation', technicians: input.technicians, hours: billableMinutes / 60 }] : []),
      ...(input.discountCents ? [{ ...common, kind: 'credit', description: 'Agreed discount', creditCents: input.discountCents,
        promiseNote: 'Included in the fixed price', promisedBy: p.name }] : []),
    ]);
    if (review) await requestChangeOrderApproval(tx, co);
    await addTimeline(tx, { customerId, projectId: job.id, kind: 'document', module: 'lifecycle', sourceRef,
      title: 'Change order ' + seq + (review ? ' pending owner review' : ' prepared for client review'),
      body: free ? 'A no-charge request needs a decision.' : input.description, actorUserId: p.userId });
    await audit(tx, req, { module: 'crm', action: 'change_order.field_prepared', entity: 'change_order', entityId: co.id,
      after: { jobId: job.id, seq, status: co.status, sourceItemId: input.sourceItemId, revisionOf: input.revisionOf,
        kind: input.kind, hasDiscount: input.discountCents > 0, exception: input.review.exception, ourMistake: input.review.ourMistake } });
    return { coId: co.id, seq, totalCents, status: co.status, repeated: false };
  });
}
