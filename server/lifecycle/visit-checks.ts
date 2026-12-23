import { phaseName, type FieldCheck, type VisitEvidence, type VisitView } from '@shared/field-visits';
import type { FieldEvidenceRow, FieldVisitRow } from '@shared/schema/field-visits';
import { atLeast } from '@shared/modules';
import { productCheckHold } from '@shared/product-checks';
import { isFieldUser, runsJobs } from '@shared/lifecycle';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { canSeePhotos } from '../photos/service';
import { keyFor, commissioning, visitMaterials, type Sources } from './visit-sources';
import { localDate } from './store';

export const placementAction = 'Obtain signed client placement before wall-close.';
export const fieldReader = (p: Principal) =>
  p.via !== 'device' &&
  atLeast(p.access.crm ?? 'none', 'view') &&
  isFieldUser(p) &&
  hasScope(p, 'projects', 'view') &&
  hasScope(p, 'crm', 'view');
export const fieldWriter = (p: Principal) => fieldReader(p) && hasScope(p, 'projects', 'edit');
export const planner = (p: Principal) => fieldWriter(p) && runsJobs(p);
export const visibleVisit = (p: Principal, row: FieldVisitRow) => runsJobs(p) || row.crewUserIds.includes(p.userId);

type ProofMap = Map<string, { day: string; video: boolean }>;
type Assessment = { view: VisitView; bases: Map<string, string> };
const uniq = (a: string[]) => [...new Set(a)];

export function evaluateVisits(
  rows: FieldVisitRow[],
  events: FieldEvidenceRow[],
  s: Sources,
  photos: ProofMap,
  actor?: Principal,
) {
  // A reported move invalidates only its room. A revised package and reissued
  // visit plan are required. Changing a date or dismissing a card cannot clear it.
  const moves = new Set(events.filter((e) => e.checkId === 'location').map((e) => e.basis));
  const cache = new Map<string, Assessment>();
  function evaluate(row: FieldVisitRow): Assessment {
    const cached = cache.get(row.id);
    if (cached) return cached;
    const room = s.rooms.find((r) => r.key === row.roomKey);
    const changed = !room || room.fingerprint !== row.fingerprint || moves.has(row.fingerprint);
    const plan = row.plan;
    const pm = s.crew.find((c) => c.id === row.managerId && c.manager);
    const manager = pm ? { id: pm.id, name: pm.name } : null;
    const person = (id: string) => ({ id, name: s.crew.find((p) => p.id === id)?.name ?? 'Reassign this person' });
    const crew = row.crewUserIds.map(person);
    const report = !!actor && visibleVisit(actor, row) && fieldWriter(actor) && !row.cancelledAt;
    const canManage = !!actor && planner(actor);
    const own = canManage && !!pm && pm.id === actor?.userId;
    const priorRow = rows.find(
      (v) => v.id === plan.priorVisitId && v.roomKey === row.roomKey && v.phase === 'prewire' && !v.cancelledAt,
    );
    const prior = priorRow && row.phase === 'pre_drywall' ? evaluate(priorRow).view : null;
    const { lines, engineering, installationBasis, unitBasis } = visitMaterials(row, room, s);
    const documentHolds: string[] = [];
    if (changed)
      documentHolds.push(
        moves.has(row.fingerprint)
          ? 'Location changed. Update the drawing and review this room at kickoff.'
          : 'Review the new room package and reissue this visit.',
      );
    if (!manager) documentHolds.push('Assign an active project manager.');
    if (!room?.accepted && !room?.blockers.length) documentHolds.push('Accept this room at kickoff.');
    documentHolds.push(...(room?.blockers ?? []), ...engineering);
    // Keep this visible on field and rack checks even after a previous dispatch.
    for (const line of lines) if (line.hold === productCheckHold) documentHolds.push(line.name + ' · ' + line.hold);
    if (s.deposit !== true) documentHolds.push('Confirm the cleared deposit before releasing work.');
    if (row.phase === 'pre_drywall' && !prior?.approved)
      documentHolds.push('Finish the prewire inspection for this room.');
    if (commissioning(row) && !room?.tests.length && !plan.extraTests.length)
      documentHolds.push('Add a feature to test from the signed scope.');
    if (row.cancelledAt) documentHolds.push('This visit was cancelled.');
    const prepHolds = uniq([
      ...documentHolds,
      ...lines.flatMap((l) => (l.hold && l.hold !== productCheckHold ? [l.name + ' · ' + l.hold + (l.eta ? ' Due ' + l.eta + '.' : '')] : [])),
    ]);
    const historyRows = events.filter((e) => e.visitId === row.id);
    const history: VisitEvidence[] = historyRows.map((e) => ({
      id: e.id,
      checkId: e.checkId,
      label: e.label,
      outcome: e.outcome,
      note: e.note,
      author: e.author,
      via: e.via,
      revision: e.revision,
      at: e.createdAt.toISOString(),
      signer: actor && canSeePhotos(actor) ? e.signer : null,
      dueDate:
        ['site', 'crew', 'trade', 'dispatch'].includes(e.checkId) &&
        e.dueDate &&
        e.dueDate === (e.snapshot as { visitDate?: string } | null)?.visitDate
          ? row.visitDate
          : e.dueDate,
      owner: e.ownerId ? person(e.ownerId) : null,
      photos: actor && canSeePhotos(actor) ? e.photos.filter((id) => photos.has(id)) : [],
      current: false,
    }));
    const checks: FieldCheck[] = [];
    const bases = new Map<string, string>();
    type CheckOptions = {
      group?: FieldCheck['group'];
      kind?: FieldCheck['kind'];
      needs?: FieldCheck['needs'];
      parents?: FieldCheck[];
      holds?: string[];
      prior?: string;
    };
    function add(id: string, label: string, options: CheckOptions = {}) {
      const { group = 'field', kind = 'crew', needs = null, parents = [], holds = [], prior = '' } = options;
      const isPrep = group === 'prepare';
      const basis = keyFor(
        row.revision,
        id,
        label,
        isPrep && id !== 'rack-bench' ? row.scheduleRevision : '',
        prior,
        parents.map((c) => (c.passed ? c.proof?.id : null)),
      );
      bases.set(id, basis);
      const raw = historyRows.find((e) => e.checkId === id && e.revision === row.revision);
      const proof = history.find((e) => e.id === raw?.id) ?? null;
      const mediaLost = raw?.photos.some((photo) => !photos.has(photo));
      const current = !!raw && (raw.outcome !== 'passed' || (raw.basis === basis && !mediaLost && !changed));
      if (proof) proof.current = current;
      const passed = !!proof && proof.outcome === 'passed' && current;
      const blockers = [...holds, ...parents.filter((c) => !c.passed).map((c) => 'First finish “' + c.label + '”.')];
      if (needs && actor && !canSeePhotos(actor)) blockers.push('Photos access is needed for this check.');
      const canRecord =
        report &&
        !(kind === 'ack' && blockers.length) &&
        (kind === 'pm' ? own : kind === 'manager' ? canManage : own || row.crewUserIds.includes(actor!.userId));
      const check: FieldCheck = {
        id,
        label,
        group,
        kind,
        needs,
        proof: current ? proof : null,
        passed,
        blockers: uniq(blockers),
        canRecord,
      };
      checks.push(check);
      return check;
    }
    const prepare = { group: 'prepare', kind: 'manager' } as const;
    const site = add('site', 'Confirm site access and conditions', prepare);
    const skills = add('crew', 'Confirm crew availability and skills', {
      ...prepare,
      holds:
        !crew.length || crew.some((c) => !s.crew.some((p) => p.id === c.id)) ? ['Assign active crew members.'] : [],
    });
    // Use current warehouse checks when every selected unit passed. A
    // missing bench flag cannot silently release a rack. An explicit failure
    // always needs a retest, even when a warehouse check is added later.
    const rackInstall = row.phase === 'install' && s.rackRooms.has(row.roomKey);
    const rackCheck =
      rackInstall &&
      (!unitBasis ||
        lines.some((l) => l.benchPassed < l.needed) ||
        historyRows.some((e) => e.checkId === 'rack-bench' && e.revision === row.revision))
        ? add('rack-bench', 'Verify the assembled rack on the bench', {
            ...prepare,
            kind: 'pm',
            prior: unitBasis ?? '',
            holds: [
              ...documentHolds,
              ...(!unitBasis || lines.some((l) => l.usable < l.needed)
                ? ['Receive and inspect the rack equipment.']
                : []),
              ...(lines.some((l) => l.pendingTest) ? ['Finish the required warehouse bench tests.'] : []),
            ],
          })
        : null;
    const readiness = [site, skills];
    if (rackCheck) readiness.push(rackCheck);
    if (plan.trade) readiness.push(add('trade', 'Confirm the trade dependency', prepare));
    const release = add('dispatch', 'Release this visit', {
      ...prepare,
      kind: 'pm',
      parents: readiness,
      prior: rackInstall ? (unitBasis ?? '') : undefined,
      holds: [...prepHolds, ...readiness.flatMap((c) => c.blockers)],
    });
    const prepared = release.blockers.length === 0;
    const dispatched = prepared && release.passed;
    const blockers = uniq([
      ...prepHolds,
      ...readiness
        .filter((c) => !c.passed || c.blockers.length)
        .flatMap((c) => (c.blockers.length ? c.blockers : [c.label + '.'])),
    ]);
    const fieldHolds = [...documentHolds];
    if (!dispatched) fieldHolds.push('Wait for the project manager to release this visit.');
    if (row.visitDate > localDate()) fieldHolds.push('Record actual work on or after the visit date.');
    if (lines.some((l) => !l.onSite)) fieldHolds.push('Confirm checkout or installation for the listed gear.');
    if (actor && !runsJobs(actor) && row.crewUserIds.includes(actor.userId)) {
      const ack = add('ack-' + actor.userId, 'I read the crew instructions', {
        group: 'prepare',
        kind: 'ack',
        parents: [release],
        holds: prepHolds,
      });
      if (!ack.passed) fieldHolds.push('Read and acknowledge the crew instructions.');
    }
    const field = (id: string, label: string, options: CheckOptions = {}) =>
      add(id, label, { ...options, holds: [...fieldHolds, ...(options.holds ?? [])] });
    const prerequisites: FieldCheck[] = [];
    if (plan.network) prerequisites.push(field('network', 'Verify live network connectivity before programming'));
    if (row.phase === 'trim') prerequisites.push(field('damage', 'Check access, cable damage and finish fit'));
    if (row.phase === 'initial') field('walk', 'Record access, trade details and measurements', { needs: 'photo' });
    if (row.phase === 'pre_drywall')
      field('walk', 'Walk the locations with the client', {
        needs: 'photo',
        prior: prior?.checks.find((c) => c.id === 'qc')?.proof?.id,
      });
    if (!['initial', 'pre_drywall', 'commissioning'].includes(row.phase)) {
      const action = {
        prewire: 'Confirm all planned cable work is finished',
        trim: 'Verify trim and terminations',
        install: 'Record physical equipment installation',
        programming: 'Record on-site programming',
        service: 'Record the service work',
      };
      prerequisites.push(field('work', action[row.phase as keyof typeof action], { parents: [...prerequisites] }));
    }
    if (row.phase === 'trim' || row.phase === 'prewire') {
      field('identity', 'Verify cable IDs at both ends', { parents: prerequisites });
      field('test', 'Record the cable performance test', { parents: prerequisites });
    }
    if (row.phase === 'prewire') field('length', 'Check service lengths against the plan', { parents: prerequisites });
    for (const [i, point] of plan.points.entries()) {
      for (const [role, label] of [
        ['wide', 'Wide view'],
        ['detail', 'Detail'],
        ['label', 'Labeled endpoints'],
        ['video', 'Route video'],
      ] as const) {
        field('point-' + i + '-' + role, point + ' · ' + label, {
          needs: role === 'video' ? 'video' : 'photo',
          parents: prerequisites,
        });
      }
    }
    if (row.phase === 'install' && !plan.points.length)
      field('room-photo', 'Photograph the installed equipment', { parents: prerequisites, needs: 'photo' });
    const features = uniq([...(commissioning(row) ? (room?.tests ?? []) : []), ...plan.extraTests]);
    for (const [i, feature] of features.entries()) {
      field('feature-' + i, feature, {
        parents: prerequisites,
        // A replacement or reconfiguration must be retested on site.
        prior: commissioning(row) ? installationBasis : undefined,
        holds:
          commissioning(row) && lines.some((l) => l.installed < l.needed)
            ? ['Confirm installed quantities in this room before testing.']
            : [],
      });
    }
    const qualityHolds = [...prepHolds];
    if (rackCheck && !rackCheck.passed) qualityHolds.push(rackCheck.label + '.');
    if (commissioning(row) && lines.some((l) => l.installed < l.needed))
      qualityHolds.push('Verify the installed equipment before approving room tests.');
    const quality = { kind: 'pm', group: 'quality' } as const;
    const technical = checks.filter((c) => c.group === 'field');
    const qc = add(
      'qc',
      row.phase === 'prewire'
        ? 'Approve the internal prewire inspection'
        : row.phase === 'trim'
          ? 'Approve the trim inspection'
          : 'Approve the on-site checks',
      { ...quality, parents: technical, holds: qualityHolds },
    );
    let final = qc;
    const split = rows.some((v) => v.phase === 'pre_drywall' && v.plan.priorVisitId === row.id && !v.cancelledAt);
    if ((row.phase === 'prewire' && plan.openWalls && !split) || row.phase === 'pre_drywall') {
      const walk =
        row.phase === 'prewire'
          ? field('walk', 'Walk the locations with the client', { needs: 'photo', parents: [qc] })
          : qc;
      const signed = add('placement', 'Verify signed client placement', {
        ...quality,
        needs: 'placement',
        parents: [walk],
        holds: qualityHolds,
      });
      final = add('conceal', 'Record the wall-close decision', { ...quality, parents: [signed], holds: qualityHolds });
    }
    const location = historyRows.find((e) => e.checkId === 'location' && e.basis === row.fingerprint);
    if (location) {
      const proof = history.find((e) => e.id === location.id)!;
      proof.current = true;
      checks.push({
        id: 'location',
        label: 'Revise the drawing for the new location',
        group: 'prepare',
        kind: 'pm',
        needs: null,
        proof,
        passed: false,
        canRecord: false,
        blockers: [],
      });
    }
    const done = final.passed && !qualityHolds.length && !checks.some((c) => c.proof && !c.passed);
    const issue = checks
      .filter((c) => c.proof && !c.passed)
      .sort((a, b) => (a.proof?.dueDate ?? '').localeCompare(b.proof?.dueDate ?? ''))[0];
    const placement = qc.passed && checks.find((c) => c.id === 'placement' && !c.passed);
    const nextCheck = checks.find((c) => !c.passed && c.kind !== 'ack');
    const next =
      done || row.cancelledAt
        ? null
        : {
            action: issue
              ? issue.proof!.note
              : (blockers[0] ?? (placement ? placementAction : (nextCheck?.label ?? 'Review the visit'))),
            owner:
              issue?.proof?.owner ??
              (!placement && nextCheck?.kind === 'crew' && !blockers.length ? crew[0] : manager) ??
              null,
            dueDate: issue?.proof?.dueDate ?? row.visitDate,
          };
    const view: VisitView = {
      id: row.id,
      version: row.version,
      roomKey: row.roomKey,
      room: row.room,
      phase: row.phase,
      visitDate: row.visitDate,
      fingerprint: row.fingerprint,
      revision: row.revision,
      crew,
      manager,
      plan,
      cancelled: !!row.cancelledAt,
      changed,
      blockers,
      canDispatch: prepared,
      dispatched,
      checks,
      history,
      materials: lines,
      done,
      approved: qc.passed && !qualityHolds.length,
      canReport: report,
      instructions: room?.instructions ?? [],
      drawings: room?.drawings ?? [],
      promises: room?.promises ?? [],
      next,
    };
    const result = { view, bases };
    cache.set(row.id, result);
    return result;
  }
  return rows.map(evaluate);
}

export function technicalProgress(views: VisitView[], sources: Sources) {
  const active = views.filter((v) => !v.cancelled);
  const prewire = active.filter((v) => v.phase === 'prewire');
  const started = active.some((v) => v.phase === 'install' && v.checks.some((c) => c.id === 'work' && c.passed));
  const describe = (v: VisitView) =>
    v.room + ' · ' + phaseName[v.phase] + ' · ' + (v.next?.action ?? 'Review remaining checks');
  // A completed prewire is a work event. An unsigned placement still holds
  // wall-close, and the internal inspection remains a separate decision.
  const prewireBlockers = prewire
    .filter(
      (v) =>
        v.changed ||
        v.checks.some(
          (c) => (c.group === 'field' && c.id !== 'walk' && !c.passed) || (c.id === 'qc' && c.proof && !c.passed),
        ),
    )
    .map(describe);
  const installBlockers = started ? [] : ['Record the first physical equipment installation.'];
  const open = active.filter((v) => v.phase !== 'service' && !v.done);
  const handoverBlockers = open
    .filter(
      (v) =>
        v.changed ||
        v.blockers.length ||
        v.checks.some((c) => c.group !== 'prepare' && !c.passed && (c.id !== 'qc' || !!c.proof)),
    )
    .map(describe);
  const blockers = open.map(describe);
  for (const room of sources.rooms) {
    if (!room.tests.length && !room.promises.length && !room.items.length) continue;
    if (!active.some((v) => v.roomKey === room.key && (v.phase === 'commissioning' || v.plan.commission))) {
      const text = room.room + ' · Plan on-site feature tests.';
      blockers.push(text);
      handoverBlockers.push(text);
    }
  }
  if (!active.length) {
    blockers.push('No active field visits.');
    handoverBlockers.push('No active field visits.');
  }
  return {
    prewirePlanned: prewire.length > 0,
    prewireComplete: prewire.length > 0 && !prewireBlockers.length,
    installationStarted: started,
    commissioned: started && !blockers.length,
    blockers: uniq([...blockers, ...installBlockers]),
    prewireBlockers,
    installBlockers,
    handoverBlockers: uniq([...handoverBlockers, ...installBlockers]),
  };
}
