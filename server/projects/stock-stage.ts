import { randomUUID } from "node:crypto";
import { desc, eq, sql } from "drizzle-orm";
import { users } from "@shared/schema";
import { auditLogs, items as stock, projectInventoryDeductions as ledger } from "@shared/schema/inventory";
import type { Item, InsertItem } from "@shared/schema/projects";
import { countableShelf } from "../inventory/countable-shelf";
import { projectStockAllocations } from "../inventory/availability";
import { conflict } from "../lib/http";
import type { db } from "./db";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const key = (s: string | null | undefined) => s?.trim().toLowerCase();
export const inventorySource = (s: string | null | undefined) => key(s) === "inventory";
const yes = (s: string | null | undefined) => key(s) === "yes";
const review = (message: string) => conflict(message, "stage_stock_review");

// A duplicate is new demand. It must have its own source decision.
export function unreservedCopy<T extends Partial<InsertItem>>(item: T) {
  return inventorySource(item.lastUpdatedStatus1) ? {
    ...item, lastUpdatedStatus1: "Not Ordered", qtyFromLocker: 0,
    inBinReady: "No", installed: "No", qtyStaged: null, qtyInstalled: null,
  } : item;
}

async function lockShelf(tx: Tx, id: string) {
  const [row] = await tx.select().from(stock).where(eq(stock.id, id)).for("update");
  if (!row || row.quantity == null || !Number.isSafeInteger(row.quantity) || row.quantity < 0)
    throw review("Check the original warehouse item and count before changing staging.");
  return { ...row, quantity: row.quantity };
}

// The caller has locked the project item and checked its staging snapshot.
// Shelf movement, audit, ledger and the Projects change share that transaction.
export async function applyStockStage(
  tx: Tx, before: Item, after: Item, change: Partial<InsertItem>, enabled: (tx: Tx) => Promise<boolean>,
) {
  const wasSource = inventorySource(before.lastUpdatedStatus1);
  const source = inventorySource(after.lastUpdatedStatus1);
  const staged = yes(after.inBinReady);
  const wasStaged = yes(before.inBinReady);
  const stage = source && staged && !wasStaged;
  const undo = wasSource && source && wasStaged && !staged && key(after.inBinReady) !== "taken";
  const changed = (["qtyFromLocker", "qtyRequired", "modelPartSku", "itemName"] as const)
    .some(field => before[field] !== after[field]);
  if (!source && !wasSource) return;
  if (!wasSource && source && wasStaged && staged)
    throw review("Clear Staged before selecting Inventory for this item.");
  if (!stage && !undo && !changed && source === wasSource) return;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${after.id})::bigint)`);
  const rows = await tx.select().from(ledger).where(eq(ledger.projectItemId, after.id))
    .orderBy(desc(ledger.deductCycle)).for("update");
  const applied = rows.find(r => r.result === "applied" && !r.restoredAt);
  const priorStage = applied?.toStatus === "Staged" ? applied : undefined;
  if (priorStage && changed)
    throw review("Undo staging before changing the stock item or quantity.");
  const lots = (await tx.execute(sql`
    select c.state, c.stock_deducted from purchasing.custody c
    join purchasing.room_requirements r on r.id=c.requirement_id
    where r.item_id=${after.id} and c.inventory_id is not null
      and c.state not in ('released','restocked','returned')`)).rows;
  if (lots.length && (stage || undo || (wasSource && (changed || !source) && lots.some(r => !r.stock_deducted))))
    throw review("Use room staging for this item. Release any room holds there before changing the source.");
  if (!stage && !undo) return;
  // A line staged before cutover has no confirmed quantity to put back.
  if (undo && !priorStage) return;
  if (stage && (await tx.execute(sql`select 1 from inventory.project_deduction_flags
    where project_item_id=${after.id} and resolved_at is null limit 1`)).rows.length)
    throw review("Resolve the inventory review before staging this item.");
  if (stage && applied)
    throw review("This project item has already been deducted. Check its stock history.");
  if (!(await enabled(tx))) throw review("Enable the Projects inventory connection before changing staging.");
  if (yes(before.installed) || yes(after.installed) || (before.qtyInstalled ?? 0) > 0 ||
      (after.qtyInstalled ?? 0) > 0 || key(before.inBinReady) === "taken" || key(after.inBinReady) === "taken")
    throw review("Check the handoff or installed quantity before changing staging.");
  const [project] = (await tx.execute<{ name: string }>(sql`
    select name from projects.projects where id=${after.projectId}
    and lower(trim(coalesce(status,'active'))) not in ('archived','complete','completed') for share`)).rows;
  if (!project) throw review("Only active projects can change staged inventory.");
  const quantity = priorStage?.requestedQty ?? (after.qtyFromLocker || after.qtyRequired || 0);
  if (quantity <= 0 || quantity > (after.qtyRequired ?? 0) ||
      (after.qtyStaged && after.qtyStaged !== quantity))
    throw review("Check the requested quantity and any partial staging before marking the full item staged.");
  const eventId = randomUUID();
  const now = new Date();
  const id = priorStage?.inventoryItemId ?? (await projectStockAllocations(tx)).get(after.id)?.inventoryItemId;
  if (!id) throw review("Verify one matching warehouse item in Inventory before staging.");
  const item = await lockShelf(tx, id);
  if (priorStage) {
    const eligible = (await tx.execute(sql`
      select 1 from inventory.items it join inventory.folders f on f.id=it.folder_id
      join inventory.locations loc on loc.id=f.location_id where it.id=${id}
      and ${countableShelf}`)).rows;
    if (!eligible.length) throw review("The original shelf changed. Check it before undoing staging.");
  } else {
    // A second job could have consumed the last unit while we waited on this row.
    const allocation = (await projectStockAllocations(tx)).get(after.id);
    if (allocation?.inventoryItemId !== id || allocation.quantity !== quantity || item.quantity < quantity)
      throw review("There isn't enough uncommitted stock on this shelf. Check the quantity in Inventory.");
  }

  const [actor] = change.updatedByUserId ? await tx.select({ name: users.name }).from(users)
    .where(eq(users.id, change.updatedByUserId)) : [];
  const actorName = actor?.name ?? "Projects";
  const next = item.quantity + (priorStage ? quantity : -quantity);
  const movement = priorStage ?? (await tx.insert(ledger).values({
    projectId: after.projectId, projectItemId: after.id, projectName: project.name,
    itemName: after.itemName ?? "", modelPartSku: after.modelPartSku ?? "", actorName,
    deductCycle: (rows[0]?.deductCycle ?? 0) + 1, fromStatus: "Inventory", toStatus: "Staged",
    requestedQty: quantity, inventoryItemId: id, qtyBefore: item.quantity, qtyAfter: next,
    result: "applied", reason: "project_staged", sourceEventId: eventId, attempts: 1,
  }).returning())[0]!;
  await tx.update(stock).set({ quantity: next, updatedAt: now }).where(eq(stock.id, id));
  const [audit] = await tx.insert(auditLogs).values({
    userId: change.updatedByUserId, action: priorStage ? "project_deduction_restore" : "project_deduction",
    entityType: "item", entityId: item.id, entityName: item.name, locationPath: `Projects > ${project.name}`,
    beforeValues: { quantity: item.quantity },
    afterValues: { quantity: next, requestedQty: quantity, projectItemId: after.id, projectId: after.projectId,
      projectName: project.name, actorName, eventId, ledgerId: movement.id, deductCycle: movement.deductCycle },
  }).returning({ id: auditLogs.id });
  if (priorStage) await tx.update(ledger).set({
    restoredAt: now, restoredQty: quantity, restoreEventId: eventId,
    restoreEventIds: [eventId], restoreAuditId: audit!.id, updatedAt: now,
  }).where(eq(ledger.id, priorStage.id));
}
