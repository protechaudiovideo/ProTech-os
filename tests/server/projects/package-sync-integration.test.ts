/**
 * Ported from the Replit app's server/package-sync.integration.test.ts (node:test → vitest).
 * Deterministic package sync on the real `projects` schema of the test database, with a mocked package
 * tracker: every tracker access is an injected test double or a replaced fetch, so no network is used.
 * The original's t.test subtests are `it`s that run in order and share one project, as before.
 *
 * Dropped from the original, and why:
 *  - The opt-in flag (RUN_PACKAGE_DB_TESTS), the REPLIT_DEPLOYMENT / NODE_ENV=production guards and the
 *    PACKAGE_TEST_DEV_SYSTEM_ID database-identity check, and the throwaway `package_test_*` schema cloned
 *    from public (CREATE TABLE … LIKE): the suite runs by default on the test database; resetDb() empties
 *    the migrated `projects` schema first.
 *  - The users, mcp_credentials and mcp_audit tables and the app's own MCP server (createCredential /
 *    validCredential / createMcpServer over an in-memory transport): ProTech OS replaces them with bot
 *    tokens and the one /mcp endpoint. The last test makes the same calls as projects_<name> tools with
 *    a ProTech OS bot token, through the real Projects sub-app instead of a hand-built Express app; the
 *    tracker there is the real createTrackerFetcher with fetch replaced by the same mock.
 *  - The console.log dumps of the sync log and mock calls (evidence output, not assertions).
 * Every assertion of the original is kept.
 */
import { beforeAll, describe, it } from "vitest";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import express from "express4";
import { db, resetDb } from "../helpers";
import * as schema from "@shared/schema/projects";
import { projects as jobs } from "@shared/schema/core";
import { resetProjectsApp } from "../../../server/projects";
import { syncProjectPackages, sweepProjectPackages, createTrackerFetcher } from "../../../server/projects/package-sync";
import { wholeToken, type TrackerPackage } from "../../../server/projects/package-sync-matching";
import { registerPackageSyncRoutes } from "../../../server/projects/package-sync-routes";
import { MCP_TOOL_MANIFEST } from "../../../server/projects/mcp-tools";
import { botTokens, callTool } from "./bot-tools";

const database = db;
const mockCalls: { projectName: string; includeExplicitLinks: boolean; packageIds: string[] }[] = [];
let packages: TrackerPackage[] = [];
// No network is used: every tracker access is this injected test double.
const tracker = async (projectName: string, includeExplicitLinks: boolean) => {
  mockCalls.push({ projectName, includeExplicitLinks, packageIds: packages.map(pkg => pkg.id) });
  return structuredClone(packages);
};
let project: typeof schema.projects.$inferSelect;

const newItem = async (extra = {}) => (await database.insert(schema.items).values({
  projectId: project.id, itemName: "TEST Package Widget", qtyRequired: 2,
  lastUpdatedStatus1: "Not Ordered", ...extra,
}).returning())[0]!;
const getItem = async (id: string) => (await database.select().from(schema.items).where(eq(schema.items.id, id)))[0]!;
const pkgFor = (item: typeof schema.items.$inferSelect, extra = {}): TrackerPackage =>
  ({ id: randomUUID(), poNumber: project.name, trackingNumber: item.invoicePoNumber || "", name: item.itemName ?? undefined, status: "pending", ...extra });
const run = () => syncProjectPackages(project.id, "test", database as any, tracker);
const logs = (id: string) => database.select().from(schema.packageSyncLog).where(eq(schema.packageSyncLog.packageId, id));

beforeAll(async () => {
  await resetDb();
  resetProjectsApp();
  await database.insert(schema.dropdownOptions).values([
    { id: schema.PACKAGE_SYNC_SETTING_ID, type: "app_setting", value: schema.PACKAGE_SYNC_SETTING_KEY, isActive: true },
    ...["Not Ordered", "Ordered", "In Transit", "Staples", "Locker", "Van", "Onsite", "Inventory"].map((value, n) =>
      ({ type: "status", value, sortOrder: n + 1 })),
    { type: "status", value: "Couriered", sortOrder: 0 },
  ]);
  await database.insert(schema.featureSettings).values([
    { id: "package_tracker_app", enabled: true }, { id: "inventory_webhook", enabled: false },
    { id: "inventory_app", enabled: true },
  ]);
  [project] = await database.insert(schema.projects).values({ name: "ZZ TEST Package Sync", status: "Active" }).returning() as any;
});

describe("Deterministic package sync: test database and mocked tracker", () => {
  it("Tracker HTTP adapter validates complete responses; tests never use real network", async () => {
    const captured: string[] = [];
    const mockFetch = (async (url: URL) => {
      captured.push(url.toString());
      return new Response(JSON.stringify({ packages: [{ id: 123, poNumber: project.name }] }),
        { headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    const adapter = createTrackerFetcher("mock-only", "http://127.0.0.1:9", mockFetch);
    assert.equal((await adapter(project.name, false))[0]!.id, "123");
    assert.equal(new URL(captured[0]!).searchParams.get("po"), project.name);
    await adapter(project.name, true);
    assert.equal(new URL(captured[1]!).search, "");
    await assert.rejects(createTrackerFetcher(undefined, "http://127.0.0.1:9", mockFetch)(project.name, false), /not configured/);
    assert.equal(captured.length, 2);
    const incomplete = createTrackerFetcher("mock-only", "http://127.0.0.1:9", (async () => new Response(
      JSON.stringify({ packages: [], hasMore: true }))) as typeof fetch);
    await assert.rejects(incomplete(project.name, false), /incomplete/);
  });

  it("Explicit link overrides PO; link/unlink/list endpoints and MCP scopes", async () => {
    const item = await newItem();
    const pkg = pkgFor(item, { poNumber: "Different PO" });
    const app = express();
    registerPackageSyncRoutes(app as any, database as any);
    // Invoke real endpoint handlers without creating users or auth sessions.
    const invoke = async (path: string, body = {}, query = {}) => {
      const layer = (app as any)._router.stack.find((entry: any) => entry.route?.path === path);
      let status = 200; let data: any;
      const res = { status(n: number) { status = n; return res; }, json(value: unknown) { data = value; return res; } };
      await layer.route.stack.at(-1).handle({ body, query, user: { id: "test-actor" } }, res);
      assert.equal(status, 200); return data;
    };
    const pair = { packageId: pkg.id, projectItemId: item.id };
    await invoke("/api/internal/package-item-links/link", pair);
    await invoke("/api/internal/package-item-links/link", pair);
    assert.equal((await invoke("/api/internal/package-item-links", {}, { projectId: project.id })).data.length, 1);
    packages = [pkg]; assert.equal((await run()).synced, 1);
    assert.equal(mockCalls.at(-1)?.includeExplicitLinks, true);
    const audit = await invoke("/api/internal/package-sync-log", {}, { projectId: project.id, decision: "applied" });
    assert.equal(audit.data.length, 1);
    await invoke("/api/internal/package-item-links/unlink", pair);
    assert.equal((await invoke("/api/internal/package-item-links")).data.length, 0);
    for (const [name, scope] of [["link_package_item", "write"], ["unlink_package_item", "write"], ["list_package_item_links", "read"], ["list_package_sync_log", "read"]]) {
      assert.equal(MCP_TOOL_MANIFEST.find(tool => tool.name === name)?.scope, scope);
    }
  });

  it("Exact PO and order number trim/case-fold; pending becomes Ordered; actor recorded", async () => {
    const item = await newItem({ invoicePoNumber: " Order-123 " });
    packages = [pkgFor(item, { poNumber: ` ${project.name.toUpperCase()} `, trackingNumber: "order-123" })];
    assert.equal((await run()).synced, 1);
    assert.equal((await getItem(item.id)).lastUpdatedStatus1, "Ordered");
    const entries = await database.select().from(schema.itemActivityLog).where(eq(schema.itemActivityLog.itemId, item.id));
    assert.equal(entries.length, 1); assert.equal(entries[0]!.userName, "Package sync");
    assert.equal(entries[0]!.fieldName, "lastUpdatedStatus1");
  });

  it("Shared order narrows by SKU whole token, not SKU prefix", async () => {
    const item = await newItem({ invoicePoNumber: "shared-order", modelPartSku: "ABCD-1234" });
    const other = await newItem({ invoicePoNumber: "shared-order", modelPartSku: "ABCD-1234-XL" });
    packages = [pkgFor(item, { name: "A unit (ABCD-1234)", orderNumber: "shared-order", trackingNumber: "different-tracking" })];
    assert.equal((await run()).synced, 1);
    assert.equal((await getItem(other.id)).lastUpdatedStatus1, "Not Ordered");
    assert.equal(wholeToken("ABCD-1234-XL", "abcd-1234"), false);
  });

  it("Shared order can narrow by exact name; ambiguous identity changes nothing", async () => {
    const one = await newItem({ invoicePoNumber: "names-order", itemName: "Exact Device" });
    await newItem({ invoicePoNumber: "names-order", itemName: "Exact Device Extra" });
    packages = [pkgFor(one, { name: " exact device " })];
    assert.equal((await run()).synced, 1);
    packages = [pkgFor(one, { name: "Exact Dev" })];
    assert.equal((await run()).synced, 0);
  });

  it("Tracking token in comments is project-scoped and at least eight characters", async () => {
    const item = await newItem({ comments: "Carrier: (TRACK12345)." });
    packages = [pkgFor(item, { trackingNumber: "track12345", name: "Unrelated" })];
    assert.equal((await run()).synced, 1);
    const short = await newItem({ comments: "SHORT12" });
    packages = [pkgFor(short, { trackingNumber: "SHORT12" })];
    assert.equal((await run()).synced, 0);
    assert.equal(wholeToken("TRACK123456", "track12345"), false);
  });

  it("PO suffix mismatch and similar names never match", async () => {
    const item = await newItem({ invoicePoNumber: "suffix-order" });
    packages = [pkgFor(item, { poNumber: `${project.name} (Basement)` })];
    assert.equal((await run()).synced, 0);
    assert.equal((await logs(packages[0]!.id))[0]!.decision, "unmatched");
    packages = [pkgFor(item, { trackingNumber: "non-matching", name: "TEST Package Widgets" })];
    assert.equal((await run()).synced, 0);
  });

  it("A unique CRM number allows a different PO label only with exact line evidence", async () => {
    const [job] = await database.insert(jobs).values({ name: "Studio", number: "P-81" }).returning();
    await database.update(schema.projects).set({ coreProjectId: job!.id }).where(eq(schema.projects.id, project.id));
    const item = await newItem({ invoicePoNumber: "TRACK81001" });
    packages = [pkgFor(item, { poNumber: "Studio P-811" }), pkgFor(item, { poNumber: "P-81", trackingNumber: "OTHER81001" })];
    assert.equal((await run()).synced, 0);
    packages = [pkgFor(item, { poNumber: "Studio (P-81)" })];
    assert.equal((await run()).synced, 1);
    await database.update(schema.projects).set({ coreProjectId: null }).where(eq(schema.projects.id, project.id));
  });

  it("Two packages claim one item: both ambiguous, no status or state change", async () => {
    const item = await newItem({ invoicePoNumber: "collision-order" });
    packages = [pkgFor(item), pkgFor(item)];
    assert.equal((await run()).synced, 0);
    for (const pkg of packages) assert.equal((await logs(pkg.id))[0]!.decision, "ambiguous");
    assert.equal((await getItem(item.id)).lastUpdatedStatus1, "Not Ordered");
  });

  it("Mappings only: in_transit/out_for_delivery; Staples delivered/processed; elsewhere ignored", async () => {
    for (const [status, location, expected] of [
      ["in_transit", "", "In Transit"], ["out_for_delivery", "", "In Transit"],
      ["delivered", " Staples ", "Staples"], ["processed", "STAPLES", "Staples"],
      ["delivered", "House", "Not Ordered"], ["processed", "Locker", "Not Ordered"],
      ["picked_up", "Staples", "Not Ordered"], ["exception", "", "Not Ordered"],
      ["canceled", "", "Not Ordered"], ["unknown", "", "Not Ordered"],
    ]) {
      const item = await newItem({ invoicePoNumber: randomUUID(), inBinReady: "No", comments: "Keep this comment", qtyOrdered: 0 });
      packages = [pkgFor(item, { status, ...(status === "processed" ? { processedLocation: location } : { deliveryLocation: location }) })];
      await run();
      const after = await getItem(item.id);
      assert.equal(after.lastUpdatedStatus1, expected);
      assert.equal(after.inBinReady, "No");
      assert.equal(after.comments, "Keep this comment");
      assert.equal(after.qtyOrdered, 0);
    }
  });

  it("Repeated sync and status capitalization do not re-apply", async () => {
    const item = await newItem({ invoicePoNumber: "repeat-order" });
    packages = [pkgFor(item)];
    assert.equal((await run()).synced, 1);
    assert.equal((await run()).synced, 0);
    packages[0]!.status = " PENDING ";
    assert.equal((await run()).synced, 0);
    assert.equal((await database.select().from(schema.itemActivityLog).where(eq(schema.itemActivityLog.itemId, item.id))).length, 1);
  });

  it("Protected statuses never change and downgrades never happen", async () => {
    for (const status of ["Van", "Inventory", "Locker", "Onsite", "Returned", "Client Supplied", "Staples", "In Transit"]) {
      const item = await newItem({ lastUpdatedStatus1: status, invoicePoNumber: randomUUID() });
      packages = [pkgFor(item)];
      assert.equal((await run()).synced, 0);
      assert.equal((await getItem(item.id)).lastUpdatedStatus1, status);
    }
  });

  it("Concurrent syncs apply once, transaction rolls back status if audit write fails", async () => {
    const item = await newItem({ invoicePoNumber: "race-order" });
    packages = [pkgFor(item)];
    const results = await Promise.all([run(), run()]);
    assert.equal(results.reduce((n, result) => n + result.synced, 0), 1);
    const rollback = await newItem({ invoicePoNumber: "rollback-order" });
    packages = [pkgFor(rollback)];
    const failing = { ...database, transaction: (fn: any) => database.transaction(tx =>
      fn(new Proxy(tx, { get(target, property) {
        if (property === "insert") return (table: any) => {
          if (table === schema.itemActivityLog) throw new Error("injected audit failure");
          return target.insert(table);
        };
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      } }))) };
    // Keep prototype methods for the pre-transaction queries.
    Object.setPrototypeOf(failing, Object.getPrototypeOf(database));
    await assert.rejects(syncProjectPackages(project.id, "test", failing as any, tracker), /injected audit failure/);
    assert.equal((await getItem(rollback.id)).lastUpdatedStatus1, "Not Ordered");
    assert.equal((await logs(packages[0]!.id)).length, 0);
  });

  it("Toggle off: no tracker calls, no logs, no sweep; parent gate also honored", async () => {
    await database.update(schema.dropdownOptions).set({ isActive: false }).where(eq(schema.dropdownOptions.id, schema.PACKAGE_SYNC_SETTING_ID));
    const before = mockCalls.length;
    assert.equal((await run() as any).disabled, true);
    await sweepProjectPackages(database as any, tracker);
    assert.equal(mockCalls.length, before);
    await database.update(schema.dropdownOptions).set({ isActive: true }).where(eq(schema.dropdownOptions.id, schema.PACKAGE_SYNC_SETTING_ID));
    await database.update(schema.featureSettings).set({ enabled: false }).where(eq(schema.featureSettings.id, "package_tracker_app"));
    assert.equal((await run() as any).disabled, true);
    assert.equal(mockCalls.length, before);
    await database.update(schema.featureSettings).set({ enabled: true }).where(eq(schema.featureSettings.id, "package_tracker_app"));
  });

  it("Background sweep considers only Active projects", async () => {
    await database.insert(schema.projects).values({ name: "ZZ TEST Archived Package", status: "Archived" });
    packages = [];
    const before = mockCalls.length;
    await sweepProjectPackages(database as any, tracker);
    assert.deepEqual(mockCalls.slice(before).map(call => call.projectName), [project.name]);
  });

  it("Unconfigured target status fails closed without adding a status", async () => {
    await database.delete(schema.dropdownOptions).where(eq(schema.dropdownOptions.value, "Staples"));
    const item = await newItem({ invoicePoNumber: "missing-status" });
    packages = [pkgFor(item, { status: "delivered", deliveryLocation: "Staples" })];
    assert.equal((await run()).synced, 0);
    assert.ok((await logs(packages[0]!.id)).some(row => row.decision === "no_mapping"));
  });

  it("ProTech OS MCP (projects_* tools): link/unlink, filtered logs, sync output, and read-only denial", async () => {
    const originalFetch = globalThis.fetch;
    // The real route uses the real tracker adapter; only its fetch is the mock tracker (no network).
    const trackerHosts: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      trackerHosts.push(url.host);
      const projectName = url.searchParams.get("po") ?? "";
      const mocked = await tracker(projectName || project.name, !url.searchParams.has("po"));
      return new Response(JSON.stringify({ packages: mocked }), { headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    try {
      const { mint } = await botTokens("Package Tester");
      const client = await mint(["projects:read", "projects:write"]);
      const item = await newItem();
      const pkg = pkgFor(item, { poNumber: "Explicit link only" });
      const pair = { packageId: pkg.id, projectItemId: item.id };
      const linked = await callTool(client, "link_package_item", { body: pair });
      assert.notEqual(linked.isError, true, linked.text);
      packages = [pkg];
      const sync = await callTool(client, "sync_project_packages", { id: project.id, body: {} });
      assert.notEqual(sync.isError, true, sync.text);
      assert.equal(sync.json.synced, 1);
      // ProTech OS: the tracker is the ProTrack module's private 127.0.0.1 address, never the Replit app
      // (server/protrack/projects-link.ts); intercepted here, never sent.
      assert.equal(trackerHosts.length > 0 && trackerHosts.every(h => /^127\.0\.0\.1:\d+$/.test(h)), true, trackerHosts.join(","));
      const listing = await callTool(client, "list_package_item_links", { projectId: project.id, limit: 1 });
      assert.equal(listing.json.data[0].packageId, pkg.id);
      const log = await callTool(client, "list_package_sync_log", { projectId: project.id, decision: "applied", limit: 100 });
      const entries = log.json.data;
      assert.ok(entries.length && entries.every((row: any) => row.projectId === project.id && row.decision === "applied"));
      const read = await mint(["projects:read"]);
      assert.equal((await callTool(read, "unlink_package_item", { body: pair })).isError, true);
      assert.notEqual((await callTool(read, "list_package_sync_log", { decision: "ambiguous" })).isError, true);
      assert.notEqual((await callTool(client, "unlink_package_item", { body: pair })).isError, true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("package sync never queues an Inventory deduction", async () => {
    assert.equal((await database.select().from(schema.inventoryDeductionOutbox)).length, 0);
  });
});
