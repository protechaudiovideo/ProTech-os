import type { Item } from "@shared/schema/projects";
import { normalizeEquipmentStatus } from "@shared/projects/equipment-status";

export type TrackerPackage = {
  id: string; name?: string; poNumber?: string; po?: string; purchaseOrder?: string;
  trackingNumber?: string; orderNumber?: string; status?: string;
  deliveryLocation?: string; processedLocation?: string; carrier?: string; isArchived?: boolean;
};
export const folded = (value: unknown): string => typeof value === "string" ? value.trim().toLowerCase() : "";
// Hyphen/underscore are part of identifiers. Never accept SKU ABCD in ABCD-XL,
// or tracking 12345678 in 123456789; punctuation around an identifier is fine.
export function wholeToken(text: unknown, token: string) {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}\\p{N}_-])${escaped}(?=$|[^\\p{L}\\p{N}_-])`, "u").test(folded(text));
}
// A customer can have several jobs. A numbered label can identify the job
// only when exactly one complete project number agrees with its CRM link.
// Line identity still requires separate order/tracking evidence below.
export function numberedPO(po: string | undefined, number: string | null) {
  const codes = folded(po).match(/(?<![\p{L}\p{N}_-])p-\d+(?![\p{L}\p{N}_-])/gu);
  return codes?.length === 1 && codes[0] === folded(number);
}

type Match = { item?: Item; decision: "matched" | "unmatched" | "ambiguous"; reason: string };
function unique(candidates: Item[], route: string): Match {
  return candidates.length === 1 ? { item: candidates[0], decision: "matched", reason: `matched by ${route}` } :
    { decision: candidates.length ? "ambiguous" : "unmatched", reason: candidates.length
      ? `ambiguous: ${candidates.length} candidate lines via ${route}`
      : "no line matched by link, PO+order number, or tracking number" };
}
export function packageCollisionReason(packageCount: number, claimCount: number, matchReason: string): string {
  return packageCount > 1
    ? `ambiguous: ${packageCount} occurrences of the same package ID`
    : `ambiguous: ${claimCount} packages claim the same line; ${matchReason}`;
}
export function matchPackage(pkg: TrackerPackage, projectName: string, projectItems: Item[], linkedIds: string[]): Match {
  if (linkedIds.length) {
    if (linkedIds.length !== 1) return { decision: "ambiguous", reason: `ambiguous: ${linkedIds.length} candidate lines via explicit link` };
    return unique(projectItems.filter(item => item.id === linkedIds[0]), "explicit link");
  }
  if (!folded(pkg.poNumber ?? pkg.po ?? pkg.purchaseOrder) ||
      folded(pkg.poNumber ?? pkg.po ?? pkg.purchaseOrder) !== folded(projectName)) {
    return { decision: "unmatched", reason: "PO does not exactly match project name" };
  }
  const numbers = [folded(pkg.orderNumber), folded(pkg.trackingNumber)].filter(Boolean);
  const orderItems = projectItems.filter(item => numbers.includes(folded(item.invoicePoNumber)));
  if (orderItems.length === 1) return unique(orderItems, "PO + order number");
  if (orderItems.length > 1) {
    const narrowed = orderItems.filter(item =>
      (folded(item.itemName) !== "" && folded(item.itemName) === folded(pkg.name)) ||
      (folded(item.modelPartSku).length >= 4 && wholeToken(pkg.name, folded(item.modelPartSku))));
    return unique(narrowed, "PO + order number (name/SKU)");
  }
  const tracking = folded(pkg.trackingNumber);
  return unique(tracking.length >= 8 ?
    projectItems.filter(item => wholeToken(item.comments, tracking)) : [], "tracking number in comments");
}
export function targetStatus(pkg: TrackerPackage): string | undefined {
  switch (folded(pkg.status)) {
    case "pending": return "Ordered";
    case "in_transit":
    case "out_for_delivery": return "In Transit";
    case "delivered":
    case "processed":
      return [pkg.deliveryLocation, pkg.processedLocation].some(location =>
        folded(normalizeEquipmentStatus(location)) === "staples") ? "Staples" : undefined;
    default: return undefined;
  }
}
