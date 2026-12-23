import type { KickoffDrawing, KickoffDecision, KickoffPackage, KickoffProof, KickoffRoom, KickoffSnapshot } from '@shared/kickoff';
import { isLineIncluded } from '@shared/proposals/calc';
import type { QuoteLine } from '@shared/proposals/schemas';
import { acceptedPlan } from '../projects/accepted-plan';
import { equipmentLinesOf, reviewHandoff } from '../proposals/os/handoff-review';
import { clean, drawingEvidence, engineeringEvidence, hash, rackEvidence, roomKey, roomName, sameName, technical } from './kickoff-plans';
import type { KickoffRow, KickoffSource } from './kickoff-source';

const unique = (lines: string[]) => [...new Set(lines.filter(Boolean))];
const stamp = (row: KickoffRow) => ({ id: row.id, at: row.createdAt.toISOString(), by: row.actorName, version: row.version });
function difference(before: string[], now: string[]) {
  return [...before.filter(s => !now.includes(s)).map(s => 'Removed · ' + s), ...now.filter(s => !before.includes(s)).map(s => 'Added · ' + s)];
}

function roomChanges(current: KickoffSnapshot, previous: KickoffSnapshot | undefined) {
  const details: KickoffPackage['differences'] = [];
  const changedRooms: string[] = [];
  for (const room of current.rooms) {
    const old = previous?.rooms.find(r => r.key === room.key);
    if (old?.fingerprint === room.fingerprint) continue;
    changedRooms.push(room.key);
    if (!previous) continue;
    const diff: string[] = [];
    if (!old) diff.push('New area');
    else {
      for (const k of ['equipment', 'promises', 'changes', 'materials', 'instructions', 'tests'] as const)
        diff.push(...difference(old[k], room[k]));
      for (const drawing of room.drawings) {
        const was = old.drawings.find(d => d.href === drawing.href);
        if (was?.basis !== drawing.basis || was?.fingerprint !== drawing.fingerprint)
          diff.push(drawing.name + (was ? ' · v' + was.revision + ' → v' + drawing.revision : ' added.'),
            ...difference(was?.marks ?? [], drawing.marks));
      }
      for (const drawing of old.drawings)
        if (!room.drawings.some(d => d.href === drawing.href)) diff.push(drawing.name + ' removed.');
    }
    details.push({ room: room.room, details: diff.length ? unique(diff) : ['Review the revised instructions or supporting evidence.'] });
  }
  if (previous) {
    for (const old of previous.rooms) if (!current.rooms.some(r => r.key === old.key))
      details.push({ room: old.room, details: ['Removed from this revision.', ...old.equipment] });
    const diff = difference(previous.shared, current.shared);
    if (current.exclusions !== previous.exclusions) diff.push('Exclusions changed.');
    if (current.assumptions !== previous.assumptions) diff.push('Assumptions changed.');
    if (current.site !== previous.site) diff.push('Site changed from ' + previous.site + ' to ' + current.site + '.');
    if (hash(previous.racks) !== hash(current.racks)) diff.push('Rack design or lock changed.');
    if (hash(previous.engineering) !== hash(current.engineering)) diff.push('Engineering evidence or test status changed.');
    if (hash(previous.checks) !== hash(current.checks)) diff.push('Calculator results changed.');
    if (hash(previous.drawings) !== hash(current.drawings))
      diff.push(...difference(previous.drawings.map(d => d.name + ' v' + d.revision), current.drawings.map(d => d.name + ' v' + d.revision)));
    if (diff.length) details.unshift({ room: 'Project', details: diff });
  }
  return { changedRooms, differences: details };
}

function materialGaps(lines: QuoteLine[], received: KickoffSource['materials'], quoteId: string) {
  if (!lines.length && !received.length) return [];
  const comparison = reviewHandoff(lines, received);
  const problems = comparison.findings.map(f => {
    if (f.reason === 'empty') return f.source === 'contract' ? 'No matching accepted lines.' : 'No matching materials.';
    if ('expected' in f) return (technical(f.sku) || 'Material') + ' · ' + f.expected + ' accepted, ' + f.received + ' listed'
      + (f.reason === 'split_or_combined' ? ' across different rows.' : '.');
    return 'Verify room, model and quantity for ' + (technical(f.name) || 'this item') + '.';
  });
  for (const item of received) {
    if (item.sourceQuote && (item.sourceQuote !== quoteId || !lines.some(line => line.id === item.lineId
        && [line.model, line.sku].some(id => clean(id).toLowerCase() === clean(item.modelPartSku).toLowerCase()))))
      problems.push('Confirm the source line for ' + (technical(item.itemName) || 'this material') + '.');
  }
  return unique(problems);
}

function decisionsFrom(events: KickoffRow[]) {
  const issues: KickoffDecision[] = [];
  for (const row of events) {
    const { data } = row;
    const { id, at, by } = stamp(row);
    if (data.action === 'return' && 'replyTo' in data) {
      const issue = issues.find(i => i.id === data.replyTo);
      if (issue && !issue.answer) (issue.replies ??= []).push({ by, at, summary: data.summary });
    } else if (data.action === 'return') {
      issues.push({ id, by, at, issue: data.issue, roomKey: data.roomKey, owner: data.owner,
        ownerId: data.ownerId, dueDate: data.dueDate, answer: null,
        ...(data.waitingOn && { waitingOn: data.waitingOn }) });
    } else if (data.action === 'resolve') {
      const issue = issues.find(i => i.id === data.issueId);
      if (issue) issue.answer = { by, at, evidence: data.evidence };
    }
  }
  return issues;
}

function selectedWork({ contract }: KickoffSource) {
  const hardware = equipmentLinesOf(contract.lines);
  const labor = contract.lines.filter(l => l.kind === 'labor' && l.quantity > 0 && isLineIncluded(l)
    && !['pm','mobilization','invisible_labor','extra_parts'].includes(l.ruleKey));
  return { hardware, labor };
}
const fragments = (s: string) => s.split(/\n|(?<=[.!?])\s+/).map(clean).filter(Boolean);

function explicitRooms(sentence: string, rooms: string[]) {
  return rooms.filter(name => new RegExp('(?:^|[^a-z0-9])' +
    name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-z0-9])', 'i').test(sentence));
}

// Compare each sheet with the last accepted review. A revision we cannot
// localize (including a restore to old geometry) reopens every dependent room.
// Persist the room's basis so re-reading the new approval is deterministic.
function drawingsByRoom(drawings: ReturnType<typeof drawingEvidence>[], names: string[], previous?: KickoffSnapshot) {
  const result = new Map(names.map(name => [name, [] as KickoffDrawing[]]));
  for (const { full, forRoom } of drawings) {
    const old = previous?.drawings.find(d => d.href === full.href);
    const areas = names.map(name => ({
      name, next: forRoom(name),
      before: previous?.rooms.find(r => sameName(r.room, name))?.drawings.find(d => d.href === full.href),
    }));
    const unassigned = !areas.some(x => x.next);
    const changed = !old || old.fingerprint !== full.fingerprint || old.revision !== full.revision || old.name !== full.name;
    const isolated = areas.some(x => x.next?.fingerprint !== x.before?.fingerprint);
    for (const { name, next, before } of areas) {
      const drawing = next ?? (unassigned ? full : null);
      if (!drawing) continue;
      const preserve = before && before.fingerprint === drawing.fingerprint && (!changed || isolated);
      const basis = (preserve && before.basis) || hash([full.revision, full.fingerprint, drawing.fingerprint]);
      result.get(name)!.push({ ...drawing, basis });
    }
  }
  return result;
}

// A property selection with an address different from the signed proposal
// remains valid only while the selected property and the reviewed address match.
export function kickoffSite(source: Pick<KickoffSource, 'signed' | 'events' | 'propertyId' | 'sites' | 'site'>,
  assignmentId?: string) {
  const signedSite = clean(source.signed.client.address);
  const record = source.events.findLast(e => e.data.action === 'site');
  const siteDecision = record?.data.action === 'site' && record.data.propertyId === source.propertyId &&
    record.data.address === source.site ? { by: record.actorName, evidence: record.data.evidence } : null;
  const ambiguous = !source.propertyId && source.sites.length > 1;
  const currentAddress = clean(source.site || (ambiguous ? '' : source.sites[0]?.address));
  const addressKey = (s: string) => s.toLowerCase().replace(/[.,\s]+/g, '');
  const mismatch = !!(currentAddress && signedSite && addressKey(currentAddress) !== addressKey(signedSite));
  const site = ambiguous ? '' : currentAddress || signedSite;
  const needsSite = (!source.propertyId && (!source.sites.length || !!assignmentId)) || ambiguous || (mismatch && !siteDecision)
    || (!source.propertyId && source.sites.length === 1 && (source.sites[0].billing || !signedSite));
  return { signedSite, siteDecision, site, needsSite };
}

function makeSnapshot(source: KickoffSource, decisions: KickoffDecision[], assignmentId: string | undefined,
  previous?: KickoffSnapshot) {
  const { signed, contract, jobId, projectId, quoteId, materialsId, revision, method } = source;
  const { hardware, labor } = selectedWork(source);
  const drawings = source.plans.map(drawingEvidence);
  const racks = source.racks.map(rackEvidence);
  const { engineering, checks, tasks, plan } = engineeringEvidence(source, hardware);
  const labels = [...hardware.map(l => l.location), ...labor.map(l => l.location), ...source.materials.map(l => l.location)]
    .map(n => roomName(technical(n)));
  const names = [...new Map(labels.map(label => [label.toLowerCase(), label])).values()].sort((a,b) => a.localeCompare(b));
  if (!names.length) names.push('Whole project');
  const byRoom = drawingsByRoom(drawings, names, previous);
  const omitted = [contract.summary, contract.scope, contract.assumptions, contract.exclusions]
    .flatMap(text => fragments(text ?? '').filter(line => !technical(line)));
  const scope = unique([technical(contract.summary), technical(contract.scope)]).join('\n');
  const assumptions = technical(contract.assumptions);
  const exclusions = technical(contract.exclusions);
  const changes = source.changes.map(co => ({
    sentence: 'Signed change ' + co.seq + ' · ' + (co.lines.map(technical).filter(Boolean).join(' · ') || 'Review the signed document.'),
    id: co.id, at: co.at, names: explicitRooms(co.lines.join(' '), names),
    ...(!co.applicationId || !source.applied.includes(co.applicationId) ? {
      hold: 'Review signed change ' + co.seq + ' in Change orders. Reconcile it with the accepted project in Proposals before sign-off.',
    } : {}),
  }));
  const clauses = fragments(scope).map(sentence => ({
    sentence, names: names.length === 1 ? names : explicitRooms(sentence, names),
  }));
  const shared = [...clauses, ...changes].filter(f => !f.names.length).map(f => f.sentence);
  const { signedSite, siteDecision, site, needsSite } = kickoffSite(source, assignmentId);
  const blockers: string[] = changes.flatMap(c => c.hold ? [c.hold] : []);
  if (!source.linked) blockers.push('Relink the accepted materials list to this job.');
  if (needsSite && !source.sites.length) blockers.push('Add the installation address to the client record, then match the property.');
  else if (needsSite) blockers.push('Match the installation property before reviewing this job.');
  else if (!source.siteMatches || !site) blockers.push('Confirm the installation property with the office.');
  if (!scope) blockers.push('Confirm the accepted scope with the proposal owner.');
  if (racks.some(r => !r.locked)) blockers.push('Lock all current rack versions in Rack Builder.');
  if (!racks.length && hardware.some(l => /\b(?:equipment rack|rack enclosure|floor rack|wall rack)\b/i.test(l.name)))
    blockers.push('Create the rack included in the accepted scope.');
  blockers.push(...drawings.flatMap(d => d.issues));
  const global = {
    jobId, projectId, quoteId, propertyId: source.propertyId, site, materialsId, publication: signed.publicationId, assignmentId,
    shared, assumptions, exclusions, omitted, siteDecision, needsSite,
    globalRacks: racks.filter(r => !names.some(name => sameName(name, r.room))).map(r => r.fingerprint),
    globalChanges: changes.filter(c => !c.names.length),
    decisions: decisions.filter(d => d.roomKey === null),
  };
  const rooms: KickoffRoom[] = names.map(room => {
    const key = roomKey(jobId, room);
    const here = (l: { location: string | null }) => sameName(technical(l.location), room);
    const items = hardware.filter(here);
    const work = [...items, ...labor.filter(here)];
    const received = source.materials.filter(here);
    const materials = materialGaps(items, received, quoteId);
    const lineIds = items.map(l => l.id);
    const equipment = items.map(l => [
      l.quantity + ' × ' + (technical(l.name) || 'Equipment'),
      technical([l.manufacturer, l.model || l.sku].filter(Boolean).join(' ')), technical(l.phase),
      received.some(i => i.lineId === l.id && /^client/i.test(i.supplier ?? '')) && 'Client supplied',
    ].filter(Boolean).join(' · '));
    const promises = unique(clauses.filter(f => f.names.includes(room)).map(f => f.sentence));
    const additions = changes.filter(c => c.names.includes(room));
    materials.push(...additions.flatMap(c => c.hold ? [c.hold] : []));
    const drawingsHere = byRoom.get(room)!;
    const noteRow = source.events.findLast(row => row.data.action === 'instruction' && row.data.roomKey === key);
    const note = noteRow?.data.action === 'instruction' ? { instruction: noteRow.data.instruction,
      test: noteRow.data.test, ipAssignments: noteRow.data.ipAssignments, by: noteRow.actorName } : null;
    const draft = acceptedPlan(materialsId ?? '', scope, work);
    const instructions = unique([
      note?.instruction ?? '',
      ...(note?.ipAssignments ?? []).map(a => 'Private IP · ' + a.device + ' · ' + a.address),
      ...decisions.flatMap(d => d.answer && (!d.roomKey || d.roomKey === key)
        ? ['Confirmed · ' + d.issue + ' · ' + d.answer.evidence] : []),
      ...draft.sections.flatMap(section => section.tasks.map(task => technical(task.text))),
      ...items.flatMap(l => tasks.get(l.id) ?? []),
      ...drawingsHere.flatMap(d => d.marks.filter(m => /actual route|measure the route/i.test(m))),
    ]);
    const applicable = source.bench.filter(t => t.equipment.some(e => lineIds.includes(e.id)));
    const tests = unique([
      note?.test ?? '',
      ...applicable.flatMap(t => t.steps.map(step => technical(step.action + ' · Expected ' + step.expected))),
      ...engineering.findings.filter(f => sameName(f.room, room) && f.status === 'testing_required').map(f => f.nextStep),
      ...promises.map(p => 'Demonstrate and confirm · ' + p),
      ...(!promises.length ? items.map(l => 'Confirm operation of ' + technical(l.name) + ' in ' + room + ' against the accepted scope.') : []),
    ]);
    // A room also depends on its uplinks, power injectors and destinations.
    // Traverse once per node even if a saved draft contains a loop.
    const networkIds = new Set(plan.nodes.filter(n => (n.lineId && lineIds.includes(n.lineId)) ||
      (n.room && sameName(n.room, room))).map(n => n.id));
    for (const id of networkIds) {
      const n = plan.nodes.find(n => n.id === id);
      for (const dependency of [n?.parent, n?.injector, n?.destination]) if (dependency) networkIds.add(dependency);
    }
    const fingerprint = hash({
      network: plan.nodes.filter(n => networkIds.has(n.id)),
      global, key, work: work.map(({ id, productId, name, description, sku, model, manufacturer, quantity,
        location, system, phase, category, laborType, laborHours }) => ({ id, productId, name, description, sku,
          model, manufacturer, quantity, location, system, phase, category, laborType, laborHours })),
      received, promises, additions, instructions, tests, note,
      decisions: decisions.filter(d => d.roomKey === key),
      drawings: drawingsHere.map(d => [d.href, d.basis, d.fingerprint]),
      racks: racks.filter(r => sameName(r.room, room)).map(r => r.fingerprint),
      questions: engineering.findings.filter(f => sameName(f.room, room)).map(({passed,...f}) => f),
    });
    return { key, room, fingerprint, promises, equipment, instructions, tests, lineIds,
      itemIds: received.map(i => i.id), drawings: drawingsHere, materials, changes: additions.map(c => c.sentence), note };
  });
  return {
    projectId, quoteId, number: signed.quoteNumber + ' v' + signed.quoteVersion,
    method, acceptedAt: signed.acceptedAt ?? source.createdAt, approver: signed.approverName ?? '', revision,
    customer: signed.client.name, site, signedSite, needsSite, siteDecision,
    privateTextOmitted: !!omitted.length, scope, assumptions, exclusions, shared, changes: changes.map(c => c.sentence),
    drawings: drawings.map(d => d.full), racks, checks, engineering, rooms, blockers, materialsId,
  } satisfies KickoffSnapshot;
}

// This applies to the first handoff for an assignment. Neither staff turnover
// nor the owner setting may change a completed handoff's technical fingerprint.
function meetingRequirement({ people, ownerId }: KickoffSource, managerId: string): NonNullable<KickoffPackage['meetingRequirement']> {
  const ownerManaging = managerId === ownerId;
  const attendees = people.filter(p => p.id !== managerId && (ownerManaging ? p.projectManager && p.pm : p.id === ownerId));
  return {
    role: ownerManaging ? 'project_manager' : 'owner',
    attendeeIds: attendees.map(p => p.id),
    issue: attendees.length ? null : ownerManaging
      ? 'A separate active project manager with access to the package must attend with the company owner.'
      : 'Ask an administrator to verify the active company owner before recording the meeting.',
  };
}

export function buildKickoff(source: KickoffSource) {
  const { jobId, events } = source;
  const assignment = events.findLast(row => row.data.action === 'assign');
  const assigned = assignment?.data.action === 'assign' ? assignment.data : null;
  const manager = source.people.find(person => person.pm && person.id === assigned?.pmUserId && source.assignedName === assigned.name);
  const pmUserId = manager?.id ?? null;
  const decisions = decisionsFrom(events);
  const active = events.filter(row => row.eventNo > (assignment?.eventNo ?? 0) && row.actorId === pmUserId);
  const prior = active.findLast(r => r.data.action === 'accept');
  const priorReviewId = prior?.data.action === 'accept' ? prior.data.reviewId : null;
  const previous = active.find(row => row.id === priorReviewId);
  const latest = active.findLast(row => row.data.action === 'review');
  const reference = previous ?? latest;
  const baseline = reference?.data.action === 'review' ? reference.data.snapshot : undefined;
  const snapshot = makeSnapshot(source, decisions, assignment?.id, baseline);
  // Holding a unit, assigning its tester and recording the result are live
  // fulfillment facts. Preserve the reviewed test specification and verify
  // outcomes separately each time readiness or procurement requests proof.
  const { engineering, ...plan } = snapshot;
  const version = hash([plan, assignment?.id, pmUserId, decisions, source.additions, source.review?.revision,
    { ...engineering, bench: source.bench.map(({owner, outcome, pending, ...test}) => test),
      findings: engineering.findings.map(({passed,...f}) => f) },
    source.network?.generation, source.network?.plan, !source.propertyId && source.sites]);
  const { differences, changedRooms } = roomChanges(snapshot, baseline);
  const review = latest?.data.action === 'review' && latest.version === version
    ? { ...stamp(latest), noRackReason: latest.data.noRackReason ?? null } : null;
  // A revision after transfer needs a review of the changed work. The first
  // meeting remains real. Before transfer it must follow the current review.
  const requirement = pmUserId && !prior ? meetingRequirement(source, pmUserId) : null;
  const held = active.findLast(row => row.data.action === 'meeting' && (
    prior ? row.eventNo < prior.eventNo : row.version === version && row.eventNo > (latest?.eventNo ?? Infinity)));
  // Until first acceptance, the recorded owner and the other attendee must
  // still qualify. Earlier entries remain in history if a new meeting is needed.
  const meeting = held?.data.action === 'meeting' && (prior ||
      (held.data.meetingOwnerId === source.ownerId && requirement?.attendeeIds.includes(held.data.attendeeId)))
    ? { ...stamp(held), heldOn: held.data.heldOn, attendee: held.data.attendee, attendeeId: held.data.attendeeId,
        ownerId: held.data.meetingOwnerId ?? null, summary: held.data.summary } : null;
  const accepted = prior?.version === version && review?.id === priorReviewId && !!meeting;
  const lastAccepted = prior ? stamp(prior) : null;
  const value = {
    ...snapshot, version, jobId, decisions, review, meeting, accepted, lastAccepted, differences, changedRooms,
    pmUserId, pmName: manager?.name ?? null, meetingRequirement: meeting ? null : requirement,
    history: events.slice(-40).reverse().map(row => ({ ...stamp(row), action: 'replyTo' in row.data ? 'reply' : row.data.action })),
  } satisfies Omit<KickoffPackage, 'visit'>;
  return { value, snapshot, proof: proofFor(value) };
}

function proofFor(pkg: Omit<KickoffPackage, 'visit'>): KickoffProof {
  const { engineering, accepted, version, pmUserId } = pkg;
  const gaps = pkg.decisions.filter(d => !d.answer);
  const unmapped = pkg.racks.some(r => !r.locked && !pkg.rooms.some(room => sameName(room.room, r.room)));
  // A signed change with no identifiable room stays a job-wide hold. Named
  // changes block only those rooms in addition to holding package sign-off.
  const scoped = new Set(pkg.rooms.flatMap(r => [...r.materials, ...r.drawings.flatMap(d => d.issues)]));
  const wide = pkg.blockers.filter(b => (!b.startsWith('Lock all current rack') || unmapped) && !scoped.has(b));
  if (!['local', 'completed'].includes(engineering.status) && !engineering.staleRooms.length)
    wide.push('Engineering review · ' + engineering.status);
  const rooms = pkg.rooms.map(room => {
    const current = accepted || (!!pkg.lastAccepted && !pkg.changedRooms.includes(room.key));
    const blockers = unique([
      ...wide, ...room.materials,
      ...room.drawings.flatMap(d => d.issues),
      ...(engineering.staleRooms.some(name => sameName(name, room.room)) ? ['Engineering review · stale'] : []),
      ...pkg.racks.filter(r => !r.locked && sameName(r.room, room.room)).map(r => 'Lock ' + r.name + '.'),
      ...gaps.filter(d => !d.roomKey || d.roomKey === room.key).map(d => d.issue + ' · ' + d.owner + ' · ' + d.dueDate),
      ...engineering.findings.filter(f => (f.room === 'Whole project' || sameName(f.room, room.room)) && f.status === 'incompatible')
        .map(f => 'Engineering · ' + f.title),
    ]);
    return {
      key: room.key, room: room.room, fingerprint: room.fingerprint, pmUserId, accepted: current, blockers,
      itemIds: room.itemIds, lineIds: room.lineIds,
      instructions: unique([...room.instructions,
        pkg.assumptions && 'Assumptions · ' + pkg.assumptions,
        pkg.exclusions && 'Excluded · ' + pkg.exclusions]),
      tests: room.tests,
      promises: unique([...room.promises, ...room.changes, ...pkg.shared]),
      drawings: [
        ...room.drawings.map(({ name, href }) => ({ name, href })),
        ...pkg.racks.filter(r => sameName(r.room, room.room)).map(r => ({
          name: r.name + ' · elevation and wiring v' + r.revision, href: '/rack-builder/racks/' + r.id,
        })),
      ],
    };
  });
  const blockers = unique([
    ...pkg.blockers, ...rooms.flatMap(r => r.blockers),
    ...engineering.bench.filter(t => t.pending).map(t => 'Engineering · ' + t.title),
    ...(!['local', 'completed'].includes(engineering.status) ? ['Engineering review · ' + engineering.status] : []),
    ...(!accepted ? ['Accept the current PM package.'] : []),
  ]);
  return { version, accepted, pmUserId, rooms, blockers };
}
