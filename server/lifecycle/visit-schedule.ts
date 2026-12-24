import { and, eq, isNull } from 'drizzle-orm';
import { fieldVisits } from '@shared/schema/field-visits';
import type { Db } from '../db';

// Keep the scheduling adapter independent of readiness. Fulfillment reads it
// to re-evaluate order windows, and My Day uses only the active crew.
export async function visitSchedule(db: Db, jobId: string) {
  const rows = await db
    .select()
    .from(fieldVisits)
    .where(eq(fieldVisits.jobId, jobId))
    .orderBy(fieldVisits.visitDate, fieldVisits.id);
  return rows.map((row) => ({
    visitId: row.id,
    room: row.room,
    phase: row.phase,
    visitDate: row.visitDate,
    materials: row.plan.materials,
    itemIds: row.plan.materials.map((line) => line.itemId),
    cancelled: !!row.cancelledAt,
  }));
}

export async function fieldCrewForDay(db: Db, date: string) {
  const rows = await db
    .select({ jobId: fieldVisits.jobId, crew: fieldVisits.crewUserIds })
    .from(fieldVisits)
    .where(and(eq(fieldVisits.visitDate, date), isNull(fieldVisits.cancelledAt)));
  const byJob = new Map<string, Set<string>>();
  for (const { jobId, crew } of rows) {
    const ids = byJob.get(jobId) ?? new Set<string>();
    for (const id of crew) ids.add(id);
    byJob.set(jobId, ids);
  }
  return [...byJob].map(([jobId, ids]) => ({ jobId, crewUserIds: [...ids].sort() }));
}
