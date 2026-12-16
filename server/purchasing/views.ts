// What each person sees of an order (D-39, PUR-070..PUR-072). Enforced here, on the server:
//  - Admins (Ben) see every price and total.
//  - Everyone else with Purchasing (Mike, the Project Manager) sees prices of sundries and of items outside the
//    accepted scope (on-site buys), but not the cost of the project's quoted equipment. An order's total is shown
//    only when every line's price is visible to them, so a total never reveals equipment cost. No business totals
//    (vendor balances, payment runs, totals across orders) are ever sent to them.
//  - Technicians have no Purchasing at all (the module is "none"): the routes refuse them.
import type { OrderMismatch, PurchaseOrder, PurchaseOrderLine, PurchaseRequest } from '@shared/schema';
import type { Principal } from '../access/permissions';
import { STATUS_LABELS, orderTitle } from './orders';

export function seesAllCosts(p: Principal): boolean {
  return p.isAdmin;
}

export function seesLineCost(p: Principal, line: { isSundry: boolean; quoted?: boolean; source?: string }): boolean {
  if (seesAllCosts(p)) return true;
  const quoted = line.quoted ?? line.source === 'shortage';
  return line.isSundry || !quoted;
}

const HIDDEN = 'A price differs from what was approved (Ben sees the amounts).';

export function mismatchView(p: Principal, m: OrderMismatch, allCostsVisible: boolean): OrderMismatch {
  if (!m.money || seesAllCosts(p) || allCostsVisible) return m;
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
  const all = lines ? lines.every((l) => seesLineCost(p, l)) : seesAllCosts(p);
  const money = seesAllCosts(p) || all;
  return {
    id: o.id, number: o.number, title: orderTitle(o), status: o.status, statusLabel: STATUS_LABELS[o.status] ?? o.status,
    projectId: o.projectId, coreProjectId: o.coreProjectId, jobName: o.jobName, customerName: o.customerName,
    vendor: o.vendor, vendorFallbacks: o.vendorFallbacks, vendorNote: o.vendorNote, poName: o.poName,
    shipToKind: o.shipToKind, shipToLabel: o.shipToLabel, shipToAddress: o.shipToAddress, courier: o.courier, courierNote: o.courierNote,
    paymentNote: o.paymentNote, expectedShipMethod: o.expectedShipMethod, installDate: o.installDate, orderBy: o.orderBy,
    approvedTotalCents: money ? o.approvedTotalCents : null, placedTotalCents: money ? o.placedTotalCents : null, totalHidden: !money,
    approvalReasons: o.approvalReasons, approvalNotice: o.approvalNotice, approvedAt: o.approvedAt, approvedByName: o.approvedByName, approvedAuto: o.approvedAuto,
    declinedAt: o.declinedAt, declinedByName: o.declinedByName, decisionNote: o.decisionNote,
    claimedByName: o.claimedByName, claimedAt: o.claimedAt, claimExpiresAt: o.claimExpiresAt,
    vendorOrderNumber: o.vendorOrderNumber, shipMethod: o.shipMethod, placedAt: o.placedAt, placedByName: o.placedByName,
    confirmationText: o.confirmationText, confirmationUrl: o.confirmationUrl, confirmationFileId: o.confirmationFileId, failureReason: o.failureReason,
    mismatches: o.mismatches.map((m) => mismatchView(p, m, money)), mismatchStatus: o.mismatchStatus, mismatchResolvedByName: o.mismatchResolvedByName,
    dateMovedAt: o.dateMovedAt, dateMovedNote: o.dateMovedNote, createdByName: o.createdByName, createdAt: o.createdAt, updatedAt: o.updatedAt,
    lines: lines?.map((l) => lineView(p, l)),
  };
}

export function requestView(p: Principal, r: PurchaseRequest) {
  const cost = seesLineCost(p, { isSundry: r.isSundry, source: r.source });
  return {
    id: r.id, projectId: r.projectId, projectItemId: r.projectItemId, source: r.source, status: r.status, itemName: r.itemName, brand: r.brand,
    partNumber: r.partNumber, quantity: r.quantity, isSundry: r.isSundry, vendor: r.vendor, note: r.note, neededBy: r.neededBy,
    requestedByName: r.requestedByName, orderId: r.orderId, createdAt: r.createdAt,
    unitCostCents: cost ? r.unitCostCents : null, priceHidden: !cost,
  };
}
