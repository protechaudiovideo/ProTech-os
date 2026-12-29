import { checkStageSnapshot, type StageSnapshot } from "./staging";
import { randomUUID } from "node:crypto";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "./db";
import { guardProductCheck } from "./product-check";
import { items, projects, inventoryDeductionOutbox, type Item, type InsertItem } from "@shared/schema/projects";
import { users } from "@shared/schema";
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

type Departure = Omit<DeductionPayload, "eventKind" | "eventId" | "deductCycle">;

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

async function latestDeduct(tx: Transaction, itemId: string) {
  const [row] = await tx.select().from(inventoryDeductionOutbox).where(and(
    eq(inventoryDeductionOutbox.projectItemId, itemId),
    eq(inventoryDeductionOutbox.eventKind, "deduct"),
  )).orderBy(desc(inventoryDeductionOutbox.deductCycle)).limit(1);
  return row;
}

function outsideInventory(item: Item): boolean {
  const status = normalizedInventoryStatus(item.lastUpdatedStatus1);
  return ["van", "onsite", "installed"].includes(status) ||
    (status === "inventory" && item.installed?.trim().toLowerCase() === "yes");
}

async function insertEvent(
  tx: Transaction, departure: Departure, eventKind: "deduct" | "revert", deductCycle: number,
) {
  const now = new Date();
  const payload: DeductionPayload = { ...departure, eventKind, deductCycle, eventId: randomUUID() };
  const inserted = await tx.insert(inventoryDeductionOutbox).values({
    id: payload.eventId, projectItemId: payload.projectItemId, projectId: payload.projectId,
    eventKind, deductCycle, fromStatus: payload.fromStatus, toStatus: payload.toStatus, payload,
    pendingDeparture: eventKind === "deduct" ? departure : null,
    createdAt: now, updatedAt: now, nextAttemptAt: now,
  }).onConflictDoNothing({
    target: [inventoryDeductionOutbox.projectItemId, inventoryDeductionOutbox.deductCycle],
    where: sql`${inventoryDeductionOutbox.eventKind} = 'deduct'`,
  }).returning({ id: inventoryDeductionOutbox.id });
  return inserted.length > 0;
}

/**
 * Called only after recording a successful restored response, in that SAME
 * transaction. Item locking serializes this with status updates and other
 * restore acknowledgements. Old-cycle/duplicate responses cannot advance twice.
 */
export async function enqueueAfterRestored(
  tx: Transaction, restoredEventId: string,
) {
  const [restored] = await tx.select().from(inventoryDeductionOutbox).where(and(
    eq(inventoryDeductionOutbox.id, restoredEventId),
    eq(inventoryDeductionOutbox.eventKind, "revert"),
    eq(inventoryDeductionOutbox.result, "restored"),
    isNotNull(inventoryDeductionOutbox.deliveredAt),
  ));
  if (!restored) return false;
  const [item] = await tx.select().from(items)
    .where(eq(items.id, restored.projectItemId)).for("update");
  if (!item) return false;
  const current = await latestDeduct(tx, item.id);
  if (!current || current.deductCycle !== restored.deductCycle || !current.pendingDeparture) return false;
  if (!outsideInventory(item)) {
    await tx.update(inventoryDeductionOutbox).set({ pendingDeparture: null })
      .where(eq(inventoryDeductionOutbox.id, current.id));
    return false;
  }
  return insertEvent(tx, current.pendingDeparture as Departure, "deduct", current.deductCycle + 1);
}

// All existing-item writes go through this one transaction. Inserts/imports/
// duplicates have no previous status, so cannot generate movement events.
export async function updateItemWithDeduction(
  database: Database, id: string, input: Partial<InsertItem>, expectedStage?: StageSnapshot,
) {
  let enqueued = false;
  const updated = await database.transaction(async tx => {
    const [before] = await tx.select().from(items).where(eq(items.id, id)).for("update");
    if (!before) return undefined;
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

    const from = normalizedInventoryStatus(before.lastUpdatedStatus1);
    const to = normalizedInventoryStatus(after.lastUpdatedStatus1);
    const wasInstalled = before.installed?.trim().toLowerCase() === "yes";
    const isInstalled = after.installed?.trim().toLowerCase() === "yes";
    const installedNow = input.installed !== undefined && !wasInstalled && isInstalled;
    const statusInstalledExists = to === "installed" && from === "inventory"
      ? (await tx.execute(sql`SELECT 1 FROM projects.dropdown_options
          WHERE type = 'status' AND lower(trim(value)) = 'installed' LIMIT 1`)).rows.length > 0
      : false;
    const deduct = from === "inventory" &&
      (["van", "onsite"].includes(to) || statusInstalledExists || installedNow);
    await guardProductCheck(tx, before, after, deduct);
    // installed=Yes does not rewrite the main status. Clearing the existing
    // installed flag while still Inventory is a real field-based return.
    // Saving the already-stored Inventory status is NEVER a new transition.
    const returnedFromInstalledField = from === "inventory" && wasInstalled &&
      input.installed !== undefined && !isInstalled;
    const revert = to === "inventory" &&
      (["van", "onsite", "installed"].includes(from) || returnedFromInstalledField);
    if (!deduct && !revert) {
      // Invalidate an outstanding late-departure snapshot on a return to any
      // non-eligible state, even when this is not itself a revert event.
      if (!outsideInventory(after) && await inventoryDeductionEnabled(tx)) {
        await tx.update(inventoryDeductionOutbox).set({ pendingDeparture: null })
          .where(and(eq(inventoryDeductionOutbox.projectItemId, id),
            eq(inventoryDeductionOutbox.eventKind, "deduct")));
      }
      return after;
    }
    if (!(await inventoryDeductionEnabled(tx))) return after;
    const eventKind = deduct ? "deduct" : "revert";
    const prior = await latestDeduct(tx, id);
    if (eventKind === "revert" && !prior) return after;
    const statusLabel = (status: string) =>
      status === "van" ? "Van" : status === "onsite" ? "Onsite" : "Installed";

    const [project] = await tx.select({ name: projects.name })
      .from(projects).where(eq(projects.id, after.projectId));
    const actorId = input.updatedByUserId;
    // ProTech OS users have one name field; split it the way the app stored first and last names.
    const [actorRow] = actorId && /^[0-9a-f-]{36}$/i.test(actorId) ? await tx.select({ name: users.name })
      .from(users).where(eq(users.id, actorId)) : [];
    const actor = actorRow ? { firstName: actorRow.name.split(" ")[0] ?? actorRow.name, lastName: actorRow.name.split(" ").slice(1).join(" ") } : undefined;
    const now = new Date();
    const departure: Departure = {
      projectItemId: after.id, projectId: after.projectId,
      projectName: project?.name || "", itemName: after.itemName || "",
      modelPartSku: after.modelPartSku,
      quantity: (after.qtyFromLocker ?? 0) > 0 ? after.qtyFromLocker! : (after.qtyRequired || 1),
      fromStatus: eventKind === "deduct" ? "Inventory" : statusLabel(from),
      toStatus: eventKind === "revert" ? "Inventory" : installedNow ? "Installed" : statusLabel(to),
      actorName: actor ? [actor.firstName, actor.lastName].filter(Boolean).join(" ") || "Unknown" : "System",
      occurredAt: now.toISOString(),
    };
    if (eventKind === "revert") {
      await tx.update(inventoryDeductionOutbox).set({ pendingDeparture: null })
        .where(eq(inventoryDeductionOutbox.id, prior!.id));
      enqueued = await insertEvent(tx, departure, "revert", prior!.deductCycle);
    } else if (!prior) {
      enqueued = await insertEvent(tx, departure, "deduct", 1);
    } else {
      const restored = await tx.select({ id: inventoryDeductionOutbox.id })
        .from(inventoryDeductionOutbox).where(and(
          eq(inventoryDeductionOutbox.projectItemId, id),
          eq(inventoryDeductionOutbox.eventKind, "revert"),
          eq(inventoryDeductionOutbox.deductCycle, prior.deductCycle),
          eq(inventoryDeductionOutbox.result, "restored"),
          isNotNull(inventoryDeductionOutbox.deliveredAt),
        )).limit(1);
      if (restored.length) {
        enqueued = await insertEvent(tx, departure, "deduct", prior.deductCycle + 1);
      } else {
        // No new event in flag mode. Keep the latest genuine departure private
        // so a later restored response can enqueue it without missing the move.
        await tx.update(inventoryDeductionOutbox).set({ pendingDeparture: departure })
          .where(eq(inventoryDeductionOutbox.id, prior.id));
      }
    }
    return after;
  });
  // Network delivery is always detached and only starts AFTER commit.
  if (enqueued) {
    requestInventoryDeductionWake();
  }
  return updated;
}
