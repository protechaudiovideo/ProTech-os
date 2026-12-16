import { and, desc, eq, inArray, isNull, isNotNull, or, sql } from "drizzle-orm";
import { db } from "../db";
import { projectDeductionFlags as flags, projectInventoryDeductions, auditLogs, items } from "@shared/schema/inventory";
import { conflictTitle, mountEvidence } from "./reserved-conflict-presentation";
import type { ProjectDeductionInput, deductionFlagListSchema } from "@shared/inventory/project-deductions";
import type { z } from "zod";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Ledger = typeof projectInventoryDeductions.$inferSelect;
export class ProjectFlagNotFound extends Error {}
export class ProjectEventConflict extends Error {}
const normalized = (value: string) => value.trim().toLowerCase();

// Called inside the receiver's transaction and per-project-item lock. Reverts
// never insert/update a deduction ledger or change any inventory quantity.
export async function recordProjectRevert(tx: Tx, input: ProjectDeductionInput, ledger?: Ledger, reason?: string) {
  if (normalized(input.toStatus) !== "inventory") {
    return { result: "ignored", ledger: ledger ?? null, flag: null };
  }
  if (!ledger || ledger.result !== "applied") {
    return { result: "ignored_no_deduction", ledger: ledger ?? null, flag: null };
  }
  // Separate two-int advisory-lock namespace from the receiver's project-item
  // lock. This also serializes event IDs reused across different items.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(704191, hashtext(${input.eventId}))`);
  const findEventFlag = async () => (await tx.select().from(flags).where(or(
    eq(flags.sourceEventId, input.eventId),
    sql`(${flags.details}::jsonb->'coalescedEventIds') ? ${input.eventId}`,
  )).for("update"))[0];
  const existingEvent = await findEventFlag();
  if (existingEvent) {
    if (existingEvent.projectItemId !== input.projectItemId) {
      throw new ProjectEventConflict("eventId already belongs to a different Projects item.");
    }
    // Check event history BEFORE open flags: a replay of a closed flag must
    // never create a new flag or get attached to a later open lifecycle.
    return { result: "already_flagged", ledger: ledger ?? null, flag: existingEvent, replayed: true };
  }
  const findOpenFlag = async () => (await tx.select().from(flags).where(and(
    eq(flags.projectItemId, input.projectItemId), eq(flags.kind, "revert"), isNull(flags.resolvedAt),
  )).for("update"))[0];
  const coalesce = async (flag: typeof flags.$inferSelect) => {
    const prior = Array.isArray(flag.details.coalescedEventIds) ? flag.details.coalescedEventIds : [];
    // Remember suppressed event IDs on the SAME row. No additional flag or
    // audit is inserted, and even these events cannot reopen it after resolve.
    const [updated] = await tx.update(flags).set({
      details: { ...flag.details, coalescedEventIds: [...prior, input.eventId] },
    }).where(eq(flags.id, flag.id)).returning();
    return { result: "already_flagged", ledger, flag: updated, replayed: false };
  };
  const open = await findOpenFlag();
  if (open) return coalesce(open);
  const projectId = input.projectId || ledger?.projectId || "";
  const projectName = input.projectName || ledger?.projectName || "";
  const [created] = await tx.insert(flags).values({
    projectItemId: input.projectItemId, kind: "revert", ledgerId: ledger?.id ?? null,
    sourceEventId: input.eventId, fromStatus: input.fromStatus, toStatus: input.toStatus,
    actorName: input.actorName,
    details: {
      projectId, projectName, itemName: input.itemName || ledger?.itemName || "",
      modelPartSku: input.modelPartSku, quantity: input.quantity ?? null,
      occurredAt: input.occurredAt ?? null, stockRestored: false,
      ...(reason ? { reason, deductCycle: ledger.deductCycle } : {}),
    },
  // Catch both source-event uniqueness and the DB-enforced one-open index.
  }).onConflictDoNothing().returning();
  const flag = created ?? await findEventFlag();
  if (!flag) {
    const concurrentlyOpened = await findOpenFlag();
    if (concurrentlyOpened) return coalesce(concurrentlyOpened);
    throw new Error("Concurrent flag transition; retry the same event safely.");
  }
  if (flag.projectItemId !== input.projectItemId) throw new ProjectEventConflict("eventId already belongs to a different Projects item.");
  if (created) {
    await tx.insert(auditLogs).values({
      action: "project_deduction_revert_flag", entityType: "project_deduction_flag",
      entityId: flag.id, entityName: input.itemName || input.projectName,
      beforeValues: { stockRestored: false },
      afterValues: {
        flagId: flag.id, ledgerId: ledger?.id ?? null, projectItemId: input.projectItemId,
        projectId, projectName, actorName: input.actorName,
        eventId: input.eventId, fromStatus: input.fromStatus, toStatus: input.toStatus,
        stockRestored: false,
        ...(reason ? { reason, deductCycle: ledger.deductCycle } : {}),
      },
    });
  }
  return { result: created ? "flagged_for_review" : "already_flagged", ledger, flag, replayed: !created };
}

export async function listProjectDeductionFlags(filters: z.infer<typeof deductionFlagListSchema>) {
  const conditions = [];
  if (filters.projectItemId) conditions.push(eq(flags.projectItemId, filters.projectItemId));
  if (filters.projectId) conditions.push(sql`${flags.details}->>'projectId' = ${filters.projectId}`);
  if (filters.status === "open") conditions.push(isNull(flags.resolvedAt));
  if (filters.status === "resolved") conditions.push(isNotNull(flags.resolvedAt));
  const rows = await db.select().from(flags).where(and(...conditions))
    .orderBy(desc(flags.createdAt), desc(flags.id)).limit(filters.limit).offset(filters.offset);
  return presentProjectDeductionFlags(rows);
}

export async function presentProjectDeductionFlags(rows: typeof flags.$inferSelect[]) {
  const candidateIds = (row: typeof flags.$inferSelect) => {
    const candidates = Array.isArray(row.details.candidates) ? row.details.candidates : [];
    return Array.from(new Set([row.details.itemId, ...candidates.map(candidate =>
      candidate && typeof candidate === "object" && "itemId" in candidate ? candidate.itemId : null,
    )].filter((id): id is string => typeof id === "string")));
  };
  const ids = Array.from(new Set(rows.filter(row => row.kind === "reserved_conflict").flatMap(candidateIds)));
  const candidates = ids.length ? await db.select().from(items).where(inArray(items.id, ids)) : [];
  return rows.map(row => {
    if (row.kind !== "reserved_conflict") return row;
    const title = conflictTitle(candidates.filter(item => candidateIds(row).includes(item.id)).map(mountEvidence));
    const description = typeof row.details.reservingProjectName === "string"
      ? `reserved for ${row.details.reservingProjectName}` : "reserved for another project";
    return { ...row, title, details: { ...row.details, title, description } };
  });
}

export async function resolveProjectDeductionFlag(flagId: string, userId: string) {
  return db.transaction(async tx => {
    const [context] = await tx.select({ projectItemId: flags.projectItemId }).from(flags).where(eq(flags.id, flagId));
    if (!context) throw new ProjectFlagNotFound("Review flag does not exist.");
    // Same lock order as receipt: project item, then flag row. Resolution and
    // the next revert form distinct, serialized flag lifecycles.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${context.projectItemId})::bigint)`);
    const [flag] = await tx.select().from(flags).where(eq(flags.id, flagId)).for("update");
    if (!flag) throw new ProjectFlagNotFound("Review flag does not exist.");
    if (flag.resolvedAt) return { result: "already_resolved", flag };
    const [resolved] = await tx.update(flags).set({ resolvedAt: new Date() }).where(eq(flags.id, flagId)).returning();
    await tx.insert(auditLogs).values({
      userId, action: "project_deduction_flag_resolved", entityType: "project_deduction_flag", entityId: flag.id,
      beforeValues: { resolvedAt: null },
      afterValues: {
        flagId: flag.id, projectItemId: flag.projectItemId, projectId: flag.details.projectId,
        resolvedAt: resolved.resolvedAt!.toISOString(), stockRestored: false,
      },
    });
    return { result: "resolved", flag: resolved };
  });
}
