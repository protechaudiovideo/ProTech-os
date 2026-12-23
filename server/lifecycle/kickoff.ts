import type { Request } from 'express';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { KickoffAnswer, KickoffDecision, KickoffEvent, KickoffInput, KickoffProof, KickoffQuestions, KickoffView } from '@shared/kickoff';
import { atLeast } from '@shared/modules';
import { runsJobs } from '@shared/lifecycle';
import { projects } from '@shared/schema/core';
import { jobKickoffEvents } from '@shared/schema/kickoff';
import { currentPrincipal, hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { canRead } from '../crm/hub';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { buildKickoff, kickoffSite } from './kickoff-package';
import { hash, technical } from './kickoff-plans';
import { kickoffContract, kickoffContracts, kickoffSource, kickoffSources, kickoffVisit } from './kickoff-source';
import { localDate } from './store';

export function canSeeOwnDecisions(p: Principal) {
  return p.via !== 'device' && canRead(p, 'crm') && canRead(p, 'projects')
    && (atLeast(p.access.crm ?? 'none','edit') || atLeast(p.access.projects ?? 'none','edit'));
}
export function canSeeKickoff(p: Principal) {
  return p.via !== 'device' && runsJobs(p) && (p.roleKey === 'project_manager' || p.isAdmin)
    && canRead(p, 'crm') && canRead(p, 'projects');
}
export function canReturnKickoff(p: Principal) {
  return canSeeKickoff(p) && atLeast(p.access.crm ?? 'none', 'edit') && hasScope(p, 'crm', 'edit') && hasScope(p, 'projects', 'edit');
}

function canRecordReply(p: Principal, pmId: string | null, ownerId: string | null) {
  return p.via === 'session' && canReturnKickoff(p) && (p.userId === pmId || p.userId === ownerId);
}

const invalid = 'Verify the job, client, accepted proposal and applied changes before reviewing this package.';
const stale = 'The package changed. Reload it and review the differences before continuing.';
const valid = (c: NonNullable<Awaited<ReturnType<typeof kickoffContract>>>) =>
  c.valid && c.siteMatches && !c.ambiguous && c.revision === c.additions.length && hash(c.applied) === hash(c.additions);

// Read the same signed source and site decisions as Kickoff without loading
// engineering, plans or equipment. Only verified property IDs and addresses leave here.
export async function verifiedKickoffSites(db: Db, ids: string[]) {
  const result = new Map<string, { propertyId: string; address: string }>();
  if (!ids.length) return result;
  const contracts = await kickoffContracts(db, ids);
  const events = await db.select().from(jobKickoffEvents).where(and(
    inArray(jobKickoffEvents.jobId, ids), sql`${jobKickoffEvents.data}->>'action'='site'`,
  )).orderBy(asc(jobKickoffEvents.eventNo));
  for (const contract of contracts) {
    if (!contract.propertyId || !contract.site || !valid(contract)) continue;
    const { site, needsSite } = kickoffSite({ ...contract, events: events.filter(e => e.jobId === contract.jobId) });
    if (!needsSite) result.set(contract.jobId, { propertyId: contract.propertyId, address: site });
  }
  return result;
}

async function current(db: Db, jobId: string) {
  const contract = await kickoffContract(db, jobId);
  if (!contract) throw notFound('This job has no accepted ProTech OS handoff.');
  if (!valid(contract)) throw conflict(invalid);
  const source = await kickoffSource(db, contract);
  return { source, ...buildKickoff(source) };
}

// null is reserved for jobs with no native handoff. Broken links are an
// explicit quarantine, never permission to fall back to a legacy checkbox.
export async function kickoffProof(db: Db, jobId: string): Promise<(KickoffProof & { siteHeld?: boolean }) | null> {
  const contract = await kickoffContract(db, jobId);
  if (!contract) return null;
  if (!valid(contract))
    return { version: hash([jobId, 'invalid']), accepted: false, siteHeld: true, pmUserId: null, blockers: [invalid], rooms: [] };
  const { proof, value } = buildKickoff(await kickoffSource(db, contract));
  return { ...proof, siteHeld: value.needsSite || !contract.propertyId };
}

export async function kickoffStatus(db: Db, jobId: string) {
  const contract = await kickoffContract(db, jobId);
  if (!contract) return null;
  if (!valid(contract)) return { version: null, accepted: false, reviewed: false, noRack: false,
    meeting: null, pm: null, locked: 0, checkedAt: null, blockers: [invalid], canReview: false };
  const { value } = buildKickoff(await kickoffSource(db, contract));
  const open = value.decisions.filter(d => !d.answer).length;
  const materials = value.rooms.filter(r => r.materials.length).length;
  const blockers = value.blockers.map(b => /needs a usable plan sheet|has placements to verify/.test(b)
    ? 'Check the floor plans with the project manager.' : b);
  if (open) blockers.push('Resolve ' + open + ' open kickoff decision' + (open === 1 ? '.' : 's.'));
  if (materials) blockers.push('Reconcile accepted materials in ' + materials + ' area' + (materials === 1 ? '.' : 's.'));
  if (!['completed', 'local'].includes(value.engineering.status))
    blockers.push('Engineering review · ' + value.engineering.status);
  if (value.engineering.findings.some(f => f.status === 'incompatible'))
    blockers.push('Resolve the incompatible equipment in Engineering.');
  return {
    version: value.version, accepted: value.accepted, reviewed: !!value.review, noRack: !!value.review?.noRackReason,
    meeting: value.meeting?.heldOn ?? null, pm: value.pmName, locked: value.racks.filter(r => r.locked).length,
    checkedAt: value.lastAccepted?.at ?? null, blockers, canReview: true,
  };
}

export async function readKickoff(db: Db, jobId: string, p: Principal): Promise<KickoffView> {
  if (!canSeeKickoff(p)) throw forbidden();
  const { source, value } = await current(db, jobId);
  const visit = await kickoffVisit(db, jobId);
  if (visit.previous) {
    visit.previous.done = technical(visit.previous.done);
    visit.previous.left = technical(visit.previous.left);
    visit.previous.changes = technical(visit.previous.changes);
  }
  // Module access is still checked at the resource. Do not send drawing
  // references or private Engineering prompts to a caller who cannot see them.
  const drawings = canRead(p, 'layout');
  const racks = canRead(p, 'rackbuilder');
  const proposals = canRead(p, 'proposals');
  const unrestricted = proposals && drawings && racks &&
    (!source.review || source.review.visibility.split(',').filter(Boolean).every(module => canRead(p, module)));
  if (!drawings) {
    value.drawings = [];
    for (const room of value.rooms) room.drawings = [];
  }
  if (!racks) value.racks = [];
  if (!unrestricted) {
    value.engineering.findings = [];
    value.engineering.warnings = [];
    value.engineering.bench = [];
    value.checks = [];
    value.blockers = value.blockers.length ? ['A manager needs to review the unresolved package requirements.'] : [];
    for (const room of value.rooms) {
      room.tests = room.note ? [room.note.test] : [];
      room.instructions = room.note ? [room.note.instruction] : [];
      if (room.note) delete room.note.ipAssignments;
    }
    value.differences = value.differences.map(d => ({room: d.room, details: ['Review changes with a project manager.']}));
  }
  if (!proposals) {
    value.approver = '';
    value.projectId = value.quoteId = '';
  }
  return {
    ...value, visit, customerId: source.customerId, people: source.people.map(({ id, name, pm }) => ({ id, name, pm })), today: localDate(),
    sites: value.needsSite && canReturnKickoff(p) && p.via === 'session' ? source.sites : [],
    canAssign: p.via === 'session' && canReturnKickoff(p) && (!value.pmUserId || p.isAdmin || p.userId === value.pmUserId),
    canReturn: canReturnKickoff(p),
    canRecordReply: canRecordReply(p, value.pmUserId, source.ownerId),
    isPm: p.via === 'session' && canReturnKickoff(p) && value.pmUserId === p.userId && unrestricted,
  };
}

function ensureTechnical(...texts: Array<string | undefined>) {
  for (const text of texts) if (text && technical(text).replace(/\s+/g,' ') !== text.trim().replace(/\s+/g,' '))
    throw badRequest('Use technical instructions only. Leave out pricing, private links and access details.');
}

// All writes are bound to a server-rebuilt version and serialized per job.
// No changes to proposals, deposits, ordering, scheduling or work release.
async function recordKickoff(db: Db, jobId: string, req: Request, input: KickoffInput, ownOnly = false) {
  const p = currentPrincipal(req);
  const { change, operationId, version } = input;
  if (ownOnly) {
    if (change.action !== 'resolve' || p.via !== 'session' || !canSeeOwnDecisions(p)) throw forbidden();
  } else if (!canReturnKickoff(p) || (change.action !== 'return' && p.via !== 'session')) throw forbidden();
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'kickoff:' + jobId}))`);
    await tx.execute(sql`select id from core.projects where id=${jobId} for update`);
    if (change.action === 'assign' || change.action === 'site')
      await tx.execute(sql`select a.id from core.properties a join core.projects j on j.customer_id=a.customer_id
        where j.id=${jobId} order by a.id for share of a`);
    if (change.action === 'meeting' || change.action === 'accept')
      await tx.execute(sql`select u.id from core.users u join core.roles r on r.id=u.role_id
        where r.is_admin or r.key='project_manager' order by u.id for share of u,r`);
    const { source, value, snapshot } = await current(tx, jobId);
    const replay = source.events.find(r => r.operationId === operationId);
    if (replay) {
      const saved: Record<string, unknown> = 'replyTo' in replay.data
        ? { action: 'reply', issueId: replay.data.replyTo, summary: replay.data.summary } : { ...replay.data };
      for (const key of ['snapshot', 'name', 'attendee', 'meetingOwnerId', 'owner', 'address', 'matchedPropertyId']) delete saved[key];
      if (replay.actorId !== p.userId || replay.version !== version || hash(saved) !== hash(change))
        throw conflict('This request has already been used for a different action.');
      return;
    }
    if (ownOnly && (change.action !== 'resolve' || !value.decisions.some(q => q.id === change.issueId && q.ownerId === p.userId)))
      throw forbidden();
    if (version !== value.version) throw conflict(stale, 'kickoff_changed');
    const mine = value.pmUserId === p.userId;
    const person = (id: string) => {
      const target = source.people.find(u => u.id === id);
      if (!target) throw badRequest('Choose an active team member.');
      return target;
    };
    if ('roomKey' in change && change.roomKey && !value.rooms.some(r => r.key === change.roomKey))
      throw conflict('Choose a room on the current package.');
    if (['instruction', 'review', 'meeting', 'accept'].includes(change.action)) {
      if (!mine) throw forbidden('Only the assigned project manager can take this step.');
      if (!['proposals', 'layout', 'rackbuilder', ...(source.review?.visibility.split(',') ?? [])]
        .filter(Boolean).every(module => canRead(p, module)))
        throw forbidden('Review all sources with a project manager who has access to this package.');
    }
    let data: KickoffEvent;
    switch (change.action) {
      case 'assign': {
        if (value.pmUserId && !mine && !p.isAdmin) throw forbidden('The current manager or an admin can transfer this job.');
        const pm = person(change.pmUserId);
        if (!pm.pm) throw badRequest('Choose a project manager or admin who manages jobs.');
        if (mine && change.pmUserId === p.userId) throw conflict('You already manage this package.');
        const uniqueSite = !source.propertyId && !value.needsSite && source.sites.length === 1
          && source.sites[0].address && value.signedSite ? source.sites[0].id : null;
        data = { ...change, name: pm.name, ...(uniqueSite && { matchedPropertyId: uniqueSite }) };
        await tx.update(projects).set({
          projectManager: pm.name, updatedAt: new Date(), ...(uniqueSite && { propertyId: uniqueSite }),
        }).where(eq(projects.id, jobId));
        break;
      }
      case 'site': {
        if (!mine && !p.isAdmin) throw forbidden('Only the assigned manager or an admin can confirm the installation property.');
        if (!value.needsSite) throw conflict('The installation property is already confirmed.');
        const site = source.sites.find(s => s.id === change.propertyId);
        if (!site?.address) throw badRequest('Choose an installation property belonging to this client.');
        ensureTechnical(change.evidence);
        data = { ...change, address: site.address };
        // Keep the frozen proposal address. Never substitute another client's
        // site or redirect an existing, explicitly linked booking.
        if (!source.propertyId)
          await tx.update(projects).set({ propertyId: site.id, updatedAt: new Date() }).where(eq(projects.id, jobId));
        break;
      }
      case 'return': {
        ensureTechnical(change.issue, change.waitingOn);
        const target = person(change.ownerId);
        if (value.decisions.some(issue => !issue.answer && issue.roomKey === change.roomKey
          && issue.issue.toLowerCase() === change.issue.toLowerCase()))
          throw conflict('This question already has an owner. Review the open decision.');
        data = { ...change, owner: target.name };
        break;
      }
      case 'reply': {
        if (!canRecordReply(p, value.pmUserId, source.ownerId)) throw forbidden();
        const question = value.decisions.find(d => d.id === change.issueId);
        if (!question || question.answer) throw conflict('This decision is no longer open.');
        ensureTechnical(change.summary);
        // A staff member links the reply to this exact question. A client name,
        // address or message alone cannot establish which commitment it concerns.
        data = { action: 'return', replyTo: question.id, summary: change.summary };
        break;
      }
      case 'resolve': {
        const question = value.decisions.find(d => d.id === change.issueId);
        if (!question || question.answer) throw conflict('This decision is no longer open.');
        if (!(mine || p.isAdmin || question.ownerId === p.userId)) throw forbidden();
        ensureTechnical(change.evidence);
        data = change;
        break;
      }
      case 'instruction': {
        ensureTechnical(change.instruction, change.test);
        const assigned = new Set(value.rooms.filter(r => r.key !== change.roomKey)
          .flatMap(r => r.note?.ipAssignments?.map(a => a.address) ?? []));
        for (const { device, address } of change.ipAssignments ?? []) {
          ensureTechnical(device);
          if (assigned.has(address)) throw conflict('That IP address is already assigned. Check the device and room.');
          assigned.add(address);
        }
        data = change;
        break;
      }
      case 'review': {
        if (value.review) throw conflict('This version has already been reviewed.');
        if (value.decisions.some(d => !d.answer)) throw conflict('Resolve the returned questions before completing the review.');
        if (value.blockers.length) throw conflict(value.blockers.join(' '));
        if (!value.racks.length && !change.noRackReason) throw badRequest('Record why no rack is required.');
        if (value.racks.length && change.noRackReason) throw conflict('All applicable racks need current locks.');
        ensureTechnical(change.noRackReason);
        if (hash([...change.rooms].sort()) !== hash([...value.changedRooms].sort()))
          throw conflict('Review every changed room in the current package.');
        data = { ...change, snapshot };
        break;
      }
      case 'meeting': {
        if (!value.review || value.meeting) throw conflict('Finish the current review before recording the first kickoff.');
        const required = value.meetingRequirement;
        if (!source.ownerId || !required || required.issue) throw conflict(required?.issue ?? stale);
        const colleague = person(change.attendeeId);
        if (!required.attendeeIds.includes(colleague.id)) throw badRequest(required.role === 'owner'
          ? 'The assigned manager must review the package with the company owner.'
          : 'The company owner must review the package with a separate eligible project manager.');
        if (change.heldOn < localDate(new Date(value.review.at)) || change.heldOn > localDate())
          throw badRequest('Record a completed meeting on or after the package review.');
        ensureTechnical(change.summary);
        data = { ...change, attendee: colleague.name, meetingOwnerId: source.ownerId };
        break;
      }
      case 'accept': {
        if (value.accepted || !value.review || change.reviewId !== value.review.id || !value.meeting)
          throw conflict('Accept only the current reviewed version after the kickoff meeting.');
        if (value.blockers.length || value.decisions.some(d => !d.answer))
          throw conflict('Resolve open kickoff questions before acceptance.');
        data = change;
        break;
      }
    }
    await tx.insert(jobKickoffEvents).values({
      jobId, operationId, version, data, actorId: p.userId,
      actorName: p.via === 'token' ? p.name + ' (assistant)' : p.name,
    });
    await audit(tx, req, { module: 'crm', action: 'job.kickoff_' + change.action, entity: 'job', entityId: jobId,
      after: {
        version, operationId, action: change.action, ...('roomKey' in change && { roomKey: change.roomKey }),
        ...(data.action === 'assign' && { pmUserId:data.pmUserId, matchedPropertyId:data.matchedPropertyId }),
        ...(data.action === 'meeting' && { attendeeId:data.attendeeId, ownerId:data.meetingOwnerId, heldOn:data.heldOn }),
        ...(data.action === 'site' && { propertyId:data.propertyId }),
        ...(data.action === 'return' && 'ownerId' in data && { ownerId:data.ownerId, dueDate:data.dueDate }),
        ...('replyTo' in data && { issueId:data.replyTo }),
        ...(data.action === 'resolve' && { issueId:data.issueId }),
        ...(data.action === 'accept' && { reviewId:data.reviewId }),
      } });
  });
}

export async function changeKickoff(db: Db, jobId: string, req: Request, input: KickoffInput) {
  await recordKickoff(db, jobId, req, input);
  return readKickoff(db, jobId, currentPrincipal(req));
}

export async function ownDecisions(db: Db, jobId: string, p: Principal): Promise<KickoffQuestions> {
  if (!canSeeOwnDecisions(p)) throw forbidden();
  const assigned = await kickoffOwnedQueue(db, p.userId, jobId);
  if (!assigned.length) return { version: '', questions: [] };
  const { value } = await current(db, jobId);
  const questions = value.decisions.filter(q => q.ownerId === p.userId && !q.answer).map(q => ({
    issueId: q.id, by: q.by, dueDate: q.dueDate, issue: q.issue,
    waitingOn: q.waitingOn, replies: q.replies,
    room: value.rooms.find(r => r.key === q.roomKey)?.room ?? null,
  }));
  return { version: value.version, questions };
}

export async function answerOwnDecision(db: Db, jobId: string, req: Request, answer: KickoffAnswer) {
  const { version, operationId, issueId, evidence } = answer;
  await recordKickoff(db, jobId, req, { version, operationId, change: { action: 'resolve', issueId, evidence } }, true);
  return ownDecisions(db, jobId, currentPrincipal(req));
}

export type KickoffTask = {
  jobId: string; jobName: string; action: string; dueDate: string | null; owner: string | null; href: string;
  issueId?: string; waitingOn?: string | null; reviewReply?: boolean;
};

// The assigned worker sees just their outstanding questions. A direct job
// link includes upcoming questions. Today also surfaces replies before the deadline.
export async function kickoffOwnedQueue(db: Db, userId: string, jobId?: string, today = localDate()): Promise<KickoffTask[]> {
  return (await db.execute<KickoffTask>(sql`
    select j.id "jobId", j.name "jobName", e.data->>'issue' action, e.data->>'dueDate' "dueDate",
      e.id "issueId", e.data->>'waitingOn' "waitingOn", reply.found "reviewReply",
      e.data->>'owner' owner, '/projects/' || j.id || '?tab=kickoff' href
    from core.job_kickoff_events e join core.projects j on j.id=e.job_id
    cross join lateral (select exists(select from core.job_kickoff_events r
      where r.job_id=e.job_id and r.data->>'action'='return' and r.data->>'replyTo'=e.id::text) found) reply
    where e.data->>'action'='return' and e.data->>'ownerId'=${userId}
      and ${jobId ? sql`j.id=${jobId}` : sql`j.status='active' and j.completed_at is null and (reply.found or e.data->>'dueDate' <= ${today})`}
      and not exists(select from core.job_kickoff_events a where a.job_id=e.job_id and a.data->>'action'='resolve'
         and a.data->>'issueId'=e.id::text)
    order by e.data->>'dueDate', e.event_no
  `)).rows;
}

// Called from the PM / administrator view of Today. Future commitments stay
// quiet. Re-read accepted packages to surface edits even without a new event.
export async function kickoffQueue(db: Db, userId: string, admin: boolean, today = localDate()): Promise<KickoffTask[]> {
  const rows = (await db.execute<{ id: string; name: string; started: boolean; pm: string | null }>(sql`
    select j.id,j.name,exists(select from core.job_kickoff_events e where e.job_id=j.id) started,
      (select e.data->>'pmUserId' from core.job_kickoff_events e where e.job_id=j.id and e.data->>'action'='assign'
       order by e.event_no desc limit 1) pm
    from core.projects j where j.status='active' and j.completed_at is null
      and (exists(select from proposals.job_handoffs h where h.core_project_id=j.id and h.tenant_id=${PROTECH_TENANT})
        or exists(select from core.job_kickoff_events e where e.job_id=j.id))
    order by j.created_at desc, j.id
  `)).rows;
  const contracts = await kickoffContracts(db, rows.filter(r => r.started).map(r => r.id));
  const sources = new Map((await kickoffSources(db, contracts.filter(valid))).map(s => [s.jobId, s]));
  const tasks: KickoffTask[] = [];
  for (const job of rows) {
    const add = (action: string, owner: string | null = null, gap?: KickoffDecision) =>
      tasks.push({ action, owner, dueDate: gap?.dueDate ?? null, jobId: job.id, jobName: job.name, href: '/projects/' + job.id + '?tab=kickoff',
        ...(gap && { issueId: gap.id, waitingOn: gap.waitingOn ?? null, reviewReply: !!gap.replies?.length }) });
    if (!job.started) { add('Assign the project manager'); continue; }
    const source = sources.get(job.id);
    if (!source) { if (admin || !job.pm || job.pm === userId) add(invalid); continue; }
    const { value } = buildKickoff(source);
    const gaps = value.decisions.filter(d => !d.answer);
    for (const gap of gaps) if ((gap.dueDate <= today || gap.replies?.length) && (admin || gap.ownerId === userId || value.pmUserId === userId))
      add(gap.issue, gap.owner, gap);
    if (!value.pmUserId) { add('Assign the project manager'); continue; }
    if (!admin && value.pmUserId !== userId) continue;
    if (gaps.length || value.accepted) continue;
    add(value.needsSite ? 'Match the installation property' : !value.review ? value.lastAccepted ? 'Review the changed package' : 'Review the accepted scope'
      : value.meeting ? 'Accept the reviewed package' : value.meetingRequirement?.issue ??
        (value.meetingRequirement?.role === 'project_manager' ? 'Record kickoff with a project manager' : 'Record kickoff with the company owner'), value.pmName);
  }
  return tasks;
}
