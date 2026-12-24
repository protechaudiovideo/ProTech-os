import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import type { Request } from 'express';
import { custodyEvents, requirements } from '@shared/schema/fulfillment';
import type { FieldVisitRow } from '@shared/schema/field-visits';
import { currentPrincipal } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { kickoffProof } from '../lifecycle/kickoff';
import type { Sources } from '../lifecycle/visit-sources';
import { getBusinessRules } from '../rules/store';
import { loadJobs } from './context';
import { connected, loadMaterials, lockItem, materialBasis, norm } from './fulfillment-data';
import { isAllowance } from './shortage';

// Called under the job visit lock. A visit author can derive the first plan
// only. All changes to warehouse records still require inventory permissions.
export async function allocateVisitMaterials(
  tx: Db,
  req: Request,
  visit: FieldVisitRow,
  previous: FieldVisitRow[],
  sources: Sources,
) {
  const candidates = visit.plan.materials.filter(
    ({ itemId, quantity }) =>
      sources.items.some((i) => i.id === itemId && i.quantity === quantity) &&
      sources.rooms.filter((r) => r.items.some((i) => i.id === itemId)).length === 1 &&
      !previous.some((v) => !v.cancelledAt && v.id !== visit.id && v.plan.materials.some((l) => l.itemId === itemId)),
  );
  if (!candidates.length || !(await connected(tx))) return;
  const ids = candidates.map((c) => c.itemId).sort();
  for (const id of ids) await lockItem(tx, id);
  // An archived allocation is a deliberate warehouse decision too.
  const existing = await tx
    .select({ id: requirements.itemId })
    .from(requirements)
    .where(inArray(requirements.itemId, ids));
  const remaining = ids.filter((id) => !existing.some((row) => row.id === id));
  if (!remaining.length) return;
  const materials = await loadMaterials(tx, { itemIds: remaining }, true);
  const jobs = await loadJobs(tx, [...new Set(materials.map((m) => m.projectId))]);
  const review = await kickoffProof(tx, visit.jobId);
  const rules = await getBusinessRules(tx);
  const actor = currentPrincipal(req);
  for (const m of materials) {
    const job = jobs.find((j) => j.projectId === m.projectId);
    if (
      !job?.active ||
      !job.accepted ||
      job.customerConflict ||
      job.coreProjectId !== visit.jobId ||
      m.jobId !== visit.jobId ||
      !norm(m.room) ||
      norm(m.room) !== norm(visit.room) ||
      m.quantity !== candidates.find((c) => c.itemId === m.itemId)?.quantity ||
      m.status === 'returned' ||
      norm(m.installed) === 'yes' ||
      isAllowance(m.item, rules) ||
      m.item.startsWith('[Add ')
    )
      continue;
    const basis = materialBasis(m, review);
    if (basis.hold || (review && !review.rooms.some((r) => r.key === visit.roomKey && r.itemIds.includes(m.itemId))))
      continue;
    const benchRequired = sources.tests.some((t) =>
      t.itemId ? t.itemId === m.itemId : !t.room || norm(t.room) === norm(m.room),
    );
    const [room] = await tx
      .insert(requirements)
      .values({
        projectId: m.projectId,
        itemId: m.itemId,
        room: visit.room,
        phase: visit.phase,
        visitId: visit.id,
        quantity: m.quantity,
        basis: basis.fingerprint,
        benchRequired,
      })
      .returning();
    const eventId = randomUUID();
    await tx.insert(custodyEvents).values({
      id: eventId,
      itemId: m.itemId,
      requirementId: room!.id,
      action: 'visit_plan',
      actorId: actor.userId,
      actorName: actor.name,
      source: actor.via,
      inputHash: sha256(JSON.stringify([visit.version, m.itemId])),
      snapshot: { room },
    });
    await audit(tx, req, {
      module: 'inventory',
      action: 'custody.visit_plan',
      entity: 'room_requirement',
      entityId: room!.id,
      after: { eventId, visitId: visit.id, itemId: m.itemId, quantity: m.quantity },
    });
  }
}
