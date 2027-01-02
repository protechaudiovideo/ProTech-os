import type { Cable, WiringPlan } from './model';

function follows(parent:Cable, child:Cable) {
  // A feed is an explicit join, not a shared device name or matching type.
  if (parent.to.device!==child.from.device || parent.state==='open' || child.state==='open') return false;
  if (parent.layer==='power' || child.layer==='power' || parent.layer==='network' || child.layer==='network')
    return parent.layer===child.layer;
  return true;
}

/**
 * Start at one cable, or all cables of a selected device. Keep the two walks
 * separate. On reaching a shared input or uplink, reversing direction would
 * incorrectly include every other display or client served by that feed.
 */
export function trace(plan:WiringPlan, selected:string): {devices:string[]; cables:string[]} {
  const devices = new Set<string>();
  const seeds = new Set<Cable>();
  const byId = new Map(plan.cables.map(c=>[c.id,c]));
  const before = new Map<Cable,Cable[]>();
  const after = new Map<Cable,Cable[]>();
  const circuits = new Map<string,Cable[]>();

  for (const c of plan.cables) {
    if (c.id===selected || c.from.device===selected || c.to.device===selected) seeds.add(c);
    if (c.circuit && c.layer==='speaker') {
      const key = JSON.stringify([c.circuit,c.from.device,c.from.port]);
      if (!circuits.has(key)) circuits.set(key,[]);
      circuits.get(key)!.push(c);
    }
    for (const id of new Set(c.upstream)) {
      const parent = byId.get(id);
      if (!parent || !follows(parent,c)) continue;
      if (!before.has(c)) before.set(c,[]);
      if (!after.has(parent)) after.set(parent,[]);
      before.get(c)!.push(parent);
      after.get(parent)!.push(c);
    }
  }
  // All drops sharing a physical speaker circuit use the same amp output.
  for (const drops of circuits.values()) if (drops.some(c=>seeds.has(c))) {
    for (const c of drops) seeds.add(c);
  }

  const included = new Set<Cable>();
  for (const direction of [before,after]) {
    const pending = new Set(seeds);
    for (const c of pending) {
      included.add(c);
      for (const next of direction.get(c) ?? []) pending.add(next);
    }
  }

  // Put sources first even when the job was opened at a remote endpoint.
  // Keep any erroneous cycle visible once instead of recursing indefinitely.
  const remaining = new Map<Cable,number>();
  const ordered:Cable[] = [];
  for (const c of included) {
    const count = before.get(c)?.filter(p=>included.has(p)).length ?? 0;
    if (count) remaining.set(c,count);
    else ordered.push(c);
  }
  for (const c of ordered) {
    for (const next of after.get(c) ?? []) {
      const count = remaining.get(next);
      if (count===1) {
        remaining.delete(next);
        ordered.push(next);
      } else if (count) remaining.set(next,count-1);
    }
  }
  for (const c of remaining.keys()) ordered.push(c);
  for (const c of ordered) {
    devices.add(c.from.device);
    devices.add(c.to.device);
  }
  if (!ordered.length && plan.devices.some(d=>d.id===selected)) devices.add(selected);
  return {devices:[...devices],cables:ordered.map(c=>c.id)};
}
