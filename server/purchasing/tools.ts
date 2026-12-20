// The GrokBot connector (plan 5.4 step 5, D-37; PUR-050..PUR-058): MCP tools on the ProTech OS endpoint. GrokBot's
// token needs the purchasing:read / purchasing:write scopes and belongs to a person with Purchasing edit (Ben, or
// Mike). The app prepared and approved the order; GrokBot only places it and reports back with proof. Docs for Ben
// to paste into GrokBot's instructions: docs/features/purchasing.md, "How GrokBot places orders".
import './lookup-tools';
import { z } from 'zod';
import { registerTool } from '../platform/mcp';
import { saveFile } from '../platform/files';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import {
  CHANGE_KINDS, claimantOf, claimOrder, getOrderRow, orderLines, readyOrders, reportChanged, reportFailed, reportPlaced, STATUS_LABELS,
} from './orders';
import { seesLineCost } from './views';
import { addShipment } from './tracking';

const RULES = [
  'Place exactly the approved lines and quantities at the named vendor. If an item is missing there, try the fallbacks in order, and report it with purchasing_order_report_changed before buying anywhere else.',
  'Never substitute, never buy a backordered item, never buy an item showing "Call" instead of a price, never add extra parts: report it with purchasing_order_report_changed and stop. Ben decides.',
  'Use the PO name, ship-to address and ship method given. Courier orders are Will Call pickups (never FedEx/UPS by default).',
  'Report within 5 minutes of finishing: purchasing_order_report_placed with the vendor order number, the total, the ship method, the cart lines you placed and proof (confirmation text, link or file). If you cannot place it, purchasing_order_report_failed with the reason.',
];

const money = (c: number | null | undefined) => (c == null ? null : Math.round(c) / 100);

async function orderForBot(db: Db, p: Principal, orderId: string) {
  const o = await getOrderRow(db, orderId);
  const lines = await orderLines(db, o.id);
  const all = lines.every((l) => seesLineCost(p, l));
  return {
    orderId: o.id, status: o.status, statusLabel: STATUS_LABELS[o.status] ?? o.status,
    vendor: o.vendor, vendorFallbacks: o.vendorFallbacks, vendorNote: o.vendorNote,
    poName: o.poName, shipTo: { label: o.shipToLabel, address: o.shipToAddress }, courier: o.courier, courierNote: o.courierNote,
    paymentNote: o.paymentNote, expectedShipMethod: o.expectedShipMethod, orderBy: o.orderBy, installDate: o.installDate,
    customer: o.customerName, job: o.jobName,
    lines: lines.map((l) => ({ lineId: l.id, name: l.itemName, brand: l.brand, partNumber: l.partNumber, quantity: l.quantity, expectedUnitPrice: seesLineCost(p, l) ? money(l.unitCostCents) : null })),
    approvedTotal: all ? money(o.approvedTotalCents) : null,
    claim: o.claimedByName ? { by: o.claimedByName, until: o.claimExpiresAt } : null,
    vendorOrderNumber: o.vendorOrderNumber,
    rules: RULES,
  };
}

const orderId = z.string().uuid();
const dollars = z.number().min(0).max(1_000_000);

registerTool({
  name: 'purchasing_orders_ready', module: 'purchasing', access: 'read',
  description: 'Orders ProTech OS prepared and approved, ready for GrokBot to place (plus any this token already claimed). Each has the vendor (and fallbacks), lines with part numbers and quantities, PO name, ship-to address, courier note, payment note and the rules. Quoted proposal equipment stays on hold until deposit clearance. Claim one with purchasing_order_claim before placing it.',
  input: {},
  async handler(_args, { db, principal }) {
    const rows = await readyOrders(db, claimantOf(principal));
    return { orders: await Promise.all(rows.map((o) => orderForBot(db, principal, o.id))), rules: RULES };
  },
});

registerTool({
  name: 'purchasing_order_get', module: 'purchasing', access: 'read',
  description: 'One purchase order with its lines, PO name, ship-to, status and claim.',
  input: { orderId },
  async handler(args, { db, principal }) {
    return orderForBot(db, principal, args.orderId);
  },
});

registerTool({
  name: 'purchasing_order_claim', module: 'purchasing', access: 'write',
  description: 'Lock an approved order for this bot before placing it, so no other bot places it twice. The claim lasts about an hour (Purchasing settings). Fails if the order is not approved, another bot holds it, or the deposit hold applies to quoted equipment.',
  input: { orderId },
  async handler(args, { db, principal }) {
    await claimOrder(db, args.orderId, claimantOf(principal));
    return orderForBot(db, principal, args.orderId);
  },
});

registerTool({
  name: 'purchasing_order_report_placed', module: 'purchasing', access: 'write',
  description: 'Report a claimed order as placed, with proof. Required: vendorOrderNumber, total (dollars, what the vendor charged), shipMethod, lines (the cart exactly as placed: name, partNumber, quantity, unitPrice in dollars; substituteFor when an item replaced another) and at least one proof: confirmationText (paste the confirmation), confirmationUrl, or an attachment (base64). Optional tracking numbers. ProTech OS compares it with the approved order and flags every difference for Ben (extra or missing lines, quantities, substitutions, ship method, a total more than the allowed % over).',
  input: {
    orderId,
    vendorOrderNumber: z.string().trim().min(2).max(80),
    total: dollars,
    shipMethod: z.string().trim().min(2).max(120),
    lines: z.array(z.object({
      name: z.string().trim().min(1).max(300), partNumber: z.string().trim().max(120).optional(), quantity: z.number().int().min(0).max(10_000),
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
    let fileId: string | null = null;
    if (args.attachmentBase64) {
      const data = Buffer.from(args.attachmentBase64, 'base64');
      if (!data.length || data.length > 3_000_000) throw new Error('The attachment must be under 3 MB.');
      const file = await saveFile(db, { module: 'purchasing', filename: (args.attachmentName ?? 'confirmation').replace(/[\\/\r\n]/g, '_'), contentType: args.attachmentType ?? 'application/pdf', data, entity: 'purchase_order', entityId: args.orderId, uploadedById: principal.userId });
      fileId = file.id;
    }
    const out = await reportPlaced(db, args.orderId, claimantOf(principal), {
      vendorOrderNumber: args.vendorOrderNumber, totalCents: Math.round(args.total * 100), shipMethod: args.shipMethod,
      lines: args.lines.map((l) => ({ name: l.name, partNumber: l.partNumber ?? null, quantity: l.quantity, unitPriceCents: l.unitPrice != null ? Math.round(l.unitPrice * 100) : null, substituteFor: l.substituteFor ?? null })),
      confirmationText: args.confirmationText ?? null, confirmationUrl: args.confirmationUrl ?? null, confirmationFileId: fileId,
      tracking: args.tracking?.map((t) => ({ number: t.number, carrier: t.carrier ?? null })),
    });
    return {
      status: out.order.status,
      differences: out.mismatches.map((m) => m.message),
      message: out.mismatches.length ? 'Recorded. The differences were flagged for Ben.' : 'Recorded. It matches what was approved.',
    };
  },
});

registerTool({
  name: 'purchasing_order_report_failed', module: 'purchasing', access: 'write',
  description: 'Report that a claimed order could not be placed (site down, login problem, out of stock everywhere…). Releases the claim; Mike and Ben are told.',
  input: { orderId, reason: z.string().trim().min(3).max(2000) },
  async handler(args, { db, principal }) {
    const o = await reportFailed(db, args.orderId, claimantOf(principal), args.reason);
    return { status: o.status, message: 'Recorded. Mike and Ben were told.' };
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
