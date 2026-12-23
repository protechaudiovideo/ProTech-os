// What each person sees of an order (D-39, PUR-070..PUR-072). Enforced here, on the server:
//  - Admins (Ben) see every price and total.
//  - Everyone else with Purchasing (Mike, the Project Manager) sees prices of sundries and of items outside the
//    accepted scope (on-site buys), but not the cost of the project's quoted equipment. An order's total is shown
//    only when every line's price is visible to them, so a total never reveals equipment cost. No business totals
//    (vendor balances, payment runs, totals across orders) are ever sent to them.
//  - Technicians have no Purchasing at all (the module is "none"): the routes refuse them.
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { purchaseOrderLines } from '@shared/schema';
import type { Db } from '../db';
import type { OrderMismatch, PurchaseOrder, PurchaseOrderLine, PurchaseRequest } from '@shared/schema';
import type { RequestHandler } from 'express';
import type { Principal } from '../access/permissions';
import { STATUS_LABELS, getOrderRow, orderLines, orderTitle } from './orders';
import { requestVersion, requiresModelReview, vendorDef } from './vendors';
import { purchaseOwner } from './owner';
import { claimChecks } from './procurement';
import { productHoldFields, requestChecks } from './queue-reads';

// Approval is historical. Read current dates for an open cart without
// refreshing the list or exposing the price-sensitive reasons for a hold.
export async function liveOrderTiming(db: Db, order: PurchaseOrder, lines: PurchaseOrderLine[]) {
  if (!['prepared', 'needs_approval', 'approved', 'claimed'].includes(order.status)) return {};
  const { holds, check } = await claimChecks(db, order, lines);
  const checkoutHeld = holds.length > 0 || !['approved', 'claimed'].includes(order.status) ||
    (order.status === 'claimed' && (!order.claimExpiresAt || order.claimExpiresAt <= new Date()));
  return {
    checkoutHeld,
    ...(checkoutHeld && order.status === 'approved' ? { statusLabel: 'Checkout on hold' } : {}),
    installDate: check.timings.installDate,
    orderBy: check.timings.orderBy,
  };
}

export function seesAllCosts(p: Principal): boolean {
  return p.isAdmin;
}

export function seesLineCost(p: Principal, line: { isSundry: boolean; quoted?: boolean; source?: string; projectItemId?: string | null }): boolean {
  if (seesAllCosts(p)) return true;
  // Correcting a shortage quantity can change its source to manual. The
  // project item link still identifies a price from the equipment list.
  const quoted = line.quoted || line.source === 'shortage' || !!line.projectItemId;
  return line.isSundry || !quoted;
}

export function orderCostsVisible(p: Principal, lines?: PurchaseOrderLine[]) {
  return p.isAdmin || (!!lines?.length && lines.every(l => seesLineCost(p, l)));
}

// Preserve the operational terms label without disclosing vendor credit
// limits, card thresholds, or a free-form note on a hidden-price order.
export function paymentView(o: PurchaseOrder, visible: boolean) {
  if (visible) return o.paymentNote;
  const vendor = vendorDef(o.vendor);
  return vendor?.terms && /^Net 30\b/i.test(vendor.paymentNote) ? 'Net 30 terms.' : null;
}

const HIDDEN = 'A price differs from what was approved (Ben sees the amounts).';

export function mismatchView(p: Principal, m: OrderMismatch, allCostsVisible: boolean): OrderMismatch {
  if (seesAllCosts(p) || allCostsVisible) return m;
  if (!m.money) return {kind:m.kind,message:'Review the vendor change with the owner.'};
  return { kind: m.kind, message: HIDDEN, money: true };
}

export function lineView(p: Principal, l: PurchaseOrderLine) {
  const cost = seesLineCost(p, l);
  return {
    id: l.id, requestId: l.requestId, projectItemId: l.projectItemId, itemName: l.itemName, brand: l.brand, partNumber: l.partNumber,
    quantity: l.quantity, isSundry: l.isSundry, quoted: l.quoted, placedQuantity: l.placedQuantity, receivedQuantity: l.receivedQuantity,
    unitCostCents: cost ? l.unitCostCents : null, placedUnitCostCents: cost ? l.placedUnitCostCents : null, priceHidden: !cost,
  };
}

export function orderView(p: Principal, o: PurchaseOrder, lines?: PurchaseOrderLine[]) {
  const money = orderCostsVisible(p, lines);
  return {
    id: o.id, number: o.number, title: orderTitle(o), status: o.status, statusLabel: STATUS_LABELS[o.status] ?? o.status,
    projectId: o.projectId, coreProjectId: o.coreProjectId, jobName: o.jobName, customerName: o.customerName,
    vendor: o.vendor, vendorFallbacks: o.vendorFallbacks, vendorNote: money ? o.vendorNote : null, poName: o.poName,
    shipToKind: o.shipToKind, shipToLabel: o.shipToLabel, shipToAddress: o.shipToAddress, courier: o.courier, courierNote: o.courierNote,
    paymentNote: paymentView(o, money), expectedShipMethod: o.expectedShipMethod, installDate: o.installDate, orderBy: o.orderBy,
    approvedTotalCents: money ? o.approvedTotalCents : null, placedTotalCents: money ? o.placedTotalCents : null, totalHidden: !money,
    approvalReasons: money ? o.approvalReasons : [...new Set(o.approvalReasons.map(r=>{
      // Keep operational backorder durations only when the subject matches an
      // actual visible line. Free-form vendor details can include hidden costs.
      const known=lines?.some(l=>r.startsWith('GrokBot: Backordered ('+l.itemName+'): '));
      if (known && /^Backordered (?:for )?\d{1,3} (?:day|week|month)s?\.?$/i.test(r.slice(r.lastIndexOf(': ')+2)) &&
        lines?.some(l=>r==='GrokBot: Backordered ('+l.itemName+'): '+r.slice(r.lastIndexOf(': ')+2))) return r;
      return 'Owner review required.';
    }))], approvalNotice: o.approvalNotice, approvedAt: o.approvedAt, approvedByName: o.approvedByName, approvedAuto: o.approvedAuto,
    declinedAt: o.declinedAt, declinedByName: o.declinedByName, decisionNote: money ? o.decisionNote : null,
    uncertainAt:o.uncertainAt, uncertainReason:money ? o.uncertainReason : null, earlyApproval:p.isAdmin ? o.earlyApproval : undefined,
    claimedByName: o.claimedByName, claimedAt: o.claimedAt, claimExpiresAt: o.claimExpiresAt,
    vendorOrderNumber: o.vendorOrderNumber, shipMethod: o.shipMethod, placedAt: o.placedAt, placedByName: o.placedByName,
    confirmationText: money ? o.confirmationText : null, confirmationUrl: money ? o.confirmationUrl : null,
    confirmationFileId: money ? o.confirmationFileId : null, failureReason: money ? o.failureReason : o.failureReason ? 'Ask the owner to review the failed checkout.' : null,
    mismatches: o.mismatches.map((m) => mismatchView(p, m, money)), mismatchStatus: o.mismatchStatus, mismatchResolvedByName: o.mismatchResolvedByName,
    dateMovedAt: o.dateMovedAt, dateMovedNote: o.dateMovedNote, createdByName: o.createdByName, createdAt: o.createdAt, updatedAt: o.updatedAt,
    lines: lines?.map((l) => lineView(p, l)),
  };
}

export function requestView(p: Principal, r: PurchaseRequest) {
  const cost = seesLineCost(p, r);
  return {
    id: r.id, projectId: r.projectId, projectItemId: r.projectItemId, source: r.source, status: r.status, itemName: r.itemName, brand: r.brand,
    requestVersion: requestVersion(r),
    ...(requiresModelReview(r) ? { modelReviewRequired: true } : {}),
    issueRef:r.issueRef, purpose:r.purpose, ancillaryCents:cost ? r.ancillaryCents : null,
    canReviewCosts:p.via==='session' && (p.isAdmin || (cost && p.roleKey==='project_manager' && r.source!=='shortage')),
    partNumber: r.partNumber, quantity: r.quantity, isSundry: r.isSundry, vendor: r.vendor, note: r.note, neededBy: r.neededBy,
    requestedByName: r.requestedByName, orderId: r.orderId, createdAt: r.createdAt,
    unitCostCents: cost ? r.unitCostCents : null, priceHidden: !cost,
  };
}

// The board adds vendor messages and free-form history after orderView. Apply
// the same cost boundary before writing the final response to a non-owner.
type ResponseRow = Record<string,unknown>;
function mailMetadata(m:ResponseRow) {
  return {
    id:m.id,receivedAt:m.receivedAt,vendor:m.vendor,kind:m.kind,orderNumbers:m.orderNumbers,
    tracking:m.tracking,poName:m.poName,status:m.status,matchedOrderId:m.matchedOrderId,reviewedByName:m.reviewedByName,
    fromAddress:null,subject:'Vendor message',bodyText:'An owner can review the original message.',totalCents:null,notes:[],
  };
}
// The order list aggregates prices without loading individual lines. Apply
// the same linked-item rule to those totals, including existing manual rows.
async function scopeOrderTotals(db: Db, orders: ResponseRow[]) {
  const ids = orders.flatMap(o => o.totalHidden === false && typeof o.id === 'string' ? [o.id] : []);
  if (!ids.length) return orders;
  const rows = await db.selectDistinct({orderId: purchaseOrderLines.orderId}).from(purchaseOrderLines)
    .where(and(inArray(purchaseOrderLines.orderId, ids), isNotNull(purchaseOrderLines.projectItemId), eq(purchaseOrderLines.isSundry,false)));
  const hidden = new Set(rows.map(r => r.orderId));
  return orders.map(o => hidden.has(String(o.id))
    ? {...o, totalHidden:true, approvedTotalCents:null, placedTotalCents:null}
    : o);
}
// The board already applies the caller's line and cost permissions. Attach only
// the generic hold and due date, including on requests with no current shortage.
type BoardRequest = { projectItemId: string | null };
type BoardResult = { requests?: BoardRequest[]; jobs?: { requests: BoardRequest[] }[]; other?: BoardRequest[] };
async function includeProductHolds(db: Db, result: BoardResult) {
  const rows = [...(result.requests ?? []), ...(result.other ?? []), ...(result.jobs ?? []).flatMap(job => job.requests)];
  const checks = await requestChecks(db, rows);
  for (const row of rows) {
    if (row.projectItemId) Object.assign(row, productHoldFields(checks.get(row.projectItemId)));
  }
  return result;
}
export const scopePurchaseEvidence = (db:Db):RequestHandler => async (req,res,next)=>{
  if ((req.method === 'GET' && /^\/to-order(?:\/[^/]+)?\/?$/i.test(req.path)) ||
      (req.method === 'POST' && /^\/jobs\/[^/]+\/flags\/?$/i.test(req.path))) {
    const send = res.json.bind(res);
    res.json = (body?: BoardResult) => {
      if (!body?.jobs && !body?.requests) return send(body);
      includeProductHolds(db, body).then(send).catch(next);
      return res;
    };
    return next();
  }
  if (req.method!=='GET') return next();
  if (/^\/meta\/?$/i.test(req.path) && req.principal) {
    const status = await purchaseOwner(db,req.principal);
    const send = res.json.bind(res);
    res.json = (body?:ResponseRow) => send(body?.canEdit === undefined ? body : {...body, purchaseOwner:status});
    return next();
  }
  const detail=/^\/orders\/[^/]+\/?$/i.test(req.path);
  if (req.principal?.isAdmin && !detail) return next();
  const inbox=/^\/inbox\/?$/i.test(req.path);
  const list=/^\/orders\/?$/i.test(req.path);
  if (!inbox && !list && !detail) return next();
  const send=res.json.bind(res);
  res.json=(body?:{id?:string;items?:ResponseRow[];totalHidden?:boolean;emails?:ResponseRow[];events?:ResponseRow[]})=>{
    if (list && body?.items) {
      scopeOrderTotals(db,body.items).then(items => send({...body,items})).catch(next);
      return res;
    }
    if (inbox && body?.items) return send({...body,items:body.items.map(mailMetadata)});
    // The board has already authorized the request and scoped every line.
    // Only the current dates and checkout hold are added to that projection.
    if (!detail || !body?.id || typeof body.totalHidden !== 'boolean') return send(body);
    const visible = !body.totalHidden ? body : {...body,emails:body.emails?.map(mailMetadata),
      events:body.events?.map(e=>({...e,summary:String(e.kind??'Order update').replaceAll('_',' ')}))};
    Promise.all([getOrderRow(db,body.id), orderLines(db,body.id)])
      .then(([order,lines]) => liveOrderTiming(db,order,lines))
      .then(current => send({...visible,...current})).catch(next);
    return res;
  };
  next();
};
