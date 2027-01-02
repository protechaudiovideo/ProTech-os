import { createHash } from 'node:crypto';
import { and, eq, or } from 'drizzle-orm';
import { buildFlow } from '@shared/project-flow/build';
import type { FlowRack, WiringPlan } from '@shared/project-flow/model';
import { trace } from '@shared/project-flow/trace';
import type { RackDoc } from '@shared/rackbuilder-rules';
import { db, projectRacks, projects, rackVersions } from '../db';
import { equipmentInRoom, jobEquipment } from './job-link';
import { localSignals, ownedSignals, type PeerSignals } from './project-signals';
import { InputError } from './proposal-common';
import { getSettings, liveSnapshots, specMap, wiringFor, wiringInventory, type Snapshot } from './racks';

// Resolve the anchor, its current siblings and every head in one statement.
// A null project key never joins two unlinked racks. Names are not job IDs.
async function currentRacks(rackId: string) {
  const scope = db.select({ id: projectRacks.id, jobId: projects.coreProjectId })
    .from(projectRacks)
    .innerJoin(projects, eq(projects.id, projectRacks.projectId))
    .where(and(eq(projectRacks.id, rackId), eq(projects.archived, false)))
    .as('flow_scope');
  const rows = await db.select({
    rack: projectRacks, jobId: projects.coreProjectId, doc: rackVersions.doc,
    wiring: rackVersions.wiring, specs: rackVersions.deviceSnapshots,
  }).from(projectRacks)
    .innerJoin(projects, eq(projects.id, projectRacks.projectId))
    .innerJoin(scope, or(eq(projectRacks.id, scope.id), eq(projects.coreProjectId, scope.jobId)))
    .innerJoin(rackVersions, and(eq(rackVersions.rackId, projectRacks.id), eq(rackVersions.version, projectRacks.currentVersion)))
    .where(eq(projects.archived, false))
    .orderBy(projectRacks.id);
  const heads = rows.map(({rack, doc, wiring, jobId, specs}) => ({
    id: rack.id, version: rack.currentVersion, locked: rack.approvedVersion === rack.currentVersion,
    doc: doc as RackDoc, wiring, jobId, captured: specs as Snapshot[],
  }));
  const anchor = heads.find(h => h.id === rackId.toLowerCase());
  if (!anchor) throw new InputError('Rack not found', 404);
  return anchor.doc.isSample ? [anchor] : heads.filter(h => !h.doc.isSample);
}

export async function projectFlow(rackId: string): Promise<WiringPlan> {
  const heads = await currentRacks(rackId);
  const editable = heads.filter(h => !h.locked);
  const jobId = editable.find(h => !h.doc.isSample)?.jobId;
  const [job, live, settings] = await Promise.all([
    jobId ? jobEquipment(jobId) : undefined,
    liveSnapshots(editable.flatMap(h => h.doc.devices.map(d => d.modelId))),
    getSettings(),
  ]);
  const racks = heads.map(h => {
    const equipment = job && !h.locked ? equipmentInRoom(job, h.doc.rack) : undefined;
    const specs = specMap(h.captured);
    if (!h.locked) for (const d of h.doc.devices) {
      const fresh = live.get(d.modelId);
      if (fresh) specs.set(d.modelId, fresh);
    }
    return { ...h, name: h.doc.rack.name, equipment, specs };
  });

  // As in the editor, only the owning rack can supply a signal connection.
  // Never repeat the job and device lookups for each pair of racks.
  const peers: PeerSignals[] = racks.length < 2 ? [] : racks.map(({id, name, locked, doc, wiring, equipment, specs}) => {
    const { placements, endpoints } = wiringInventory(doc, equipment);
    const signals = locked ? ownedSignals(id, wiring?.signals) : localSignals(id, placements, specs, endpoints, wiring?.signals);
    return {rack: {id, name, locked}, signals};
  });
  const active = new Set(racks.map(r => r.id));
  const inputs: FlowRack[] = racks.map(({id, name, doc, specs, locked, version, equipment, wiring: saved}) => {
    // Frozen plans may contain a former sibling's read-only projection.
    // Keep only siblings in scope, with no new job data added to a locked rack.
    const wiring = locked ? { ...saved, panels: saved?.panels ?? [], warnings: saved?.warnings ?? [] }
      : wiringFor(settings, doc, specs, equipment, saved, id, peers.filter(p => p.rack.id !== id));
    if (locked && wiring.signals) {
      const s = wiring.signals;
      wiring.signals = {
        ...s,
        units: s.units.filter(u => !u.peer || active.has(u.peer.id)),
        links: s.links.filter(l => !l.owner || active.has(l.owner.id)),
        routes: s.routes?.filter(r => !r.owner || active.has(r.owner.id)),
      };
    }
    return {id, name, locked, version, wiring, doc, endpoints: equipment?.endpoints ?? []};
  });
  return buildFlow(inputs);
}

// Cable IDs belong to a rendering. A same-version autosave can change which
// two terminals a short code denotes, so trace only the previously read graph.
export async function readProjectFlow(rackId: string, selected?: string, expectedRevision?: string) {
  if (selected && !expectedRevision) throw new InputError('Read the flow first and supply its revision to trace a connection.');
  const plan = await projectFlow(rackId);
  const revision = createHash('sha256').update(JSON.stringify(plan)).digest('hex');
  if (expectedRevision && revision !== expectedRevision) throw new InputError('Project wiring changed. Read the latest flow before tracing.', 409);
  if (selected && !plan.devices.some(d => d.id === selected) && !plan.cables.some(c => c.id === selected))
    throw new InputError('Device or cable not found in this project flow.', 404);
  return {
    ...plan, revision, webUrl: '/rack-builder/racks/' + rackId + '?wiring=flow',
    ...(selected && { trace: trace(plan, selected) }),
  };
}
