import type { Request } from 'express';
import { and, eq } from 'drizzle-orm';
import { customers, matchReviews } from '@shared/schema';
import type { Db } from '../db';
import { currentPrincipal } from '../access/middleware';
import { conflict, notFound } from '../lib/http';
import { audit } from '../core/audit';

/** Call inside the review transaction. A late decision cannot overwrite an earlier one. */
export async function finishReview(tx: Db, req: Request, id: string, outcome: string, resolvedCustomerId: string | null, detail?: unknown) {
  const dismissed = outcome === 'dismissed';
  const [updated] = await tx.update(matchReviews).set({
    status: dismissed ? 'dismissed' : 'resolved', outcome: dismissed ? null : outcome,
    resolvedCustomerId, resolvedById: currentPrincipal(req).userId, resolvedAt: new Date(),
  }).where(and(eq(matchReviews.id, id), eq(matchReviews.status, 'pending'))).returning({ id: matchReviews.id });
  if (!updated) throw dismissed ? notFound() : conflict('Already handled.');
  await audit(tx, req, { module: 'crm', action: 'review.' + outcome, entity: 'match_review', entityId: id, after: detail });
}

// Restore only customer visibility. A prior merge may have moved leads, jobs and history.
export function restoreCustomer(db: Db, req: Request, id: string, expectedUpdatedAt?: string) {
  return db.transaction(async tx => {
    const [row] = await tx.select({ mergedIntoId: customers.mergedIntoId, removedAt: customers.removedAt, updatedAt: customers.updatedAt })
      .from(customers).where(eq(customers.id, id)).for('update');
    if (!row) throw notFound();
    if (!row.mergedIntoId && !row.removedAt) return { customerId: id, restored: false };
    if (expectedUpdatedAt && Date.parse(expectedUpdatedAt) !== row.updatedAt.getTime()) {
      throw conflict('Customer changed. Read crm_hidden_customers again.');
    }
    await tx.update(customers).set({ mergedIntoId: null, removedAt: null, updatedById: currentPrincipal(req).userId,
      updatedAt: new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1)) }).where(eq(customers.id, id));
    await audit(tx, req, { module: 'crm', action: 'customer.restored', entity: 'customer', entityId: id,
      before: { mergedIntoId: row.mergedIntoId, removedAt: row.removedAt } });
    return { customerId: id, restored: true };
  });
}
