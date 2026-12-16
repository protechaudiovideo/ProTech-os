import { test } from "vitest";
import assert from "node:assert/strict";
import pg from "pg";
import {
  isDroppedItem,
  visibleProjectItems,
  COUNTED_ITEM_SQL,
  DROPPED_ITEM_SQL,
  type DroppedItemFields,
} from "@shared/projects/item-visibility";

const row = (extra: DroppedItemFields): DroppedItemFields => ({
  qtyRequired: 0, qtyOrdered: 0, qtyFromLocker: 0, lastUpdatedStatus1: "Not Ordered", installed: "No", ...extra,
});

test("qty 0, ordered 0, Not Ordered is dropped", () => {
  assert.equal(isDroppedItem(row({})), true);
});

test("qty 0 with blank, dash or null status is dropped", () => {
  for (const status of ["", "  ", "-", "- -", null]) {
    assert.equal(isDroppedItem(row({ lastUpdatedStatus1: status })), true, String(status));
  }
  assert.equal(isDroppedItem(row({ qtyOrdered: null, qtyFromLocker: null, installed: null })), true);
  assert.equal(isDroppedItem(row({ qtyRequired: -1 })), true);
});

test("qty 0 + qtyOrdered 1 + Ordered stays visible (P-87 Sonos Amp style)", () => {
  assert.equal(isDroppedItem(row({ qtyOrdered: 1, lastUpdatedStatus1: "Ordered" })), false);
  assert.equal(isDroppedItem(row({ qtyOrdered: 1 })), false);
});

test("qty 0 + Onsite stays visible", () => {
  assert.equal(isDroppedItem(row({ lastUpdatedStatus1: "Onsite" })), false);
});

test("qty 1 + Onsite + installed Yes stays visible (P-59 Strong 18U style)", () => {
  assert.equal(isDroppedItem(row({ qtyRequired: 1, lastUpdatedStatus1: "Onsite", installed: "Yes" })), false);
});

test("qty 1 + Not Ordered stays visible", () => {
  assert.equal(isDroppedItem(row({ qtyRequired: 1 })), false);
});

test("qty 0 + Client Supplied stays visible", () => {
  assert.equal(isDroppedItem(row({ lastUpdatedStatus1: "Client Supplied" })), false);
});

test("qty 0 + Returned is not dropped (the Returned rule handles it)", () => {
  assert.equal(isDroppedItem(row({ lastUpdatedStatus1: "Returned" })), false);
});

test("qty 0 + qtyFromLocker 1 stays visible", () => {
  assert.equal(isDroppedItem(row({ qtyFromLocker: 1 })), false);
});

test("qty 0 + installed Yes stays visible", () => {
  assert.equal(isDroppedItem(row({ installed: "Yes" })), false);
});

test("every progress status stays visible at qty 0", () => {
  for (const status of ["Ordered", "Couriered", "In Transit", "Staples", "Inventory", "Locker", "Van", "On-Site", "Client Supplied", "Returned", "Installed"]) {
    assert.equal(isDroppedItem(row({ lastUpdatedStatus1: status })), false, status);
  }
});

test("null qtyRequired is treated as not dropped", () => {
  assert.equal(isDroppedItem(row({ qtyRequired: null })), false);
});

test("UI helper hides placeholders and dropped rows and counts only dropped rows", () => {
  const items = [
    { ...row({}), itemName: "Demo dropped row" },
    { ...row({ qtyOrdered: 1, lastUpdatedStatus1: "Ordered" }), itemName: "Demo ordered row at qty 0" },
    { ...row({ qtyRequired: 1 }), itemName: "Demo normal row" },
    { ...row({}), itemName: "[Add item]" },
  ];
  const { visible, droppedCount } = visibleProjectItems(items);
  assert.deepEqual(visible.map(i => i.itemName), ["Demo ordered row at qty 0", "Demo normal row"]);
  assert.equal(droppedCount, 1);
});

// The SQL must use exactly the same rule. Runs against a session-only temp
// table, so no real project or item rows are read or written.
test("counter SQL matches isDroppedItem for every case", { skip: !process.env.DATABASE_URL }, async () => {
  const cases: DroppedItemFields[] = [
    row({}), row({ lastUpdatedStatus1: "" }), row({ lastUpdatedStatus1: null }), row({ lastUpdatedStatus1: " - " }),
    row({ lastUpdatedStatus1: "- -" }), row({ qtyOrdered: null, qtyFromLocker: null, installed: null }),
    row({ qtyRequired: -1 }), row({ qtyOrdered: 1, lastUpdatedStatus1: "Ordered" }), row({ lastUpdatedStatus1: "Onsite" }),
    row({ qtyRequired: 1, lastUpdatedStatus1: "Onsite", installed: "Yes" }), row({ qtyRequired: 1 }),
    row({ lastUpdatedStatus1: "Client Supplied" }), row({ lastUpdatedStatus1: "Returned" }),
    row({ qtyFromLocker: 1 }), row({ installed: "Yes" }), row({ qtyRequired: null }),
  ];
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(`CREATE TEMP TABLE pro303_visibility_cases (
      n int, qty_required int, qty_ordered int, qty_from_locker int, last_updated_status_1 text, installed text)`);
    for (const [n, c] of cases.entries()) {
      await client.query("INSERT INTO pro303_visibility_cases VALUES ($1,$2,$3,$4,$5,$6)",
        [n, c.qtyRequired, c.qtyOrdered, c.qtyFromLocker, c.lastUpdatedStatus1, c.installed]);
    }
    const result = await client.query(`SELECT n, ${DROPPED_ITEM_SQL} AS dropped, ${COUNTED_ITEM_SQL} AS counted
      FROM pro303_visibility_cases i ORDER BY n`);
    for (const r of result.rows) {
      const c = cases[r.n];
      assert.equal(r.dropped, isDroppedItem(c), `case ${r.n}`);
      const returned = (c.lastUpdatedStatus1 ?? "").toLowerCase() === "returned";
      assert.equal(r.counted, !returned && !isDroppedItem(c), `counted case ${r.n}`);
    }
  } finally {
    await client.end();
  }
});
