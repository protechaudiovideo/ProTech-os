/**
 * Unit tests for selecting and importing equipment (no database, no network).
 * Fixtures mirror real D-Tools GetProject / GetChangeOrder shapes.
 */
import { test, describe, it, beforeAll as before, afterAll as after, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { insertDToolsItems, selectImportableDToolsItems } from "../../../server/projects/dtools-import";
import { verifiedEquipmentLabor } from "../../../server/dtools/labor-records";
import type { DToolsChangeOrder, DToolsChangeOrderLine, DToolsItem } from "../../../server/projects/dtools";

function item(id: number, quantity: number, overrides: Partial<DToolsItem> = {}): DToolsItem {
  return {
    id,
    catalogId: null,
    type: "Product",
    name: `Item ${id}`,
    brand: "Brand",
    model: `Model ${id}`,
    partNumber: `PN-${id}`,
    shortDescription: null,
    description: null,
    category: null,
    quantity,
    msrp: null,
    unitCost: 10,
    unitPrice: null,
    discount: null,
    supplier: null,
    locationId: null,
    systemId: null,
    isClientSupplied: false,
    orderStatus: "Unordered",
    installStatus: null,
    parentId: null,
    packageId: null,
    ...overrides,
  };
}

function line(id: number, quantity: number, changeType: string | null, overrides: Partial<DToolsItem> = {}): DToolsChangeOrderLine {
  return { ...item(id, quantity, overrides), changeType };
}

function co(state: string, items: DToolsChangeOrderLine[], number = 1): DToolsChangeOrder {
  return { id: `co-${number}-${state}`, number, name: `CO ${number}`, state, items };
}

const ids = (list: DToolsItem[]) => list.map((i) => i.id);

test("imports verified per-unit minutes after a partial removal without mixing identical products", async () => {
  const first = { ...item(1, 3), unitLaborTime: 45,
    laborItems: [{ laborTypeId: 1, time: 30 }, { laborTypeId: 2, time: 15 }] };
  const second = { ...first, id: 2, quantity: 1, unitLaborTime: 60, laborItems: [{ laborTypeId: 1, time: 60 }] };
  const detail = {
    locations: [], systems: [],
    items: [first, second, { ...item(3, 1, { type: "Labor" }), laborTypeId: 1, unitLaborTime: 10 }, item(4, 1)],
    laborTypes: [
      { id: 1, name: "Installation (2 Technicians)", totalTimeInSeconds: 160 * 60 },
      { id: 2, name: "Programming", totalTimeInSeconds: 45 * 60 },
    ],
  };
  const selected = selectImportableDToolsItems(detail.items, [co("Accepted", [line(1, -1, "Removed")])]);
  const rows: Record<string, unknown>[] = [];
  const tx = {
    select: () => ({ from: () => ({ where: async () => [] }) }),
    insert: () => ({ values: (row: Record<string, unknown>) => ({ returning: async () => {
      rows.push(row);
      return [row];
    } }) }),
  };
  await insertDToolsItems(tx, "project", detail, selected);
  assert.deepEqual(rows.map(r => [r.dtoolsItemId, r.qtyRequired, r.installHoursPerUnit, r.programmingHoursPerUnit]), [
    ["1", 2, 0.5, 0.25], ["2", 1, 1, 0], ["4", 1, undefined, undefined],
  ]);
  // Merges insert only the missing subset but need the full header for verification.
  await insertDToolsItems(tx, "project", detail, [second]);
  assert.equal(rows[3].installHoursPerUnit, 1);
});

test("transfers verified seconds by source object only and withholds ambiguous or non-equipment work", () => {
  const device = { ...item(1, 2), laborItems: [{ laborTypeId: 1, time: 900 }] };
  const laborTypes = [
    { id: 1, name: "Programming", totalTimeInSeconds: 2700 },
    { id: 2, name: "Prewire", totalTimeInSeconds: 1200 },
  ];
  const items = [device, { ...device, id: 2, quantity: 1, type: "Labor" },
    { ...item(3, 1), laborItems: [{ laborTypeId: 2, time: 1200 }] },
    { ...device, id: 4, isOptional: true }, item(5, 1)];
  const verified = verifiedEquipmentLabor({ items, laborTypes });
  assert.equal(verified.size, 2);
  assert.deepEqual(verified.get(items[2]), { installHoursPerUnit: 0, programmingHoursPerUnit: 0, prewireHoursPerUnit: 1 / 3 });
  assert.deepEqual(verified.get(device), { installHoursPerUnit: 0, programmingHoursPerUnit: 0.25 });
  assert.equal(verified.has({ ...device }), false);
  for (const raw of [null, { items }, { items, laborTypes, isIgnoreItemLaborItems: true },
    { items: [...items, device], laborTypes }, { items: [device], laborTypes }]) {
    assert.equal(verifiedEquipmentLabor(raw).size, 0);
  }
});

test("quantity 0 is dropped", () => {
  assert.deepEqual(ids(selectImportableDToolsItems([item(1, 0), item(2, 1)], [])), [2]);
});

test("negative quantity is dropped", () => {
  assert.deepEqual(ids(selectImportableDToolsItems([item(1, -1), item(2, -4), item(3, 2)], [])), [3]);
});

test("non-finite quantity is dropped", () => {
  const bad = item(1, Number.NaN);
  const nullQty = { ...item(2, 1), quantity: null as unknown as number };
  assert.deepEqual(ids(selectImportableDToolsItems([bad, nullQty, item(3, 1)], [])), [3]);
});

test("quantity 1 and 5 are kept as is", () => {
  const a = item(1, 1);
  const b = item(2, 5);
  const result = selectImportableDToolsItems([a, b], []);
  assert.deepEqual(result.map((i) => i.quantity), [1, 5]);
  assert.equal(result[0], a);
  assert.equal(result[1], b);
});

test("Labor items are skipped", () => {
  assert.deepEqual(ids(selectImportableDToolsItems([item(44344, 1, { type: "Labor" }), item(2, 1)], [])), [2]);
});

test("Accepted CO removed -1 on a qty-5 line reduces it to 4", () => {
  const result = selectImportableDToolsItems(
    [item(42397, 5)],
    [co("Accepted", [line(42397, -1, "Removed")])],
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].quantity, 4);
});

test("Accepted and Paid CO removed -4 on a qty-4 line drops it (P-59 style)", () => {
  const result = selectImportableDToolsItems(
    [item(41001, 4), item(41002, 2)],
    [co("Accepted and Paid", [line(41001, -4, "Removed")])],
  );
  assert.deepEqual(ids(result), [41002]);
});

test("state and changeType matching is case-insensitive; negative qty alone counts as removal", () => {
  const result = selectImportableDToolsItems(
    [item(1, 3), item(2, 3)],
    [co("accepted", [line(1, -1, "removed"), line(2, -2, null)])],
  );
  assert.deepEqual(result.map((i) => i.quantity), [2, 1]);
});

test("Accepted removed line with no matching id changes nothing", () => {
  const items = [item(1, 2), item(2, 3)];
  const result = selectImportableDToolsItems(items, [co("Accepted", [line(99999, -1, "Removed")])]);
  assert.deepEqual(result, items);
});

test("Draft CO removed line with matching id changes nothing (P-94 Chamberlain 883LM-DCA)", () => {
  const chamberlain = item(44239, 4, { brand: "Chamberlain", model: "883LM-DCA", partNumber: "883LM-DCA" });
  const result = selectImportableDToolsItems(
    [chamberlain],
    [co("Draft", [line(44239, -4, "Removed", { brand: "Chamberlain", model: "883LM-DCA" })])],
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].quantity, 4);
});

test("other CO states are ignored", () => {
  const result = selectImportableDToolsItems([item(1, 2)], [co("Rejected", [line(1, -2, "Removed")])]);
  assert.equal(result[0].quantity, 2);
});

test("Added lines never add anything", () => {
  const result = selectImportableDToolsItems(
    [item(1, 1)],
    [
      co("Accepted", [line(500, 1, "Added")], 1),
      co("Draft", [line(501, 2, "Added")], 2),
      co("Accepted and Paid", [line(1, 3, "Added")], 3),
    ],
  );
  assert.deepEqual(ids(result), [1]);
  assert.equal(result[0].quantity, 1);
});

test("Labor removed lines are ignored", () => {
  const result = selectImportableDToolsItems(
    [item(7, 2)],
    [co("Accepted", [line(7, -2, "Removed", { type: "Labor" })])],
  );
  assert.equal(result[0].quantity, 2);
});

test("ids are compared as strings", () => {
  const stringIdLine = { ...line(0, -1, "Removed"), id: "42" as unknown as number };
  const result = selectImportableDToolsItems([item(42, 3)], [co("Accepted", [stringIdLine])]);
  assert.equal(result[0].quantity, 2);
});

test("inputs are not mutated", () => {
  const items = [item(1, 5), item(2, 0), item(3, 4)];
  const changeOrders = [co("Accepted", [line(1, -1, "Removed"), line(3, -4, "Removed")])];
  const itemsSnapshot = structuredClone(items);
  const coSnapshot = structuredClone(changeOrders);
  const result = selectImportableDToolsItems(items, changeOrders);
  assert.deepEqual(items, itemsSnapshot);
  assert.deepEqual(changeOrders, coSnapshot);
  assert.equal(items.length, 3);
  assert.equal(items[0].quantity, 5);
  assert.notEqual(result[0], items[0]);
  assert.equal(result[0].quantity, 4);
});
