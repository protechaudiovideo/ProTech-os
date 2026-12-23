import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { purchaseOrders, purchaseRequests } from '@shared/schema';
import type { BusinessRules } from '@shared/business-rules';
import type { Db } from '../db';
import type { JobContext } from './context';
import { computeShortages, isAllowance, timingFor } from './shortage';
import { itemTimings } from './fulfillment-data';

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

// No request synchronization, date-change processing, notifications or other side effects.
export async function jobDemand(db: Db, job: JobContext, rules: BusinessRules) {
  const shortages = await computeShortages(db, job, rules);
  const byItem = new Map(shortages.map(s => [s.line.id, s]));
  const saved = await queuedRequests(db, job.projectId, rules);
  if (job.purchaseHold) return { shortages, byItem, requests: saved };
  const requests = saved.filter(r =>
    r.source !== 'shortage' || (r.projectItemId && byItem.has(r.projectItemId)));
  // A manager may have moved a visit since the last purchasing refresh.
  // Project current dates for generated needs and keep manual dates intact.
  const ids = requests.flatMap(r => r.source === 'shortage' && r.projectItemId ? [r.projectItemId] : []);
  if (ids.length) {
    const windows = await itemTimings(db, ids, job.coreProjectId, job.installDate, rules);
    const base = timingFor(job.installDate, rules);
    for (const request of requests) {
      if (request.source === 'shortage' && request.projectItemId)
        request.neededBy = (windows.get(request.projectItemId) ?? base).orderBy;
    }
  }
  return { shortages, byItem, requests };
}
