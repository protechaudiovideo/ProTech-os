import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { notifications } from "@shared/schema";
import { items, projectDeductionFlags as flags } from "@shared/schema/inventory";
import { loadPrincipal, type Principal } from "../../access/permissions";
import { notify } from "../../platform/notifications";
import { db } from "../db";

const uuid = z.string().uuid();
const dedupe = (flagId: string) => `inventory:reserved_conflict:${flagId}`;

// This pilot is for one owner only. Widening the general push pilot must not
// turn on reservation notices for everyone in that list.
function pilot() {
  const parsed = uuid.safeParse(process.env.DELIVERY_PUSH_PILOT?.trim());
  return parsed.success ? parsed.data : undefined;
}

function canReview(p: Principal) {
  return p.via === "session" && p.isAdmin && p.access.inventory === "manage" && p.userId === pilot();
}

export async function notifyReservationConflict(flagId: string) {
  const userId = pilot();
  if (!userId) return;
  const owner = await loadPrincipal(db, userId);
  if (!owner || !canReview(owner)) return;
  const [open] = await db.select({ id: flags.id }).from(flags)
    .where(and(eq(flags.id, flagId), eq(flags.kind, "reserved_conflict"), isNull(flags.resolvedAt)));
  if (!open) return;
  await notify(db, {
    userIds: [userId], module: "inventory", kind: "reserved_conflict", category: "other",
    title: "Reserved stock conflict",
    body: "Stock was reserved for another project. No stock was deducted. Review reservations.",
    url: `/inventory/reservations?conflict=${encodeURIComponent(flagId)}`, dedupeKey: dedupe(flagId),
  });
}

// Only annotate the recipient's existing reservation directory. Never return
// raw flag details, project/customer names, or unverified links to jobs.
export async function reservationConflictReview(p: Principal, id: unknown, folderIds: Set<string>) {
  if (!canReview(p) || typeof id !== "string" || !uuid.safeParse(id).success) return null;
  const [flag] = await db.select({
    resolvedAt: flags.resolvedAt,
    candidates: sql<unknown>`${flags.details}->'candidates'`,
  }).from(flags).innerJoin(notifications, and(
    eq(notifications.userId, p.userId), eq(notifications.dedupeKey, dedupe(id)),
    eq(notifications.module, "inventory"), eq(notifications.kind, "reserved_conflict"),
  )).where(and(eq(flags.id, id), eq(flags.kind, "reserved_conflict")));
  if (!flag) return null;
  if (flag.resolvedAt) return { open: false, folderIds: [] };
  const candidates = z.array(z.object({ itemId: z.string() })).safeParse(flag.candidates);
  const matches = candidates.success && candidates.data.length
    ? await db.selectDistinct({ id: items.folderId }).from(items)
      .where(inArray(items.id, candidates.data.map(c => c.itemId)))
    : [];
  return { open: true, folderIds: matches.map(m => m.id).filter(folderId => folderIds.has(folderId)) };
}
