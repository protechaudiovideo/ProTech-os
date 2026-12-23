import type { Request } from 'express';
import { and, asc, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { isFieldUser, runsJobs } from '@shared/lifecycle';
import type { HandoverInput, HandoverView, PunchItem } from '@shared/job-handover';
import { jobHandovers, jobHandoverEvents, jobPunchItems, projects, users } from '@shared/schema';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { jobOr404, localDate } from '../lifecycle/store';
import { fieldProgress } from '../lifecycle/visits';
import { prepareServiceHandover } from '../service/owner-guide';
import { lockBillingJob, recordHandoverEvidence, reviewEvidence } from './evidence';
import { crewMember, handoverSite } from './handover-proof';
import { trackedInstallationConflict } from './installed';

const canRead = (p: Principal, module: string) => atLeast(p.access[module] ?? 'none', 'view') && hasScope(p, module, 'view');
export const readsHandover = (p: Principal) => p.via !== 'device' && isFieldUser(p) && canRead(p, 'crm') && canRead(p, 'projects');
export const coordinatesHandover = (p: Principal) => readsHandover(p) && runsJobs(p) && hasScope(p, 'projects', 'edit');
const canTransfer = (p: Principal) => coordinatesHandover(p) && p.via === 'session' && atLeast(p.access.service ?? 'none', 'edit');

export async function listOpenPunch(db: Db, assigneeUserId?: string) {
  const rows = await db.select({
    id: jobPunchItems.id, jobId: projects.id, jobName: projects.name,
    ownerId: jobPunchItems.ownerId, owner: users.name, action: jobPunchItems.action,
    dueDate: jobPunchItems.dueDate, blocking: jobPunchItems.blocking,
  }).from(jobPunchItems).innerJoin(users, eq(users.id, jobPunchItems.ownerId))
    .innerJoin(projects, eq(projects.id, jobPunchItems.jobId))
    .where(and(isNull(jobPunchItems.resolvedOn), ne(projects.status, 'archived'),
      assigneeUserId ? eq(jobPunchItems.ownerId, assigneeUserId) : undefined))
    .orderBy(asc(jobPunchItems.dueDate), asc(jobPunchItems.id));
  return rows.map(row => ({ ...row, href: '/projects/' + row.jobId + '?tab=closeout' }));
}

async function assignees(db: Db) {
  // Only staff who can open the tab and resolve their own work. Respect custom role overrides.
  return (await db.execute<{ id: string; name: string }>(sql`
    select u.id, u.name from core.users u join core.roles r on r.id = u.role_id
    left join core.role_permissions rp on rp.role_id = r.id and rp.module = 'projects'
    left join core.user_permission_overrides up on up.user_id = u.id and up.module = 'projects'
    left join core.role_permissions rc on rc.role_id = r.id and rc.module = 'crm'
    left join core.user_permission_overrides uc on uc.user_id = u.id and uc.module = 'crm'
    where u.is_active and (u.auth_method is null or u.invite_accepted_at is not null)
      and (r.is_admin or (coalesce(up.level, rp.level) in ('edit', 'manage')
        and coalesce(uc.level, rc.level) in ('view','edit','manage')))
    order by u.name, u.id`)).rows;
}

async function punchItems(db: Db, jobId: string): Promise<PunchItem[]> {
  return db.select({
    id: jobPunchItems.id, action: jobPunchItems.action, ownerId: jobPunchItems.ownerId, owner: users.name,
    dueDate: jobPunchItems.dueDate, blocking: jobPunchItems.blocking, resolvedOn: jobPunchItems.resolvedOn,
    resolution: jobPunchItems.resolution, resolvedBy: jobPunchItems.resolvedBy,
  }).from(jobPunchItems).innerJoin(users, eq(users.id, jobPunchItems.ownerId))
    .where(eq(jobPunchItems.jobId, jobId)).orderBy(asc(jobPunchItems.dueDate), asc(jobPunchItems.id));
}

async function eligibility(db: Db, jobId: string, row: typeof jobHandovers.$inferSelect | undefined, punch: PunchItem[],
  scope: Awaited<ReturnType<typeof handoverSite>>) {
  const { row: record, installConflict, prewireConflict, handoverConflict } = await reviewEvidence(db, jobId);
  const progress = await fieldProgress(db, jobId);
  const firstInstallOn = !installConflict && (!progress || progress.installationStarted) ? record?.firstInstallOn ?? null : null;
  const blockers: string[] = [];
  if (record?.prewireReturnOn || prewireConflict) blockers.push('Resolve the outstanding prewire work.');
  if (row?.handoverOn && (!scope.handed || handoverConflict)) blockers.push('Review the handover against the current project and property.');
  if (!firstInstallOn) blockers.push('Confirm the first day equipment was installed.');
  if (!row?.programmedOn || !scope.programmed) blockers.push('Record how programming was checked.');
  if (!row?.trainedOn || !scope.trained) blockers.push('Record the client training.');
  if (punch.some(item => !item.resolvedOn && item.blocking)) blockers.push('Resolve the work that prevents normal use.');
  if (punch.some(item => !item.resolvedOn)) {
    const available = new Set((await assignees(db)).map(person => person.id));
    if (punch.some(item => !item.resolvedOn && !available.has(item.ownerId)))
      blockers.push('Reassign open punch work to an active team member.');
  }
  if (progress) blockers.push(...progress.handoverBlockers);
  const equipmentConflict = await trackedInstallationConflict(db, jobId, punch.some(item => !item.blocking && !item.resolvedOn));
  if (equipmentConflict) blockers.push(equipmentConflict);
  return { firstInstallOn, commissioned: progress?.commissioned ?? null, blockers: [...new Set(blockers)] };
}

export async function handoverView(db: Db, jobId: string, p: Principal): Promise<HandoverView> {
  if (!readsHandover(p)) throw forbidden();
  await jobOr404(db, jobId);
  const manager = coordinatesHandover(p);
  const today = localDate();
  const [[row], punch, people, history, submit, scope] = await Promise.all([
    db.select().from(jobHandovers).where(eq(jobHandovers.jobId, jobId)),
    punchItems(db, jobId),
    manager ? assignees(db) : [{ id: p.userId, name: p.name }],
    db.select({
      revision: jobHandoverEvents.revision, event: jobHandoverEvents.event, who: jobHandoverEvents.actorName,
      at: jobHandoverEvents.recordedAt, via: jobHandoverEvents.via,
    }).from(jobHandoverEvents).where(eq(jobHandoverEvents.jobId, jobId)).orderBy(desc(jobHandoverEvents.revision)).limit(25),
    p.via === 'session' && (manager || crewMember(db, jobId, p.userId, today)),
    handoverSite(db, jobId),
  ]);
  return {
    jobId, today, revision: row?.revision ?? 0,
    trainedOn: scope.trained ? row?.trainedOn ?? null : null,
    trainingSummary: scope.trained ? row?.trainingSummary ?? null : null,
    programmedOn: scope.programmed ? row?.programmedOn ?? null : null,
    programmingSummary: scope.programmed ? row?.programmingSummary ?? null : null,
    handoverOn: row?.handoverOn ?? null, acceptedBy: row?.acceptedBy ?? null,
    demonstration: scope.handed ? row?.demonstration ?? null : null,
    supportOn: scope.support && canRead(p, 'service') ? row?.supportOn ?? null : null,
    supportOwner: scope.support && canRead(p, 'service') ? row?.supportOwner ?? null : null,
    punchCompleteOn: row?.punchCompleteOn ?? null, debrief: row?.debrief ?? null,
    ...(await eligibility(db, jobId, row, punch, scope)), punch, people,
    history: history.filter(h => h.event !== 'support' || canRead(p, 'service')).map(({ at, via, ...h }) => ({
      ...h, at: at.toISOString(), bot: via === 'token',
    })),
    access: {
      manager, submit,
      userId: p.userId, transfer: canTransfer(p), service: canRead(p, 'service'),
    },
  };
}

/** Serialize with installation corrections, invoice eligibility checks and other closeout edits. */
export async function recordHandover(db: Db, jobId: string, p: Principal, input: HandoverInput, req: Request) {
  const { event, operationId, revision } = input;
  const manager = coordinatesHandover(p);
  if (!readsHandover(p) || !hasScope(p, 'projects', 'edit')) throw forbidden();
  if (p.via !== 'session' && (!manager || !['punch', 'debrief'].includes(event.kind))) throw forbidden();
  if (['handover','support','reopen'].includes(event.kind) && !canTransfer(p)) throw forbidden();
  if ('on' in event && event.on > localDate()) throw badRequest('Use the date the work happened. A future visit belongs on the schedule.');
  const fingerprint = sha256(JSON.stringify(input));
  const result = await db.transaction(async tx => {
    await lockBillingJob(tx, jobId);
    const job = await jobOr404(tx, jobId);
    if (job.status === 'archived') throw conflict('Reopen this archived job before changing closeout.');
    const [old] = await tx.select().from(jobHandoverEvents).where(and(
      eq(jobHandoverEvents.jobId, jobId), eq(jobHandoverEvents.operationId, operationId),
    ));
    if (old) {
      if (old.actorId !== p.userId || old.via !== p.via || old.fingerprint !== fingerprint)
        throw conflict('This operation ID was used for a different change.');
      return { replay: true, siteHold: null };
    }
    if (!manager && event.kind !== 'resolve' && !await crewMember(tx, jobId, p.userId, 'on' in event ? event.on : localDate()))
      throw forbidden('Only the assigned crew or a project manager can add field observations.');
    await tx.insert(jobHandovers).values({ jobId }).onConflictDoNothing();
    const [current] = await tx.select().from(jobHandovers).where(eq(jobHandovers.jobId, jobId)).for('update');
    if (current!.revision !== revision) throw conflict('Closeout changed. Refresh the job and review the latest entry.', 'stale_handover');
    const row = current!;
    const scope = await handoverSite(tx, jobId);
    const punch = await punchItems(tx, jobId);
    const open = punch.filter(item => !item.resolvedOn);
    const patch: Partial<typeof jobHandovers.$inferInsert> = { revision: revision + 1, updatedAt: new Date() };
    if ('ownerId' in event && !(await assignees(tx)).some(person => person.id === event.ownerId))
      throw badRequest('Choose an active team member with access to the job.');
    switch (event.kind) {
      case 'training':
      case 'programming':
        if (row.handoverOn) throw conflict('Reopen an incorrect handover before replacing its proof.');
        if (event.kind === 'training') Object.assign(patch, { trainedOn: event.on, trainingSummary: event.summary });
        else Object.assign(patch, { programmedOn: event.on, programmingSummary: event.summary });
        break;
      case 'handover': {
        if (row.handoverOn) throw conflict('Handover is already recorded.');
        const check = await eligibility(tx, jobId, row, punch, scope);
        if (check.blockers.length) throw conflict(check.blockers.join(' '), 'handover_blocked');
        if ([check.firstInstallOn, row.trainedOn, row.programmedOn].some(date => date && date > event.on))
          throw conflict('Handover must follow installation, programming and training.');
        if (punch.some(item => item.blocking && item.resolvedOn && item.resolvedOn > event.on))
          throw conflict('Handover cannot precede a repair needed for normal use.');
        Object.assign(patch, { handoverOn: event.on, demonstration: event.demonstration, acceptedBy: p.name });
        break;
      }
      case 'support':
        Object.assign(patch, { supportOwner: event.owner, supportOn: event.on });
        break;
      case 'debrief':
        patch.debrief = event.summary;
        break;
      case 'punch': {
        if (!manager && (event.ownerId !== p.userId || event.itemId)) throw forbidden();
        if (event.blocking && row.handoverOn)
          throw conflict('If handover was recorded in error, reopen it with a recovery owner. Report a later failure through Service.');
        const values = { action: event.action, ownerId: event.ownerId, dueDate: event.dueDate, blocking: event.blocking };
        if (event.itemId) {
          const previous = open.find(item => item.id === event.itemId);
          if (!previous) throw notFound('No open punch item on this job matches that ID.');
          if (previous.blocking && !event.blocking)
            throw conflict('Record the repair and retest before removing a blocker.');
          await tx.update(jobPunchItems).set(values).where(and(eq(jobPunchItems.id, event.itemId), eq(jobPunchItems.jobId, jobId)));
        } else {
          await tx.insert(jobPunchItems).values({ ...values, jobId });
        }
        patch.punchCompleteOn = null;
        break;
      }
      case 'resolve': {
        const item = open.find(item => item.id === event.itemId);
        if (!item) throw notFound('No open punch item on this job matches that ID.');
        if (!manager && item.ownerId !== p.userId) throw forbidden();
        await tx.update(jobPunchItems).set({
          resolvedOn: event.on, resolution: event.summary, resolvedBy: p.name,
        }).where(and(eq(jobPunchItems.id, item.id), eq(jobPunchItems.jobId, jobId)));
        break;
      }
      case 'punch_complete':
        if (!manager) throw forbidden();
        if (row.punchCompleteOn) throw conflict('Punch completion is already recorded.');
        if (open.length || !row.handoverOn || event.on < row.handoverOn || punch.some(i => i.resolvedOn && i.resolvedOn > event.on))
          throw conflict('Finish handover and all punch work first. Check the date of the last repair.');
        if ((await eligibility(tx, jobId, row, punch, scope)).blockers.length)
          throw conflict('Review updated room or installation evidence before finishing punch work.');
        patch.punchCompleteOn = event.on;
        break;
      case 'reopen':
        if (!row.handoverOn) throw conflict('Handover is still open.');
        Object.assign(patch, { handoverOn: null, demonstration: null, acceptedBy: null, punchCompleteOn: null });
        await tx.insert(jobPunchItems).values({ jobId, ownerId: event.ownerId, dueDate: event.dueDate, action: event.reason, blocking: true });
        break;
    }
    const [updated] = await tx.update(jobHandovers).set(patch).where(eq(jobHandovers.jobId, jobId)).returning();
    if (row.handoverOn !== updated!.handoverOn || row.punchCompleteOn !== updated!.punchCompleteOn) {
      await recordHandoverEvidence(tx, jobId, updated!.handoverOn, updated!.punchCompleteOn, p, 'Closeout revision ' + (revision + 1));
    }
    await tx.insert(jobHandoverEvents).values({
      jobId, revision: revision + 1, operationId, fingerprint, actorId: p.userId, actorName: p.name,
      via: p.via, event: event.kind, detail: { ...event, site: scope.site },
    });
    const siteHold = event.kind === 'handover' ? (await prepareServiceHandover(tx, jobId, p.userId)).hold : null;
    await audit(tx, req, { module: 'projects', action: 'handover.' + event.kind, entity: 'job', entityId: jobId,
      after: { operationId, revision: revision + 1 } });
    return { siteHold, replay: false };
  });
  return { ...(await handoverView(db, jobId, p)), ...result };
}
