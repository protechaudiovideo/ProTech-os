import { test, describe, it, beforeAll as before, afterAll as after, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Item } from "@shared/schema/projects";
import { matchPackage, numberedPO, packageCollisionReason, targetStatus, type TrackerPackage } from "../../../server/projects/package-sync-matching";

const line = (id: string, extra: Partial<Item> = {}) => ({
  id, itemName: "Widget", invoicePoNumber: null, modelPartSku: null, comments: null, ...extra,
} as Item);
const pkg: TrackerPackage = { id: "package", poNumber: "Project", name: "Widget", trackingNumber: "TRACK12345" };
test("NextFab deliveries retain the Projects storage status mapping", () => {
  for (const deliveryLocation of [" NextFab ", "next fab", "Staples"]) {
    assert.equal(targetStatus({ ...pkg, status: "delivered", deliveryLocation }), "Staples");
  }
  for (const deliveryLocation of ["On site", "Ben's house", undefined]) {
    assert.equal(targetStatus({ ...pkg, status: "delivered", deliveryLocation }), undefined);
  }
});
const unmatched = "no line matched by link, PO+order number, or tracking number";
export const reasonCases = [
  { name: "explicit link match", items: [line("a")], links: ["a"], decision: "matched", item: "a", reason: "matched by explicit link" },
  { name: "exact PO/order match", items: [line("a", { invoicePoNumber: " track12345 " })], decision: "matched", item: "a", reason: "matched by PO + order number" },
  { name: "shared order narrowed by name", items: [
    line("a", { invoicePoNumber: "TRACK12345" }), line("b", { invoicePoNumber: "TRACK12345", itemName: "Other" }),
  ], decision: "matched", item: "a", reason: "matched by PO + order number (name/SKU)" },
  { name: "shared order narrowed by SKU", package: { name: "Box (SKU-1234)" }, items: [
    line("a", { invoicePoNumber: "TRACK12345", modelPartSku: "SKU-1234" }),
    line("b", { invoicePoNumber: "TRACK12345", modelPartSku: "SKU-1234-XL" }),
  ], decision: "matched", item: "a", reason: "matched by PO + order number (name/SKU)" },
  { name: "tracking comment match", items: [line("a", { comments: "Tracking: (TRACK12345)." })], decision: "matched", item: "a", reason: "matched by tracking number in comments" },
  { name: "no candidates", items: [line("a")], decision: "unmatched", reason: unmatched },
  { name: "stale explicit link", items: [line("a")], links: ["missing"], decision: "unmatched", reason: unmatched },
  { name: "PO suffix mismatch", package: { poNumber: "Project (Basement)" }, items: [line("a", { invoicePoNumber: "TRACK12345" })],
    decision: "unmatched", reason: "PO does not exactly match project name" },
  { name: "missing PO", package: { poNumber: "" }, items: [line("a")],
    decision: "unmatched", reason: "PO does not exactly match project name" },
  { name: "similar names never match", package: { name: "Widgets" }, items: [line("a")], decision: "unmatched", reason: unmatched },
  { name: "shared order with no identity match", package: { name: "Other" }, items: [
    line("a", { invoicePoNumber: "TRACK12345" }), line("b", { invoicePoNumber: "TRACK12345" }),
  ], decision: "unmatched", reason: unmatched },
  { name: "multiple explicit links", items: [line("a"), line("b")], links: ["a", "b"],
    decision: "ambiguous", reason: "ambiguous: 2 candidate lines via explicit link" },
  { name: "ambiguous narrowed identity counts remaining candidates, not original order lines", items: [
    line("a", { invoicePoNumber: "TRACK12345" }), line("b", { invoicePoNumber: "TRACK12345" }),
    line("c", { invoicePoNumber: "TRACK12345", itemName: "Other" }),
  ], decision: "ambiguous", reason: "ambiguous: 2 candidate lines via PO + order number (name/SKU)" },
  { name: "multiple tracking comments", items: [
    line("a", { comments: "TRACK12345" }), line("b", { comments: "(track12345)" }), line("c", { comments: "TRACK12345." }),
  ], decision: "ambiguous", reason: "ambiguous: 3 candidate lines via tracking number in comments" },
] satisfies Array<{
  name: string; items: Item[]; links?: string[]; package?: Partial<TrackerPackage>;
  decision: string; item?: string; reason: string;
}>;

for (const scenario of reasonCases) {
  test(`Package log reason: ${scenario.name}`, () => {
    const input = scenario as (typeof reasonCases)[number] & { links?: string[]; package?: Partial<TrackerPackage>; item?: string };
    const result = matchPackage({ ...pkg, ...input.package }, "Project", input.items, input.links || []);
    assert.equal(result.decision, input.decision);
    assert.equal(result.item?.id, input.item);
    assert.equal(result.reason, input.reason);
  });
}
test("Package collisions describe package counts, not fictitious candidate-line counts", () => {
  assert.equal(packageCollisionReason(1, 2, "matched by tracking number in comments"),
    "ambiguous: 2 packages claim the same line; matched by tracking number in comments");
  assert.equal(packageCollisionReason(3, 0, unmatched), "ambiguous: 3 occurrences of the same package ID");
});
test("Applied and no-mapping log explanations remain unchanged", () => {
  // Verify the unchanged log-call literals without invoking the DB-writing sync.
  const source = readFileSync(new URL("../../../server/projects/package-sync.ts", import.meta.url), "utf8");
  assert.ok(source.includes('await log("applied", "exact match and forward status progression")'));
  assert.ok(source.includes('await log("no_mapping", target ? "target status is not configured" : "package status/location has no mapping")'));
});

test("Numbered POs accept just one complete, matching project number", () => {
  assert.equal(numberedPO("Smith (P-123)", "P-123"), true);
  assert.equal(numberedPO("p-123 / study", "P-123"), true);
  for (const po of ["P-1234", "P-123-ext", "AP-123", "P-1 and P-123", "Smith", undefined])
    assert.equal(numberedPO(po, "P-123"), false);
});
