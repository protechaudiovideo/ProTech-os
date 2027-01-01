import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { purchaseOrders, purchaseRequests, type PurchaseRequest } from '@shared/schema';
import type { BusinessRules } from '@shared/business-rules';
import type { Db } from '../db';
import type { JobContext } from './context';
import { physicalShortages, isAllowance, stockConflictHold, timingFor, type ShortageLine } from './shortage';
import { itemTimings } from './fulfillment-data';
import { routeLine, stockOnlyHold } from './vendors';
import { productCheckHold } from '@shared/product-checks';
import { openProductChecks } from './product-check-data';

export function orderFilters(q: { status?: string; flag?: 'mismatch' | 'date_moved'; projectId?: string }) {
  return and(
    q.status && q.status !== 'all' ? (q.status === 'shipped'
      ? inArray(purchaseOrders.status, ['shipped', 'partial']) : eq(purchaseOrders.status, q.status as never)) : undefined,
    q.flag === 'mismatch' ? eq(purchaseOrders.mismatchStatus, 'open') : q.flag === 'date_moved' ? isNotNull(purchaseOrders.dateMovedAt) : undefined,
    q.projectId ? eq(purchaseOrders.projectId, q.projectId) : undefined,
  );
}

export async function queuedRequests(db: Db, projectId: string | null, rules: BusinessRules) {
  const rows = await db.select().from(purchaseRequests).where(and(
    projectId === null ? isNull(purchaseRequests.projectId) : eq(purchaseRequests.projectId, projectId),
    inArray(purchaseRequests.status, ['open', 'flagged']),
  )).orderBy(asc(purchaseRequests.createdAt), asc(purchaseRequests.id));
  return rows.filter(r => !isAllowance(r.itemName, rules));
}

export function linkedStockHold(line?: ShortageLine) {
  if (line?.productCheckDueOn) return { code: 'product_check', message: productCheckHold };
  if (line?.route.inventoryOnly) return { code: 'stock_only', message: stockOnlyHold };
  if (line?.stockConflict) return { code: 'stock_conflict', message: stockConflictHold };
  return null;
}

export function requestChecks(db: Db, rows: { projectItemId: string | null }[]) {
  return openProductChecks(db, [...new Set(rows.flatMap(r => r.projectItemId ? [r.projectItemId] : []))]);
}

export function productHoldFields(productCheckDueOn?: string) {
  return productCheckDueOn ? { purchaseHold: productCheckHold, productCheckDueOn } : {};
}

// Correcting a count changes the source to manual, but keeps the link to the sold item.
// Unlinked extras do not inherit a different item's stock hold.
export async function linkedDemand(db: Db, job: JobContext, rows: PurchaseRequest[], rules: BusinessRules) {
  const linked = rows.filter(r => r.projectId === job.projectId && (r.projectItemId || r.source === 'shortage'));
  if (!linked.length) return [];
  const current = new Map((await physicalShortages(db, job, rules)).map(s => [s.line.id, s]));
  return linked.map(request => {
    const line = request.projectItemId ? current.get(request.projectItemId) : undefined;
    return { request, line, hold: linkedStockHold(line) };
  });
}

export async function selectionHold(db: Db, job: JobContext | null, rows: PurchaseRequest[], rules: BusinessRules) {
  if ((await requestChecks(db, rows)).size) return productCheckHold;
  if (job?.purchaseHold) return job.purchaseHold;
  if (rows.some(r => routeLine(r, rules).inventoryOnly)) return stockOnlyHold;
  if (job) {
    for (const { hold } of await linkedDemand(db, job, rows, rules)) {
      if (hold) return hold.message;
    }
  }
  return null;
}

// No request synchronization, date-change processing, notifications or other side effects.
export async function jobDemand(db: Db, job: JobContext, rules: BusinessRules) {
  const shortages = await physicalShortages(db, job, rules);
  const byItem = new Map(shortages.map(s => [s.line.id, s]));
  const saved = await queuedRequests(db, job.projectId, rules);
  const checks = await requestChecks(db, saved);
  const deadlines = new Map<string, string | null>();
  if (job.purchaseHold) return { shortages, byItem, requests: saved, deadlines, checks };
  const requests = saved.filter(r =>
    r.source !== 'shortage' || (r.projectItemId && (byItem.has(r.projectItemId) || checks.has(r.projectItemId))));
  // A manager may have moved a visit since the last purchasing refresh.
  // Keep the stored request intact for requestVersion even when its displayed deadline changes.
  const ids = requests.flatMap(r => r.source === 'shortage' && r.projectItemId ? [r.projectItemId] : []);
  if (ids.length) {
    const windows = await itemTimings(db, ids, job.coreProjectId, job.installDate, rules);
    const base = timingFor(job.installDate, rules);
    for (const request of requests) {
      if (request.source === 'shortage' && request.projectItemId)
        deadlines.set(request.id, (windows.get(request.projectItemId) ?? base).orderBy);
    }
  }
  return { shortages, byItem, requests, deadlines, checks };
}
