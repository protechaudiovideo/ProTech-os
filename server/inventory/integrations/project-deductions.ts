import { and, asc, desc, eq, or, sql } from "drizzle-orm";
import { db } from "../db";
import {
  items, folders, locations, auditLogs,
  projectInventoryDeductions as deductions, projectItemInventoryLinks as links, projectDeductionFlags as flags,
} from "@shared/schema/inventory";
import type { ProjectDeductionInput } from "@shared/inventory/project-deductions";
import { ProjectEventConflict, recordProjectRevert } from "./project-deduction-flags";
import { FIELD_HISTORY, isFieldHistory } from "../../projects/field-history";
import { restoreProjectDeduction } from "./project-deduction-restores";
import { projectDeductionRevertMode } from "./project-deduction-mode";
import { conflictTitle, mountEvidence } from "./reserved-conflict-presentation";
import { enqueueGavinAlert, wakeGavinAlertSender } from "./gavin-alert-outbox";
import { notifyReservationConflict } from "./reservation-conflict-notice";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Ledger = typeof deductions.$inferSelect;
export class DeductionNotFound extends Error {}

const normalize = (status: string) => status.trim().toLowerCase();
const legacyDeparture = (from: string, to: string) =>
  normalize(from) === "inventory" && ["van", "onsite", "on-site", "installed"].includes(normalize(to));

const ignored = (ledger?: Ledger) => ({
  result: "ignored", reason: "managed_in_projects", stockChanged: false,
  ledger: ledger ?? null, deductCycle: ledger?.deductCycle ?? null,
});
function historicalResponse(row: Ledger) {
  if (row.result === "applied" || row.result === "ignored") {
    return { result: "already_processed", stockChanged: false, ledger: row, deductCycle: row.deductCycle };
  }
  return ignored(row);
}

// Shared with Projects staging and flag resolution, including before a ledger exists.
export async function lockProjectItem(tx: Tx, projectItemId: string, projectId?: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${projectItemId})::bigint)`);
  if (await isFieldHistory(tx, { itemId: projectItemId, projectId }, true))
    throw new ProjectEventConflict(FIELD_HISTORY);
}

export async function reservedConflictBlock(tx: Tx, projectItemId: string, ledger?: Ledger) {
  const [flag] = await tx.select().from(flags).where(and(
    eq(flags.projectItemId, projectItemId), eq(flags.kind, "reserved_conflict"), sql`${flags.resolvedAt} IS NULL`,
  )).for("update");
  return flag ? {
    result: "needs_review" as const, reason: "reserved_conflict_open", flagId: flag.id, flag,
    ledger: ledger ?? null, deductCycle: ledger?.deductCycle ?? null,
  } : undefined;
}

async function lockedLedger(tx: Tx, projectItemId: string) {
  const [row] = await tx.select().from(deductions).where(eq(deductions.projectItemId, projectItemId))
    .orderBy(desc(deductions.deductCycle)).limit(1).for("update");
  // A legacy restore can arrive after the original line was deleted. The
  // recorded project still identifies the list even if the sender omits it.
  if (row?.projectId && await isFieldHistory(tx, { projectId: row.projectId }, true))
    throw new ProjectEventConflict(FIELD_HISTORY);
  return row;
}

// A late status delivery, including one for a deleted line, cannot open a new
// review against a real Projects reservation. Staging checks the current line.
async function managedInProjects(tx: Tx, projectItemId: string) {
  const { rows } = await tx.execute(sql`
    select 1 from projects.items where id = ${projectItemId}
    union all
    select 1 from projects.inventory_deduction_outbox where project_item_id = ${projectItemId}
    limit 1
  `);
  return rows.length > 0;
}

// Standalone legacy senders can still report a conflict with an old project
// folder. Never treat a matching name, barcode or link as authority to pull.
async function reviewLegacyReservation(tx: Tx, input: ProjectDeductionInput, alertQueued: (id: string) => void) {
  const [link] = await tx.select().from(links).where(eq(links.projectItemId, input.projectItemId));
  const predicate = link ? eq(items.id, link.inventoryItemId) : or(
    input.itemName ? sql`LOWER(${items.name}) = LOWER(${input.itemName})` : undefined,
    input.modelPartSku ? eq(items.barcode, input.modelPartSku) : undefined,
  );
  if (!predicate) return ignored();
  const candidates = await tx.select({ item: items, project: folders.name, location: locations.name })
    .from(items).innerJoin(folders, eq(items.folderId, folders.id))
    .innerJoin(locations, eq(folders.locationId, locations.id))
    .where(predicate).orderBy(asc(items.id));
  const reserved = candidates.filter(c => normalize(c.location) === "projects");
  const own = reserved.find(c => input.projectName && normalize(c.project) === normalize(input.projectName));
  if (!reserved.length || (!own && reserved.length !== candidates.length) || (own && own.item.originFolderId !== null)) {
    return ignored();
  }

  const [row] = await tx.insert(deductions).values({
    projectItemId: input.projectItemId, projectId: input.projectId, projectName: input.projectName,
    itemName: input.itemName, modelPartSku: input.modelPartSku, fromStatus: input.fromStatus,
    toStatus: input.toStatus, requestedQty: input.quantity!, actorName: input.actorName, sourceEventId: input.eventId,
    result: "needs_review", reason: own ? "under_review_origin_unknown" : "reserved for another project", attempts: 1,
  }).returning();
  if (!own) {
    const conflicts = reserved.map(({ item, project }) => ({
      itemId: item.id, reservingProjectName: project, quantity: item.quantity, mountEvidence: mountEvidence(item),
    }));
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
    }).returning();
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
  return { result: row.result, ledger: row, deductCycle: row.deductCycle, stockChanged: false };
}

export async function receiveProjectDeduction(input: ProjectDeductionInput) {
  let newFlagId: string | undefined;
  const result = await db.transaction(async tx => {
    await lockProjectItem(tx, input.projectItemId, input.projectId);
    const latest = await lockedLedger(tx, input.projectItemId);
    const blocked = await reservedConflictBlock(tx, input.projectItemId, latest);
    if (blocked) return blocked;
    // Only historical status-based deductions can be returned by status.
    // In particular, a delayed revert must never undo a Staged movement.
    if (input.eventKind === "revert") {
      if (latest?.result === "applied" && !legacyDeparture(latest.fromStatus, latest.toStatus)) return historicalResponse(latest);
      return projectDeductionRevertMode() === "restore"
        ? restoreProjectDeduction(tx, input, latest)
        : recordProjectRevert(tx, input, latest);
    }
    if (latest) return historicalResponse(latest);
    if (input.deductCycle !== 1 || !legacyDeparture(input.fromStatus, input.toStatus)
        || await managedInProjects(tx, input.projectItemId)) return ignored();
    return reviewLegacyReservation(tx, input, id => { newFlagId = id; });
  });
  // Only a newly committed conflict can notify. Retried deliveries never send.
  if (newFlagId) {
    wakeGavinAlertSender();
    await notifyReservationConflict(newFlagId).catch(() => {
      console.error("Could not notify about a reservation conflict");
    });
  }
  return result;
}

// Keep the old retry endpoint available for callers with outstanding requests.
// Reading the outcome cannot execute a pending match or reopen a review.
export async function retryProjectDeduction(projectItemId: string) {
  return db.transaction(async tx => {
    await lockProjectItem(tx, projectItemId);
    const row = await lockedLedger(tx, projectItemId);
    const blocked = await reservedConflictBlock(tx, projectItemId, row);
    if (blocked) return blocked;
    if (!row) throw new DeductionNotFound("No deduction exists for this Projects item.");
    return historicalResponse(row);
  });
}

export async function linkProjectItem(projectItemId: string, inventoryItemId: string, setBy: string, auditUserId: string) {
  return db.transaction(async tx => {
    await lockProjectItem(tx, projectItemId);
    const existing = await lockedLedger(tx, projectItemId);
    const blocked = await reservedConflictBlock(tx, projectItemId, existing);
    if (blocked) return blocked;
    const [target] = await tx.select({ id: items.id, name: items.name }).from(items).where(eq(items.id, inventoryItemId));
    if (!target) throw new DeductionNotFound("Inventory item does not exist.");
    const [previous] = await tx.select().from(links).where(eq(links.projectItemId, projectItemId));
    let link = previous;
    if (previous?.inventoryItemId !== inventoryItemId) {
      [link] = await tx.insert(links).values({ projectItemId, inventoryItemId, setBy })
        .onConflictDoUpdate({ target: links.projectItemId, set: { inventoryItemId, setBy } }).returning();
      await tx.insert(auditLogs).values({
        userId: auditUserId, action: "project_item_link", entityType: "project_item_inventory_link",
        entityId: projectItemId, entityName: target.name,
        beforeValues: { inventoryItemId: previous?.inventoryItemId ?? null },
        afterValues: { projectItemId, inventoryItemId, stockChanged: false },
      });
    }
    return { result: "linked", stockChanged: false, ledger: existing ?? null, link };
  });
}
