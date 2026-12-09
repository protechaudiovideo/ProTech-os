/**
 * Ported from the Replit app's server/inventory-deduction.integration.test.ts (node:test → vitest).
 * Projects → Inventory stock deductions (the outbox, its worker and the revert/restore cycles) on the real
 * `projects` schema of the test database, delivered only to a local mock receiver on 127.0.0.1. Every
 * delivery passes that mock's address as `baseUrl`, so the Inventory module's own loopback receiver
 * (server/inventory/projects-link.ts) is never used here, and REPLIT_DEPLOYMENT is never set. The
 * original's t.test subtests are `it`s that run in order and share state, as before.
 *
 * Dropped or changed from the original, and why:
 *  - The opt-in flag (RUN_INVENTORY_DB_TESTS), the NODE_ENV / REPLIT_DEPLOYMENT guards at the top and the
 *    INVENTORY_TEST_DEV_SYSTEM_ID database-identity check, and the throwaway `inventory_test_*` schema
 *    cloned from public: the suite runs by default on the test database; resetDb() empties the migrated
 *    `projects` schema first. "Database partial unique index" therefore reads pg_indexes for the
 *    `projects` schema instead of the throwaway one.
 *  - Compiling the PATCH /api/items/:id callback out of routes.ts with typescript + vm and a fake storage:
 *    patchItem() now calls the real route through ProTech OS (PATCH /api/projects/items/:id) as a signed-in
 *    user named "Test Technician", so the same handler runs with its real storage. The actor is a ProTech
 *    OS user (the app's users table is gone); the route and the outbox payload still carry its name.
 *  - The app's own MCP server and credentials (createCredential / validCredential / createMcpServer over an
 *    in-memory transport, with authStorage.getUser and pool.query patched): the same update_item and
 *    list_inventory_deduction_outbox calls are made as projects_<name> tools on the ProTech OS /mcp
 *    endpoint with bot tokens whose user is "Test Technician".
 *  - "Missing URL stays pending": INVENTORY_BASE_URL being unset is no longer enough in ProTech OS,
 *    because the Inventory module links its own receiver (inventory-receiver.ts). The test also unlinks
 *    that receiver for the duration and restores it afterwards; the checks are unchanged.
 *  - The worker's test clock is "now + 30 s" instead of "now + 1 s" (and is moved up before a test if real
 *    time has caught up with it): the real HTTP route is slower than the compiled callback was.
 *  - The console.log dumps of outbox rows and mock calls (evidence output); the final cross-check that
 *    every mock call matches an outbox row is kept as its own test.
 */
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express4";
import { and, eq } from "drizzle-orm";
import { db, createUser, loggedIn, resetDb } from "../helpers";
import * as schema from "@shared/schema/projects";
import { resetProjectsApp } from "../../../server/projects";
import { updateItemWithDeduction, setInventoryDeductionWake, enqueueAfterRestored } from "../../../server/projects/inventory-deduction";
import { deliverInventoryDeduction, startInventoryDeductionWorker, inventoryDeductionAfterRequest, configuredInventoryBaseUrl } from "../../../server/projects/inventory-deduction-worker";
import { setInventoryReceiver } from "../../../server/projects/inventory-receiver";
import { projectsReceiver } from "../../../server/inventory";
import { botTokens, callTool } from "./bot-tools";

const database = db;
const receiverLog: Array<{ eventId: string; projectItemId: string; eventKind: string; deductCycle: number; status: number; result: string | null }> = [];
const applied = new Set<string>();
const revertResults = new Map<string, string>();
let revertMode = "flagged_for_review";
let mode = "ok";
let failures = 0;
let releaseReceiver: (() => void) | undefined;
const receiver = createServer(async (req, res) => {
  if (req.url?.startsWith("/api/integrations/projects/reserved-notes?")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ notes: {} }));
    return;
  }
  assert.equal(req.url, "/api/integrations/projects/deduct");
  assert.equal(req.headers["x-api-key"], "local-mock-only");
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const payload = JSON.parse(Buffer.concat(chunks).toString());
  assert.ok(["deduct", "revert"].includes(payload.eventKind));
  assert.ok(Number.isInteger(payload.deductCycle) && payload.deductCycle >= 1);
  assert.equal(req.headers["idempotency-key"], payload.eventId);
  let status = 200;
  let result: string | null = applied.has(payload.eventId) ? "already_processed" :
    payload.eventKind === "revert" ? (revertResults.get(payload.eventId) || revertMode) : "applied";
  if (mode === "retry" && failures++ < 2) { status = 500; result = null; }
  if (mode === "slow") await new Promise(resolve => setTimeout(resolve, 100));
  if (mode === "api-wake") await new Promise<void>(resolve => { releaseReceiver = resolve; });
  if (mode === "bad-json") result = null;
  if (mode === "unknown") result = "unexpected";
  if (mode === "lost-response") {
    applied.add(payload.eventId);
    receiverLog.push({ eventId: payload.eventId, projectItemId: payload.projectItemId, eventKind: payload.eventKind, deductCycle: payload.deductCycle, status: 0, result: "applied" });
    req.socket.destroy();
    return;
  }
  if (mode.startsWith("result:")) result = mode.slice(7);
  if (mode === "restore-lost" && payload.eventKind === "revert") {
    revertResults.set(payload.eventId, "restored");
    receiverLog.push({ eventId: payload.eventId, projectItemId: payload.projectItemId, eventKind: payload.eventKind, deductCycle: payload.deductCycle, status: 0, result: "restored" });
    req.socket.destroy();
    return;
  }
  if (status === 200 && result === "applied") applied.add(payload.eventId);
  if (status === 200 && payload.eventKind === "revert" && result) revertResults.set(payload.eventId, result);
  receiverLog.push({ eventId: payload.eventId, projectItemId: payload.projectItemId, eventKind: payload.eventKind, deductCycle: payload.deductCycle, status, result });
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(mode === "bad-json" ? "invalid" : JSON.stringify({ result }));
});

let baseUrl = "";
const previousBaseUrl = process.env.INVENTORY_BASE_URL;
let actor: { id: string };
let project: typeof schema.projects.$inferSelect;
let technician: Awaited<ReturnType<typeof loggedIn>>;

const store = {
  getItem: async (id: string) => (await database.select().from(schema.items).where(eq(schema.items.id, id)))[0]!,
  updateItem: (id: string, updates: any) => updateItemWithDeduction(database as any, id, updates),
};
/** The real PATCH /api/items/:id route, through ProTech OS, as the signed-in "Test Technician". */
const patchItem = async (id: string, body: unknown) => {
  const res = await technician.patch(`/api/projects/items/${id}`).send(body as object);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
};
const newItem = async (status = "Inventory", extra = {}) => (await database.insert(schema.items).values({
  projectId: project.id, itemName: "TEST Auto Deduct Widget", qtyRequired: 2,
  modelPartSku: "TEST-SKU", lastUpdatedStatus1: status, ...extra,
}).returning())[0]!;
const rowFor = async (id: string, kind: "deduct" | "revert" = "deduct") => (await database.select().from(schema.inventoryDeductionOutbox)
  .where(and(eq(schema.inventoryDeductionOutbox.projectItemId, id), eq(schema.inventoryDeductionOutbox.eventKind, kind))))[0]!;
const rowsFor = (id: string, kind: "deduct" | "revert") => database.select().from(schema.inventoryDeductionOutbox)
  .where(and(eq(schema.inventoryDeductionOutbox.projectItemId, id), eq(schema.inventoryDeductionOutbox.eventKind, kind)));
// The original used "now + 1 s". Rows get next_attempt_at = the database's now(), and real HTTP PATCHes are
// slower than the original's in-process callback, so the margin is 30 s and the clock never falls behind.
const nearNow = () => new Date(Date.now() + 30_000);
let clock = nearNow();
const deliver = () => deliverInventoryDeduction({ database: database as any, baseUrl, apiKey: "local-mock-only", now: () => clock });
const callsFor = (id: string) => receiverLog.filter(row => row.projectItemId === id);
let firstId = "";
const cyclesFor = async (id: string) => (await rowsFor(id, "deduct")).map(row => row.deductCycle).sort((a, b) => a - b);
async function waitForRestoreReceiver() {
  for (let n = 0; n < 150; n++) {
    if (releaseReceiver) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error("Restore mock did not receive request");
}

beforeAll(async () => {
  await new Promise<void>(resolve => receiver.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(receiver.address() as { port: number }).port}`;
  process.env.INVENTORY_BASE_URL = baseUrl;
  await resetDb();
  resetProjectsApp();
  const user = await createUser({ email: "inventory-fixture@example.com", name: "Test Technician", role: "project_manager" });
  actor = { id: user.id };
  technician = await loggedIn("inventory-fixture@example.com");
  await database.insert(schema.featureSettings).values([
    { id: "inventory_webhook", enabled: true }, { id: "inventory_app", enabled: true },
  ]).onConflictDoUpdate({ target: schema.featureSettings.id, set: { enabled: true } });
  [project] = await database.insert(schema.projects).values({ name: "ZZ TEST Auto Deduct" }).returning() as any;
});

beforeEach(() => {
  if (clock.getTime() < nearNow().getTime() - 25_000) clock = nearNow();
});

afterAll(async () => {
  setInventoryDeductionWake(undefined);
  if (previousBaseUrl === undefined) delete process.env.INVENTORY_BASE_URL;
  else process.env.INVENTORY_BASE_URL = previousBaseUrl;
  releaseReceiver?.();
  await new Promise<void>(resolve => receiver.close(() => resolve()));
});

describe("Inventory deduction: test database and local mock receiver only", () => {
  it("Inventory → Van: exactly one row, correct payload, one delivery and user activity", async () => {
    const item = await newItem();
    firstId = item.id;
    let wakes = 0;
    setInventoryDeductionWake(() => { wakes++; });
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    setInventoryDeductionWake(undefined);
    assert.equal(wakes, 1);
    const row = await rowFor(item.id);
    const payload = row.payload as any;
    assert.equal(payload.eventId, row.id);
    assert.deepEqual({ ...payload, eventId: undefined, occurredAt: undefined }, {
      eventId: undefined, eventKind: "deduct", deductCycle: 1, occurredAt: undefined, projectItemId: item.id, projectId: project.id,
      projectName: "ZZ TEST Auto Deduct", itemName: "TEST Auto Deduct Widget", modelPartSku: "TEST-SKU",
      quantity: 2, fromStatus: "Inventory", toStatus: "Van", actorName: "Test Technician",
    });
    assert.ok(Number.isFinite(Date.parse(payload.occurredAt)));
    assert.equal(await deliver(), true);
    assert.equal((await rowFor(item.id)).result, "applied");
    assert.equal(callsFor(item.id).length, 1);
    assert.equal((await store.getItem(item.id)).updatedByUserId, actor.id);
    const logs = await database.select().from(schema.itemActivityLog).where(eq(schema.itemActivityLog.itemId, item.id));
    assert.ok(logs.some(log => log.userId === actor.id && log.userName === "Test Technician" && log.fieldName === "lastUpdatedStatus1"));
  });

  it("Two real returns create two distinct reverts, same-status saves create none, deduct stays one", async () => {
    const original = await rowFor(firstId);
    for (const [status, count] of [
      ["Inventory", 1], ["Van", 1], ["Inventory", 2], ["Inventory", 2], ["inventory", 2],
    ] as const) {
      await patchItem(firstId, { lastUpdatedStatus1: status });
      assert.equal((await rowsFor(firstId, "deduct")).length, 1);
      assert.equal((await rowFor(firstId)).id, original.id);
      assert.equal((await rowsFor(firstId, "revert")).length, count);
    }
    const reverts = await rowsFor(firstId, "revert");
    assert.equal(new Set(reverts.map(row => row.id)).size, 2);
    for (const row of reverts) {
      assert.equal((row.payload as any).eventId, row.id);
      assert.equal((row.payload as any).fromStatus, "Van");
      assert.equal((row.payload as any).toStatus, "Inventory");
    }
    mode = "slow";
    assert.deepEqual(await Promise.all([deliver(), deliver()]), [true, true]);
    mode = "ok";
    for (const row of await rowsFor(firstId, "revert")) {
      assert.equal(row.result, "flagged_for_review");
      assert.equal(receiverLog.filter(call => call.eventId === row.id).length, 1);
    }
    assert.equal(await deliver(), false);
    assert.equal(callsFor(firstId).filter(call => call.eventKind === "deduct").length, 1);
    assert.equal(callsFor(firstId).filter(call => call.eventKind === "revert").length, 2);
    assert.equal((await store.getItem(firstId)).qtyRequired, 2, "No local quantity restoration");
  });

  it("Taken derives Van and logs the derived status; locker quantity wins", async () => {
    const item = await newItem("Inventory", { qtyFromLocker: 1 });
    await patchItem(item.id, { inBinReady: "Taken" });
    assert.equal((await store.getItem(item.id)).lastUpdatedStatus1, "Van");
    assert.equal((await rowFor(item.id)).payload && ((await rowFor(item.id)).payload as any).quantity, 1);
    await deliver();
    assert.equal(callsFor(item.id).length, 1);
    const logs = await database.select().from(schema.itemActivityLog).where(eq(schema.itemActivityLog.itemId, item.id));
    assert.ok(logs.some(log => log.fieldName === "lastUpdatedStatus1" && log.newValue === "Van"));
  });

  it("500, 500, 200: persisted 1/2 minute backoff, attempts 3, one applied deduction", async () => {
    const item = await newItem();
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    mode = "retry"; failures = 0;
    await deliver();
    let row = await rowFor(item.id);
    assert.equal(row.attempts, 1); assert.equal(row.deliveredAt, null);
    assert.equal(row.lastHttpStatus, 500);
    assert.equal(row.nextAttemptAt.getTime() - clock.getTime(), 60000);
    assert.equal(await deliver(), false, "No early retry");
    clock = row.nextAttemptAt;
    await deliver();
    row = await rowFor(item.id);
    assert.equal(row.nextAttemptAt.getTime() - clock.getTime(), 120000);
    clock = row.nextAttemptAt;
    await deliver();
    row = await rowFor(item.id);
    assert.equal(row.attempts, 3); assert.equal(row.result, "applied");
    assert.ok(row.deliveredAt); assert.equal(row.lastError, null);
    assert.deepEqual(callsFor(item.id).map(call => call.status), [500, 500, 200]);
    assert.equal(callsFor(item.id).filter(call => call.result === "applied").length, 1);
    mode = "ok";
  });

  it("Two workers: SKIP LOCKED sends the row only once", async () => {
    const item = await newItem();
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    mode = "slow";
    const results = await Promise.all([deliver(), deliver()]);
    assert.deepEqual(results.sort(), [false, true]);
    assert.equal(callsFor(item.id).length, 1);
    mode = "ok";
  });

  it("Toggle off: no enqueue AND no sending of previously pending work", async () => {
    const pending = await newItem();
    await patchItem(pending.id, { lastUpdatedStatus1: "Van" });
    await database.update(schema.featureSettings).set({ enabled: false }).where(eq(schema.featureSettings.id, "inventory_webhook"));
    const item = await newItem();
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    assert.equal(await rowFor(item.id), undefined);
    assert.equal(await deliver(), false);
    assert.equal(callsFor(pending.id).length, 0);
    await database.update(schema.featureSettings).set({ enabled: true }).where(eq(schema.featureSettings.id, "inventory_webhook"));
    await deliver();
  });

  it("Locker → Van and inserts/duplicates initially in Van do not enqueue", async () => {
    const item = await newItem("Locker");
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    assert.equal(await rowFor(item.id), undefined);
    const inserted = await newItem("Van");
    assert.equal(await rowFor(inserted.id), undefined);
  });

  it("Case-insensitive Inventory → On-Site and quantity fallback", async () => {
    const item = await newItem("iNvEnToRy", { qtyRequired: 0 });
    await patchItem(item.id, { lastUpdatedStatus1: "ON-SITE" });
    const payload = (await rowFor(item.id)).payload as any;
    assert.equal(payload.toStatus, "Onsite"); assert.equal(payload.quantity, 1);
    await deliver();
  });

  it("Concurrent status saves create one event; failed enqueue rolls back item status", async () => {
    const item = await newItem();
    await Promise.all([
      store.updateItem(item.id, { lastUpdatedStatus1: "Van", updatedByUserId: actor.id }),
      store.updateItem(item.id, { lastUpdatedStatus1: "Onsite", updatedByUserId: actor.id }),
    ]);
    assert.ok(await rowFor(item.id)); await deliver();
    const rollback = await newItem();
    await assert.rejects(updateItemWithDeduction({
      transaction: (callback: any) => database.transaction(async tx => {
        const proxy = new Proxy(tx, {
          get(target, key) { if (key === "insert") return () => { throw new Error("Injected enqueue failure"); }; return Reflect.get(target, key); },
        });
        return callback(proxy);
      }),
    } as any, rollback.id, { lastUpdatedStatus1: "Van" }));
    assert.equal((await store.getItem(rollback.id)).lastUpdatedStatus1, "Inventory");
    assert.equal(await rowFor(rollback.id), undefined);
  });

  it("Receiver committed but response lost: same event retried, already_processed", async () => {
    const item = await newItem();
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    mode = "lost-response";
    await deliver();
    clock = (await rowFor(item.id)).nextAttemptAt;
    mode = "ok";
    await deliver();
    assert.equal((await rowFor(item.id)).result, "already_processed");
    assert.equal(callsFor(item.id).length, 2);
    assert.equal(new Set(callsFor(item.id).map(call => call.eventId)).size, 1);
  });

  it("Invalid 2xx JSON retries; unknown result retries; 48-hour expiry fails without a send", async () => {
    const item = await newItem();
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    mode = "bad-json"; await deliver();
    assert.equal((await rowFor(item.id)).deliveredAt, null);
    clock = (await rowFor(item.id)).nextAttemptAt;
    mode = "unknown"; await deliver();
    assert.equal((await rowFor(item.id)).deliveredAt, null);
    clock = new Date((await rowFor(item.id)).createdAt.getTime() + 48 * 60 * 60000);
    await deliver();
    assert.equal((await rowFor(item.id)).result, "failed");
    assert.equal(callsFor(item.id).length, 2);
    // Return the clock near real time for subsequently enqueued rows.
    clock = nearNow(); mode = "ok";
  });

  it("needs_match, needs_review and ignored are terminal delivered results", async () => {
    for (const result of ["needs_match", "needs_review", "ignored"]) {
      const item = await newItem();
      await patchItem(item.id, { lastUpdatedStatus1: "Van" });
      mode = `result:${result}`; await deliver();
      const row = await rowFor(item.id);
      assert.equal(row.result, result); assert.ok(row.deliveredAt);
    }
    mode = "ok";
  });

  it("Timeout stays pending and backoff caps at one hour", async () => {
    const item = await newItem();
    clock = nearNow();
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    mode = "slow";
    await deliverInventoryDeduction({
      database: database as any, baseUrl, apiKey: "local-mock-only",
      now: () => clock, timeoutMs: 20,
    });
    assert.equal((await rowFor(item.id)).deliveredAt, null);
    await new Promise(resolve => setTimeout(resolve, 150));
    await database.update(schema.inventoryDeductionOutbox).set({
      attempts: 7, nextAttemptAt: clock,
    }).where(eq(schema.inventoryDeductionOutbox.projectItemId, item.id));
    mode = "retry"; failures = 0;
    await deliver();
    assert.equal((await rowFor(item.id)).nextAttemptAt.getTime() - clock.getTime(), 3600000);
    clock = (await rowFor(item.id)).nextAttemptAt;
    mode = "ok"; await deliver();
    assert.ok((await rowFor(item.id)).deliveredAt);
  });

  it("ProTech OS MCP projects_update_item attributes to the token's user; read tool paginates and exposes outbox", async () => {
    const { bot, mint } = await botTokens("Test Technician");
    const writer = await mint(["projects:read", "projects:write"]);
    const item = await newItem();
    const result = await callTool(writer, "update_item", { id: item.id, body: { lastUpdatedStatus1: "Van" } });
    assert.notEqual(result.isError, true, result.text);
    assert.equal(((await rowFor(item.id)).payload as any).actorName, "Test Technician");
    const logs = await database.select().from(schema.itemActivityLog).where(eq(schema.itemActivityLog.itemId, item.id));
    assert.ok(logs.some(log => log.userId === bot.id && log.userName === "Test Technician"));
    await deliver();
    const response = await callTool(writer, "list_inventory_deduction_outbox", { offset: 0, limit: 1 });
    assert.notEqual(response.isError, true, response.text);
    const data = response.json;
    assert.equal(data.data.length, 1); assert.equal(data.hasMore, true);
    assert.ok(data.data[0].payload.eventId);
    const readOnly = await mint(["projects:read"]);
    assert.notEqual((await callTool(readOnly, "list_inventory_deduction_outbox", {})).isError, true);
    assert.equal((await callTool(readOnly, "update_item", { id: item.id, body: {} })).isError, true);
  });

  it("Missing URL stays pending with exact error; only published deployment gets the default", async () => {
    assert.equal(configuredInventoryBaseUrl("", ""), undefined);
    assert.equal(configuredInventoryBaseUrl("", "1"), "https://protechinventory.replit.app");
    assert.equal(configuredInventoryBaseUrl(baseUrl, ""), baseUrl);
    const item = await newItem();
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    // Even an older row must stay pending when no URL is configured.
    clock = new Date((await rowFor(item.id)).createdAt.getTime() + 49 * 60 * 60000);
    const before = receiverLog.length;
    const unconfigured = () => deliverInventoryDeduction({ database: database as any, apiKey: "local-mock-only", now: () => clock });
    delete process.env.INVENTORY_BASE_URL;
    setInventoryReceiver(undefined); // ProTech OS: also unlink the Inventory module's own receiver
    try {
      await unconfigured();
      const row = await rowFor(item.id);
      assert.equal(row.lastError, "no inventory url configured");
      assert.equal(row.deliveredAt, null);
      assert.equal(row.result, null);
      assert.equal(row.attempts, 0);
      assert.equal(receiverLog.length, before);
      assert.equal(await unconfigured(), false, "No tight loop for an unconfigured receiver");
    } finally {
      process.env.INVENTORY_BASE_URL = baseUrl;
      setInventoryReceiver(projectsReceiver);
    }
    // Expire this intentionally old fixture once configuration is restored.
    clock = (await rowFor(item.id)).nextAttemptAt;
    await deliver();
    assert.equal((await rowFor(item.id)).result, "failed");
    clock = nearNow();
  });

  it("NODE_ENV=production in development cannot send to a remote receiver", async () => {
    const item = await newItem();
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    const savedNodeEnv = process.env.NODE_ENV;
    const originalFetch = globalThis.fetch;
    let networkCalls = 0;
    globalThis.fetch = async () => { networkCalls++; throw new Error("Test blocked all network"); };
    process.env.NODE_ENV = "production";
    try {
      await deliverInventoryDeduction({
        database: database as any, apiKey: "local-mock-only",
        baseUrl: "https://protechinventory.replit.app", now: () => clock,
      });
      assert.equal(networkCalls, 0);
      assert.equal((await rowFor(item.id)).lastError, "Development Inventory delivery requires a local mock receiver");
      assert.equal((await rowFor(item.id)).deliveredAt, null);
    } finally {
      globalThis.fetch = originalFetch;
      if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = savedNodeEnv;
    }
    clock = (await rowFor(item.id)).nextAttemptAt;
    await deliver();
  });

  it("Startup attempts pending work; a later API response wakes due retries without blocking", async () => {
    async function waitFor(check: () => Promise<boolean>) {
      for (let i = 0; i < 150; i++) {
        if (await check()) return;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error("Timed out waiting for worker");
    }
    const workerOptions = { database: database as any, baseUrl, apiKey: "local-mock-only", now: () => clock };
    const startup = await newItem();
    await patchItem(startup.id, { lastUpdatedStatus1: "Van" });
    let stop = startInventoryDeductionWorker(workerOptions);
    try {
      await waitFor(async () => Boolean((await rowFor(startup.id)).deliveredAt));
      assert.equal(callsFor(startup.id).length, 1);
    } finally { stop(); }
    const retry = await newItem();
    await patchItem(retry.id, { lastUpdatedStatus1: "Van" });
    const due = new Date(clock.getTime() + 60000);
    await database.update(schema.inventoryDeductionOutbox).set({ nextAttemptAt: due })
      .where(eq(schema.inventoryDeductionOutbox.projectItemId, retry.id));
    stop = startInventoryDeductionWorker(workerOptions);
    const app = express();
    app.use(inventoryDeductionAfterRequest);
    app.get("/api/ping", (_req, res) => res.json({ ok: true }));
    const api = createServer(app);
    await new Promise<void>(resolve => api.listen(0, "127.0.0.1", resolve));
    try {
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(callsFor(retry.id).length, 0, "Startup respects next_attempt_at");
      clock = due;
      mode = "api-wake";
      const response = await fetch(`http://127.0.0.1:${(api.address() as { port: number }).port}/api/ping`);
      assert.equal(response.status, 200, "API response completes before receiver is released");
      await waitFor(async () => Boolean(releaseReceiver));
      assert.equal((await rowFor(retry.id)).deliveredAt, null);
      // Concurrent request wakes still share the normal single-worker guard.
      await Promise.all(Array.from({ length: 4 }, () =>
        fetch(`http://127.0.0.1:${(api.address() as { port: number }).port}/api/ping`)));
      releaseReceiver!();
      releaseReceiver = undefined;
      await waitFor(async () => Boolean((await rowFor(retry.id)).deliveredAt));
      assert.equal(callsFor(retry.id).length, 1);
    } finally {
      releaseReceiver?.();
      releaseReceiver = undefined;
      stop();
      mode = "ok";
      await new Promise<void>(resolve => api.close(() => resolve()));
    }
  });

  it("Inventory → installed Yes uses existing field and deducts once; field return is review-only", async () => {
    const item = await newItem();
    clock = nearNow();
    await patchItem(item.id, { installed: "Yes" });
    assert.equal((await rowFor(item.id)).toStatus, "Installed");
    assert.equal((await store.getItem(item.id)).lastUpdatedStatus1, "Inventory", "No status invented or rewritten");
    await deliver();
    await patchItem(item.id, { installed: "Yes" });
    await patchItem(item.id, { itemName: "TEST Auto Deduct Widget edited" });
    assert.equal(await rowFor(item.id, "revert"), undefined, "Unrelated/repeated saves are not returns");
    await patchItem(item.id, { lastUpdatedStatus1: "Inventory" });
    assert.equal(await rowFor(item.id, "revert"), undefined, "Saving the stored Inventory status is not a transition");
    await patchItem(item.id, { installed: "No" });
    assert.equal((await rowFor(item.id, "revert")).fromStatus, "Installed");
    await deliver();
    assert.equal((await rowFor(item.id, "revert")).result, "flagged_for_review");
    await patchItem(item.id, { installed: "No" });
    await patchItem(item.id, { installed: "Yes" });
    assert.equal(await deliver(), false);
    assert.equal(callsFor(item.id).length, 2);
  });

  it("An existing Installed status option is honored without adding a real app status", async () => {
    // Only a synthetic dropdown on the test database.
    await database.insert(schema.dropdownOptions).values({ type: "status", value: "Installed" });
    const item = await newItem();
    await patchItem(item.id, { lastUpdatedStatus1: "INSTALLED" });
    assert.equal((await rowFor(item.id)).toStatus, "Installed");
    await deliver();
    await patchItem(item.id, { lastUpdatedStatus1: "inventory" });
    assert.equal((await rowFor(item.id, "revert")).fromStatus, "Installed");
    await deliver();
    assert.equal(callsFor(item.id).length, 2);
  });

  it("Ordered → Van and In Transit → Onsite and non-Inventory → installed Yes never enqueue", async () => {
    for (const [status, update] of [
      ["Ordered", { lastUpdatedStatus1: "Van" }],
      ["In Transit", { lastUpdatedStatus1: "Onsite" }],
      ["Locker", { installed: "Yes" }],
      ["Staples", { lastUpdatedStatus1: "Installed" }],
    ] as const) {
      const item = await newItem(status);
      await patchItem(item.id, update);
      assert.equal(await rowFor(item.id), undefined);
      assert.equal(await rowFor(item.id, "revert"), undefined);
    }
  });

  it("Revert without a prior deduct never enqueues", async () => {
    for (const status of ["Van", "On-Site", "Installed"]) {
      const item = await newItem(status);
      await patchItem(item.id, { lastUpdatedStatus1: "Inventory" });
      assert.equal(await rowFor(item.id, "revert"), undefined);
    }
    const item = await newItem("Inventory", { installed: "Yes" });
    await patchItem(item.id, { installed: "No" });
    assert.equal(await rowFor(item.id, "revert"), undefined);
  });

  it("Revert gating and concurrent return saves enqueue a transition only once", async () => {
    const item = await newItem();
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    await deliver();
    await database.update(schema.featureSettings).set({ enabled: false }).where(eq(schema.featureSettings.id, "inventory_webhook"));
    await patchItem(item.id, { lastUpdatedStatus1: "Inventory" });
    assert.equal(await rowFor(item.id, "revert"), undefined);
    await database.update(schema.featureSettings).set({ enabled: true }).where(eq(schema.featureSettings.id, "inventory_webhook"));
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    await Promise.all([
      store.updateItem(item.id, { lastUpdatedStatus1: "Inventory", updatedByUserId: actor.id }),
      store.updateItem(item.id, { lastUpdatedStatus1: "Inventory", updatedByUserId: actor.id }),
    ]);
    assert.ok(await rowFor(item.id, "revert"));
    const results = await Promise.all([deliver(), deliver()]);
    assert.deepEqual(results.sort(), [false, true]);
    assert.equal(callsFor(item.id).filter(call => call.eventKind === "revert").length, 1);
  });

  it("Revert retries reuse their event ID; later On-Site return has a new event ID", async () => {
    const item = await newItem();
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    await deliver();
    await patchItem(item.id, { lastUpdatedStatus1: "Inventory" });
    const first = await rowFor(item.id, "revert");
    mode = "retry"; failures = 0;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await deliver();
      const row = await rowFor(item.id, "revert");
      assert.equal(row.id, first.id);
      assert.equal(row.attempts, attempt);
      clock = row.nextAttemptAt;
    }
    mode = "ok";
    assert.equal((await rowFor(item.id, "revert")).result, "flagged_for_review");
    const retryCalls = receiverLog.filter(call => call.eventId === first.id);
    assert.deepEqual(retryCalls.map(call => call.status), [500, 500, 200]);
    assert.equal(new Set(retryCalls.map(call => call.eventId)).size, 1);
    await patchItem(item.id, { lastUpdatedStatus1: "On-Site" });
    await patchItem(item.id, { lastUpdatedStatus1: "Inventory" });
    const reverts = await rowsFor(item.id, "revert");
    assert.equal(reverts.length, 2);
    assert.equal(new Set(reverts.map(row => row.id)).size, 2);
    assert.equal((await rowsFor(item.id, "deduct")).length, 1);
    await deliver();
    assert.ok((await rowsFor(item.id, "revert")).every(row => row.deliveredAt));
  });

  it("Database partial unique index rejects a second deduct for the same cycle", async () => {
    const original = await rowFor(firstId);
    await assert.rejects(database.insert(schema.inventoryDeductionOutbox).values({
      projectItemId: firstId, projectId: original.projectId, eventKind: "deduct",
      fromStatus: "Inventory", toStatus: "Van", payload: original.payload,
    }), (error: any) => (error.cause?.code || error.code) === "23505");
    assert.equal((await rowsFor(firstId, "deduct")).length, 1);
    const { getPool } = await import("../../../server/db");
    const indexes = await getPool().query(`SELECT indexdef FROM pg_indexes
      WHERE schemaname = $1 AND tablename = 'inventory_deduction_outbox'`, ["projects"]);
    assert.ok(indexes.rows.some(row => row.indexdef.includes("UNIQUE") &&
      row.indexdef.includes("(project_item_id, deduct_cycle)") && row.indexdef.includes("WHERE") &&
      row.indexdef.includes("'deduct'")));
  });

  it("Flag modes flagged/flagged_for_review/already_flagged retain one lifetime cycle", async () => {
    for (const answer of ["flagged", "flagged_for_review", "already_flagged"]) {
      revertMode = answer;
      const item = await newItem();
      await patchItem(item.id, { lastUpdatedStatus1: "Van" });
      await deliver();
      await patchItem(item.id, { lastUpdatedStatus1: "Inventory" });
      await deliver();
      assert.equal((await rowFor(item.id, "revert")).result, answer);
      await patchItem(item.id, { lastUpdatedStatus1: "Onsite" });
      assert.deepEqual(await cyclesFor(item.id), [1]);
      assert.equal(await deliver(), false);
      await patchItem(item.id, { lastUpdatedStatus1: "Inventory" });
      await deliver();
      assert.ok((await rowsFor(item.id, "revert")).every(row => row.deductCycle === 1));
      assert.deepEqual(await cyclesFor(item.id), [1]);
    }
    revertMode = "flagged_for_review";
  });

  it("Restore mode: Van cycle 1, restored, Van cycle 2, restored, Onsite cycle 3", async () => {
    revertMode = "restored";
    const item = await newItem();
    for (const [target, cycle] of [["Van", 1], ["Van", 2], ["Onsite", 3]] as const) {
      await patchItem(item.id, { lastUpdatedStatus1: target });
      await patchItem(item.id, { lastUpdatedStatus1: target });
      assert.deepEqual(await cyclesFor(item.id), Array.from({ length: cycle }, (_, n) => n + 1));
      const deduct = (await rowsFor(item.id, "deduct")).find(row => row.deductCycle === cycle)!;
      assert.equal((deduct.payload as any).deductCycle, cycle);
      await deliver();
      if (cycle < 3) {
        await patchItem(item.id, { lastUpdatedStatus1: "Inventory" });
        const revert = (await rowsFor(item.id, "revert")).find(row => row.deductCycle === cycle)!;
        assert.equal((revert.payload as any).deductCycle, cycle);
        await deliver();
        assert.equal((await rowsFor(item.id, "revert")).find(row => row.id === revert.id)!.result, "restored");
        assert.equal((await rowsFor(item.id, "deduct")).length, cycle, "No departure, no next cycle");
      }
    }
    assert.equal((await store.getItem(item.id)).qtyRequired, 2, "Projects never restores stock itself");
    revertMode = "flagged_for_review";
  });

  it("Late restored response enqueues cycle 2 with the actual pending movement snapshot", async () => {
    revertMode = "restored";
    const item = await newItem();
    await patchItem(item.id, { lastUpdatedStatus1: "Van" }); await deliver();
    await patchItem(item.id, { lastUpdatedStatus1: "Inventory" });
    mode = "api-wake";
    const restoring = deliver();
    try {
      await waitForRestoreReceiver();
      await patchItem(item.id, { lastUpdatedStatus1: "Van", qtyFromLocker: 1 });
      assert.deepEqual(await cyclesFor(item.id), [1]);
    } finally {
      releaseReceiver?.(); releaseReceiver = undefined;
      await restoring; mode = "ok";
    }
    assert.deepEqual(await cyclesFor(item.id), [1, 2]);
    const cycle2 = (await rowsFor(item.id, "deduct")).find(row => row.deductCycle === 2)!;
    assert.equal((cycle2.payload as any).quantity, 1);
    assert.equal((cycle2.payload as any).actorName, "Test Technician");
    assert.equal((cycle2.payload as any).toStatus, "Van");
    await deliver();
    assert.equal(callsFor(item.id).filter(call => call.eventKind === "deduct" && call.deductCycle === 2).length, 1);
    revertMode = "flagged_for_review";
  });

  it("Two restored workers and duplicate old acknowledgements never create extra cycles", async () => {
    revertMode = "restored";
    const item = await newItem();
    await patchItem(item.id, { lastUpdatedStatus1: "Van" }); await deliver();
    for (const status of ["Inventory", "Van", "Inventory", "Van"]) {
      await patchItem(item.id, { lastUpdatedStatus1: status });
    }
    const reverts = await rowsFor(item.id, "revert");
    assert.equal(reverts.length, 2);
    mode = "slow";
    assert.deepEqual(await Promise.all([deliver(), deliver()]), [true, true]);
    mode = "ok";
    assert.deepEqual(await cyclesFor(item.id), [1, 2]);
    await Promise.all(reverts.map(row => database.transaction(tx =>
      enqueueAfterRestored(tx as any, row.id))));
    assert.deepEqual(await cyclesFor(item.id), [1, 2], "Replaying N cannot authorize N+2");
    await deliver();
    assert.equal(callsFor(item.id).filter(call => call.eventKind === "deduct" && call.deductCycle === 2).length, 1);
    revertMode = "flagged_for_review";
  });

  it("Lost restored response retries the same event and advances once", async () => {
    revertMode = "restored";
    const item = await newItem();
    await patchItem(item.id, { lastUpdatedStatus1: "Van" }); await deliver();
    await patchItem(item.id, { lastUpdatedStatus1: "Inventory" });
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    mode = "restore-lost"; await deliver();
    assert.deepEqual(await cyclesFor(item.id), [1], "Unacknowledged remote restore cannot unlock a cycle");
    const revert = await rowFor(item.id, "revert");
    clock = revert.nextAttemptAt;
    mode = "ok"; await deliver();
    assert.equal((await rowFor(item.id, "revert")).result, "restored");
    assert.deepEqual(await cyclesFor(item.id), [1, 2]);
    assert.equal(callsFor(item.id).filter(call => call.eventId === revert.id).length, 2);
    await deliver();
    revertMode = "flagged_for_review";
  });

  it("Late Installed departure is caught; a return before restore does not create a phantom cycle", async () => {
    revertMode = "restored";
    const installed = await newItem();
    await patchItem(installed.id, { installed: "Yes" }); await deliver();
    await patchItem(installed.id, { installed: "No" });
    await patchItem(installed.id, { installed: "Yes" });
    await deliver();
    assert.deepEqual(await cyclesFor(installed.id), [1, 2]);
    const next = (await rowsFor(installed.id, "deduct")).find(row => row.deductCycle === 2)!;
    assert.equal(next.toStatus, "Installed"); await deliver();
    const returned = await newItem();
    await patchItem(returned.id, { lastUpdatedStatus1: "Van" }); await deliver();
    for (const status of ["Inventory", "Van", "Inventory"]) await patchItem(returned.id, { lastUpdatedStatus1: status });
    await deliver(); await deliver();
    assert.deepEqual(await cyclesFor(returned.id), [1], "No pending departure while back in Inventory");
    await patchItem(returned.id, { lastUpdatedStatus1: "Onsite" }); await deliver();
    assert.deepEqual(await cyclesFor(returned.id), [1, 2]);
    revertMode = "flagged_for_review";
  });

  it("every mock receiver call matches an outbox row", async () => {
    const evidence = await database.select({ id: schema.inventoryDeductionOutbox.id }).from(schema.inventoryDeductionOutbox);
    assert.equal(receiverLog.some(call => !evidence.some(row => row.id === call.eventId)), false);
  });
});
