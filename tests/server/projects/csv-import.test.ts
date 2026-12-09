import { test } from "vitest";
import assert from "node:assert/strict";
import { mapCsvItemRow, parseCsvRecords } from "../../../server/projects/csv-import";

const mapping = {
  "item name": "itemName",
  description: "itemDescription",
  brand: "brand",
  model: "_model",
  quantity: "qtyRequired",
};

test("CSV records preserve source rows across multiline cells and blank lines", () => {
  const csv = [
    "Item Name,Description",
    'eero Pro,"first line',
    'second line"',
    "",
    "iPort Surface Mount,",
    "The Frame,display",
    ",description only",
  ].join("\n");

  const parsed = parseCsvRecords(csv);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.records.map((record) => record.rowNumber), [1, 2, 5, 6, 7]);
  assert.equal(parsed.records[1].values[1], "first line\nsecond line");

  const mapped = parsed.records.slice(1).map((record) =>
    mapCsvItemRow(parsed.records[0].values.map((header) => header.toLowerCase()), record.values, mapping),
  );
  assert.deepEqual(mapped.slice(0, 3).map((item) => item.skipReason), [null, null, null]);
  assert.equal(mapped[3].skipReason, "No item name, brand, or model");
});

test("lowercase, common-word, and short optional-field rows are valid equipment", () => {
  const manyHeaders = [
    "item name",
    "description",
    "brand",
    "model",
    "quantity",
    "optional 1",
    "optional 2",
    "optional 3",
    "optional 4",
    "optional 5",
  ];

  for (const name of ["eero", "iPort", "the rack", "with accessories"]) {
    const mapped = mapCsvItemRow(manyHeaders, [name, "valid item"], mapping);
    assert.equal(mapped.skipReason, null);
    assert.equal(mapped.itemData.itemName, name);
  }

  const brandModel = mapCsvItemRow(manyHeaders, ["", "", "eero", "Pro 6E"], mapping);
  assert.equal(brandModel.skipReason, null);
  assert.equal(brandModel.itemData.itemName, "eero Pro 6E");
});

test("source rows match Papa blank-line semantics", () => {
  const csv = [
    "Item Name,Description",
    "   ",
    '""',
    ",",
    "eero,valid",
    ",description only",
  ].join("\n");

  const parsed = parseCsvRecords(csv);
  assert.deepEqual(parsed.records.map((record) => record.rowNumber), [1, 2, 4, 5, 6]);
  assert.deepEqual(parsed.records.map((record) => record.values), [
    ["Item Name", "Description"],
    ["   "],
    ["", ""],
    ["eero", "valid"],
    ["", "description only"],
  ]);

  const headers = parsed.records[0].values.map((header) => header.toLowerCase());
  const diagnostics = parsed.records.slice(1).flatMap((record) => {
    const mapped = mapCsvItemRow(headers, record.values, mapping);
    return mapped.skipReason
      ? [{ rowNumber: record.rowNumber, reason: mapped.skipReason }]
      : [];
  });
  assert.deepEqual(diagnostics, [
    { rowNumber: 2, reason: "No item name, brand, or model" },
    { rowNumber: 4, reason: "No item name, brand, or model" },
    { rowNumber: 6, reason: "No item name, brand, or model" },
  ]);
});