// An editable rack owns its cables. Other heads on the same job contribute read-only
// projections. Rebuild the projection from each owner, never from another projection.
import type { DeviceSpec, Placement } from '@shared/rackbuilder-rules';
import type { RackEndpoint } from '@shared/rack-wiring';
import type { SignalLink, SignalPlan, SignalUnit, Terminal } from '@shared/signal-types';
import { resolve, same } from '@shared/signal-wiring';
import { planSignals, refreshSignals } from './signals';
import { InputError } from './proposal-common';

type Peer = NonNullable<SignalUnit['peer']>;
export type PeerSignals = { rack: Peer; signals: SignalPlan };

const landings = (l: SignalLink) => [l.from, l.to, ...(l.circuit?.drops.map(d => d.terminal) ?? [])];
const manualKey = (rackId: string, placement: string) => 'placement:' + rackId + ':' + placement;

// Pre-project snapshots had rack-local placement IDs. Preserve their links and field
// ports, even when two racks both have e.g. placement "amp". Project source keys already
// name one unit of a job line and must stay constant when it moves between racks.
export function ownedSignals(id: string, previous?: SignalPlan): SignalPlan {
  if (!previous) return { units: [], links: [] };
  const renamed = new Map<string, string>();
  const units = previous.units.filter(u => !u.peer).map(u => {
    if (!u.placementId || u.sourceKey !== 'placement:' + u.placementId || !u.id.startsWith(u.sourceKey + '/')) return u;
    const key = manualKey(id, u.placementId) + u.id.slice(u.sourceKey.length);
    renamed.set(u.id, key);
    return { ...u, id: key };
  });
  const scope = (t: Terminal) => renamed.has(t.unit) ? { ...t, unit: renamed.get(t.unit)! } : t;
  const links = previous.links.filter(l => !l.owner).map(({ frozenBy: _lock, ...l }) => ({
    ...l, from: scope(l.from), to: scope(l.to),
    ...(l.circuit && { circuit: { ...l.circuit, drops: l.circuit.drops.map(d => ({ ...d, terminal: scope(d.terminal) })) } }),
  }));
  const routes = previous.routes?.filter(r => !r.owner).map(r => ({
    ...r, input: scope(r.input), output: scope(r.output), source: scope(r.source), destination: scope(r.destination),
  }));
  return { units, links, ...(routes && { routes }) };
}

// Keep project links until both sides are in scope. A remote end is not a removed
// terminal merely because we are rebuilding the first rack.
export function localSignals(id: string, placements: Placement[], specs: Map<string, DeviceSpec>, endpoints: RackEndpoint[], previous?: SignalPlan): SignalPlan {
  const owned = ownedSignals(id, previous);
  const scoped = placements.map(p => p.sourceKey ? p : { ...p, sourceKey: manualKey(id, p.id) });
  const { units } = planSignals(scoped, specs, endpoints, { units: owned.units, links: [] });
  for (const u of units) {
    // Power, switch and floor plan lookups still use the local placement key.
    if (u.placementId && u.sourceKey === manualKey(id, u.placementId)) u.sourceKey = 'placement:' + u.placementId;
  }
  return { ...owned, units };
}

export function projectSignals(local: SignalPlan, peers: PeerSignals[], warnings: string[]): SignalPlan {
  if (!peers.length) return refreshSignals(local);
  const byId = new Map(local.units.map(u => [u.id, u]));
  const foreign: SignalLink[] = [];
  const routes = [...local.routes ?? []];
  const locks = new Map<string, string>();
  const hasField = (u: SignalUnit) => u.ports.some(p => p.manual);
  for (const { rack, signals } of peers) {
    const duplicates = new Set<string>();
    for (const unit of signals.units) {
      const existing = byId.get(unit.id);
      if (!unit.ports.length) continue;
      if (rack.locked && (unit.placementId || !existing || hasField(unit))) locks.set(unit.id, rack.name);
      if (existing && unit.placementId) duplicates.add(unit.label);
      // An ordinary room device can appear in the job list of several racks.
      // A field-added socket is administered on the rack where it was recorded.
      if (existing && (!hasField(unit) || hasField(existing) || !!existing.placementId)) continue;
      const { placementId, ...other } = unit;
      byId.set(other.id, {
        ...other, peer: rack, name: rack.name + ' · ' + other.name,
        ...(placementId && other.sourceKey === 'placement:' + placementId && { sourceKey: manualKey(rack.id, placementId) }),
      });
    }
    if (duplicates.size) warnings.push('Confirm placement across racks. Also shown in ' + rack.name + ' · ' + [...duplicates].join(', '));
    for (const link of signals.links) foreign.push({ ...link, owner: rack });
    for (const route of signals.routes ?? []) routes.push({ ...route, owner: rack });
  }
  const links = local.links.map(link => {
    const frozenBy = landings(link).map(t => locks.get(t.unit)).find(Boolean);
    return frozenBy ? { ...link, frozenBy } : link;
  });
  return refreshSignals({ units: [...byId.values()], links: [...links, ...foreign], ...(routes.length && { routes }) });
}

// Layout changes and history restores can otherwise bypass the cable editor. Protect
// every end of an approved cross-rack cable, including secondary speaker drops.
export function protectConnections(before: SignalPlan, after: SignalPlan) {
  const key = (l: SignalLink) => JSON.stringify([
    l.owner?.id, landings(l).map(t => [t.unit, t.port]), l.label, l.speakerWire,
    l.circuit?.mode, l.circuit?.limit, l.circuit?.zone, l.circuit?.role, l.circuit?.drops.map(d => d.value),
    l.inspection?.state, l.inspection?.at, l.inspection?.by, l.inspection?.note,
  ]);
  // Restoring a version before a route was selected must not bypass the
  // route editor's protection of an approved incoming or outgoing cable.
  const pinned = before.links.filter(l => l.owner?.locked || l.frozenBy);
  const routes = (plan: SignalPlan) => (plan.routes ?? []).filter(r => !r.owner &&
    pinned.some(l => same(l.from, r.output) || same(l.to, r.input)))
    .map(r => JSON.stringify([r.input, r.output, r.source, r.destination].map(t => [t.unit, t.port]))).sort();
  if (pinned.length && JSON.stringify(routes(before)) !== JSON.stringify(routes(after)))
    throw new InputError('This video route uses a cable on a locked rack. Review the approved rack first.', 409);
  const previously = new Map(before.links.map(l => [key(l), l]));
  const next = new Map(after.links.map(l => [key(l), l]));
  for (const [id, link] of previously) {
    if (!link.owner?.locked && !link.frozenBy) continue;
    const saved = next.get(id);
    if (!saved || (!link.issue && saved.issue) || landings(link).some(t => resolve(before, t) && !resolve(after, t)))
      throw new InputError('A connected rack is locked for install. Review its connections before changing this rack.', 409);
  }
  for (const [id, link] of next) {
    if (!link.owner && !previously.has(id) && (link.frozenBy || link.issue))
      throw new InputError('A saved cable would use a locked, unavailable or occupied port. Review the project wiring first.', 409);
  }
}
