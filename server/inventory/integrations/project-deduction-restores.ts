import { eq, or, sql } from "drizzle-orm";
import { db } from "../db";
import { items, auditLogs, projectInventoryDeductions as deductions, projectDeductionFlags as flags } from "@shared/schema/inventory";
import type { ProjectDeductionInput } from "@shared/inventory/project-deductions";
import { recordProjectRevert, ProjectEventConflict } from "./project-deduction-flags";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Ledger = typeof deductions.$inferSelect;

// Caller holds the project-item advisory lock and latest ledger FOR UPDATE.
// Inventory changes, audit insertion and the restore claim commit atomically.
export async function restoreProjectDeduction(tx: Tx, input: ProjectDeductionInput, latest?: Ledger) {
  if (input.toStatus.trim().toLowerCase() !== "inventory") {
    return { result: "ignored", ledger: latest ?? null };
  }
  await tx.execute(sql`SELECT pg_advisory_xact_lock(704191, hashtext(${input.eventId}))`);
  const [previousEvent] = await tx.select().from(deductions).where(or(
    eq(deductions.restoreEventId, input.eventId),
    sql`(${deductions.restoreEventIds}::jsonb) ? ${input.eventId}`,
  ));
  if (previousEvent) {
    if (previousEvent.projectItemId !== input.projectItemId) {
      throw new ProjectEventConflict("eventId already belongs to a different Projects item.");
    }
    return { result: "restored_already", deductCycle: previousEvent.deductCycle, ledger: previousEvent };
  }
  if (!latest || latest.result !== "applied") return { result: "ignored_no_deduction", ledger: latest ?? null };

  // A missing-target event already reviewed in an older cycle must not act on
  // a newer cycle, even if a subsequent event successfully restored the old one.
  const [priorFlag] = await tx.select().from(flags).where(or(
    eq(flags.sourceEventId, input.eventId),
    sql`(${flags.details}::jsonb->'coalescedEventIds') ? ${input.eventId}`,
  )).for("update");
  if (priorFlag && priorFlag.projectItemId !== input.projectItemId) {
    throw new ProjectEventConflict("eventId already belongs to a different Projects item.");
  }
  if (priorFlag && priorFlag.ledgerId !== latest.id) {
    return { result: "already_flagged", flag: priorFlag, ledger: latest, deductCycle: latest.deductCycle };
  }
  if (latest.restoredAt) {
    // Receipt metadata only; no inventory, canonical restore fields or audit
    // changes. Remember different concurrent events across subsequent cycles.
    const [updated] = await tx.update(deductions).set({
      restoreEventIds: [...(latest.restoreEventIds ?? []), input.eventId],
    }).where(eq(deductions.id, latest.id)).returning();
    return { result: "restored_already", deductCycle: updated.deductCycle, ledger: updated };
  }
  const [item] = latest.inventoryItemId
    ? await tx.select().from(items).where(eq(items.id, latest.inventoryItemId)).for("update")
    : [];
  const review = async (reason: string) => ({
    ...await recordProjectRevert(tx, input, latest, reason), reason, deductCycle: latest.deductCycle,
  });
  if (!item) return review("restore_target_missing");
  const amount = latest.qtyBefore !== null && latest.qtyAfter !== null ? latest.qtyBefore - latest.qtyAfter : NaN;
  if (!Number.isSafeInteger(amount) || amount <= 0 || typeof item.quantity !== "number" ||
      !Number.isSafeInteger(item.quantity) || item.quantity < 0 || item.quantity + amount > 2_147_483_647) {
    return review("restore_quantity_invalid");
  }
  const after = item.quantity + amount;
  await tx.update(items).set({ quantity: after, updatedAt: new Date() }).where(eq(items.id, item.id));
  const [audit] = await tx.insert(auditLogs).values({
    action: "project_deduction_restore", entityType: "item", entityId: item.id, entityName: item.name,
    beforeValues: { quantity: item.quantity },
    afterValues: {
      quantity: after, restoredQty: amount, ledgerId: latest.id, cycle: latest.deductCycle,
      deductCycle: latest.deductCycle, eventId: input.eventId, actorName: input.actorName,
      projectItemId: input.projectItemId, projectId: latest.projectId, projectName: latest.projectName,
      ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
    },
  }).returning({ id: auditLogs.id });
  const [restored] = await tx.update(deductions).set({
    restoredQty: amount, restoredAt: new Date(), restoreEventId: input.eventId,
    restoreAuditId: audit.id, restoreEventIds: [input.eventId], updatedAt: new Date(),
  }).where(eq(deductions.id, latest.id)).returning();
  return { result: "restored", deductCycle: restored.deductCycle, ledger: restored };
}
