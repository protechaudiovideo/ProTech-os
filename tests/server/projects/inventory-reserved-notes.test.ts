import { test, describe, it, beforeAll as before, afterAll as after, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { syncInventoryReservedNotes, validInventoryNote } from "../../../server/projects/inventory-reserved-notes";
import { insertItemSchema } from "@shared/schema/projects";
import { withoutInventoryNote } from "@shared/projects/inventory-note";

// node:test subtests (t.test) run in order inside the parent test under vitest.
const subtest = async (_name: string, fn: () => unknown) => { await fn(); };

test("Inventory note is excluded from write schemas and copies", () => {
  const parsed = insertItemSchema.parse({ projectId: "test", inventoryReservedNote: "fake" });
  assert.equal("inventoryReservedNote" in parsed, false);
  assert.deepEqual(withoutInventoryNote({ itemName: "Sanus", inventoryReservedNote: "fake", inventory_reserved_note: "fake" }), { itemName: "Sanus" });
  const mcp = readFileSync(new URL("../../../server/projects/mcp-tools.ts", import.meta.url), "utf8");
  const itemWrite = mcp.slice(mcp.indexOf("const itemWrite ="), mcp.indexOf("const option ="));
  assert.equal(itemWrite.includes("inventoryReservedNote"), false);
  assert.ok(itemWrite.includes(".strict()"));
});

test("Actual API PATCH and create handlers reject both note spellings before any storage operation", async () => {
  const source = readFileSync(new URL("../../../server/projects/routes.ts", import.meta.url), "utf8");
  const ast = ts.createSourceFile("routes.ts", source, ts.ScriptTarget.Latest, true);
  let checked = 0;
  async function check(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        ["patch", "post"].includes(node.expression.name.text) &&
        node.arguments[0] && ts.isStringLiteral(node.arguments[0]) &&
        ["/api/items/:id", "/api/projects/:projectId/items"].includes(node.arguments[0].text)) {
      const callback = node.arguments[node.arguments.length - 1];
      const handler = vm.runInNewContext(ts.transpileModule(`(${callback.getText(ast)})`, {
        compilerOptions: { target: ts.ScriptTarget.ES2022 },
      }).outputText, {});
      for (const key of ["inventoryReservedNote", "inventory_reserved_note"]) {
        let status = 0;
        const response = { status(code: number) { status = code; return this; }, json() { return this; } };
        await handler({ body: { [key]: "forged" }, params: { id: "synthetic" } }, response);
        assert.equal(status, 400);
      }
      checked++;
    }
    for (const child of node.getChildren(ast)) await check(child);
  }
  await check(ast);
  assert.equal(checked, 2);
});

test("Notes reject IDs/prices/HTML; normal status text stays plain", () => {
  for (const note of ["<b>Available</b>", "$40", "Price USD 40", "12.50", "Item ID: abc", "line-synthetic"]) {
    assert.equal(validInventoryNote(note, ["line-synthetic"]), false);
  }
  assert.ok(validInventoryNote("Reserved for Oak House. Not available. Origin unknown. Location unconfirmed. Open flag: Stock conflict", []));
});

test("Reserved notes: isolated DEV database and exact local Inventory contract", {
  skip: process.env.RUN_INVENTORY_DB_TESTS !== "true",
}, async t => {
  assert.ok(!process.env.REPLIT_DEPLOYMENT);
  assert.notEqual(process.env.NODE_ENV, "production");
  const control = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const namespace = `notes_test_${randomUUID().replaceAll("-", "")}`;
  let pool: pg.Pool | undefined;
  let mode = "ok";
  let notes: Record<string, string> = {};
  const calls: string[][] = [];
  const receiver = createServer((req, res) => {
    assert.equal(req.method, "GET");
    assert.equal(req.headers["x-api-key"], "local-mock-only");
    const url = new URL(req.url!, "http://localhost");
    assert.equal(url.pathname, "/api/integrations/projects/reserved-notes");
    assert.deepEqual([...url.searchParams.keys()], ["itemIds"]);
    const ids = url.searchParams.get("itemIds")!.split(",");
    assert.ok(ids.length >= 1 && ids.length <= 200);
    calls.push(ids);
    if (mode === "network") { req.socket.destroy(); return; }
    if (mode === "401" || (mode === "second401" && calls.length === 2)) { res.writeHead(401).end(); return; }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(mode === "malformed" ? {} : {
      notes: Object.fromEntries(ids.filter(id => id in notes).map(id => [id, notes[id]])),
    }));
  });
  try {
    const identity = await control.query("SELECT system_identifier::text AS id FROM pg_control_system()");
    assert.equal(identity.rows[0].id, process.env.INVENTORY_TEST_DEV_SYSTEM_ID);
    await control.query(`CREATE SCHEMA "${namespace}"`);
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${namespace}` });
    // Synthetic-only tables: no public row reads or writes.
    for (const table of ["items", "feature_settings", "item_activity_log", "inventory_deduction_outbox", "package_item_links"]) {
      await pool.query(`CREATE TABLE "${table}" (LIKE public."${table}" INCLUDING ALL)`);
    }
    await pool.query("INSERT INTO feature_settings(id,enabled) VALUES('inventory_app',true)");
    const ids = Array.from({ length: 3 }, () => randomUUID());
    const [sanusId, unmatchedId, otherId] = ids;
    for (const id of ids) await pool.query(`INSERT INTO items
      (id,project_id,item_name,qty_required,qty_from_locker,last_updated_status_1,inventory_reserved_note)
      VALUES ($1,'synthetic-project','Sanus TV bracket',2,1,'Inventory','Old note')`, [id]);
    await pool.query("INSERT INTO package_item_links(package_id,project_item_id,set_by) VALUES('mock-package',$1,'test')", [sanusId]);
    const database = drizzle(pool);
    await new Promise<void>(resolve => receiver.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${(receiver.address() as { port: number }).port}`;
    const run = (itemIds?: string[]) => syncInventoryReservedNotes(itemIds, { database: database as any, baseUrl, apiKey: "local-mock-only", timeoutMs: 1000 });
    const get = () => pool!.query("SELECT *, xmin::text AS row_version FROM items ORDER BY id").then(r => r.rows);
    const before = await get();
    notes[sanusId] = "Reserved for Maple House. Not available";
    notes[otherId] = "Available";
    await subtest("Sanus-shaped line gets its note filled with every other column byte-identical", async () => {
      // PostgreSQL canonical JSON retains timestamp precision (JS Date does not).
      const snapshot = async () => Buffer.from((await pool!.query(
        "SELECT (to_jsonb(items) - 'inventory_reserved_note')::text AS bytes FROM items WHERE id = $1",
        [sanusId],
      )).rows[0].bytes, "utf8");
      const columnsBefore = await snapshot();
      const linksBefore = (await pool!.query("SELECT * FROM package_item_links")).rows;
      await run([sanusId]);
      assert.equal((await get()).find(row => row.id === sanusId).inventory_reserved_note, notes[sanusId]);
      assert.deepEqual(await snapshot(), columnsBefore);
      assert.deepEqual((await pool!.query("SELECT * FROM package_item_links")).rows, linksBefore);
    });
    await subtest("All lines participate, omitted no-match clears; only note changes", async () => {
      await run();
      const after = await get();
      assert.equal(after.find(r => r.id === sanusId).inventory_reserved_note, notes[sanusId]);
      assert.equal(after.find(r => r.id === unmatchedId).inventory_reserved_note, null);
      assert.equal(after.find(r => r.id === otherId).inventory_reserved_note, notes[otherId]);
      const omit = ({ inventory_reserved_note, row_version, ...rest }: any) => rest;
      assert.deepEqual(after.map(omit), before.map(omit));
      assert.equal((await pool!.query("SELECT count(*) FROM item_activity_log")).rows[0].count, "0");
      assert.equal((await pool!.query("SELECT count(*) FROM inventory_deduction_outbox")).rows[0].count, "0");
      assert.equal((await pool!.query("SELECT count(*) FROM package_item_links")).rows[0].count, "1");
      assert.deepEqual(new Set(calls.flat()), new Set(ids));
    });
    await subtest("Identical response causes no SQL row update; on-demand reads use one ID", async () => {
      const old = await get();
      await run([sanusId]);
      assert.deepEqual(await get(), old);
      assert.deepEqual(calls.at(-1), [sanusId]);
    });
    await subtest("401, network failure, malformed response and unsafe note preserve every field", async () => {
      const old = await get();
      for (mode of ["401", "network", "malformed"]) { await run(); assert.deepEqual(await get(), old); }
      mode = "ok"; notes[sanusId] = "Price $50";
      await run(); assert.deepEqual(await get(), old);
      notes[sanusId] = "Available";
    });
    await subtest("Batch limit 200; later 401 cannot partially update earlier batches", async () => {
      for (let i = 0; i < 201; i++) await pool!.query("INSERT INTO items(id,project_id,item_name,inventory_reserved_note) VALUES($1,'synthetic','Mock','Retain')", [`batch-${i}`]);
      const old = await get();
      calls.length = 0; mode = "second401";
      await run(); assert.deepEqual(await get(), old);
      assert.deepEqual(calls.map(c => c.length), [200, 4]);
      mode = "ok"; calls.length = 0;
      await run();
      assert.deepEqual(calls.map(c => c.length), [200, 4]);
    });
    await subtest("Development refuses production URLs", async () => {
      const old = await get();
      await syncInventoryReservedNotes(undefined, { database: database as any, baseUrl: "https://protechinventory.replit.app", apiKey: "local-mock-only" });
      assert.deepEqual(await get(), old);
    });
    console.log("Reserved-note mock batches:", JSON.stringify(calls.map(ids => ({ method: "GET", count: ids.length }))));
  } finally {
    await new Promise<void>(resolve => receiver.close(() => resolve()));
    await pool?.end();
    await control.query(`DROP SCHEMA IF EXISTS "${namespace}" CASCADE`);
    await control.end();
  }
});
