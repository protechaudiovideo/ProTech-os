import { isDeepStrictEqual } from 'node:util';
import { and, asc, eq, gt, ilike, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { changeOrderItems, changeOrders, clientDocuments, products, timelineEvents } from '@shared/schema';
import { FIELD_RATE_CENTS, fieldPrice, type FieldChangeInput } from '@shared/field-change';
import { isCatchAll } from '@shared/lifecycle';
import type { Db } from '../db';
import { audit } from '../core/audit';
import { addTimeline } from '../crm/timeline';
import { badRequest, conflict } from '../lib/http';
import { currentPrincipal } from '../access/middleware';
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
    isNotNull(clientDocuments.acceptedAt), isNotNull(clientDocuments.signedAt), isNull(clientDocuments.declinedAt));
}

export async function issueFieldChange(db: Db, req: Request, job: JobRef, input: FieldChangeInput) {
  const p = currentPrincipal(req);
  const customerId = job.customerId;
  if (!customerId) throw conflict('Link a customer to this job first.');
  const free = input.kind === 'courtesy';
  const { totalCents, billableMinutes } = fieldPrice(input);
  if (isCatchAll(input.description)) throw badRequest('Describe the specific work or equipment.');
  if (free && (input.discountCents || input.items.length || input.separateTrip)) throw badRequest('A courtesy note cannot include charges.');
  if (!free && (!input.schedule || totalCents <= 0 || totalCents > 2_147_483_647)) throw badRequest('Check the schedule and enter a positive total, or record a courtesy note.');
  if (input.discountCents && !input.reason) throw badRequest('Explain the discount for the office.');
  if ((input.kind === 'extension') !== !!input.parentId) throw badRequest('Choose the signed change this additional work belongs to.');
  const ids = input.items.map(i => i.productId);
  if (new Set(ids).size !== ids.length) throw badRequest('Use one quantity per product.');

  return db.transaction(async tx => {
    // The office draft allocator takes this same lock. Retries and concurrent office captures cannot share a number.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'change-order:' + job.id}))`);
    const sourceRef = 'field-change:' + job.id + ':' + input.requestId;
    const [prior] = await tx.select().from(changeOrders).where(and(eq(changeOrders.jobId, job.id),
      sql`${changeOrders.field} ->> 'requestId' = ${input.requestId}`));
    const retryConflict = () => conflict('This request has already been used. Refresh the job and review the existing change.');
    if (prior) {
      if (prior.decidedById !== p.userId || !isDeepStrictEqual(prior.field, input)) throw retryConflict();
      return { coId: prior.id, seq: prior.seq, totalCents, repeated: true };
    }
    const [note] = await tx.select().from(timelineEvents).where(and(eq(timelineEvents.module, 'lifecycle'), eq(timelineEvents.sourceRef, sourceRef)));
    if (note) {
      if (!free || note.actorUserId !== p.userId || note.body !== input.description) throw retryConflict();
      return { coId: null, seq: null, totalCents, repeated: true };
    }
    if (free) {
      await addTimeline(tx, { customerId, projectId: job.id, kind: 'note', module: 'lifecycle', sourceRef,
        title: 'Courtesy work · no charge', body: input.description, actorUserId: p.userId });
      await audit(tx, req, { module: 'crm', action: 'job.courtesy', entity: 'job', entityId: job.id, after: input });
      return { coId: null, seq: null, totalCents, repeated: false };
    }
    if (input.parentId) {
      const [parent] = await tx.select({ id: clientDocuments.id }).from(clientDocuments)
        .where(and(signedFor(job.id), eq(clientDocuments.customerId, customerId), eq(clientDocuments.changeOrderId, input.parentId))).for('share');
      if (!parent) throw conflict('Choose a change already signed by this client for this job.');
    }
    const catalog = ids.length ? await tx.select().from(products).where(and(eligible, inArray(products.id, ids))).for('share') : [];
    const equipment = input.items.map(item => {
      const product = catalog.find(row => row.id === item.productId);
      if (!product || product.unitPriceCents !== item.unitPriceCents) throw conflict('A catalog item or price changed. Remove it and select it again.', 'catalog_changed');
      return { kind: 'equipment', description: product.name, quantity: item.quantity, unitPriceCents: item.unitPriceCents, sourceRef: product.id };
    });
    const [{ seq }] = await tx.select({ seq: sql<number>`coalesce(max(${changeOrders.seq}), 0)::int + 1` }).from(changeOrders).where(eq(changeOrders.jobId, job.id));
    const now = new Date();
    const [co] = await tx.insert(changeOrders).values({ jobId: job.id, seq, title: 'Change order ' + seq, status: 'approved',
      decidedById: p.userId, decidedAt: now, readyById: p.userId, readyAt: now, field: input, laborRateCents: FIELD_RATE_CENTS }).returning();
    const common = { changeOrderId: co.id, jobId: job.id, source: 'field', createdById: p.userId, createdByName: p.name };
    await tx.insert(changeOrderItems).values([
      { ...common, kind: 'note', description: input.description },
      ...equipment.map(item => ({ ...common, ...item })),
      ...(billableMinutes ? [{ ...common, kind: 'labor', description: 'Installation', technicians: 1, hours: billableMinutes / 60 }] : []),
      ...(input.discountCents ? [{ ...common, kind: 'credit', description: 'Agreed discount', creditCents: input.discountCents,
        promiseNote: 'Included in the fixed price', promisedBy: p.name }] : []),
    ]);
    await addTimeline(tx, { customerId, projectId: job.id, kind: 'document', module: 'lifecycle', sourceRef,
      title: 'Change order ' + seq + ' prepared for client review', body: input.description, actorUserId: p.userId });
    await audit(tx, req, { module: 'crm', action: 'change_order.field_prepared', entity: 'change_order', entityId: co.id,
      after: { jobId: job.id, seq, totalCents, ...input } });
    return { coId: co.id, seq, totalCents, repeated: false };
  });
}
