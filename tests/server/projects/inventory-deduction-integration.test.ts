/**
 * Status changes must never create an Inventory outbox event. Seed old events
 * directly to test how the worker drains the pre-staging backlog. All sends
 * go to a local mock on 127.0.0.1, including retry and duplicate delivery tests.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express4";
import { and, eq } from "drizzle-orm";
import { db, createUser, loggedIn, resetDb } from "../helpers";
import * as schema from "@shared/schema/projects";
import { projectInventoryDeductions } from "@shared/schema/inventory";
import { resetProjectsApp } from "../../../server/projects";
import { updateItemWithDeduction, setInventoryDeductionWake, type DeductionPayload } from "../../../server/projects/inventory-deduction";
import { deliverInventoryDeduction, startInventoryDeductionWorker, inventoryDeductionAfterRequest, configuredInventoryBaseUrl } from "../../../server/projects/inventory-deduction-worker";
import { setInventoryReceiver } from "../../../server/projects/inventory-receiver";
import { projectsReceiver } from "../../../server/inventory";
import { botTokens, callTool } from "./bot-tools";

const database = db;
const receiverLog: Array<{ eventId: string; projectItemId: string; eventKind: string; deductCycle: number; status: number; result: string | null }> = [];
const applied = new Set<string>();
const revertResults = new Map<string, string>();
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
    payload.eventKind === "revert" ? (revertResults.get(payload.eventId) || "flagged_for_review") : "applied";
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
    revertResults.set(payload.eventId, "restored_already");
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
  updateItem: (id: string, updates: Partial<schema.InsertItem>) => updateItemWithDeduction(database, id, updates),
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
// Reproduce old persisted records without asking any product flow to create them.
async function seedEvent(item: schema.Item, eventKind: "deduct" | "revert") {
  const payload: DeductionPayload = {
    eventKind, eventId: randomUUID(), projectItemId: item.id, projectId: item.projectId,
    projectName: project.name, itemName: item.itemName ?? "", modelPartSku: item.modelPartSku,
    quantity: item.qtyRequired ?? 1, actorName: "Test Technician", deductCycle: 1,
    fromStatus: eventKind === "deduct" ? "Inventory" : "Van",
    toStatus: eventKind === "deduct" ? "Van" : "Inventory", occurredAt: new Date().toISOString(),
  };
  const { eventKind: _, eventId, deductCycle, ...departure } = payload;
  await database.insert(schema.inventoryDeductionOutbox).values({
    id: eventId, projectItemId: item.id, projectId: item.projectId,
    eventKind, fromStatus: payload.fromStatus, toStatus: payload.toStatus,
    deductCycle, payload,
    pendingDeparture: eventKind === "deduct" ? departure : null,
  });
}
async function legacyDeparture() {
  const item = await newItem("Van");
  await seedEvent(item, "deduct");
  return item;
}
const rowFor = async (id: string, kind: "deduct" | "revert" = "deduct") => (await database.select().from(schema.inventoryDeductionOutbox)
  .where(and(eq(schema.inventoryDeductionOutbox.projectItemId, id), eq(schema.inventoryDeductionOutbox.eventKind, kind))))[0]!;
const rowsFor = (id: string, kind: "deduct" | "revert") => database.select().from(schema.inventoryDeductionOutbox)
  .where(and(eq(schema.inventoryDeductionOutbox.projectItemId, id), eq(schema.inventoryDeductionOutbox.eventKind, kind)));
// Keep the worker clock ahead of next_attempt_at, which defaults to database time.
const nearNow = () => new Date(Date.now() + 30_000);
let clock = nearNow();
const deliver = () => deliverInventoryDeduction({ database, baseUrl, apiKey: "local-mock-only", now: () => clock });
const callsFor = (id: string) => receiverLog.filter(row => row.projectItemId === id);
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
  [project] = await database.insert(schema.projects).values({ name: "ZZ TEST Auto Deduct" }).returning();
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
  it("records status changes and returns without sending deductions or reversals", async () => {
    await database.insert(schema.dropdownOptions).values({ type: "status", value: "Installed" });
    const item = await newItem("iNvEnToRy");
    for (const status of ["Van", "Onsite", "ON-SITE", "INSTALLED", "Locker", "Returned", "Ordered"]) {
      await patchItem(item.id, { lastUpdatedStatus1: status });
      await patchItem(item.id, { lastUpdatedStatus1: "Inventory" });
    }
    for (const installed of ["Yes", "Yes", "No", "No"]) await patchItem(item.id, { installed });
    const saved = await store.getItem(item.id);
    assert.equal(saved.lastUpdatedStatus1, "Inventory");
    assert.equal(saved.updatedByUserId, actor.id);
    const logs = await database.select().from(schema.itemActivityLog).where(eq(schema.itemActivityLog.itemId, item.id));
    assert.ok(logs.some(log => log.userId === actor.id && log.userName === "Test Technician" && log.fieldName === "lastUpdatedStatus1"));
    assert.ok(logs.some(log => log.fieldName === "installed" && log.newValue === "Yes"));
    assert.equal(await rowFor(item.id), undefined);
    assert.equal(await rowFor(item.id, "revert"), undefined);
    assert.equal(await deliver(), false);
    assert.equal(callsFor(item.id).length, 0);
    assert.deepEqual(await database.select().from(projectInventoryDeductions), []);
  });

  it("Taken derives and logs Van without queuing the locker count", async () => {
    const item = await newItem("Inventory", { qtyFromLocker: 1 });
    await patchItem(item.id, { inBinReady: "Taken" });
    assert.equal((await store.getItem(item.id)).lastUpdatedStatus1, "Van");
    assert.equal(await rowFor(item.id), undefined);
    assert.equal(await rowFor(item.id, "revert"), undefined);
    const logs = await database.select().from(schema.itemActivityLog).where(eq(schema.itemActivityLog.itemId, item.id));
    assert.ok(logs.some(log => log.fieldName === "lastUpdatedStatus1" && log.newValue === "Van"));
  });

  it("concurrent departures and a return never enqueue stock changes", async () => {
    const item = await newItem();
    await Promise.all([
      store.updateItem(item.id, { lastUpdatedStatus1: "Van", updatedByUserId: actor.id }),
      store.updateItem(item.id, { lastUpdatedStatus1: "Onsite", updatedByUserId: actor.id }),
    ]);
    await patchItem(item.id, { lastUpdatedStatus1: "Inventory" });
    assert.equal(await rowFor(item.id), undefined);
    assert.equal(await rowFor(item.id, "revert"), undefined);
  });

  it("Locker → Van and inserts/duplicates initially in Van do not enqueue", async () => {
    const item = await newItem("Locker");
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    assert.equal(await rowFor(item.id), undefined);
    const inserted = await newItem("Van");
    assert.equal(await rowFor(inserted.id), undefined);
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

  it("500, 500, 200: persisted 1/2 minute backoff, attempts 3, one applied deduction", async () => {
    const item = await legacyDeparture();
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
    const item = await legacyDeparture();
    mode = "slow";
    const results = await Promise.all([deliver(), deliver()]);
    assert.deepEqual(results.sort(), [false, true]);
    assert.equal(callsFor(item.id).length, 1);
    mode = "ok";
  });

  it("Toggle off: no enqueue AND no sending of previously pending work", async () => {
    const pending = await legacyDeparture();
    await database.update(schema.featureSettings).set({ enabled: false }).where(eq(schema.featureSettings.id, "inventory_webhook"));
    const item = await newItem();
    await patchItem(item.id, { lastUpdatedStatus1: "Van" });
    assert.equal(await rowFor(item.id), undefined);
    assert.equal(await deliver(), false);
    assert.equal(callsFor(pending.id).length, 0);
    await database.update(schema.featureSettings).set({ enabled: true }).where(eq(schema.featureSettings.id, "inventory_webhook"));
    await deliver();
  });

  it("Receiver committed but response lost: same event retried, already_processed", async () => {
    const item = await legacyDeparture();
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
    const item = await legacyDeparture();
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
      const item = await legacyDeparture();
      mode = `result:${result}`; await deliver();
      const row = await rowFor(item.id);
      assert.equal(row.result, result); assert.ok(row.deliveredAt);
    }
    mode = "ok";
  });

  it("Timeout stays pending and backoff caps at one hour", async () => {
    clock = nearNow();
    const item = await legacyDeparture();
    mode = "slow";
    await deliverInventoryDeduction({
      database, baseUrl, apiKey: "local-mock-only",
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

  it("MCP status edits log the actor without changing the legacy outbox, which remains readable", async () => {
    const { bot, mint } = await botTokens("Test Technician");
    const writer = await mint(["projects:read", "projects:write"]);
    const item = await newItem();
    const result = await callTool(writer, "update_item", { id: item.id, body: { lastUpdatedStatus1: "Van" } });
    assert.notEqual(result.isError, true, result.text);
    const returned = await callTool(writer, "update_item", { id: item.id, body: { lastUpdatedStatus1: "Inventory" } });
    assert.equal(returned.isError, true, returned.text);
    assert.match(returned.text, /person/);
    assert.equal((await store.getItem(item.id)).lastUpdatedStatus1, "Van");
    const marked = await newItem("Inventory");
    const staged = await callTool(writer, "update_item", { id: marked.id, body: { inBinReady: "Yes", pickupLocation1: "Locker" } });
    assert.equal(staged.isError, true);
    assert.match(staged.text, /person/);
    assert.deepEqual(await store.getItem(marked.id), marked);
    assert.equal(await rowFor(marked.id), undefined);
    assert.equal(await rowFor(item.id), undefined);
    assert.equal(await rowFor(item.id, "revert"), undefined);
    const logs = await database.select().from(schema.itemActivityLog).where(eq(schema.itemActivityLog.itemId, item.id));
    assert.ok(logs.some(log => log.userId === bot.id && log.userName === "Test Technician"));
    assert.deepEqual(await database.select().from(projectInventoryDeductions), []);
    // Paging should also work if this test runs in isolation.
    await legacyDeparture();
    await legacyDeparture();
    await deliver();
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
    const item = await legacyDeparture();
    // Even an older row must stay pending when no URL is configured.
    clock = new Date((await rowFor(item.id)).createdAt.getTime() + 49 * 60 * 60000);
    const before = receiverLog.length;
    const unconfigured = () => deliverInventoryDeduction({ database, apiKey: "local-mock-only", now: () => clock });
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
    const item = await legacyDeparture();
    const savedNodeEnv = process.env.NODE_ENV;
    const originalFetch = globalThis.fetch;
    let networkCalls = 0;
    globalThis.fetch = async () => { networkCalls++; throw new Error("Test blocked all network"); };
    process.env.NODE_ENV = "production";
    try {
      await deliverInventoryDeduction({
        database, apiKey: "local-mock-only",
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
    const workerOptions = { database, baseUrl, apiKey: "local-mock-only", now: () => clock };
    const startup = await legacyDeparture();
    let stop = startInventoryDeductionWorker(workerOptions);
    try {
      await waitFor(async () => Boolean((await rowFor(startup.id)).deliveredAt));
      assert.equal(callsFor(startup.id).length, 1);
    } finally { stop(); }
    const retry = await legacyDeparture();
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

  it("an old deduction followed by status changes never creates a return or a new cycle", async () => {
    const item = await legacyDeparture();
    await deliver();
    await patchItem(item.id, { lastUpdatedStatus1: "Inventory" });
    await patchItem(item.id, { lastUpdatedStatus1: "Onsite" });
    assert.equal((await rowsFor(item.id, "deduct")).length, 1);
    assert.equal(await rowFor(item.id, "revert"), undefined);
    assert.equal(await deliver(), false);
    assert.equal(callsFor(item.id).length, 1);
  });

  it("lost and retried legacy restore acknowledgements clear pending departures without a new cycle", async () => {
    const item = await legacyDeparture();
    await deliver();
    await seedEvent(item, "revert");
    mode = "restore-lost";
    await deliver();
    const pending = await rowFor(item.id, "revert");
    assert.equal(pending.deliveredAt, null);
    clock = pending.nextAttemptAt;
    mode = "ok";
    await deliver();
    assert.equal((await rowFor(item.id, "revert")).result, "restored");
    assert.equal((await rowFor(item.id)).pendingDeparture, null);
    assert.equal((await rowsFor(item.id, "deduct")).length, 1);
    assert.equal(await deliver(), false);
    const returns = callsFor(item.id).filter(call => call.eventKind === "revert");
    assert.deepEqual(returns.map(call => call.eventId), [pending.id, pending.id]);
    assert.deepEqual(returns.map(call => call.result), ["restored", "restored_already"]);
  });

  it("finishes a legacy return with no matching debit without retrying or creating a cycle", async () => {
    const item = await newItem();
    await seedEvent(item, "revert");
    mode = "result:ignored_no_deduction";
    try {
      await deliver();
      const returned = await rowFor(item.id, "revert");
      assert.equal(returned.result, "ignored");
      assert.ok(returned.deliveredAt);
      assert.equal(returned.lastError, null);
      assert.equal(await deliver(), false);
      assert.equal(await rowFor(item.id), undefined);
      assert.equal(callsFor(item.id).length, 1);
    } finally {
      mode = "ok";
    }
  });

  it("rejects return-specific acknowledgements for a deduction", async () => {
    const item = await legacyDeparture();
    try {
      for (const value of ["restored_already", "ignored_no_deduction"]) {
        mode = "result:" + value;
        await deliver();
        const pending = await rowFor(item.id);
        assert.equal(pending.lastError, "Unrecognized deduction result");
        assert.equal(pending.deliveredAt, null);
        clock = pending.nextAttemptAt;
      }
    } finally {
      mode = "ok";
    }
    await deliver();
    assert.equal((await rowFor(item.id)).result, "applied");
  });

  it("Database partial unique index rejects a second deduct for the same cycle", async () => {
    const { id: firstId } = await legacyDeparture();
    const original = await rowFor(firstId);
    await deliver();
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

  it("every mock receiver call matches an outbox row", async () => {
    const evidence = await database.select({ id: schema.inventoryDeductionOutbox.id }).from(schema.inventoryDeductionOutbox);
    assert.equal(receiverLog.some(call => !evidence.some(row => row.id === call.eventId)), false);
  });
});
