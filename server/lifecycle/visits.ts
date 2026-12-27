import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { runsJobs } from '@shared/lifecycle';
import {
  phaseName,
  type FieldBoard,
  type VisitPlanInput,
  type EvidenceInput,
  type CancelVisit,
} from '@shared/field-visits';
import { fieldEvidence, fieldVisits, type FieldVisitRow } from '@shared/schema/field-visits';
import { currentPrincipal } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { canSeePhotos } from '../photos/service';
import { allocateVisitMaterials } from '../purchasing/visit-allocation';
import { recheckScheduledOrders } from '../purchasing/schedule';
import { jobOr404, localDate } from './store';
import {
  evaluateVisits,
  fieldReader,
  fieldWriter,
  placementAction,
  planner,
  technicalProgress,
  visibleVisit,
} from './visit-checks';
import { keyFor, normalize, photoProof, visitSources, type Sources } from './visit-sources';

async function load(db: Db, jobId: string, p?: Principal, extraPhotos: string[] = [], emptyOK = false) {
  const rows = await db
    .select()
    .from(fieldVisits)
    .where(eq(fieldVisits.jobId, jobId))
    .orderBy(fieldVisits.visitDate, fieldVisits.room, fieldVisits.id);
  if (!rows.length && emptyOK) return null;
  const events = rows.length
    ? await db
        .select()
        .from(fieldEvidence)
        .where(
          inArray(
            fieldEvidence.visitId,
            rows.map((v) => v.id),
          ),
        )
        .orderBy(desc(fieldEvidence.sequence))
    : [];
  const sources = await visitSources(db, jobId, p);
  const photos = await photoProof(db, jobId, [...events.flatMap((e) => e.photos), ...extraPhotos]);
  const results = evaluateVisits(rows, events, sources, photos, p);
  return { rows, events, sources, photos, results };
}

// Dispatch needs only the released job IDs for one worker and date. Use
// the same checks as the field board. A historical pass alone proves nothing.
export async function releasedCrewJobs(db: Db, account: string, day: string): Promise<Set<string>> {
  const candidates = (await db.execute<{ job: string }>(sql`
    select distinct f.job_id as job from core.field_visits f
    where f.visit_date = ${day} and f.cancelled_at is null and ${account}::uuid = any(f.crew_user_ids)
      and exists (select 1 from core.field_evidence e where e.visit_id = f.id and e.revision = f.revision
        and e.check_id = 'dispatch' and e.outcome = 'passed')`)).rows;
  const released = new Set<string>();
  for (const { job } of candidates) {
    const state = await load(db, job, undefined, [], true);
    if (state?.results.some(({ view }, i) => view.dispatched && !view.cancelled && view.visitDate === day &&
        state.rows[i]!.crewUserIds.includes(account))) released.add(job);
  }
  return released;
}

export async function visitBoard(db: Db, jobId: string, p: Principal): Promise<FieldBoard> {
  if (!fieldReader(p)) throw forbidden();
  await jobOr404(db, jobId);
  const { rows, results, sources: s } = (await load(db, jobId, p))!;
  const visits = results.filter((_, i) => visibleVisit(p, rows[i]!)).map((r) => r.view);
  const assigned = new Set(visits.flatMap((v) => [...v.crew.map((c) => c.id), v.manager?.id]));
  return {
    jobId,
    jobName: s.job.name,
    customerId: s.job.customerId,
    address: s.job.address,
    today: localDate(),
    canPlan: planner(p),
    canSeePhotos: canSeePhotos(p),
    visits,
    rooms: runsJobs(p) ? s.rooms : [],
    people: s.crew.filter((c) => runsJobs(p) || assigned.has(c.id)).map(({ id, name }) => ({ id, name })),
  };
}

export async function visitSummary(db: Db, jobId: string, p: Principal, day?: string) {
  if (!fieldReader(p)) return undefined;
  const state = await load(db, jobId, p, [], true);
  return (
    state?.results
      .filter(({ view: v }, i) => visibleVisit(p, state.rows[i]!) && !v.cancelled && (!day || v.visitDate === day))
      .map(({ view: v }) => ({
        visitId: v.id,
        room: v.room,
        phase: v.phase,
        visitDate: v.visitDate,
        goal: v.plan.goal,
        canDispatch: v.canDispatch,
        dispatched: v.dispatched,
        done: v.done,
        blockers: v.blockers,
        next: v.next,
      })) ?? []
  );
}

export async function fieldProgress(db: Db, jobId: string) {
  const state = await load(db, jobId, undefined, [], true);
  return state
    ? technicalProgress(
        state.results.map((v) => v.view),
        state.sources,
      )
    : null;
}

// Read-only Today source. Each unresolved result keeps its own return owner
// and date. Later proof removes the action automatically.
export async function visitQueue(db: Db, userId: string, admin: boolean) {
  const candidates = await db
    .selectDistinct({ id: fieldVisits.jobId })
    .from(fieldVisits)
    .where(
      and(
        isNull(fieldVisits.cancelledAt),
        admin
          ? undefined
          : sql`(${fieldVisits.managerId}=${userId}
      or ${userId}::uuid=any(${fieldVisits.crewUserIds}) or exists(select from core.field_evidence e where
        e.visit_id=${fieldVisits.id} and e.owner_id=${userId}))`,
      ),
    );
  const queue: {
    jobId: string;
    jobName: string;
    visitId: string;
    issueId: string;
    action: string;
    owner: string;
    dueDate: string | null;
    href: string;
  }[] = [];
  for (const { id } of candidates) {
    const state = await load(db, id, undefined, [], true);
    if (!state) continue;
    for (const { view: v } of state.results) {
      if (!v.next) continue;
      const open = v.checks.flatMap((c) =>
        c.proof && !c.passed
          ? [{ issueId: c.id, owner: c.proof.owner, dueDate: c.proof.dueDate, action: c.label + ' · ' + c.proof.note }]
          : [],
      );
      // A crew return cannot replace the PM's outstanding wall-close decision.
      if (open.length && v.approved && v.checks.some((c) => c.id === 'placement' && !c.passed && !c.proof))
        open.push({ issueId: 'placement', owner: v.manager, dueDate: v.visitDate, action: placementAction });
      for (const n of open.length ? open : [{ ...v.next, issueId: 'next' }]) {
        if (!admin && n.owner?.id !== userId) continue;
        queue.push({
          jobId: id,
          jobName: state.sources.job.name,
          visitId: v.id,
          issueId: v.id + '-' + n.issueId,
          action: v.room + ' · ' + n.action,
          owner: n.owner?.name ?? 'Assign a project manager',
          dueDate: n.dueDate,
          href: '/projects/' + id + '?tab=readiness&visit=' + v.id,
        });
      }
    }
  }
  return queue.sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
}

type Update =
  | { kind: 'plan'; data: VisitPlanInput }
  | { kind: 'check'; data: EvidenceInput }
  | { kind: 'cancel'; data: CancelVisit };
type Loaded = NonNullable<Awaited<ReturnType<typeof load>>>;

function validatePlan(input: VisitPlanInput, s: Sources, visits: FieldVisitRow[], prior?: FieldVisitRow) {
  const room = s.rooms.find((r) => r.key === input.roomKey);
  if (!room || room.fingerprint !== input.fingerprint)
    throw conflict('This room changed. Refresh and review its current plan.');
  if (prior && (prior.roomKey !== room.key || prior.phase !== input.phase))
    throw conflict('Keep this visit in its original room and phase. Plan other work separately.');
  const crew = new Set(input.crewUserIds);
  if (crew.size !== input.crewUserIds.length || input.crewUserIds.some((id) => !s.crew.some((c) => c.id === id)))
    throw badRequest('Select active field staff once each.');
  if (
    input.materials.some((line) => !room.items.some((i) => i.id === line.itemId && line.quantity <= i.quantity)) ||
    new Set(input.materials.map((l) => l.itemId)).size !== input.materials.length
  )
    throw badRequest('Check equipment, room and quantities against the current list.');
  if (!input.materials.length && input.noMaterialsReason.length < 3 && input.phase !== 'commissioning')
    throw badRequest('Choose the equipment needed or explain why this step needs none.');
  if (input.phase === 'install' && !input.materials.length) throw badRequest('Select the equipment being installed.');
  if (input.phase === 'prewire' && !input.points.length)
    throw badRequest('List each planned drop, route or concealed location.');
  if (input.openWalls && input.phase !== 'prewire') throw badRequest('Add the open-wall inspection to prewire.');
  if (input.phase === 'pre_drywall') {
    if (
      !visits.some(
        (v) =>
          v.id === input.priorVisitId &&
          v.roomKey === room.key &&
          !v.cancelledAt &&
          v.phase === 'prewire' &&
          v.plan.openWalls &&
          v.visitDate <= input.visitDate,
      )
    )
      throw badRequest('Choose an earlier open-wall prewire visit in this room.');
    if (visits.some((v) => v.id !== prior?.id && !v.cancelledAt && v.plan.priorVisitId === input.priorVisitId))
      throw conflict('A walkthrough is already planned against that inspection.');
  } else if (input.priorVisitId) throw badRequest('Only a pre-drywall walkthrough can link to a prewire visit.');
  if (
    prior &&
    input.phase === 'prewire' &&
    visits.some(
      (v) => v.plan.priorVisitId === prior.id && !v.cancelledAt && (!input.openWalls || v.visitDate < input.visitDate),
    )
  )
    throw conflict('Move or cancel the related pre-drywall walkthrough first.');
  if (input.commission && !['install', 'programming', 'commissioning'].includes(input.phase))
    throw badRequest('Schedule feature testing at installation, programming or commissioning.');
  if (
    new Set(input.points.map(normalize)).size !== input.points.length ||
    new Set(input.extraTests.map(normalize)).size !== input.extraTests.length
  )
    throw badRequest('List each location and test once.');
  if (
    visits.some(
      (v) =>
        v.id !== prior?.id &&
        !v.cancelledAt &&
        v.roomKey === room.key &&
        v.phase === input.phase &&
        v.visitDate === input.visitDate,
    )
  )
    throw conflict('Edit the existing visit for this room, phase and day.');
  return room;
}

function validateCheck(state: Loaded, row: FieldVisitRow, p: Principal, input: EvidenceInput) {
  const { view, bases } = state.results.find((r) => r.view.id === row.id)!;
  const check = view.checks.find((c) => c.id === input.checkId);
  const move = input.checkId === 'location';
  const passed = input.outcome === 'passed';
  if (!view.canReport || !(move || check?.canRecord))
    throw forbidden('Only the assigned person can record this check.');
  if (passed) {
    if (p.via !== 'session' || !check) throw forbidden('Only a signed-in person can attest to completed work.');
    if (view.changed) throw conflict('Reissue the revised plan before confirming this check.');
    if (check.blockers.length) throw conflict(check.blockers[0]!);
    if (input.ownerId || input.dueDate) throw badRequest('Use a pending result for follow-up work.');
    if (check.needs && !input.photos.length) throw badRequest('Attach the required job photo or video.');
    if (check.needs === 'placement' && !input.signer)
      throw badRequest('Identify the signer and attach the signed placement record.');
    if (check.needs === 'video' && !input.photos.some((id) => state.photos.get(id)?.video))
      throw badRequest('Attach the route video.');
    if (
      (check.needs === 'photo' || check.needs === 'placement') &&
      !input.photos.some((id) => state.photos.get(id)?.video === false)
    )
      throw badRequest('Attach a still photo for this check.');
  } else {
    if (check?.kind === 'ack') throw forbidden('Briefing acknowledgment belongs to the signed-in technician.');
    if (!input.ownerId || !input.dueDate) throw badRequest('Assign a return owner and date.');
    if (
      !state.sources.crew.some((c) => c.id === input.ownerId) ||
      ![row.managerId, ...row.crewUserIds].includes(input.ownerId)
    )
      throw badRequest('Assign this to the project manager or an active member of this crew.');
    if ((move || check?.kind === 'pm') && input.ownerId !== row.managerId)
      throw badRequest('Assign this decision to the project manager.');
  }
  if (input.signer && !(passed && check?.needs === 'placement'))
    throw badRequest('A signer belongs only on the signed placement check.');
  if (
    new Set(input.photos).size !== input.photos.length ||
    input.photos.some((id) => state.photos.get(id)?.day !== row.visitDate)
  )
    throw badRequest('Choose distinct photos filed to this job on the day of the visit.');
  for (const event of state.events) {
    if (event.outcome !== 'passed' || !event.photos.some((id) => input.photos.includes(id))) continue;
    if (
      event.visitId !== row.id ||
      event.revision !== row.revision ||
      (event.checkId !== input.checkId &&
        !(event.checkId.endsWith('-video') && input.checkId.endsWith('-video')) &&
        !(event.checkId.endsWith('-wide') && input.checkId.endsWith('-wide')))
    )
      throw conflict('Use fresh evidence for this location and revision.');
  }
  return { label: check?.label ?? 'Location changed', basis: bases.get(input.checkId) ?? row.fingerprint };
}

export async function writeVisit(db: Db, req: Request, jobId: string, change: Update) {
  const p = currentPrincipal(req);
  if (!fieldWriter(p) || (change.kind !== 'check' && !planner(p))) throw forbidden();
  if (change.kind === 'cancel' && p.via !== 'session') throw forbidden('Cancel visits in the signed-in project.');
  const digest = keyFor(jobId, change.kind, change.data);
  if (change.kind === 'check' && change.data.photos.length && !canSeePhotos(p))
    throw forbidden('Photos access is required to attach evidence.');
  const { visitId, requestId, expectedVersion } = change.data;
  const result = await db.transaction(async (tx) => {
    // Serialise plans and proof for this job, including a walkthrough and
    // its prerequisite. Retries read the original result before version checks.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'visits:' + jobId}))`);
    await jobOr404(tx, jobId);
    const [existing] = await tx
      .select()
      .from(fieldEvidence)
      .where(and(eq(fieldEvidence.authorId, p.userId), eq(fieldEvidence.requestId, requestId)));
    if (existing) {
      if (existing.requestDigest !== digest) throw conflict('That request was already used for another change.');
      return { visitId: existing.visitId, evidenceId: existing.id, repeated: true };
    }
    const state = (await load(tx, jobId, p, change.kind === 'check' ? change.data.photos : []))!;
    const old = state.rows.find((v) => v.id === visitId);
    if (visitId && (!old || !visibleVisit(p, old))) throw notFound('No such visit.');
    if (old?.cancelledAt || old?.version !== expectedVersion)
      throw conflict('This visit changed. Refresh before saving.');
    const stamp = { version: randomUUID(), updatedAt: new Date() };
    let current: FieldVisitRow;
    let event: Pick<
      typeof fieldEvidence.$inferInsert,
      'checkId' | 'label' | 'basis' | 'outcome' | 'note' | 'ownerId' | 'dueDate' | 'photos' | 'signer' | 'snapshot'
    >;
    if (change.kind === 'plan') {
      const input = change.data;
      const room = validatePlan(input, state.sources, state.rows, old);
      if (state.events.some((e) => e.checkId === 'location' && e.basis === room.fingerprint))
        throw conflict('Update and review the changed room drawing in kickoff first.');
      const { requestId, visitId, expectedVersion, roomKey, fingerprint, phase, visitDate, crewUserIds, ...plan } =
        input;
      const managerId = room.pmUserId ?? old?.managerId ?? p.userId;
      const revised = !old || old.fingerprint !== fingerprint || !isDeepStrictEqual(plan, old.plan);
      const moved =
        !old || old.visitDate !== visitDate || !isDeepStrictEqual([...old.crewUserIds].sort(), [...crewUserIds].sort());
      const data = {
        jobId,
        propertyId: state.sources.job.propertyId,
        room: room.room,
        roomKey,
        fingerprint,
        phase,
        visitDate,
        crewUserIds,
        managerId,
        plan,
        ...stamp,
        revision: revised ? randomUUID() : old.revision,
        scheduleRevision: moved ? randomUUID() : old.scheduleRevision,
      };
      [current] = old
        ? await tx.update(fieldVisits).set(data).where(eq(fieldVisits.id, old.id)).returning()
        : await tx.insert(fieldVisits).values(data).returning();
      await allocateVisitMaterials(tx, req, current, state.rows, state.sources);
      event = {
        checkId: 'plan',
        label: old ? (revised ? 'Plan revised' : 'Schedule updated') : 'Visit planned',
        basis: fingerprint,
        outcome: 'planned',
        note: visitDate + ' · ' + phaseName[phase] + ' · ' + plan.goal,
        snapshot: { ...data, tests: room.tests, instructions: room.instructions },
      };
    } else {
      if (!old) throw notFound('No such visit.');
      if (change.kind === 'cancel') {
        event = {
          checkId: 'cancel',
          label: 'Visit cancelled',
          basis: old.fingerprint,
          outcome: 'cancelled',
          note: change.data.reason,
        };
      } else {
        const { label, basis } = validateCheck(state, old, p, change.data);
        const { checkId, outcome, note, ownerId, dueDate, photos, signer } = change.data;
        event = {
          checkId,
          outcome,
          note,
          ownerId,
          dueDate,
          photos,
          signer,
          label,
          basis,
          snapshot: { visitDate: old.visitDate },
        };
      }
      [current] = await tx
        .update(fieldVisits)
        .set({ ...stamp, ...(change.kind === 'cancel' ? { cancelledAt: new Date() } : {}) })
        .where(eq(fieldVisits.id, old.id))
        .returning();
    }
    const [saved] = await tx
      .insert(fieldEvidence)
      .values({
        ...event,
        visitId: current.id,
        revision: current.revision,
        authorId: p.userId,
        author: p.name,
        via: p.via,
        requestId,
        requestDigest: digest,
      })
      .returning({ id: fieldEvidence.id });
    await audit(tx, req, {
      module: 'projects',
      entity: 'field_visit',
      entityId: current.id,
      action: 'field_visit.' + change.kind,
      after: {
        jobId,
        evidenceId: saved!.id,
        checkId: event.checkId,
        outcome: event.outcome,
        revision: current.revision,
      },
    });
    return { visitId: current.id, evidenceId: saved!.id, repeated: false };
  });
  if (!result.repeated && change.kind !== 'check') await recheckScheduledOrders(db, jobId, 'visit');
  return result;
}
