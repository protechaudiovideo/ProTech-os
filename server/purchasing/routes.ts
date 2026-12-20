// Purchasing API (plan 5.4; docs/features/purchasing.md).
//  - /api/purchasing/...: the Purchasing screens. Purchasing view to read, edit to change; approvals, payment runs,
//    refund amounts and settings are admins only. Technicians have no Purchasing (D-39): their one action is
//    POST /api/purchasing/needed ("flag needed" on a job line), which needs Projects edit, not Purchasing.
//  - /api/purchasing/inbound-email and /api/purchasing/tracking-webhook: no login. Off (404) until their secret
//    settings exist; then a shared secret (constant-time compare) or the provider's HMAC signature, rate-limited.
import express, { Router, type Request } from 'express';
import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { items as projectItems } from '@shared/schema/projects';
import {
  jobFlags, purchaseOrders, purchaseRequests, purchaseReturns, purchaseShipments, purchasingSettings, vendorEmails,
  DEFAULT_PURCHASING_SETTINGS, OPEN_RETURN_STATUSES, PURCHASE_ORDER_STATUSES, RETURN_METHODS, RETURN_PREFERRED_METHODS, RETURN_REASON_KINDS, RETURN_SOURCES,
  RETURN_STATUSES, automationFirings, files, type PurchaseReturn,
} from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { safeEqual, sha256 } from '../lib/crypto';
import { badRequest, clientIp, conflict, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { currentPrincipal, hasScope, requireModule } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { atLeast } from '@shared/modules';
import { audit } from '../core/audit';
import { getBusinessRules } from '../rules/store';
import { blockingGates, getPurchasingSettings, jobGates, loadJob, loadJobs, type JobContext } from './context';
import { computeShortages, isAllowance, syncShortageRequests, timingFor } from './shortage';
import {
  actorOf, assertApprover, cancelOrder, changeShipTo, decidePurchaseApproval, getOrderRow, orderEvents, orderLines, prepareOrders,
  receiveOrder, requesterRole, resolveMismatches, retryOrder, STATUS_LABELS,
} from './orders';
import { orderView, requestView, seesAllCosts } from './views';
import { VENDORS, routeLine, vendorDef } from './vendors';
import { addShipment, applyTrackingUpdate, easyPostSignatureOk, parseEasyPostEvent, trackingOffReason } from './tracking';
import { attachEmail, dismissEmail, receiveInboundEmail } from './inbox';
import { getJobHealth } from '../platform/jobs';
import { paymentsLive } from '../balances/config';
import { currentRunDate, decidePaymentRun, latestRuns, proposePaymentRun } from './payments';
import { settlePaymentRunItem, settlePurchaseItem } from '../inbox/purchasing';
import { actorFrom } from '../inbox/store';
import { checkInstallDateMoves, clearDateMoved, purchasingToday } from './watch';
import {
  fullReturnView, getReturnRow, markShipped, requestReturn, resendReturn, returnPushKey, returnView, RETURN_PUSH_RULE, searchOrdered, shipFromFor,
} from './returns';

const view = requireModule('purchasing', 'view');
const edit = requireModule('purchasing', 'edit');
const cents = z.number().min(0).max(10_000_000).transform((d) => Math.round(d * 100));
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a yyyy-mm-dd date');

function requireAdminSession(p: Principal) {
  if (!p.isAdmin || p.via !== 'session') throw forbidden('Admins only.');
}

async function jobPayload(db: Db, job: JobContext, p: Principal, rules: Awaited<ReturnType<typeof getBusinessRules>>, sync: boolean) {
  if (sync) await syncShortageRequests(db, job, rules);
  const shortages = await computeShortages(db, job, rules);
  const requests = await db.select().from(purchaseRequests).where(and(eq(purchaseRequests.projectId, job.projectId), inArray(purchaseRequests.status, ['open', 'flagged']))).orderBy(asc(purchaseRequests.createdAt));
  const timing = timingFor(job.installDate, rules);
  const byItem = new Map(shortages.map((s) => [s.line.id, s]));
  return {
    projectId: job.projectId, name: job.name, jobName: job.jobName, coreProjectId: job.coreProjectId,
    customerId: job.customer?.id ?? null, depositRecorded: job.depositRecorded,
    customerName: job.customer?.displayName ?? job.clientName, installDate: job.installDate, timing,
    gates: jobGates(job), blocked: blockingGates(job), accepted: job.accepted, depositCleared: job.depositCleared, fromDTools: job.fromDTools, reconciled: job.reconciled,
    requests: requests.filter(r => !isAllowance(r.itemName, rules) &&
      (r.source !== 'shortage' || (r.projectItemId && byItem.has(r.projectItemId)))).map((r) => {
      const s = r.projectItemId ? byItem.get(r.projectItemId) : undefined;
      return { ...requestView(p, r), freeStock: s?.freeStock ?? 0, needed: s?.needed ?? null, routeNote: s?.route.note ?? null, fallbacks: s?.route.fallbacks ?? [] };
    }),
    fromInventory: shortages.filter((s) => s.route.inventoryOnly || (s.toOrder === 0 && s.freeStock > 0 && s.pending < s.needed))
      .map((s) => ({ itemName: s.line.itemName, quantity: Math.max(0, s.needed - s.pending), freeStock: s.freeStock, note: s.route.inventoryOnly ? s.route.note : `${s.freeStock} free in stock: pull from inventory.` })),
  };
}

export function purchasingRoutes(db: Db) {
  const r = Router();

  r.get('/today', view, async (req, res) => {
    res.json(await purchasingToday(db, currentPrincipal(req)));
  });

  r.get('/meta', view, async (req, res) => {
    const p = currentPrincipal(req);
    const rules = await getBusinessRules(db);
    res.json({
      vendors: VENDORS.map((v) => v.name),
      statuses: PURCHASE_ORDER_STATUSES.map((s) => ({ key: s, label: STATUS_LABELS[s] })),
      shipTo: { primary: rules.shipTo.primary.name, siteOption: rules.shipTo.siteOptionEnabled ? rules.shipTo.siteOptionLabel : null },
      seesAllCosts: seesAllCosts(p), canEdit: atLeast(p.access.purchasing ?? 'none', 'edit'), canApprove: p.isAdmin && p.via === 'session',
      tracking: trackingOffReason() ?? 'on', inboundEmail: !!env().PURCHASING_INBOUND_EMAIL_SECRET,
    });
  });

  // ----- To order -----

  r.get('/to-order', view, async (req, res) => {
    const p = currentPrincipal(req);
    const rules = await getBusinessRules(db);
    await checkInstallDateMoves(db);
    const jobs = [];
    for (const job of await loadJobs(db)) {
      const payload = await jobPayload(db, job, p, rules, atLeast(p.access.purchasing ?? 'none', 'edit'));
      if (payload.requests.length) jobs.push(payload);
    }
    const order: Record<string, number> = { late: 0, courier: 1, due: 2, due_soon: 3, later: 4, no_date: 5 };
    jobs.sort((a, b) => (order[a.timing.state]! - order[b.timing.state]!) || String(a.installDate ?? '9').localeCompare(String(b.installDate ?? '9')));
    const other = await db.select().from(purchaseRequests).where(and(sql`${purchaseRequests.projectId} is null`, inArray(purchaseRequests.status, ['open', 'flagged']))).orderBy(asc(purchaseRequests.createdAt));
    res.json({ jobs, other: other.filter(r => !isAllowance(r.itemName, rules)).map((x) => requestView(p, x)) });
  });

  r.get('/to-order/:projectId', view, async (req, res) => {
    const p = currentPrincipal(req);
    const job = await loadJob(db, String(req.params.projectId));
    if (!job) throw notFound('That job does not exist.');
    if (!job.active || !job.accepted) throw notFound('That job is not on the order list.');
    res.json(await jobPayload(db, job, p, await getBusinessRules(db), atLeast(p.access.purchasing ?? 'none', 'edit')));
  });

  /** Jobs to pick from when adding a request by hand. */
  r.get('/jobs', view, async (_req, res) => {
    res.json((await loadJobs(db)).map((j) => ({ projectId: j.projectId, name: j.name, jobName: j.jobName, customerName: j.customer?.displayName ?? j.clientName, installDate: j.installDate })));
  });

  r.post('/jobs/:projectId/flags', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const b = parseBody(z.object({ depositCleared: z.boolean().optional(), accepted: z.boolean().optional() }), req);
    const job = await loadJob(db, String(req.params.projectId));
    if (!job) throw notFound('That job does not exist.');
    // Whether the client paid is a payment fact: admins only (D-39). Accepted can be confirmed by Purchasing editors.
    if (b.depositCleared !== undefined) requireAdminSession(p);
    if (p.via === 'token') throw forbidden('A person confirms these, not a bot.');
    const now = new Date();
    const values = {
      ...(b.depositCleared !== undefined ? { depositClearedAt: b.depositCleared ? now : null, depositClearedByName: b.depositCleared ? p.name : null } : {}),
      ...(b.accepted !== undefined ? { acceptedAt: b.accepted ? now : null, acceptedByName: b.accepted ? p.name : null } : {}),
      updatedAt: now,
    };
    await db.insert(jobFlags).values({ projectId: job.projectId, coreProjectId: job.coreProjectId, lastInstallDate: job.installDate, ...values })
      .onConflictDoUpdate({ target: jobFlags.projectId, set: values });
    await audit(db, req, { module: 'purchasing', action: 'job.flags', entity: 'project', entityId: job.projectId, after: b });
    const rules = await getBusinessRules(db);
    res.json(await jobPayload(db, (await loadJob(db, job.projectId))!, p, rules, true));
  });

  // ----- Requests -----

  const manualRequest = z.object({
    projectId: z.string().min(1).max(80).nullable().optional(),
    itemName: z.string().trim().min(1).max(300),
    brand: z.string().trim().max(120).nullable().optional(),
    partNumber: z.string().trim().max(120).nullable().optional(),
    quantity: z.number().int().min(1).max(10_000),
    unitCost: cents.nullable().optional(),
    vendor: z.string().trim().max(120).nullable().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
    isSundry: z.boolean().optional(),
  });

  r.post('/requests', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const b = parseBody(manualRequest, req);
    const job = b.projectId ? await loadJob(db, b.projectId) : null;
    if (b.projectId && !job) throw badRequest('That job does not exist.');
    const rules = await getBusinessRules(db);
    if (job && (!job.active || !job.accepted)) throw badRequest('Choose an active, accepted job.');
    if (isAllowance(b.itemName, rules)) throw badRequest('Enter the actual part instead of the extra parts allowance.');
    const route = routeLine({ itemName: b.itemName, brand: b.brand, partNumber: b.partNumber, vendor: b.vendor }, rules);
    const [row] = await db.insert(purchaseRequests).values({
      projectId: job?.projectId ?? null, coreProjectId: job?.coreProjectId ?? null, source: p.via === 'token' ? 'bot' : 'manual', status: 'open',
      itemName: b.itemName, brand: b.brand ?? null, partNumber: b.partNumber ?? null, quantity: b.quantity, unitCostCents: b.unitCost ?? null,
      isSundry: b.isSundry ?? true, vendor: b.vendor ? vendorDef(b.vendor)?.name ?? b.vendor : route.vendor, note: b.note ?? null,
      neededBy: job ? timingFor(job.installDate, rules).orderBy : null, requestedById: p.userId, requestedByName: p.name, requestedByRole: await requesterRole(db, p),
    }).returning();
    await audit(db, req, { module: 'purchasing', action: 'request.created', entity: 'purchase_request', entityId: row!.id, after: { itemName: b.itemName, quantity: b.quantity, projectId: b.projectId ?? null } });
    res.status(201).json(requestView(p, row!));
  });

  const loadRequest = async (id: string) => {
    const [row] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, uuidParam.parse(id)));
    if (!row) throw notFound('That request does not exist.');
    return row;
  };

  r.patch('/requests/:id', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const b = parseBody(z.object({ vendor: z.string().trim().max(120).nullable().optional(), quantity: z.number().int().min(1).max(10_000).optional(), note: z.string().trim().max(1000).nullable().optional() }), req);
    const row = await loadRequest(String(req.params.id));
    if (!['open', 'flagged'].includes(row.status)) throw conflict('Only requests not on an order can change.');
    const [updated] = await db.update(purchaseRequests).set({
      ...(b.vendor !== undefined ? { vendor: b.vendor ? vendorDef(b.vendor)?.name ?? b.vendor : null } : {}),
      ...(b.quantity !== undefined ? { quantity: b.quantity, source: row.source === 'shortage' && b.quantity !== row.quantity ? 'manual' as const : row.source, requestedByName: p.name, requestedByRole: await requesterRole(db, p) } : {}),
      ...(b.note !== undefined ? { note: b.note } : {}), updatedAt: new Date(),
    }).where(eq(purchaseRequests.id, row.id)).returning();
    await audit(db, req, { module: 'purchasing', action: 'request.updated', entity: 'purchase_request', entityId: row.id, before: { vendor: row.vendor, quantity: row.quantity }, after: b });
    res.json(requestView(p, updated!));
  });

  // A technician's flag becomes a request: Mike or Ben takes it on (D-41: their requests have no set limit).
  r.post('/requests/:id/convert', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const row = await loadRequest(String(req.params.id));
    if (row.status !== 'flagged') throw conflict('Only flagged items can be turned into requests.');
    const [updated] = await db.update(purchaseRequests).set({ status: 'open', requestedById: p.userId, requestedByName: p.name, requestedByRole: await requesterRole(db, p), note: [row.note, `Flagged by ${row.requestedByName ?? 'a technician'}.`].filter(Boolean).join(' '), updatedAt: new Date() })
      .where(eq(purchaseRequests.id, row.id)).returning();
    await audit(db, req, { module: 'purchasing', action: 'request.converted', entity: 'purchase_request', entityId: row.id });
    res.json(requestView(p, updated!));
  });

  r.post('/requests/:id/cancel', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const b = parseBody(z.object({ note: z.string().trim().max(500).optional() }), req);
    const row = await loadRequest(String(req.params.id));
    if (!['open', 'flagged'].includes(row.status)) throw conflict('Only requests not on an order can be removed.');
    const [updated] = await db.update(purchaseRequests).set({ status: 'cancelled', note: [row.note, b.note ? `Removed: ${b.note}` : `Removed by ${p.name}.`].filter(Boolean).join(' '), updatedAt: new Date() }).where(eq(purchaseRequests.id, row.id)).returning();
    await audit(db, req, { module: 'purchasing', action: 'request.cancelled', entity: 'purchase_request', entityId: row.id });
    res.json(requestView(p, updated!));
  });

  // ----- Orders -----

  r.post('/orders/prepare', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const b = parseBody(z.object({ requestIds: z.array(z.string().uuid()).min(1).max(200), shipTo: z.enum(['primary', 'site']).optional() }), req);
    const orders = await prepareOrders(db, b, actorOf(p));
    await audit(db, req, { module: 'purchasing', action: 'orders.prepared', after: { requestIds: b.requestIds, orders: orders.map((o) => o.id) } });
    res.status(201).json({ orders: await Promise.all(orders.map(async (o) => orderView(p, o, await orderLines(db, o.id)))) });
  });

  r.get('/orders', view, async (req, res) => {
    const p = currentPrincipal(req);
    const q = z.object({ status: z.string().max(40).optional(), flag: z.enum(['mismatch', 'date_moved']).optional(), projectId: z.string().max(80).optional() }).parse(req.query);
    const where = [
      q.status && q.status !== 'all' ? (q.status === 'shipped' ? inArray(purchaseOrders.status, ['shipped', 'partial']) : eq(purchaseOrders.status, q.status as never)) : undefined,
      q.flag === 'mismatch' ? eq(purchaseOrders.mismatchStatus, 'open') : q.flag === 'date_moved' ? isNotNull(purchaseOrders.dateMovedAt) : undefined,
      q.projectId ? eq(purchaseOrders.projectId, q.projectId) : undefined,
    ].filter(Boolean);
    const rows = await db.select().from(purchaseOrders).where(where.length ? and(...(where as never[])) : undefined).orderBy(desc(purchaseOrders.updatedAt)).limit(300);
    const ids = rows.map((o) => o.id);
    const lines = ids.length ? (await db.execute(sql`select order_id, count(*)::int as n, bool_and(is_sundry or not quoted) as visible from purchasing.order_lines where order_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) group by order_id`)).rows as Array<{ order_id: string; n: number; visible: boolean }> : [];
    const ships = ids.length ? await db.select({ orderId: purchaseShipments.orderId, n: sql<number>`count(*)::int` }).from(purchaseShipments).where(inArray(purchaseShipments.orderId, ids)).groupBy(purchaseShipments.orderId) : [];
    res.json({
      items: rows.map((o) => {
        const l = lines.find((x) => x.order_id === o.id);
        const v = orderView(p, o);
        const money = seesAllCosts(p) || !!l?.visible;
        return { ...v, approvedTotalCents: money ? o.approvedTotalCents : null, placedTotalCents: money ? o.placedTotalCents : null, totalHidden: !money, lineCount: l?.n ?? 0, shipmentCount: ships.find((s) => s.orderId === o.id)?.n ?? 0 };
      }),
    });
  });

  r.get('/orders/:id', view, async (req, res) => {
    const p = currentPrincipal(req);
    const order = await getOrderRow(db, uuidParam.parse(req.params.id));
    const [lines, events, shipments, emails, returns] = await Promise.all([
      orderLines(db, order.id), orderEvents(db, order.id),
      db.select().from(purchaseShipments).where(eq(purchaseShipments.orderId, order.id)).orderBy(asc(purchaseShipments.createdAt)),
      db.select({ id: vendorEmails.id, receivedAt: vendorEmails.receivedAt, fromAddress: vendorEmails.fromAddress, subject: vendorEmails.subject, kind: vendorEmails.kind, orderNumbers: vendorEmails.orderNumbers, totalCents: vendorEmails.totalCents, tracking: vendorEmails.tracking, bodyText: vendorEmails.bodyText })
        .from(vendorEmails).where(eq(vendorEmails.matchedOrderId, order.id)).orderBy(desc(vendorEmails.receivedAt)),
      db.select().from(purchaseReturns).where(eq(purchaseReturns.orderId, order.id)),
    ]);
    const v = orderView(p, order, lines);
    res.json({
      ...v,
      events: events.map((e) => ({ id: e.id, kind: e.kind, actorKind: e.actorKind, actorName: e.actorName, summary: v.totalHidden && /\$\d/.test(e.summary) ? e.summary.replace(/\$[\d,]+(\.\d{2})?/g, '$…') : e.summary, createdAt: e.createdAt })),
      shipments,
      emails: emails.map((e) => ({ ...e, totalCents: v.totalHidden ? null : e.totalCents })),
      returns: returns.map((x) => returnView(p, x)),
    });
  });

  const decision = (kind: 'approve' | 'decline') => async (req: Request, res: express.Response) => {
    const p = currentPrincipal(req);
    assertApprover(p);
    const b = parseBody(z.object({ note: z.string().trim().max(1000).optional() }), req);
    const row = await decidePurchaseApproval(db, uuidParam.parse(req.params.id), kind, actorOf(p), b.note ?? null);
    await settlePurchaseItem(db, row.id, kind, actorFrom(p)).catch(() => undefined); // TOD-026: the inbox item too
    await audit(db, req, { module: 'purchasing', action: `order.${kind}d`, entity: 'purchase_order', entityId: row.id, after: { note: b.note ?? null } });
    res.json(orderView(p, row, await orderLines(db, row.id)));
  };
  r.post('/orders/:id/approve', edit, decision('approve'));
  r.post('/orders/:id/decline', edit, decision('decline'));

  r.post('/orders/:id/cancel', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const b = parseBody(z.object({ note: z.string().trim().max(1000).optional() }), req);
    const row = await cancelOrder(db, uuidParam.parse(req.params.id), actorOf(p), b.note ?? null);
    await audit(db, req, { module: 'purchasing', action: 'order.cancelled', entity: 'purchase_order', entityId: row.id });
    res.json(orderView(p, row, await orderLines(db, row.id)));
  });

  r.post('/orders/:id/retry', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const row = await retryOrder(db, uuidParam.parse(req.params.id), actorOf(p));
    await audit(db, req, { module: 'purchasing', action: 'order.retried', entity: 'purchase_order', entityId: row.id });
    res.json(orderView(p, row, await orderLines(db, row.id)));
  });

  r.post('/orders/:id/ship-to', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const b = parseBody(z.object({ kind: z.enum(['primary', 'site']) }), req);
    const row = await changeShipTo(db, uuidParam.parse(req.params.id), b.kind, actorOf(p));
    await audit(db, req, { module: 'purchasing', action: 'order.ship_to', entity: 'purchase_order', entityId: row.id, after: b });
    res.json(orderView(p, row, await orderLines(db, row.id)));
  });

  r.post('/orders/:id/receive', edit, async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via === 'token') throw forbidden('A person checks deliveries in.');
    const b = parseBody(z.object({ lines: z.array(z.object({ lineId: z.string().uuid(), quantity: z.number().int().min(0).max(10_000) })).min(1).max(200) }), req);
    const row = await receiveOrder(db, uuidParam.parse(req.params.id), b.lines, actorOf(p));
    await audit(db, req, { module: 'purchasing', action: 'order.received', entity: 'purchase_order', entityId: row.id, after: b });
    res.json(orderView(p, row, await orderLines(db, row.id)));
  });

  r.post('/orders/:id/resolve-differences', edit, async (req, res) => {
    const p = currentPrincipal(req);
    requireAdminSession(p);
    const b = parseBody(z.object({ note: z.string().trim().max(1000).optional() }), req);
    const row = await resolveMismatches(db, uuidParam.parse(req.params.id), actorOf(p), b.note ?? null);
    await audit(db, req, { module: 'purchasing', action: 'order.differences_accepted', entity: 'purchase_order', entityId: row.id, after: b });
    res.json(orderView(p, row, await orderLines(db, row.id)));
  });

  r.post('/orders/:id/date-checked', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const row = await clearDateMoved(db, uuidParam.parse(req.params.id), p.name);
    if (!row) throw notFound();
    res.json(orderView(p, row, await orderLines(db, row.id)));
  });

  r.post('/orders/:id/tracking', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const b = parseBody(z.object({ trackingNumber: z.string().trim().min(8).max(40), carrier: z.string().trim().max(40).optional() }), req);
    const order = await getOrderRow(db, uuidParam.parse(req.params.id));
    if (!['placed', 'shipped', 'partial', 'received'].includes(order.status)) throw conflict('Add tracking once the order is placed.');
    try {
      const s = await addShipment(db, order.id, b.trackingNumber, b.carrier ?? null, 'person', actorOf(p));
      await audit(db, req, { module: 'purchasing', action: 'order.tracking_added', entity: 'purchase_order', entityId: order.id, after: b });
      res.status(201).json(s);
    } catch (err) {
      throw badRequest(err instanceof Error ? err.message : 'Could not add that tracking number.');
    }
  });

  // ----- Vendor inbox -----

  r.get('/inbox', view, async (req, res) => {
    const p = currentPrincipal(req);
    const status = z.enum(['unmatched', 'matched', 'dismissed']).catch('unmatched').parse(req.query.status);
    const rows = await db.select().from(vendorEmails).where(eq(vendorEmails.status, status)).orderBy(desc(vendorEmails.receivedAt)).limit(200);
    res.json({ items: rows.map((e) => ({ ...e, totalCents: seesAllCosts(p) ? e.totalCents : null })), enabled: !!env().PURCHASING_INBOUND_EMAIL_SECRET });
  });
  r.post('/inbox/:id/attach', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const b = parseBody(z.object({ orderId: z.string().uuid() }), req);
    const row = await attachEmail(db, uuidParam.parse(req.params.id), b.orderId, actorOf(p));
    await audit(db, req, { module: 'purchasing', action: 'vendor_email.attached', entity: 'vendor_email', entityId: row.id, after: b });
    res.json({ id: row.id, status: row.status, matchedOrderId: row.matchedOrderId });
  });
  r.post('/inbox/:id/dismiss', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const row = await dismissEmail(db, uuidParam.parse(req.params.id), actorOf(p));
    await audit(db, req, { module: 'purchasing', action: 'vendor_email.dismissed', entity: 'vendor_email', entityId: row.id });
    res.json({ id: row.id, status: row.status });
  });

  // ----- Returns -----

  const returnBody = z.object({
    orderId: z.string().uuid().nullable().optional(),
    itemName: z.string().trim().min(1).max(300),
    quantity: z.number().int().min(1).max(10_000).default(1),
    vendor: z.string().trim().max(120).nullable().optional(),
    reason: z.string().trim().max(1000).nullable().optional(),
    windowEndsOn: ymd.nullable().optional(),
    method: z.enum(RETURN_METHODS).default('ship_back'),
    rmaNumber: z.string().trim().max(120).nullable().optional(),
    labelFileId: z.string().uuid().nullable().optional(),
    labelNote: z.string().trim().max(500).nullable().optional(),
    status: z.enum(RETURN_STATUSES).optional(),
    refundExpected: cents.nullable().optional(),
    refundReceived: cents.nullable().optional(),
    refundChecked: z.boolean().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  });

  r.get('/returns', view, async (req, res) => {
    const p = currentPrincipal(req);
    const all = req.query.all === '1';
    const rows = await db.select().from(purchaseReturns).where(all ? undefined : inArray(purchaseReturns.status, [...OPEN_RETURN_STATUSES]))
      .orderBy(sql`${purchaseReturns.status} = 'requested' desc`, asc(purchaseReturns.windowEndsOn), desc(purchaseReturns.createdAt)).limit(300);
    // The GrokBot hand-off and the label of each, in two queries.
    const keys = rows.filter((x) => x.requestedAt).map((x) => returnPushKey(x));
    const firings = keys.length ? await db.select().from(automationFirings).where(and(eq(automationFirings.rule, RETURN_PUSH_RULE), inArray(automationFirings.dedupeKey, keys))) : [];
    const labelIds = rows.map((x) => x.labelFileId).filter((x): x is string => !!x);
    const labels = labelIds.length ? await db.select({ id: files.id, filename: files.filename, contentType: files.contentType }).from(files).where(inArray(files.id, labelIds)) : [];
    res.json({
      items: rows.map((x) => {
        const f = x.requestedAt ? firings.find((y) => y.dedupeKey === returnPushKey(x)) : undefined;
        const l = labels.find((y) => y.id === x.labelFileId);
        return returnView(p, x, {
          handoff: f ? { status: f.status, held: f.status === 'held' ? String(f.detail?.heldReason ?? 'held') : null, sentAt: f.sentAt?.toISOString() ?? null, error: f.error } : null,
          label: l ? { ...l, url: `/api/files/${l.id}` } : null,
        });
      }),
    });
  });

  // ----- Request a return (Ben, Dec 13): search what we ordered, ask, GrokBot (Remy) brings back the label -----

  r.get('/returns/search', view, async (req, res) => {
    const q = z.object({ q: z.string().max(200).default('') }).parse(req.query);
    res.json({ items: await searchOrdered(db, q.q) });
  });

  r.post('/returns/request', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const b = parseBody(z.object({
      source: z.enum(RETURN_SOURCES),
      sourceId: z.string().trim().max(80).nullable().optional(),
      itemName: z.string().trim().max(300).nullable().optional(),
      vendor: z.string().trim().max(120).nullable().optional(),
      orderNumber: z.string().trim().max(120).nullable().optional(),
      quantity: z.number().int().min(1).max(10_000).default(1),
      reasonKind: z.enum(RETURN_REASON_KINDS),
      reasonNote: z.string().trim().max(1000).nullable().optional(),
      preferredMethod: z.enum(RETURN_PREFERRED_METHODS).default('remy_decides'),
      notes: z.string().trim().max(2000).nullable().optional(),
      photoFileIds: z.array(z.string().uuid()).max(10).optional(),
    }).refine((x) => x.source === 'free' || !!x.sourceId, { message: 'Pick what to return.', path: ['sourceId'] })
      .refine((x) => x.reasonKind !== 'other' || !!x.reasonNote, { message: 'Say why it goes back.', path: ['reasonNote'] }), req);
    const row = await requestReturn(db, b, p);
    await audit(db, req, { module: 'purchasing', action: 'return.requested', entity: 'purchase_return', entityId: row.id, after: { itemName: row.itemName, source: b.source, sourceId: b.sourceId ?? null, quantity: row.quantity, reasonKind: b.reasonKind } });
    res.status(201).json(await fullReturnView(db, p, row));
  });

  r.get('/returns/:id', view, async (req, res) => {
    const p = currentPrincipal(req);
    const row = await getReturnRow(db, uuidParam.parse(req.params.id));
    const order = row.orderId ? await getOrderRow(db, row.orderId).catch(() => null) : null;
    res.json({
      ...(await fullReturnView(db, p, row)),
      shipFrom: await shipFromFor(db, row),
      order: order ? { id: order.id, number: order.number, vendor: order.vendor, vendorOrderNumber: order.vendorOrderNumber, poName: order.poName, title: order.customerName ?? order.poName } : null,
    });
  });

  r.post('/returns/:id/shipped', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const b = parseBody(z.object({ trackingNumber: z.string().trim().max(40).nullable().optional(), carrier: z.string().trim().max(40).nullable().optional() }), req);
    const row = await markShipped(db, uuidParam.parse(req.params.id), actorOf(p), { trackingNumber: b.trackingNumber || null, carrier: b.carrier || null });
    await audit(db, req, { module: 'purchasing', action: 'return.shipped', entity: 'purchase_return', entityId: row.id, after: { trackingNumber: row.trackingNumber } });
    res.json(await fullReturnView(db, p, row));
  });

  r.post('/returns/:id/resend', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const row = await resendReturn(db, uuidParam.parse(req.params.id));
    await audit(db, req, { module: 'purchasing', action: 'return.resent', entity: 'purchase_return', entityId: row.id });
    res.json(await fullReturnView(db, p, row));
  });

  r.post('/returns', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const b = parseBody(returnBody, req);
    const order = b.orderId ? await getOrderRow(db, b.orderId) : null;
    if ((b.refundExpected != null || b.refundReceived != null) && !p.isAdmin) throw forbidden('Refund amounts are for admins.');
    const [row] = await db.insert(purchaseReturns).values({
      orderId: order?.id ?? null, projectId: order?.projectId ?? null, jobName: order ? (order.customerName ?? order.jobName) : null,
      itemName: b.itemName, quantity: b.quantity, vendor: b.vendor ?? order?.vendor ?? null, reason: b.reason ?? null, windowEndsOn: b.windowEndsOn ?? null,
      method: b.method, rmaNumber: b.rmaNumber ?? null, labelFileId: b.labelFileId ?? null, labelNote: b.labelNote ?? null, status: b.status ?? 'open',
      refundExpectedCents: b.refundExpected ?? null, refundReceivedCents: b.refundReceived ?? null, notes: b.notes ?? null, createdByName: p.name,
    }).returning();
    if (order) await (await import('./orders')).addEvent(db, order.id, 'return', actorOf(p), `Return started for ${b.quantity} × ${b.itemName}.`);
    await audit(db, req, { module: 'purchasing', action: 'return.created', entity: 'purchase_return', entityId: row!.id, after: { itemName: b.itemName, orderId: b.orderId ?? null } });
    res.status(201).json(returnView(p, row!));
  });

  r.patch('/returns/:id', edit, async (req, res) => {
    const p = currentPrincipal(req);
    const b = parseBody(returnBody.partial().omit({ orderId: true }), req);
    const [before] = await db.select().from(purchaseReturns).where(eq(purchaseReturns.id, uuidParam.parse(req.params.id)));
    if (!before) throw notFound('That return does not exist.');
    if ((b.refundExpected !== undefined || b.refundReceived !== undefined) && !p.isAdmin) throw forbidden('Refund amounts are for admins.');
    const set: Partial<PurchaseReturn> = { updatedAt: new Date() };
    for (const k of ['itemName', 'quantity', 'vendor', 'reason', 'windowEndsOn', 'method', 'rmaNumber', 'labelFileId', 'labelNote', 'status', 'notes'] as const) {
      if (b[k] !== undefined) (set as Record<string, unknown>)[k] = b[k];
    }
    if (b.refundExpected !== undefined) set.refundExpectedCents = b.refundExpected;
    if (b.refundReceived !== undefined) set.refundReceivedCents = b.refundReceived;
    if (b.refundChecked !== undefined) { set.refundCheckedAt = b.refundChecked ? new Date() : null; set.refundCheckedByName = b.refundChecked ? p.name : null; }
    const [row] = await db.update(purchaseReturns).set(set).where(eq(purchaseReturns.id, before.id)).returning();
    await audit(db, req, { module: 'purchasing', action: 'return.updated', entity: 'purchase_return', entityId: before.id, after: { ...b, refundExpected: undefined, refundReceived: undefined } });
    res.json(returnView(p, row!));
  });

  // ----- Payment run (admins: business finances) -----

  r.get('/payment-runs', view, async (req, res) => {
    requireAdminSession(currentPrincipal(req));
    const [items, jobs] = await Promise.all([latestRuns(db), getJobHealth(db)]);
    const required = ['balances-snapav', 'balances-origin', 'purchasing-payment-run'];
    const paused = required.filter(name => !jobs.some(job => job.name === name && job.active));
    res.set('Cache-Control', 'no-store').json({ items, paused, paymentsLive: paymentsLive() });
  });
  r.post('/payment-runs/propose', edit, async (req, res) => {
    const p = currentPrincipal(req);
    requireAdminSession(p);
    const { cycle, vendor } = parseBody(z.object({
      cycle: z.enum(['current', 'next']).default('next'),
      vendor: z.enum(['both', 'snapav', 'origin']).default('both'),
    }).strict(), req);
    const run = await proposePaymentRun(db, actorOf(p), undefined, cycle === 'current' ? currentRunDate() : undefined,
      vendor === 'both' ? [] : [vendor === 'snapav' ? 'origin' : 'snapav']);
    await audit(db, req, { module: 'purchasing', action: 'payment_run.proposed', entity: 'payment_run', entityId: run.id, after: { runDate: run.runDate, vendor, totalCents: run.totalCents } });
    res.status(201).json(run);
  });
  for (const kind of ['approve', 'decline'] as const) {
    r.post(`/payment-runs/:id/${kind}`, edit, async (req, res) => {
      const p = currentPrincipal(req);
      requireAdminSession(p);
      const run = await decidePaymentRun(db, uuidParam.parse(req.params.id), kind, actorOf(p));
      await settlePaymentRunItem(db, run.id, kind, actorFrom(p)).catch(() => undefined); // TOD-027: the inbox item too
      await audit(db, req, { module: 'purchasing', action: `payment_run.${kind}d`, entity: 'payment_run', entityId: run.id });
      res.json(run);
    });
  }

  // ----- Settings -----

  r.get('/settings', view, async (_req, res) => {
    res.json({ value: await getPurchasingSettings(db), defaults: DEFAULT_PURCHASING_SETTINGS });
  });
  r.put('/settings', edit, async (req, res) => {
    const p = currentPrincipal(req);
    requireAdminSession(p);
    const b = parseBody(z.object({
      totalTolerancePercent: z.number().min(0).max(50),
      unquotedAutoLimitCents: z.number().int().min(0).max(10_000_000),
      namedItemNoticeLimitCents: z.number().int().min(0).max(10_000_000),
      claimMinutes: z.number().int().min(5).max(24 * 60),
      returnLabelWaitMinutes: z.number().int().min(5).max(7 * 24 * 60).optional(),
    }), req);
    const before = await getPurchasingSettings(db);
    const value = { ...b, returnLabelWaitMinutes: b.returnLabelWaitMinutes ?? before.returnLabelWaitMinutes };
    await db.insert(purchasingSettings).values({ id: 'default', value, updatedByName: p.name }).onConflictDoUpdate({ target: purchasingSettings.id, set: { value, updatedByName: p.name, updatedAt: new Date() } });
    await audit(db, req, { module: 'purchasing', action: 'settings.updated', before, after: value });
    res.json({ value: await getPurchasingSettings(db), defaults: DEFAULT_PURCHASING_SETTINGS });
  });

  return r;
}


/**
 * A technician (or anyone with Projects edit) flags a job line as needed (D-39: technicians have no purchasing).
 * It waits for Mike or Ben on the To order screen. Answers carry no prices.
 */
export function neededRoutes(db: Db) {
  const r = Router();
  r.post('/needed', async (req, res) => {
    const p = currentPrincipal(req);
    if (!atLeast(p.access.projects ?? 'none', 'edit') || !hasScope(p, 'projects', 'edit')) throw forbidden('You need Projects edit to flag an item.');
    const b = parseBody(z.object({ projectItemId: z.string().min(1).max(80), quantity: z.number().int().min(1).max(1000).optional(), note: z.string().trim().max(1000).optional() }), req);
    const [item] = await db.select().from(projectItems).where(eq(projectItems.id, b.projectItemId));
    if (!item) throw notFound('That equipment line does not exist.');
    const rules = await getBusinessRules(db);
    if (isAllowance(item.itemName || item.modelPartSku || '', rules)) throw badRequest('Flag a specific part instead of the allowance.');
    const [open] = await db.select().from(purchaseRequests).where(and(eq(purchaseRequests.projectItemId, item.id), inArray(purchaseRequests.status, ['open', 'flagged'])));
    if (open) {
      if (b.note) await db.update(purchaseRequests).set({ note: [open.note, `${p.name}: ${b.note}`].filter(Boolean).join(' '), updatedAt: new Date() }).where(eq(purchaseRequests.id, open.id));
      return res.json({ ok: true, already: true, message: 'Already on the to-order list.' });
    }
    const job = await loadJob(db, item.projectId);
    const [row] = await db.insert(purchaseRequests).values({
      projectId: item.projectId, projectItemId: item.id, coreProjectId: job?.coreProjectId ?? null, source: 'technician', status: 'flagged',
      itemName: item.itemName?.trim() || item.modelPartSku || 'Item', brand: item.brand, partNumber: item.modelPartSku, quantity: b.quantity ?? Math.max(1, Number(item.qtyRequired ?? 1) - Number(item.qtyOrdered ?? 0)),
      unitCostCents: item.costPerUnit && Number(item.costPerUnit) > 0 ? Math.round(Number(item.costPerUnit) * 100) : null, isSundry: /sundr/i.test(`${item.itemType ?? ''} ${item.group ?? ''}`),
      vendor: routeLine({ ...item, partNumber: item.modelPartSku }, rules).vendor, note: b.note ?? null,
      requestedById: p.userId, requestedByName: p.name, requestedByRole: await requesterRole(db, p),
    }).onConflictDoNothing().returning();
    await audit(db, req, { module: 'purchasing', action: 'request.flagged', entity: 'project_item', entityId: item.id, after: { quantity: row?.quantity, note: b.note ?? null } });
    res.status(201).json({ ok: true, already: false, message: 'Flagged. Mike or Ben will order it.' });
  });
  return r;
}

type RawReq = Request & { rawBody?: Buffer };

/** Vendor inbox and tracking webhooks: no login (see the file header). */
export function purchasingWebhookRoutes(db: Db) {
  const r = Router();
  // Only these two paths: every other /api/purchasing request goes on to the signed-in API untouched.
  const limited: express.RequestHandler = async (req, _res, next) => {
    try {
      await rateLimit(db, `purchasing-hook:${req.path.split('/')[1] ?? 'x'}:${clientIp(req)}`, 120, 60_000);
      next();
    } catch (e) {
      next(e);
    }
  };
  const parse = [
    express.json({ limit: '2mb', verify: (req, _res, buf) => { (req as RawReq).rawBody = Buffer.from(buf); } }),
    express.text({ type: ['text/*', 'message/rfc822'], limit: '2mb' }),
    limited,
  ];

  r.post('/inbound-email', ...parse, async (req, res) => {
    const secret = env().PURCHASING_INBOUND_EMAIL_SECRET;
    if (!secret) throw notFound();
    const given = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '') || String(req.headers['x-inbound-secret'] ?? '');
    if (!given || !safeEqual(sha256(given), sha256(secret))) throw forbidden();
    const body = typeof req.body === 'string' ? { raw: req.body } : req.body;
    const out = await receiveInboundEmail(db, body);
    res.status(out.duplicate ? 200 : 201).json(out);
  });

  const tracking = async (req: RawReq, res: express.Response, urlSecret?: string) => {
    const secret = env().EASYPOST_WEBHOOK_SECRET;
    if (!secret || !env().EASYPOST_API_KEY) throw notFound();
    const ok = urlSecret ? safeEqual(sha256(urlSecret), sha256(secret)) : easyPostSignatureOk(req.rawBody, req.headers['x-hmac-signature'] as string | undefined, secret);
    if (!ok) throw forbidden();
    const update = parseEasyPostEvent(req.body);
    if (!update) return res.json({ ok: true, ignored: true });
    res.json({ ok: true, ...(await applyTrackingUpdate(db, update)) });
  };
  r.post('/tracking-webhook', ...parse, (req, res) => tracking(req as RawReq, res));
  r.post('/tracking-webhook/:secret', ...parse, (req, res) => tracking(req as RawReq, res, String(req.params.secret)));
  return r;
}
