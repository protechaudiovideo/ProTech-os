// The GrokBot connector (plan 5.4 step 5, D-37; PUR-050..PUR-058): MCP tools on the ProTech OS endpoint. GrokBot's
// token needs the purchasing:read / purchasing:write scopes and belongs to a person with Purchasing edit (Ben, or
// Mike). The app prepared and approved the order; GrokBot only places it and reports back with proof. Docs for Ben
// to paste into GrokBot's instructions: docs/features/purchasing.md, "How GrokBot places orders".
import './lookup-tools';
import { canReviewConduit, reviewQueue } from '../conduit/plans';
import { z } from 'zod';
import { forbidden } from '../lib/http';
import { registerTool, type ToolContext } from '../platform/mcp';
import { saveFile } from '../platform/files';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import {
  CHANGE_KINDS, claimantOf, claimOrder, getOrderRow, orderLines, readyOrders, reportChanged, reportFailed, reportPlaced, STATUS_LABELS,
} from './orders';
import { liveOrderTiming, mismatchView, orderCostsVisible, paymentView, seesLineCost } from './views';
import { addShipment } from './tracking';

const RULES = [
  'Use only an explicitly authorized purchase. Verify the complete vendor cart with purchasing_order_check_checkout immediately before submission. A claim grants one attempt. Never resubmit when the result is uncertain.',
  'For card vendors include tax and shipping in one vendor charge. Use the designated rewards card at or above the configured threshold. Never split an order or provide payment credentials.',
  'Never buy inventory-only items or proceed with an open product check. After verification, recheck any existing cart for fresh approval. A blank part number cannot identify a variant. Confirm the named custom item against the approved scope or stop and report a change.',
  'Place exactly the approved lines and quantities at the named vendor. If an item is missing there, try the fallbacks in order, and report it with purchasing_order_report_changed before buying anywhere else.',
  'Never substitute, never buy a backordered item, never buy an item showing "Call" instead of a price, never add extra parts: report it with purchasing_order_report_changed and stop. Ben decides.',
  'Use the PO name, ship-to address and ship method given. Courier orders are Will Call pickups (never FedEx/UPS by default).',
  'Within 5 minutes use purchasing_order_report_placed for the vendor number, total, ship method, cart lines and proof. Return each original lineId with the actual supplier partNumber. Never guess an ID from a similar name.',
  'For purchasing_order_report_failed give the reason. Set confirmedNotSubmitted=true only if you verified that checkout stopped before submission. A missing receipt, timeout or possible submission requires uncertain=true. Stop for reconciliation. Never retry a held checkout.',
];

const money = (c: number | null | undefined) => (c == null ? null : Math.round(c) / 100);

async function orderForBot(db: Db, p: Principal, orderId: string, includeTiming = false) {
  const o = await getOrderRow(db, orderId);
  const lines = await orderLines(db, o.id);
  const all = orderCostsVisible(p, lines);
  return {
    orderId: o.id, status: o.status, statusLabel: STATUS_LABELS[o.status] ?? o.status,
    vendor: o.vendor, vendorFallbacks: o.vendorFallbacks, vendorNote: all ? o.vendorNote : null,
    poName: o.poName, shipTo: { label: o.shipToLabel, address: o.shipToAddress }, courier: o.courier, courierNote: o.courierNote,
    paymentNote: paymentView(o, all), expectedShipMethod: o.expectedShipMethod, orderBy: o.orderBy, installDate: o.installDate,
    customer: o.customerName, job: o.jobName,
    lines: lines.map((l) => ({ lineId: l.id, name: l.itemName, brand: l.brand, partNumber: l.partNumber, quantity: l.quantity, expectedUnitPrice: seesLineCost(p, l) ? money(l.unitCostCents) : null })),
    approvedTotal: all ? money(o.approvedTotalCents) : null,
    uncertain:!!o.uncertainAt || (o.status==='claimed' && (!o.claimExpiresAt || o.claimExpiresAt<=new Date())),
    claim: o.claimedByName ? { by: o.claimedByName, until: o.claimExpiresAt } : null,
    vendorOrderNumber: o.vendorOrderNumber,
    rules: RULES,
    ...(includeTiming ? await liveOrderTiming(db, o, lines) : {}),
  };
}

const orderId = z.string().uuid();
const dollars = z.number().min(0).max(1_000_000);

// The usual purchasing poll also delivers review lists when bot notifications
// are paused. Keep free-text run labels and all approval fields out of these lists.
async function conduitReviews(ctx: ToolContext) {
  const info = { tool: 'projects_conduit_queue', reviewOnly: true, purchasingAuthorized: false };
  try {
    const { items, nextOffset } = await reviewQueue(ctx, 0, 3);
    return {
      ...info, nextOffset,
      items: items.map(({ projectId, version, materials, estimatedDiameters }) => ({
        projectId, version, estimatedDiameters,
        stock: materials.groups.map(({ runs: _runs, ...stock }) => stock),
      })),
    };
  } catch {
    // A problem in a review must not suppress unrelated approved orders.
    return { ...info, unavailable: true };
  }
}

registerTool({
  name: 'purchasing_orders_ready', module: 'purchasing', access: 'read',strictInput:true,
  description: 'Unclaimed approved orders still matching the active, accepted job, payment, current counts, measured cable runs, related costs and timing. Site deliveries require an assigned job property matching the saved destination. Unconfirmed locations, shipments, equipment identity, product checks and inventory-only rules can hold an order. No permission to purchase by itself. Each has the vendor (and fallbacks), lines with part numbers and quantities, PO name, ship-to address, courier note and the rules. Full vendor and payment notes require visibility of every line cost. Job purchases require clearance or a documented owner exception. Claim one with purchasing_order_claim before placing it. Check separate conduitReviews even if orders is empty. Use projects_conduit_queue for nextOffset and to verify the revision. Reviews never authorize purchases.',
  input: {},
  async handler(_args, ctx) {
    const { db, principal } = ctx;
    const rows = await readyOrders(db, claimantOf(principal));
    return {
      orders: await Promise.all(rows.map((o) => orderForBot(db, principal, o.id))), rules: RULES,
      ...(canReviewConduit(principal) && { conduitReviews: await conduitReviews(ctx) }),
    };
  },
});

registerTool({
  name: 'purchasing_order_get', module: 'purchasing', access: 'read',
  description: 'Inspect an order, lines, shipping, status and claim. Open carts include checkoutHeld and current installation and order-by dates. A room visit takes precedence over the job schedule. A cleared date can hold an approved order. Never use approval alone as checkout permission. Read purchasing_order_holds for pending product checks. Full totals and notes require access to all line costs.',
  input: { orderId },
  async handler(args, { db, principal }) {
    return orderForBot(db, principal, args.orderId, true);
  },
});

registerTool({
  name: 'purchasing_order_claim', module: 'purchasing', access: 'write',strictInput:true,
  description: 'Claim one approved order once. Rechecks project holds, customer, payment, scope, measured cable runs, stock, inventory-only routing, product checks and current approval, exact equipment, staged and installed quantities, vendor orders, costs and timing. Reconcile an uncounted location or shipment first. Verify the final cart before any authorized submission. Never reclaim on expiry. Reconcile the vendor result first.',
  input: { orderId },
  async handler(args, { db, principal }) {
    const lines=await orderLines(db,args.orderId);
    if (!orderCostsVisible(principal, lines)) throw forbidden('A buyer who can verify the complete order must claim it.');
    await claimOrder(db, args.orderId, claimantOf(principal));
    return orderForBot(db, principal, args.orderId);
  },
});

registerTool({
  name: 'purchasing_order_report_placed', module: 'purchasing', access: 'write',
  description: 'Report a claimed order as placed with vendorOrderNumber, total in dollars, shipMethod, lines and proof (confirmationText, confirmationUrl or a base64 attachment). Optional tracking numbers. For each line send its original claim lineId when known, actual name, actual partNumber, quantity, unitPrice in dollars and substituteFor if different. Never infer IDs from names or copy an approved model over the actual one. Differences go to Ben. A different model on an identified item also opens a separate equipment check. Never retry or approve a substitution.',
  input: {
    orderId,
    vendorOrderNumber: z.string().trim().min(2).max(80),
    total: dollars,
    shipMethod: z.string().trim().min(2).max(120),
    lines: z.array(z.object({
      lineId: z.string().uuid().optional(), name: z.string().trim().min(1).max(300), partNumber: z.string().trim().max(120).optional(), quantity: z.number().int().min(0).max(10_000),
      unitPrice: dollars.optional(), substituteFor: z.string().trim().max(300).optional(),
    })).min(1).max(200),
    confirmationText: z.string().max(20_000).optional(),
    confirmationUrl: z.string().url().max(2000).optional(),
    attachmentBase64: z.string().max(4_500_000).optional(),
    attachmentName: z.string().max(200).optional(),
    attachmentType: z.enum(['application/pdf', 'image/png', 'image/jpeg', 'text/plain', 'text/html']).optional(),
    tracking: z.array(z.object({ number: z.string().trim().min(8).max(40), carrier: z.string().trim().max(40).optional() })).max(20).optional(),
  },
  async handler(args, { db, principal }) {
    const order=await getOrderRow(db,args.orderId);
    if (order.status!=='claimed' || order.claimedBy!==claimantOf(principal).key) throw forbidden('Only the current claimant can submit vendor evidence.');
    let fileId: string | null = null;
    if (args.attachmentBase64) {
      const data = Buffer.from(args.attachmentBase64, 'base64');
      if (!data.length || data.length > 3_000_000) throw new Error('The attachment must be under 3 MB.');
      const file = await saveFile(db, { module: 'purchasing', filename: (args.attachmentName ?? 'confirmation').replace(/[\\/\r\n]/g, '_'), contentType: args.attachmentType ?? 'application/pdf', data, entity: 'purchase_order', entityId: args.orderId, uploadedById: principal.userId });
      fileId = file.id;
    }
    const out = await reportPlaced(db, args.orderId, claimantOf(principal), {
      vendorOrderNumber: args.vendorOrderNumber, totalCents: Math.round(args.total * 100), shipMethod: args.shipMethod,
      lines: args.lines.map((l) => ({ lineId: l.lineId, name: l.name, partNumber: l.partNumber ?? null, quantity: l.quantity, unitPriceCents: l.unitPrice != null ? Math.round(l.unitPrice * 100) : null, substituteFor: l.substituteFor ?? null })),
      confirmationText: args.confirmationText ?? null, confirmationUrl: args.confirmationUrl ?? null, confirmationFileId: fileId,
      tracking: args.tracking?.map((t) => ({ number: t.number, carrier: t.carrier ?? null })),
    });
    const visible = orderCostsVisible(principal, await orderLines(db, out.order.id));
    return {
      status: out.order.status,
      differences: out.mismatches.map((m) => mismatchView(principal,m,visible).message),
      message: out.mismatches.length ? 'Recorded. The differences were flagged for Ben.' : 'Recorded. It matches what was approved.',
    };
  },
});

registerTool({
  name: 'purchasing_order_report_failed', module: 'purchasing', access: 'write',strictInput:true,
  description: 'Report a checkout failure. Only pass confirmedNotSubmitted=true for a verified failure before vendor submission. Omission or uncertain=false alone holds the claim. For any possible submission, missing receipt or timeout set uncertain=true and stop. A hold requires reconciliation before retry.',
  input: {
    orderId,
    reason: z.string().trim().min(3).max(2000),
    uncertain: z.boolean().optional(),
    confirmedNotSubmitted: z.literal(true).optional().describe('Only when you have verified that the order was never submitted to the vendor.'),
  },
  async handler(args, { db, principal }) {
    const o = await reportFailed(db, args.orderId, claimantOf(principal), args.reason, args.uncertain, args.confirmedNotSubmitted);
    return { status: o.status, uncertain:!!o.uncertainAt, message:o.uncertainAt ? 'Stop. Verify the vendor result before any retry.' : 'Recorded. Purchasing was notified.' };
  },
});

registerTool({
  name: 'purchasing_order_report_changed', module: 'purchasing', access: 'write',
  description: 'Report something different at the vendor: kind = substitution | backordered | call_for_price | price_change | quantity | ship_method | other, with the item and a plain detail. Before placing: the order goes back to Ben with the reasons and the claim is released (do NOT place it). After placing (e.g. a backorder notice): the difference is flagged on the order.',
  input: {
    orderId,
    changes: z.array(z.object({ kind: z.enum(CHANGE_KINDS), item: z.string().trim().max(300).optional(), detail: z.string().trim().min(2).max(1000) })).min(1).max(50),
  },
  async handler(args, { db, principal }) {
    const o = await reportChanged(db, args.orderId, claimantOf(principal), args.changes.map((c) => ({ kind: c.kind, item: c.item ?? null, detail: c.detail })));
    return { status: o.status, statusLabel: STATUS_LABELS[o.status] ?? o.status, message: o.status === 'needs_approval' ? "Sent back to Ben. Don't place it." : 'Flagged on the order for Ben.' };
  },
});

registerTool({
  name: 'purchasing_order_add_tracking', module: 'purchasing', access: 'write',
  description: 'Add a tracking number to a placed order (e.g. from a later shipping email). ProTech OS links or adds the ProTrack package (never processes it) and follows it.',
  input: { orderId, trackingNumber: z.string().trim().min(8).max(40), carrier: z.string().trim().max(40).optional() },
  async handler(args, { db, principal }) {
    const o = await getOrderRow(db, args.orderId);
    if (!['placed', 'shipped', 'partial', 'received'].includes(o.status)) throw new Error('Add tracking once the order is placed.');
    const s = await addShipment(db, o.id, args.trackingNumber, args.carrier ?? null, 'grokbot', { name: claimantOf(principal).name, kind: 'bot' });
    return { trackingNumber: s.trackingNumber, carrier: s.carrier, status: s.status, packageLinked: !!s.packageId };
  },
});
