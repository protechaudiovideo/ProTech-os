import { Router } from 'express';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { purchaseOrders, purchaseRequests, type PurchaseOrder } from '@shared/schema';
import { currentPrincipal, requireAdmin, requireModule } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound, parseBody } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { getBusinessRules } from '../rules/store';
import {
  actorOf,
  addEvent,
  claimantOf,
  compareReport,
  getOrderRow,
  orderLines,
  prepareReviewed,
  recordExistingReceipt,
  submitOrder,
} from './orders';
import { loadJob } from './context';
import { selectionHold } from './queue-reads';
import { claimChecks, procurementCheck, relatedIssues, previewBasis } from './procurement';
import { lockOrder, norm } from './fulfillment-data';
import { paymentNoteFor } from './vendors';
import { purchaseOwner, requirePurchaseOwner } from './owner';
import { orderCostsVisible, orderView, requestView, seesLineCost } from './views';

const uuid = z.string().uuid();
const id = { orderId: uuid };
const cents = z.number().int().nonnegative().max(100000000);
const safe = (length: number) =>
  z
    .string()
    .trim()
    .min(3)
    .max(length)
    .refine(
      (v) => !/(?:\d[ -]*){13,19}\b|\b(?:cvv|password|passcode|api key|token|secret|card number)\b/i.test(v),
      'Do not include payment or login credentials.',
    );
const selection = { requestIds: z.array(uuid).min(1).max(200) };
const checkout = {
  ...id,
  vendor: z.string().trim().min(1).max(120),
  shipMethod: safe(120),
  taxCents: cents,
  shippingCents: cents,
  totalCents: cents,
  lines: z
    .array(
      z.strictObject({
        lineId: uuid,
        partNumber: z.string().trim().max(180).nullable(),
        name: z.string().trim().min(1).max(300),
        quantity: z.number().int().min(1).max(10000),
        unitPriceCents: cents,
      }),
    )
    .min(1)
    .max(200),
};
const cartSchema = z.strictObject(checkout);

async function reviewOrder(db: Db, order: PurchaseOrder, p: Principal) {
  const lines = await orderLines(db, order.id);
  const { holds, check } = await claimChecks(db, order, lines);
  const awaiting = order.status === 'needs_approval';
  const visible = orderCostsVisible(p, lines);
  const reasons = awaiting ? check.holds : holds;
  return {
    orderId: order.id,
    status: order.status,
    holds: visible
      ? reasons
      : [...new Set(reasons.map((h) => (check.reviews.includes(h) ? 'Owner review required.' : h)))],
    recheck: order.reviewBasis !== check.basis || !!order.dateMovedAt,
    earlyApproval: !!order.earlyApproval,
    purchaseOwner: await purchaseOwner(db, p),
    uncertain:
      order.status === 'claimed' &&
      (!!order.uncertainAt || !order.claimExpiresAt || order.claimExpiresAt <= new Date()),
    orderBy: check.timings.orderBy,
    installDate: check.timings.installDate,
    returnRisk: check.timings.returnRisk,
  };
}

export async function verifyCheckout(db: Db, p: Principal, cart: z.infer<typeof cartSchema>) {
  return db.transaction(async tx => {
    await lockOrder(tx, cart.orderId);
    return verifyLockedCheckout(tx, p, cart);
  });
}

async function verifyLockedCheckout(db: Db, p: Principal, cart: z.infer<typeof cartSchema>) {
  const order = await getOrderRow(db, cart.orderId);
  if (order.status !== 'claimed' || order.claimedBy !== claimantOf(p).key)
    throw forbidden('Only the current claimant can check this cart.');
  const lines = await orderLines(db, order.id);
  if (!orderCostsVisible(p, lines))
    throw forbidden('Ask an authorized buyer with access to the complete order to check this cart.');
  const { holds } = await claimChecks(db, order, lines, true);
  if (!order.claimExpiresAt || order.claimExpiresAt <= new Date())
    holds.push('The checkout claim expired. Reconcile with the vendor.');
  if (norm(cart.vendor) !== norm(order.vendor)) holds.push('The vendor changed.');
  if (
    lines.length !== cart.lines.length ||
    new Set(cart.lines.map((l) => l.lineId)).size !== lines.length ||
    cart.lines.some(
      (l) =>
        !lines.some(
          (r) =>
            r.id === l.lineId &&
            norm(l.name) === norm(r.itemName) &&
            norm(l.partNumber) === norm(r.partNumber) &&
            l.quantity === r.quantity &&
            l.unitPriceCents === r.unitCostCents,
        ),
    )
  )
    holds.push('A model, quantity or unit price differs from approval.');
  const total = cart.lines.reduce((n, l) => n + l.quantity * l.unitPriceCents, cart.taxCents + cart.shippingCents);
  if (total !== cart.totalCents || !Number.isSafeInteger(total))
    holds.push('Reconcile the whole charge with shipping and tax.');
  if (order.approvedTotalCents == null || total > order.approvedTotalCents)
    holds.push('The full vendor charge exceeds the approved total.');
  if (
    compareReport(order, lines, cart, 0).mismatches.some((m) => m.kind === 'ship_method') ||
    (!order.courier && !/ground|standard|economy|regular|free shipping/i.test(cart.shipMethod))
  )
    holds.push('The shipping method changed.');
  const paymentNote = paymentNoteFor(await getBusinessRules(db), cart.vendor, total);
  return {
    matches: !holds.length,
    holds,
    paymentNote: holds.length ? null : paymentNote,
    next: holds.length
      ? 'Stop and report the change before checkout.'
      : 'No purchase was made. Follow the existing placement controls and report the vendor result once.',
  };
}

registerTool({
  name: 'purchasing_order_check_checkout',
  module: 'purchasing',
  access: 'read',
  strictInput: true,
  description:
    'Current claimant only. Immediately before vendor submission check exact approved line IDs, SKUs, quantities, unit prices, ship method and complete charge including tax and shipping, all in cents. Stop on differences or changed gates, including a project on hold, current physical counts, existing shipments, stock-only routing, open or changed product checks, unresolved equipment identity and cable measurements. Never include payment credentials. Read-only, no purchase.',
  input: checkout,
  handler: (cart, { db, principal }) => verifyCheckout(db, principal, cart),
});
registerTool({
  name: 'purchasing_order_holds',
  module: 'purchasing',
  access: 'read',
  strictInput: true,
  description:
    'Review current purchase holds, schedule changes, order-by date and uncertain vendor checkout status for one existing order. A held or uncertain order must not be retried. Open product checks block checkout. After verification, staff must recheck the existing cart and obtain fresh approval. Only the signed-in company owner may verify an uncertain receipt or absence in Purchasing.',
  input: id,
  handler: async ({ orderId }, { db, principal }) => reviewOrder(db, await getOrderRow(db, orderId), principal),
});

async function previewScope(db: Db, p: Principal, ids: string[]) {
  const rows = await db.select().from(purchaseRequests).where(inArray(purchaseRequests.id, ids));
  if (
    !rows.length ||
    rows.length !== ids.length ||
    rows.some((r) => r.status !== 'open' || r.projectId !== rows[0]!.projectId)
  )
    throw conflict('Choose open requests for one project.');
  const related = await relatedIssues(db, rows);
  const job = rows[0]!.projectId ? await loadJob(db, rows[0]!.projectId) : null;
  const rules = await getBusinessRules(db);
  const purchaseHold = await selectionHold(db, job, rows, rules);
  return {
    projectId: rows[0]!.projectId,
    ...(purchaseHold ? { purchaseHold } : {}),
    scope: !purchaseHold && !job?.customerConflict && (await purchaseOwner(db, p)) === 'owner' ? await previewBasis(db, rows, job) : null,
    requests: rows.map((r) => requestView(p, r)),
    issues: [...related.values()].map((issue) => ({
      requests: issue.rows.map((r) => r.id),
      vendors: [...new Set(issue.rows.map((r) => r.vendor))],
      totalCents: issue.rows.every((r) => seesLineCost(p, r)) ? issue.total : null,
    })),
  };
}
registerTool({
  name: 'purchasing_review_requests',
  module: 'purchasing',
  access: 'read',
  strictInput: true,
  description:
    'Preview related unexpected costs across vendors and visible item prices for open request IDs from purchasing_queue. The preview is valid only for the current customer and job. A purchaseHold prevents early approval, including inventory-only items, unresolved stock conflicts and product checks. Check any modelReviewRequired against the sold scope. Staff edit issue groups in Purchasing. Only the signed-in company owner may grant a scoped early purchase or clear a proposed substitution there. No purchases or writes.',
  input: selection,
  handler: ({ requestIds }, { db, principal }) => previewScope(db, principal, requestIds),
});

export function checkoutRoutes(db: Db) {
  const r = Router();
  const view = requireModule('purchasing', 'view');
  const edit = requireModule('purchasing', 'edit');
  // @mcp purchasing_order_holds
  r.get('/review/orders/:id', view, async (req, res) => {
    res.json(await reviewOrder(db, await getOrderRow(db, uuid.parse(req.params.id)), currentPrincipal(req)));
  });
  // @mcp purchasing_review_requests
  r.post('/review/requests', view, async (req, res) => {
    res.json(await previewScope(db, currentPrincipal(req), parseBody(z.strictObject(selection), req).requestIds));
  });
  // @mcp skip Only signed-in purchasing staff may regroup unexpected issues or supply expected charges.
  r.post('/review/requests/:id', edit, async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session' || (!p.isAdmin && p.roleKey !== 'project_manager')) throw forbidden();
    const b = parseBody(
      z.strictObject({
        purpose: z.enum(['unexpected', 'substitution', 'test', 'standard']),
        issueRef: safe(120).nullable(),
        unitCostCents: cents.nullable().optional(),
        ancillaryCents: cents,
      }),
      req,
    );
    const result = await db.transaction(async (tx) => {
      const [old] = await tx
        .select()
        .from(purchaseRequests)
        .where(eq(purchaseRequests.id, uuid.parse(req.params.id)))
        .for('update');
      if (!old) throw notFound();
      if (old.status !== 'open') throw conflict('Refresh the open requests first.');
      if (!seesLineCost(p, old)) throw forbidden('An owner must review this equipment price.');
      const quoted = old.source === 'shortage';
      if (quoted && (b.issueRef || b.purpose !== 'standard' || b.unitCostCents !== undefined || !p.isAdmin))
        throw forbidden('A quoted price must come from the reviewed equipment list.');
      if (!quoted && b.purpose === 'standard') throw badRequest('Choose the reason for the unplanned request.');
      if (old.purpose === 'test' && b.purpose !== 'test')
        throw conflict('Keep test purchases in Engineering. Remove this request instead.');
      if (old.purpose === 'substitution' && b.purpose !== 'substitution' && !quoted) await requirePurchaseOwner(tx, p);
      const [row] = await tx
        .update(purchaseRequests)
        .set({
          ...b,
          purpose: quoted ? old.purpose : b.purpose,
          issueRef: norm(b.issueRef) || null,
          updatedAt: new Date(),
        })
        .where(eq(purchaseRequests.id, old.id))
        .returning();
      await audit(tx, req, {
        module: 'purchasing',
        action: 'request.issue',
        entity: 'purchase_request',
        entityId: old.id,
        before: { issueRef: old.issueRef, purpose: old.purpose, ancillaryCents: old.ancillaryCents },
        after: b,
      });
      return row!;
    });
    res.json(requestView(p, result));
  });
  // @mcp skip A scoped exception requires a signed-in owner, fresh prices, evidence and a named human decision.
  r.post('/review/early', edit, requireAdmin, async (req, res) => {
    const p = currentPrincipal(req);
    await requirePurchaseOwner(db, p);
    const b = parseBody(
      z.strictObject({
        ...selection,
        projectId: z.string().trim().min(1).max(200),
        scope: z.string().length(64),
        evidence: safe(500),
        confirmEarly: z.literal(true),
      }),
      req,
    );
    const orders = await prepareReviewed(db, { requestIds: b.requestIds }, actorOf(p), {
      projectId: b.projectId,
      actorId: p.userId,
      actor: p.name,
      evidence: b.evidence,
      scope: b.scope,
    });
    await audit(db, req, {
      module: 'purchasing',
      action: 'purchase.early_exception',
      entity: 'materials_list',
      entityId: b.projectId,
      after: { orders: orders.map((o) => o.id), requests: b.requestIds },
    });
    res.status(201).json({ orders: orders.map((o) => orderView(p, o)) });
  });
  // @mcp skip Only a signed-in owner may attest to a vendor receipt on an uncertain checkout.
  r.post('/review/orders/:id/receipt', edit, requireAdmin, async (req, res) => {
    const orderId = uuid.parse(req.params.id);
    const { confirmedPurchased, expectedUpdatedAt, ...report } = parseBody(
      z.strictObject({
        confirmedPurchased: z.literal(true),
        expectedUpdatedAt: z.iso.datetime().optional(),
        vendorOrderNumber: safe(150),
        confirmationText: safe(500),
        shipMethod: safe(120),
        totalCents: cents.positive(),
        lines: z
          .array(
            z.strictObject({
              lineId: uuid.optional(),
              name: z.string().trim().min(1).max(300),
              partNumber: z.string().trim().max(180).nullable(),
              quantity: z.number().int().min(1).max(10000),
              unitPriceCents: cents,
            }),
          )
          .min(1)
          .max(200),
      }),
      req,
    );
    const recorded = await db.transaction(async (tx) => {
      const result = await recordExistingReceipt(tx, orderId, currentPrincipal(req), report, expectedUpdatedAt);
      await addEvent(
        tx,
        orderId,
        'verified_receipt',
        actorOf(currentPrincipal(req)),
        'Owner verified the existing vendor order against a receipt.',
        { actorId: currentPrincipal(req).userId },
      );
      await audit(tx, req, {
        module: 'purchasing',
        action: 'checkout.verified_receipt',
        entity: 'purchase_order',
        entityId: orderId,
        after: { confirmedPurchased, differences: result.mismatches.map((m) => m.kind) },
      });
      return orderView(currentPrincipal(req), result.order);
    });
    res.json(recorded);
  });
  // @mcp skip A signed-in owner must verify external non-submission before releasing an expired or uncertain claim.
  r.post('/review/orders/:id/no-purchase', edit, requireAdmin, async (req, res) => {
    const b = parseBody(z.strictObject({ confirmedNoOrder: z.literal(true), evidence: safe(500) }), req);
    const orderId = uuid.parse(req.params.id);
    await db.transaction(async (tx) => {
      await lockOrder(tx, orderId);
      await requirePurchaseOwner(tx, currentPrincipal(req));
      const o = await getOrderRow(tx, orderId);
      if (o.status !== 'claimed' || (!o.uncertainAt && o.claimExpiresAt && o.claimExpiresAt > new Date()))
        throw conflict('Only expired or uncertain checkouts can be reconciled here.');
      await tx
        .update(purchaseOrders)
        .set({
          status: 'failed',
          uncertainAt: null,
          uncertainReason: null,
          claimExpiresAt: null,
          failureReason: 'Owner verified that no vendor order was submitted.',
          updatedAt: new Date(),
        })
        .where(eq(purchaseOrders.id, o.id));
      await addEvent(
        tx,
        o.id,
        'verified_absent',
        actorOf(currentPrincipal(req)),
        'Owner verified no vendor purchase.',
        { actorId: currentPrincipal(req).userId, evidence: b.evidence },
      );
      await audit(tx, req, {
        module: 'purchasing',
        action: 'checkout.verified_absent',
        entity: 'purchase_order',
        entityId: o.id,
      });
    });
    res.json({ status: 'failed' });
  });
  // @mcp skip Rebuilding the approval for a changed order is a human purchasing action.
  r.post('/review/orders/:id/recheck', edit, async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden();
    const orderId = uuid.parse(req.params.id);
    const result = await db.transaction(async (tx) => {
      await lockOrder(tx, orderId);
      const o = await getOrderRow(tx, orderId);
      if (!['approved', 'needs_approval'].includes(o.status)) throw conflict('Only unclaimed orders can be reviewed.');
      const check = await procurementCheck(tx, o, await orderLines(tx, orderId), true);
      if (check.holds.some((h) => !h.startsWith('Check delivery timing'))) throw conflict(check.holds.join(' '));
      if (check.timings.courier !== o.courier)
        throw conflict('The shipping window changed. Cancel and prepare this order with the current route.');
      await tx
        .update(purchaseOrders)
        .set({
          installDate: check.timings.installDate,
          orderBy: check.timings.orderBy,
          dateMovedAt: null,
          updatedAt: new Date(),
        })
        .where(eq(purchaseOrders.id, orderId));
      const next = await submitOrder(tx, orderId, actorOf(p), [
        'Review the latest scope and delivery timing.',
        ...o.approvalReasons,
      ]);
      await audit(tx, req, {
        module: 'purchasing',
        action: 'checkout.rechecked',
        entity: 'purchase_order',
        entityId: orderId,
      });
      return orderView(p, next);
    });
    res.json(result);
  });
  return r;
}
