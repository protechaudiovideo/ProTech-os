import { and, eq, isNull, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { z } from "zod";
import { timeEntries, users, type TimeEntry } from "@shared/schema/timeclock";
import type { Db } from "../db";
import { badRequest, conflict, forbidden } from "../lib/http";
import { db } from "./db";
import { accountLink, rosterActive } from "./worker-roster";

// Lock the worker before the punch. This also serializes the empty case,
// when two check-ins would otherwise both see no active entry. A switch
// closes and replaces the old entry in one transaction under this lock.
export async function lockActivePunch(tx: Db, userId: string) {
  const worker = await tx.execute(sql`select ${users.id} from ${users}
    left join core.users as linked_account on ${accountLink}
    where ${users.id} = ${userId} and ${rosterActive} for no key update of users`);
  if (!worker.rowCount) throw forbidden("Worker is unavailable.");
  const entries = await tx.select().from(timeEntries)
    .where(and(eq(timeEntries.userId, userId), isNull(timeEntries.clockOutTime)))
    .limit(2).for("update");
  if (entries.length > 1) throw conflict("More than one shift is open. Review the timesheet first.");
  return entries[0];
}

// Keep the established MCP snapshot format and field order. Use the same
// row for the preview and snapshot, then compare again while locked.
export function entrySnapshot(entry: TimeEntry) {
  const { clockInTime, clockOutTime, breakMinutes, breakStartTime, locationType, projectId, notes, address } = entry;
  return JSON.stringify({ clockInTime, clockOutTime, breakMinutes, breakStartTime, locationType, projectId, notes, address });
}

// The editor may stay open for minutes before the save request starts.
// Send a short version of the row, without repeating its notes or address.
export function reportVersion(entry: TimeEntry) {
  return createHash("sha256").update(JSON.stringify([entry.id, entry.userId, entrySnapshot(entry)])).digest("hex");
}

export function checkReportVersion(entry: TimeEntry, viewed: unknown) {
  // Keep earlier app builds that did not send this field working. Both paths
  // still compare the record under the write lock in time-change-audit.
  if (viewed !== undefined && viewed !== reportVersion(entry)) {
    throw conflict("Time entry changed. Reopen it to check the latest times.");
  }
}

const breakAction = z.object({
  currentEntryId: z.string().trim().min(1).max(128).optional(),
  expectedBreakStartTime: z.string().datetime({ offset: true }).optional(),
}).strict();

export async function changeBreak(userId: string, action: "start" | "end", body: unknown) {
  // Older installed clients sent no body. New clients identify the viewed
  // entry and, on return, the exact break even if a second one has begun.
  const parsed = breakAction.safeParse(body ?? {});
  if (!parsed.success || (action === "start" && parsed.data.expectedBreakStartTime)) {
    throw badRequest("Check your current shift and break.");
  }
  const { currentEntryId, expectedBreakStartTime } = parsed.data;
  return db.transaction(async tx => {
    const active = await lockActivePunch(tx, userId);
    if ((currentEntryId && currentEntryId !== active?.id) ||
        (expectedBreakStartTime && Date.parse(expectedBreakStartTime) !== active?.breakStartTime?.getTime())) {
      throw conflict("Activity or break changed. Check your current shift.");
    }
    if (!active) throw badRequest("Not currently clocked in");
    const began = active.breakStartTime;
    if (action === "start" && began) throw badRequest("Already on break");
    if (action === "end" && !began) throw badRequest("Not currently on break");
    const now = new Date();
    const [updated] = await tx.update(timeEntries).set(began ? {
      breakStartTime: null,
      breakMinutes: (active.breakMinutes ?? 0) + Math.max(0, Math.floor((now.getTime() - began.getTime()) / 60000)),
    } : { breakStartTime: now }).where(eq(timeEntries.id, active.id)).returning();
    return updated;
  });
}
