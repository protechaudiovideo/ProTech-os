import { and, asc, desc, eq, or, sql } from "drizzle-orm";
import { db } from "../db";
import {
  items, folders, locations, auditLogs,
  projectInventoryDeductions as deductions, projectItemInventoryLinks as links, projectDeductionFlags as flags,
} from "@shared/schema/inventory";
import type { ProjectDeductionInput } from "@shared/inventory/project-deductions";
import { recordProjectRevert } from "./project-deduction-flags";
import { restoreProjectDeduction } from "./project-deduction-restores";
import { projectDeductionRevertMode, type ProjectDeductionRevertMode } from "./project-deduction-mode";
import { conflictTitle, mountEvidence, type MountEvidence } from "./reserved-conflict-presentation";
import { enqueueGavinAlert, wakeGavinAlertSender } from "./gavin-alert-outbox";
import { notifyReservationConflict } from "./reservation-conflict-notice";

// ProTech OS: the tables live in the "inventory" schema, and Drizzle writes FOR UPDATE OF "inventory"."items",
// which Postgres refuses ("FOR UPDATE must specify unqualified relation names"). Lock by the bare name instead;
// the row locks are the same as in the Replit app.
const lockedItems = sql.identifier("items") as unknown as typeof items;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Ledger = typeof deductions.$inferSelect;
type Item = typeof items.$inferSelect;
type AlertQueued = (flagId: string) => void;

async function deductionTransaction<T>(work: (tx: Tx, alertQueued: AlertQueued) => Promise<T>) {
  let newFlagId: string | undefined;
  const result = await db.transaction(tx => work(tx, id => { newFlagId = id; }));
  // Only the transaction that inserted a new flag can notify. Replaying a
  // deduction or draining the legacy outbox must never push historical flags.
  if (newFlagId) {
    wakeGavinAlertSender();
    await notifyReservationConflict(newFlagId).catch(() => {
      // A committed deduction must not look like a failed request to Projects.
      console.error("Could not notify about a reservation conflict");
    });
  }
  return result;
}

export class DeductionNotFound extends Error {}

const terminal = (row: Ledger) => row.result === "applied" || row.result === "ignored";
const normalize = (status: string) => status.trim().toLowerCase();
const eligible = (from: string, to: string) =>
  normalize(from) === "inventory" && ["van", "onsite", "on-site", "installed"].includes(normalize(to));
const response = (row: Ledger, result: string = row.result) => ({ result, ledger: row, deductCycle: row.deductCycle });

// Also serializes link/retry calls before a ledger row exists. Hash collisions
// only serialize unrelated work; lifetime deduplication uses the UNIQUE key.
export async function lockProjectItem(tx: Tx, projectItemId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${projectItemId})::bigint)`);
}

// All callers hold the same per-line advisory lock used by flag resolution.
export async function reservedConflictBlock(tx: Tx, projectItemId: string, ledger?: Ledger) {
  const [flag] = await tx.select().from(flags).where(and(
    eq(flags.projectItemId, projectItemId), eq(flags.kind, "reserved_conflict"), sql`${flags.resolvedAt} IS NULL`,
  )).for("update");
  return flag ? {
    result: "needs_review" as const, reason: "reserved_conflict_open", flagId: flag.id, flag,
    ledger: ledger ?? null, deductCycle: ledger?.deductCycle ?? null,
  } : undefined;
}

async function lockedLedger(tx: Tx, projectItemId: string, cycle?: number) {
  const [row] = await tx.select().from(deductions)
    .where(and(eq(deductions.projectItemId, projectItemId), cycle === undefined ? undefined : eq(deductions.deductCycle, cycle)))
    .orderBy(desc(deductions.deductCycle)).limit(1).for("update");
  return row;
}

async function cycleAllowed(tx: Tx, projectItemId: string, cycle: number, mode: ProjectDeductionRevertMode) {
  if (cycle === 1) return true;
  if (mode !== "restore") return false;
  const previous = await lockedLedger(tx, projectItemId, cycle - 1);
  return !!previous && previous.result === "applied" && previous.restoredAt !== null;
}
const cycleRejected = (row: Ledger | undefined, cycle: number) =>
  ({ result: "ignored", reason: "cycle_not_allowed", deductCycle: cycle, ledger: row ?? null });

type ReservedConflict = { itemId: string; reservingProjectName: string; quantity: number | null; mountEvidence: MountEvidence };
type Match = { item?: Item; reason: string; reserved?: boolean; locationType?: string; review?: boolean; conflicts?: ReservedConflict[] };
const reservedConflict = (conflicts: ReservedConflict[]): Match => ({
  reason: "reserved for another project", review: true, conflicts,
});
async function matchingItem(tx: Tx, row: Ledger): Promise<Match> {
  if (row.deductCycle > 1) {
    const previous = await lockedLedger(tx, row.projectItemId, row.deductCycle - 1);
    if (previous?.inventoryItemId) {
      const [target] = await tx.select({
        item: items, locationType: locations.type, locationName: locations.name, folderName: folders.name,
      }).from(items).innerJoin(folders, eq(items.folderId, folders.id))
        .innerJoin(locations, eq(folders.locationId, locations.id))
        .where(eq(items.id, previous.inventoryItemId)).for("update", { of: lockedItems });
      if (target) {
        const reserved = normalize(target.locationName) === "projects";
        if (reserved && (!row.projectName || normalize(target.folderName) !== normalize(row.projectName))) {
          return reservedConflict([{ itemId: target.item.id, reservingProjectName: target.folderName, quantity: target.item.quantity, mountEvidence: mountEvidence(target.item) }]);
        }
        // Prefer the previous cycle's exact item, but retain every unit/location
        // safety check below: never fall back from van or packout stock.
        return { item: target.item, locationType: target.locationType, reserved, reason: "previous_cycle_item" };
      }
    }
  }
  const matches = [];
  if (row.itemName) matches.push(sql`LOWER(${items.name}) = LOWER(${row.itemName})`);
  if (row.modelPartSku) matches.push(eq(items.barcode, row.modelPartSku));
  const predicate = or(...matches);
  const selectCandidates = (reserved: boolean) => tx.select({ item: items, locationType: locations.type }).from(items)
    .innerJoin(folders, eq(items.folderId, folders.id))
    .innerJoin(locations, eq(folders.locationId, locations.id))
    .where(and(predicate, reserved
      ? and(sql`LOWER(${locations.name}) = 'projects'`, sql`LOWER(${folders.name}) = LOWER(${row.projectName})`)
      : sql`LOWER(${locations.name}) <> 'projects'`))
    .orderBy(asc(items.id)).for("update", { of: lockedItems });

  const reserved = row.projectName && predicate ? await selectCandidates(true) : [];
  if (reserved.length === 1) return { ...reserved[0], reserved: true, reason: "reserved_project_copy" };
  if (reserved.length > 1) {
    return { reason: `Ambiguous reserved project copies; candidates: ${JSON.stringify(reserved.map(r => r.item.id))}` };
  }
  const [link] = await tx.select().from(links).where(eq(links.projectItemId, row.projectItemId));
  if (link) {
    const [target] = await tx.select({ item: items, locationType: locations.type }).from(items)
      .innerJoin(folders, eq(items.folderId, folders.id))
      .innerJoin(locations, eq(folders.locationId, locations.id))
      .where(eq(items.id, link.inventoryItemId)).for("update", { of: lockedItems });
    // Explicitly linking another project's reserved stock is not an escape
    // from project isolation. The correct reserved copy was checked above.
    if (target) {
      const [context] = await tx.select({ locationName: locations.name, folderName: folders.name }).from(folders)
        .innerJoin(locations, eq(folders.locationId, locations.id)).where(eq(folders.id, target.item.folderId));
      if (normalize(context.locationName) === "projects") {
        if (row.projectName && normalize(context.folderName) === normalize(row.projectName)) {
          return { ...target, reserved: true, reason: "explicit_link" };
        }
        return reservedConflict([{ itemId: target.item.id, reservingProjectName: context.folderName, quantity: target.item.quantity, mountEvidence: mountEvidence(target.item) }]);
      }
      return { ...target, reason: "explicit_link" };
    }
    return { reason: `Explicit link target missing; candidates: [${link.inventoryItemId}]` };
  }
  if (!predicate) return { reason: "No name or modelPartSku supplied; candidates: []" };
  const outside = await selectCandidates(false);
  const hasWarehouse = outside.some(r => r.locationType === "warehouse");
  const hasMobileStock = outside.some(r => r.locationType === "van" || r.locationType === "packout");
  if (hasWarehouse && hasMobileStock) return { reason: "van_vs_warehouse", review: true };
  if (outside.length === 1) return { ...outside[0], reason: "unique_external_match" };
  if (!outside.length) {
    const otherReserved = await tx.select({ item: items, projectName: folders.name }).from(items)
      .innerJoin(folders, eq(items.folderId, folders.id))
      .innerJoin(locations, eq(folders.locationId, locations.id))
      .where(and(predicate, sql`LOWER(TRIM(${locations.name})) = 'projects'`,
        row.projectName ? sql`LOWER(TRIM(${folders.name})) <> LOWER(TRIM(${row.projectName}))` : undefined))
      .orderBy(asc(items.id)).for("update", { of: lockedItems });
    if (otherReserved.length) return reservedConflict(otherReserved.map(({ item, projectName }) => ({
      itemId: item.id, reservingProjectName: projectName, quantity: item.quantity, mountEvidence: mountEvidence(item),
    })));
  }
  return { reason: `${outside.length ? "Ambiguous external match" : "No matching item"}; candidates: ${JSON.stringify(outside.map(r => r.item.id))}` };
}

async function attempt(tx: Tx, row: Ledger, alertQueued: AlertQueued, occurredAt?: string, auditUserId?: string,
  mode: ProjectDeductionRevertMode = projectDeductionRevertMode()) {
  if (!await cycleAllowed(tx, row.projectItemId, row.deductCycle, mode)) return cycleRejected(row, row.deductCycle);
  if (terminal(row)) return response(row, "already_processed");
  const tracked=await tx.execute(sql`select 1 from purchasing.room_requirements r join purchasing.custody c on c.requirement_id=r.id
    where r.item_id=${row.projectItemId} and r.archived_at is null and c.inventory_id is not null
      and c.state not in ('released','restocked') limit 1`);
  if (tracked.rows.length) {
    const [updated]=await tx.update(deductions).set({result:'needs_review',reason:'room_custody: verify the existing warehouse pull before deducting again',
      attempts:row.attempts+1,updatedAt:new Date()}).where(eq(deductions.id,row.id)).returning();
    return response(updated!);
  }
  const { item, reason, locationType, reserved, review, conflicts } = await matchingItem(tx, row);
  const next: Partial<typeof deductions.$inferInsert> = {
    attempts: row.attempts + 1, updatedAt: new Date(),
    inventoryItemId: item?.id ?? null, qtyBefore: item?.quantity ?? null,
    qtyAfter: item?.quantity ?? null, result: review ? "needs_review" : "needs_match", reason,
  };
  if (item) {
    const qty = item.quantity;
    const [holds]=(await tx.execute<{quantity:number}>(sql`select coalesce(sum(quantity),0)::int as quantity
      from purchasing.custody where inventory_id=${item.id} and state='reserved'`)).rows;
    if (holds?.quantity && row.requestedQty > (qty ?? 0)-holds.quantity) {
      next.result='needs_review'; next.reason='room_custody: stock held for a room';
    } else if (reserved && item.originFolderId === null) {
      next.result = "needs_review"; next.reason = "under_review_origin_unknown";
    } else if (item.category === "wire" || item.wireLengthFt !== null || item.lowStockLengthFt !== null) {
      next.result = "needs_match"; next.reason = "non_each_unit";
    } else if (!reserved && locationType !== "warehouse") {
      next.result = "needs_review";
      next.reason = locationType === "packout" ? "packout_stock" : locationType === "van" ? "van_stock" : "unsupported_location_type";
    } else if (item.category === "consumable" && item.sundryTrackingMode !== "quantity") {
      next.result = "needs_review"; next.reason = "status_tracked_sundry: quantity deduction is not supported";
    } else if (typeof qty !== "number" || !Number.isSafeInteger(qty) || qty < 0) {
      next.result = "needs_review"; next.reason = "invalid_on_hand_quantity";
    } else if (row.requestedQty > qty) {
      next.result = "needs_review"; next.reason = `insufficient: requested ${row.requestedQty}, on hand ${qty}`;
    } else {
      const after = qty - row.requestedQty;
      await tx.update(items).set({ quantity: after, updatedAt: new Date() }).where(eq(items.id, item.id));
      next.result = "applied"; next.reason = reason; next.qtyAfter = after;
      await tx.insert(auditLogs).values({
        ...(auditUserId ? { userId: auditUserId } : {}),
        action: "project_deduction", entityType: "item", entityId: item.id,
        entityName: item.name, locationPath: `Projects > ${row.projectName}`,
        beforeValues: { quantity: qty },
        afterValues: {
          quantity: after, requestedQty: row.requestedQty,
          projectItemId: row.projectItemId, projectId: row.projectId,
          projectName: row.projectName, actorName: row.actorName,
          eventId: row.sourceEventId, ...(occurredAt ? { occurredAt } : {}),
          ledgerId: row.id, deductCycle: row.deductCycle,
        },
      });
    }
  }
  const [updated] = await tx.update(deductions).set(next).where(eq(deductions.id, row.id)).returning();
  if (conflicts?.length) {
    const existing = await tx.select().from(flags).where(and(
      eq(flags.projectItemId, row.projectItemId), eq(flags.kind, "reserved_conflict"), sql`${flags.resolvedAt} IS NULL`,
    )).for("update");
    if (!existing.length) {
      const title = conflictTitle(conflicts.map(conflict => conflict.mountEvidence));
      const [flag] = await tx.insert(flags).values({
        projectItemId: row.projectItemId, kind: "reserved_conflict", ledgerId: row.id,
        sourceEventId: `reserved_conflict:${row.id}`,
        fromStatus: row.fromStatus, toStatus: row.toStatus, actorName: row.actorName,
        details: {
          ...conflicts[0], candidates: conflicts, requestingProject: row.projectName,
          title,
          description: conflicts.map(conflict => `reserved for ${conflict.reservingProjectName}`).join("; "),
          projectId: row.projectId, projectName: row.projectName, projectItemId: row.projectItemId,
          itemName: row.itemName, requestedQuantity: row.requestedQty, eventId: row.sourceEventId,
          stockChanged: false,
        },
      }).onConflictDoNothing().returning();
      if (flag) {
        await tx.insert(auditLogs).values({
          action: "project_deduction_reserved_conflict", entityType: "project_deduction_flag",
          entityId: flag.id, entityName: row.itemName, afterValues: {
            flagId: flag.id, ledgerId: row.id, projectId: row.projectId, projectName: row.projectName,
            projectItemId: row.projectItemId, eventId: row.sourceEventId, stockChanged: false,
          },
        });
        if (await enqueueGavinAlert(tx, {
          flagId: flag.id, projectName: row.projectName, itemName: row.itemName,
          reservingProjectName: conflicts[0].reservingProjectName, flagTitle: title,
        })) alertQueued(flag.id);
      }
    }
  }
  return response(updated);
}

export async function receiveProjectDeduction(input: ProjectDeductionInput) {
  const mode = projectDeductionRevertMode();
  return deductionTransaction(async (tx, alertQueued) => {
    await lockProjectItem(tx, input.projectItemId);
    const latest = await lockedLedger(tx, input.projectItemId);
    const blocked = await reservedConflictBlock(tx, input.projectItemId, latest);
    if (blocked) return blocked;
    if (input.eventKind === "revert") {
      return mode === "restore" ? restoreProjectDeduction(tx, input, latest) : recordProjectRevert(tx, input, latest);
    }
    if (!await cycleAllowed(tx, input.projectItemId, input.deductCycle, mode)) return cycleRejected(latest, input.deductCycle);
    const isEligible = eligible(input.fromStatus, input.toStatus);
    const inserted = await tx.insert(deductions).values({
      deductCycle: input.deductCycle,
      projectItemId: input.projectItemId, projectId: input.projectId, projectName: input.projectName,
      itemName: input.itemName, modelPartSku: input.modelPartSku,
      fromStatus: input.fromStatus, toStatus: input.toStatus, requestedQty: input.quantity!,
      actorName: input.actorName, sourceEventId: input.eventId,
      result: isEligible ? "needs_match" : "ignored",
      reason: isEligible ? "" : "ignored_transition: only Inventory to Van, Onsite, On-Site or Installed deducts",
      attempts: isEligible ? 0 : 1,
    }).onConflictDoNothing({ target: [deductions.projectItemId, deductions.deductCycle] }).returning({ id: deductions.id });
    const row = await lockedLedger(tx, input.projectItemId, input.deductCycle);
    if (!inserted.length && terminal(row)) return response(row, "already_processed");
    // An unrelated transition must not erase or execute a pending deduction.
    if (!isEligible) return response(row, "ignored");
    // The first request's quantity/identity remains canonical on every retry.
    return attempt(tx, row, alertQueued, input.occurredAt, undefined, mode);
  });
}

export async function retryProjectDeduction(projectItemId: string, auditUserId?: string) {
  const mode = projectDeductionRevertMode();
  return deductionTransaction(async (tx, alertQueued) => {
    await lockProjectItem(tx, projectItemId);
    const row = await lockedLedger(tx, projectItemId);
    const blocked = await reservedConflictBlock(tx, projectItemId, row);
    if (blocked) return blocked;
    if (!row) throw new DeductionNotFound("No deduction exists for this Projects item.");
    return attempt(tx, row, alertQueued, undefined, auditUserId, mode);
  });
}

export async function linkProjectItem(projectItemId: string, inventoryItemId: string, setBy: string, auditUserId?: string) {
  const mode = projectDeductionRevertMode();
  return deductionTransaction(async (tx, alertQueued) => {
    await lockProjectItem(tx, projectItemId);
    const existing = await lockedLedger(tx, projectItemId);
    const blocked = await reservedConflictBlock(tx, projectItemId, existing);
    if (blocked) return blocked;
    const [target] = await tx.select({ id: items.id }).from(items).where(eq(items.id, inventoryItemId));
    if (!target) throw new DeductionNotFound("Inventory item does not exist.");
    await tx.insert(links).values({ projectItemId, inventoryItemId, setBy })
      .onConflictDoUpdate({ target: links.projectItemId, set: { inventoryItemId, setBy } });
    const [link] = await tx.select().from(links).where(eq(links.projectItemId, projectItemId));
    const row = await lockedLedger(tx, projectItemId);
    return { ...(row ? await attempt(tx, row, alertQueued, undefined, auditUserId, mode) : { result: "linked", ledger: null }), link };
  });
}
