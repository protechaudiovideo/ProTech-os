import { checkStageSnapshot, type StageSnapshot } from "./staging";
import { applyStockStage } from "./stock-stage";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "./db";
import { FIELD_HISTORY, isFieldHistory } from "./field-history";
import { conflict } from "../lib/http";
import { guardProductCheck } from "./product-check";
import { items, inventoryDeductionOutbox, type Item, type InsertItem } from "@shared/schema/projects";
import { withPickupDefault } from "@shared/projects/item-defaults";
import { withoutInventoryNote } from "@shared/projects/inventory-note";

type Database = typeof db;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type DeductionPayload = {
  eventKind: "deduct" | "revert";
  deductCycle: number;
  eventId: string; projectItemId: string; projectId: string; projectName: string;
  itemName: string; modelPartSku: string | null; quantity: number;
  fromStatus: string; toStatus: string; actorName: string; occurredAt: string;
};



export function normalizedInventoryStatus(value: string | null | undefined) {
  return (value || "").trim().toLowerCase().replace(/^on-site$/, "onsite");
}

// Read only: unlike the general feature helper this never seeds rows or creates
// schema. Shared locks serialize disabling the toggle with an in-flight send.
export async function inventoryDeductionEnabled(tx: Transaction): Promise<boolean> {
  const result = await tx.execute(sql`
    SELECT id, enabled FROM projects.feature_settings
    WHERE id IN ('inventory_webhook', 'inventory_app') FOR SHARE
  `);
  return ["inventory_webhook", "inventory_app"].every(id =>
    result.rows.some(row => row.id === id && row.enabled === true));
}

let wakeWorker: (() => void) | undefined;
export function setInventoryDeductionWake(wake: (() => void) | undefined) {
  wakeWorker = wake;
}

export function requestInventoryDeductionWake() {
  try { wakeWorker?.(); } catch { /* A failed wake is recovered by the next poll/request. */ }
}

// An old delivery may complete after the cutover. Its acknowledgement
// clears the old snapshot but can never generate another departure.
export async function enqueueAfterRestored(tx: Transaction, restoredEventId: string) {
  const [restored] = await tx.select().from(inventoryDeductionOutbox).where(and(
    eq(inventoryDeductionOutbox.id, restoredEventId),
    eq(inventoryDeductionOutbox.eventKind, "revert"),
    eq(inventoryDeductionOutbox.result, "restored"),
    isNotNull(inventoryDeductionOutbox.deliveredAt),
  ));
  if (!restored || await isFieldHistory(tx, { projectId: restored.projectId, itemId: restored.projectItemId }, true))
    return false;
  await tx.update(inventoryDeductionOutbox).set({ pendingDeparture: null }).where(and(
    eq(inventoryDeductionOutbox.projectItemId, restored.projectItemId),
    eq(inventoryDeductionOutbox.deductCycle, restored.deductCycle),
    eq(inventoryDeductionOutbox.eventKind, "deduct"),
  ));
  return false;
}

// All existing-item writes go through this one transaction. Inserts/imports/
// duplicates have no previous status, so cannot generate movement events.
export async function updateItemWithDeduction(
  database: Database, id: string, input: Partial<InsertItem>, expectedStage?: StageSnapshot,
) {
  return database.transaction(async tx => {
    const [before] = await tx.select().from(items).where(eq(items.id, id)).for("update");
    if (!before) return undefined;
    if (await isFieldHistory(tx, { projectId: input.projectId ?? before.projectId, itemId: id }, true))
      throw conflict(FIELD_HISTORY, "field_history");
    if (expectedStage) checkStageSnapshot(before, expectedStage);
    const updates = withPickupDefault(withoutInventoryNote(input), before.lastUpdatedStatus1, before.pickupLocation1);
    if (updates.inBinReady === "Taken" && !updates.lastUpdatedStatus1) {
      updates.lastUpdatedStatus1 = "Van";
    }
    const qty = updates.qtyRequired ?? before.qtyRequired ?? 0;
    const cost = updates.costPerUnit ?? before.costPerUnit ?? "0";
    const discount = updates.discount ?? before.discount ?? "0";
    const [after] = await tx.update(items).set({
      ...updates,
      extendedCost: String(qty * Number(cost) - Number(discount)),
      updatedAt: new Date(),
    }).where(eq(items.id, id)).returning();

    const movingOnsite = normalizedInventoryStatus(before.lastUpdatedStatus1) === "inventory" &&
      normalizedInventoryStatus(after.lastUpdatedStatus1) === "onsite";
    await guardProductCheck(tx, before, after, movingOnsite);
    await applyStockStage(tx, before, after, updates, inventoryDeductionEnabled);
    return after;
  });
}
