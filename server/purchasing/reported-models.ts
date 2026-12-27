import { randomUUID } from 'node:crypto';
import { flagProduct } from '@shared/product-checks';
import { productChecks } from '@shared/schema/product-checks';
import { purchaseOrderEvents, type PurchaseOrder, type PurchaseOrderLine } from '@shared/schema/purchasing';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { getBusinessRules } from '../rules/store';
import { loadJob, todayLocal } from './context';
import { loadMaterials } from './fulfillment-data';
import { orderCustomer } from './procurement';
import { latestProductChecks, modelKey, productScope, type ModelDifference, type ReportLink } from './product-check-data';
import { isAllowance } from './shortage';

// Called only while recording placement under the order, job and item locks.
// The receipt is evidence of a discrepancy, never a change to the signed job.
export async function holdReportedModels(
  db: Db, order: PurchaseOrder, lines: PurchaseOrderLine[], differences: ModelDifference[], actorId?: string | null,
) {
  if (!differences.length || !actorId || !order.projectId || !order.coreProjectId) return;
  const job = await loadJob(db, order.projectId);
  if (!job?.open || !job.accepted || job.customerConflict || job.coreProjectId !== order.coreProjectId ||
      (order.reviewBasis?.startsWith('customer:') && !order.reviewBasis.startsWith(orderCustomer(job)))) return;
  const itemIds = lines.flatMap(l => l.projectItemId ? [l.projectItemId] : []);
  const items = await loadMaterials(db, { itemIds });
  const rules = await getBusinessRules(db);
  const latest = await latestProductChecks(db, itemIds);
  for (const diff of differences) {
    const line = lines.find(l => l.id === diff.lineId);
    if (!line?.projectItemId || line.isSundry) continue;
    const item = items.find(m => m.itemId === line.projectItemId);
    if (!item || item.projectId !== order.projectId || item.jobId !== order.coreProjectId ||
        item.quantity < 1 || item.status === 'returned' || isAllowance(item.item, rules) ||
        modelKey(item.model) !== modelKey(diff.expected)) continue;

    // Use the field's existing privacy rules. Keep unpublishable references
    // with Purchasing and require an owner review, never discard the receipt.
    const expected = flagProduct.shape.expected.safeParse(diff.expected);
    const observed = flagProduct.shape.observed.safeParse(diff.observed);
    const prior = latest.get(item.itemId);
    let checkId = prior && !prior.resolvedAt ? prior.id : undefined;
    const ownerReview = !expected.success || !observed.success || (!!checkId &&
      (prior!.kind === 'fit' || modelKey(prior!.expected) !== modelKey(diff.expected) ||
       modelKey(prior!.observed) !== modelKey(diff.observed)));
    if (!checkId) {
      checkId = randomUUID();
      const [opened] = await db.insert(productChecks).values({
        id: checkId, projectId: item.projectId, itemId: item.itemId, scope: productScope(job, item),
        kind: 'model', expected: expected.data, observed: observed.data, dueOn: todayLocal(), actorId,
        proof: 'The supplier reported a different model. Check the approved line and carton.',
        inputHash: sha256(JSON.stringify([order.id, diff, actorId])),
      }).returning();
      latest.set(item.itemId, opened!);
    }
    // Link the existing hold without overwriting a person's original evidence.
    const data: ReportLink = {checkId, lineId: line.id, quantity: diff.quantity, ownerReview};
    await db.insert(purchaseOrderEvents).values({
      orderId: order.id, kind: 'product_check', actorKind: 'system', actorName: 'Purchasing check',
      summary: 'A different model was reported. Check the linked item in Receiving and staging.', data,
    });
  }
}
