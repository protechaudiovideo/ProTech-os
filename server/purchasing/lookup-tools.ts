// These reads never run the board's write-on-open synchronization. Return only operational fields,
// even to admin-owned tokens. No mail, costs, proofs, labels, addresses, claims or private notes.
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { OPEN_RETURN_STATUSES, PURCHASE_ORDER_STATUSES, RETURN_STATUSES, purchaseOrders, purchaseReturns, type PurchaseRequest } from '@shared/schema';
import { registerTool } from '../platform/mcp';
import { getBusinessRules } from '../rules/store';
import { badRequest, notFound } from '../lib/http';
import { loadJobs } from './context';
import { itemLabel } from './ledger-import';
import { jobDemand, orderFilters, queuedRequests } from './queue-reads';
import { searchOrdered } from './returns';
import { timingFor } from './shortage';

const projectId = z.string().trim().min(1).max(80).optional().describe('Projects materials list ID from purchasing_queue.');
const offset = z.number().int().min(0).max(1_000_000).optional();
const page = { offset, limit: z.number().int().min(1).max(100).optional() };
function paged<T>(rows: T[], start: number, size: number) {
  return { items: rows.slice(0, size), nextOffset: rows.length > size && start + size <= 1_000_000 ? start + size : null };
}

function requestSummary(r: PurchaseRequest) {
  return { id: r.id, projectItemId: r.projectItemId, item: itemLabel(r.itemName, null), partNumber: r.partNumber,
    quantity: r.quantity, status: r.status, vendor: r.vendor, source: r.source, neededBy: r.neededBy };
}

registerTool({
  name: 'purchasing_queue', module: 'purchasing', access: 'read', strictInput: true,
  description: 'Inspect active accepted jobs, order timing, current demand and saved open or flagged requests. Pages by job, including jobs with no shortage. Pass a projectId for one job or unassignedOnly for requests without a job. Does not sync, prepare or place orders. Demand and saved request quantities overlap and must not be added together.',
  input: { projectId, unassignedOnly: z.boolean().optional(), offset, limit: z.number().int().min(1).max(10).optional() },
  async handler({ projectId, unassignedOnly, offset = 0, limit = 5 }, { db }) {
    if (projectId && (unassignedOnly || offset)) throw badRequest('Use a project ID without unassignedOnly or a page offset.');
    return db.transaction(async tx => {
      const rules = await getBusinessRules(tx);
      if (unassignedOnly) {
        const rows = await queuedRequests(tx, null, rules);
        return { kind: 'unassigned', ...paged(rows.slice(offset).map(requestSummary), offset, limit) };
      }
      const jobs = (await loadJobs(tx, projectId ? [projectId] : undefined)).filter(j => j.active && j.accepted);
      if (projectId && !jobs.length) throw notFound('That job is not on the order list.');
      jobs.sort((a, b) => (a.installDate ?? '9999').localeCompare(b.installDate ?? '9999') || a.projectId.localeCompare(b.projectId));
      const result = paged(jobs.slice(offset), offset, limit);
      const items = [];
      for (const job of result.items) {
        const { shortages, requests } = await jobDemand(tx, job, rules);
        items.push({
          projectId: job.projectId, name: job.name, jobName: job.jobName, timing: timingFor(job.installDate, rules),
          requests: requests.map(requestSummary),
          demand: shortages.map(({ line, needed, pending, freeStock, toOrder, route, openRequestId }) => ({
            projectItemId: line.id, item: itemLabel(line.itemName, null), partNumber: line.partNumber,
            needed, pending, freeStock, inventoryOnly: route.inventoryOnly, toOrder: route.inventoryOnly ? 0 : toOrder, openRequestId,
          })),
        });
      }
      return { kind: 'jobs', items, nextOffset: result.nextOffset };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  },
});

registerTool({
  name: 'purchasing_orders_list', module: 'purchasing', access: 'read', strictInput: true,
  description: 'List purchase orders across all states or filter by project, order ID, order number, status or review flag. As on the board, shipped includes partial shipments. Order IDs also work with purchasing_order_get. No placement authority.',
  input: {
    ...page, projectId, orderId: z.string().uuid().optional(), number: z.number().int().min(1).max(2_147_483_647).optional(),
    status: z.enum(PURCHASE_ORDER_STATUSES).optional(), flag: z.enum(['mismatch', 'date_moved']).optional(),
  },
  async handler({ offset = 0, limit = 30, orderId, number, ...filters }, { db }) {
    const o = purchaseOrders;
    const rows = await db.select({
      id: o.id, number: o.number, projectId: o.projectId, jobName: o.jobName, vendor: o.vendor, status: o.status,
      orderBy: o.orderBy, installDate: o.installDate, placedAt: o.placedAt, vendorOrderNumber: o.vendorOrderNumber,
      mismatchStatus: o.mismatchStatus, dateMovedAt: o.dateMovedAt, updatedAt: o.updatedAt,
    }).from(o).where(and(orderFilters(filters), orderId ? eq(o.id, orderId) : undefined, number ? eq(o.number, number) : undefined))
      .orderBy(desc(o.updatedAt), desc(o.id)).limit(limit + 1).offset(offset);
    return paged(rows, offset, limit);
  },
});

registerTool({
  name: 'purchasing_returns_list', module: 'purchasing', access: 'read', strictInput: true,
  description: 'Read the purchasing return tracker. Defaults to open returns. Use all=true for history, status for one state, or returnId to recheck any state. Filter by related purchase order or project. Excludes session-only native returns and Package Track flags.',
  input: { ...page, projectId, orderId: z.string().uuid().optional(), returnId: z.string().uuid().optional(),
    status: z.enum(RETURN_STATUSES).optional(), all: z.boolean().optional() },
  async handler({ offset = 0, limit = 30, projectId, orderId, returnId, status, all }, { db }) {
    if (status && all) throw badRequest('Use a single status or all, not both.');
    const r = purchaseReturns;
    const rows = await db.select({
      id: r.id, orderId: r.orderId, projectId: r.projectId, item: r.itemName, vendor: r.vendor, quantity: r.quantity,
      status: r.status, windowEndsOn: r.windowEndsOn, requestedAt: r.requestedAt, hasLabel: sql<boolean>`${r.labelFileId} is not null`,
    }).from(r).where(and(
      status ? eq(r.status, status) : all || returnId ? undefined : inArray(r.status, [...OPEN_RETURN_STATUSES]),
      projectId ? eq(r.projectId, projectId) : undefined, orderId ? eq(r.orderId, orderId) : undefined, returnId ? eq(r.id, returnId) : undefined,
    )).orderBy(sql`${r.status} = 'requested' desc`, asc(r.windowEndsOn), desc(r.createdAt), desc(r.id)).limit(limit + 1).offset(offset);
    return paged(rows.map(row => ({ ...row, item: itemLabel(row.item, null) })), offset, limit);
  },
});

registerTool({
  name: 'purchasing_return_candidates', module: 'purchasing', access: 'read', strictInput: true,
  description: 'Find potential vendor return sources by product, brand or part number. Includes placed order lines, job lines with purchase references, and inbound packages as in the Purchasing search. Check openReturnId before taking action. This lookup never starts a return.',
  input: { query: z.string().trim().min(2).max(200), limit: z.number().int().min(1).max(50).optional() },
  async handler({ query, limit = 25 }, { db }) {
    const matches = await searchOrdered(db, query, limit);
    return matches.map(h => ({
      source: h.kind, sourceId: h.id, orderId: h.orderId, orderDate: h.orderDate, quantity: h.quantity,
      item: h.kind === 'package' ? 'Inbound package' : itemLabel(h.itemName, null), vendor: h.vendor,
      partNumber: h.partNumber, openReturnId: h.openReturnId,
    }));
  },
});
