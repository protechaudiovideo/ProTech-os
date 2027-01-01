// These reads never run the board's write-on-open synchronization. Return only operational fields,
// even to admin-owned tokens. No mail, costs, proofs, labels, addresses, claims or private notes.
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { OPEN_RETURN_STATUSES, PURCHASE_ORDER_STATUSES, RETURN_STATUSES, purchaseOrders, purchaseReturns, vendorEmails, type PurchaseRequest } from '@shared/schema';
import { registerTool } from '../platform/mcp';
import { getBusinessRules } from '../rules/store';
import { badRequest, notFound } from '../lib/http';
import { actorOf, planOrders } from "./orders";
import { dismissEmail } from "./inbox";
import { audit } from "../core/audit";
import { getPurchasingSettings, loadJobs } from './context';
import { itemLabel } from './ledger-import';
import { jobDemand, linkedStockHold, orderFilters, productHoldFields, queuedRequests, requestChecks } from './queue-reads';
import { searchOrdered } from './returns';
import { estimatedStock } from './fulfillment';
import { remainingRequest, timingFor } from './shortage';
import { requestVersion, requiresModelReview, routeLine, stockOnlyHold } from './vendors';
import type { BusinessRules } from '@shared/business-rules';

const projectId = z.string().trim().min(1).max(80).optional().describe('Projects materials list ID from purchasing_queue.');
const offset = z.number().int().min(0).max(1_000_000).optional();
const page = { offset, limit: z.number().int().min(1).max(100).optional() };
function paged<T>(rows: T[], start: number, size: number) {
  return { items: rows.slice(0, size), nextOffset: rows.length > size && start + size <= 1_000_000 ? start + size : null };
}

function requestSummary(r: PurchaseRequest, rules: BusinessRules, neededBy = r.neededBy) {
  return { id: r.id, projectItemId: r.projectItemId, item: itemLabel(r.itemName, null), partNumber: r.partNumber,
    requestVersion: requestVersion(r),
    ...(requiresModelReview(r) ? { modelReviewRequired: true } : {}),
    ...(routeLine(r, rules).inventoryOnly ? { purchaseHold: stockOnlyHold } : {}),
    quantity: r.quantity, status: r.status, vendor: r.vendor, source: r.source, purpose:r.purpose, neededBy };
}

registerTool({
  name: 'purchasing_queue', module: 'purchasing', access: 'read', strictInput: true,
  description: 'Inspect active accepted jobs, room-adjusted shortage deadlines, current deposit clearance, job schedule, order timing, demand and saved requests. Manual acceptance and deposit clearance apply only to the same list and job. A cleared installation date stays empty. When customerReviewRequired is true, reconcile the customer and job before ordering. Pages include jobs with no shortage. Held lists stay out of the queue. Pass projectId to review a held list’s purchaseHold and saved requests without new demand, or unassignedOnly for unassigned requests. No sync, preparation or placement. Demand accounts for staged and installed units. freeStock is a shared estimate across released projects. When stockReviewRequired appears, check the source in Projects and review inventory_staging before ordering. Only lines marked Inventory can reserve stock. A competing estimate never authorizes a new purchase. Reconcile uncertain location or shipment counts in Projects. Refresh To Order when quantityReviewRequired is true. Use requestVersion and current vendor with purchasing_request_vendor for a confirmed seller. Respect purchaseHold on each item. A productCheckDueOn date means stop now, including before the deadline. Resolve the model, finish or fit in Receiving and staging. Verify modelReviewRequired on the original project line. Check stockConflict in Inventory before buying or reserving. Inventory-only demand with too little free stock needs warehouse review. Inspect separate material estimates with projects_conduit_queue if permitted. These never authorize a purchase.',
  input: { projectId, unassignedOnly: z.boolean().optional(), offset, limit: z.number().int().min(1).max(10).optional() },
  async handler({ projectId, unassignedOnly, offset = 0, limit = 5 }, { db }) {
    if (projectId && (unassignedOnly || offset)) throw badRequest('Use a project ID without unassignedOnly or a page offset.');
    return db.transaction(async tx => {
      const rules = await getBusinessRules(tx);
      if (unassignedOnly) {
        const rows = await queuedRequests(tx, null, rules);
        const checks = await requestChecks(tx, rows);
        return { kind: 'unassigned', ...paged(rows.slice(offset).map(r => ({
          ...requestSummary(r, rules), ...productHoldFields(r.projectItemId ? checks.get(r.projectItemId) : undefined),
        })), offset, limit) };
      }
      const jobs = (await loadJobs(tx, projectId ? [projectId] : undefined)).filter(j => j.open && j.accepted);
      if (projectId && !jobs.length) throw notFound('That job is not on the order list.');
      const estimate = await estimatedStock(tx, rules, projectId ? undefined : jobs);
      jobs.sort((a, b) => (a.installDate ?? '9999').localeCompare(b.installDate ?? '9999') || a.projectId.localeCompare(b.projectId));
      const result = paged(jobs.slice(offset), offset, limit);
      const items = [];
      for (const job of result.items) {
        const { shortages, byItem, requests, deadlines, checks } = await jobDemand(tx, job, rules);
        items.push({
          ...(job.purchaseHold ? { purchaseHold: job.purchaseHold } : {}),
          projectId: job.projectId, name: job.name, jobName: job.jobName, depositCleared: job.depositCleared, customerReviewRequired: !!job.customerConflict, timing: timingFor(job.installDate, rules),
          requests: requests.map(r => {
            const s = r.projectItemId ? byItem.get(r.projectItemId) : undefined;
            const summary = requestSummary(r, rules, deadlines.get(r.id));
            if (r.projectItemId && checks.has(r.projectItemId))
              return { ...summary, ...productHoldFields(checks.get(r.projectItemId)) };
            const hold = linkedStockHold(s);
            if (hold) return { ...summary, ...(s?.stockConflict ? { stockConflict: true } : {}), purchaseHold: hold.message };
            return r.source === 'shortage' && s && r.quantity > remainingRequest(s, r.quantity)
              ? { ...summary, quantityReviewRequired: true } : summary;
          }),
          demand: shortages.map(({ line, needed, pending, freeStock, toOrder, route, openRequestId, stockConflict, productCheckDueOn }) => ({
            projectItemId: line.id, item: itemLabel(line.itemName, null), partNumber: line.partNumber,
            needed, pending, freeStock: estimate(line.id, freeStock),
            ...(estimate(line.id, freeStock) < freeStock ? { stockReviewRequired: true } : {}),
            inventoryOnly: (productCheckDueOn ? routeLine(line, rules) : route).inventoryOnly, toOrder, openRequestId,
            ...productHoldFields(productCheckDueOn),
            ...(stockConflict ? { stockConflict } : {}),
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

registerTool({
  name: 'purchasing_preview_orders', module: 'purchasing', access: 'read', strictInput: true,
  description: 'Check open request IDs from purchasing_queue against actual preparation gates, including project holds and updated equipment quantities for generated requests. Inventory-only items stay out even with a vendor. Stock conflicts and open model, fit or finish checks still block linked items after staff correct the quantity. Preview groups by project and vendor. Verify modelReviewRequired before approval. No order, approval, notification or claim is created.',
  input: { requestIds: z.array(z.string().uuid()).min(1).max(200) },
  async handler({ requestIds }, { db }) {
    const { groups, rules } = await planOrders(db, { requestIds });
    return Array.from(groups.values(), rows => ({
      projectId: rows[0]!.projectId, vendor: rows[0]!.vendor, requests: rows.map(r => requestSummary(r, rules)),
    }));
  },
});

registerTool({
  name: 'purchasing_settings', module: 'purchasing', access: 'read', strictInput: true,
  description: 'Inspect claim duration and return label wait time. Administrator sessions control purchasing settings.',
  input: {},
  async handler(_, { db }) {
    const { claimMinutes, returnLabelWaitMinutes } = await getPurchasingSettings(db);
    return { claimMinutes, returnLabelWaitMinutes };
  },
});

registerTool({
  name: 'purchasing_inbox', module: 'purchasing', access: 'read', strictInput: true,
  description: 'Review vendor email metadata by status (default unmatched), or supply an email id to verify its current state. No message text, addresses, attachments or totals.',
  input: { id: z.string().uuid().optional(), status: z.enum(['unmatched','matched','dismissed']).optional(), ...page },
  async handler({ id, status, limit = 25, offset = 0 }, { db }) {
    if (id && (status || offset)) throw badRequest('Use id alone for current status.');
    const e = vendorEmails;
    const rows = await db.select({ id: e.id, kind: e.kind, vendor: e.vendor, receivedAt: e.receivedAt,
      status: e.status, orderId: e.matchedOrderId }).from(e)
      .where(id ? eq(e.id, id) : eq(e.status, status ?? 'unmatched'))
      .orderBy(desc(e.receivedAt), desc(e.id)).limit(limit + 1).offset(offset);
    return paged(rows, offset, limit);
  },
});

registerTool({
  name: 'purchasing_dismiss_email', module: 'purchasing', access: 'write', strictInput: true,
  description: 'Dismiss one confirmed unmatched vendor email by id. Does not delete or send mail. Check purchasing_inbox first. A repeat returns unchanged.',
  input: { id: z.string().uuid(), confirmDismiss: z.literal(true) },
  handler: ({ id }, { db, principal, req }) => db.transaction(async tx => {
    const [item] = await tx.select({ status: vendorEmails.status }).from(vendorEmails)
      .where(eq(vendorEmails.id, id)).for('update');
    if (item?.status === 'dismissed') return { id, status: item.status, changed: false };
    if (item?.status !== 'unmatched') throw notFound('That email is not waiting for review.');
    const row = await dismissEmail(tx, id, actorOf(principal));
    await audit(tx, req, { module: 'purchasing', action: 'vendor_email.dismissed', entity: 'vendor_email', entityId: id });
    return { id, status: row.status, changed: true };
  }),
});
