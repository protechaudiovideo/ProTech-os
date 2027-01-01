import type { WiringPanel, WiringPlan, WiringSocket } from './rack-wiring';

/** Only recorded labels. A printed identifier does not authorize changing PoE or AC ratings. */
export interface WiringPath {
  patch?: string;
  run?: string;
  jack?: string;
  injector?: string;
  adapter?: string;
}

export interface WiringPathEdit {
  deviceId: string;
  number: number;
  /** Replace the socket details, null clears them. Omit feed to leave the panel's common feed untouched. */
  path: (WiringPath & { feed?: string | null }) | null;
}

export const pathFields = ['injector', 'patch', 'run', 'jack', 'adapter'] as const;
export const pathMax = 120;
const normalize = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
const matches = (a?: string | null, b?: string | null) => !!a && !!b && normalize(a) === normalize(b);
export function panelSockets(panel: WiringPanel): WiringSocket[] {
  return panel.sfpSockets?.length ? [...panel.sockets, ...panel.sfpSockets] : panel.sockets;
}
const point = (panel: WiringPanel, socket: WiringSocket) =>
  panel.name + ' · ' + (socket.medium ? socket.medium.toUpperCase() + ' ' : panel.kind === 'power' ? 'Outlet ' : 'Port ') + socket.number;

export function pathProblem(plan: WiringPlan, edit: WiringPathEdit): string | undefined {
  const p = plan.panels.find(item => item.deviceId === edit.deviceId);
  const s = p && panelSockets(p).find(item => item.number === edit.number);
  if (!p || !s?.sourceKey) return 'Select an assigned outlet or port.';
  if (edit.path === null) return;
  const { feed, ...details } = edit.path;
  const fields = Object.keys(details) as (keyof WiringPath)[];
  if (fields.some(f => !pathFields.includes(f) || (f === 'adapter') !== (p.kind === 'power')))
    return 'Use network details on a port and a power adapter on an outlet.';
  if ([...Object.values(details), ...(feed != null ? [feed] : [])].some(v =>
      typeof v !== 'string' || !v.trim() || v.length > pathMax || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(v)))
    return 'Use a single line of up to ' + pathMax + ' characters per label.';
  for (const panel of plan.panels) {
    if (panel.kind !== p.kind) continue;
    if (panel !== p && matches(feed, panel.feed))
      return 'That feed is already on ' + panel.name + '. Include the exact upstream outlet or port.';
    for (const socket of panelSockets(panel)) {
      if (socket === s || !socket.path) continue;
      // Model names on adapters and injectors may repeat. Only named terminations are exclusive.
      for (const key of ['patch', 'run', 'jack'] as const) {
        if (matches(details[key], socket.path[key])) {
          const which = { patch: 'patch position', run: 'cable run', jack: 'room jack' }[key];
          return 'That ' + which + ' is already on ' + point(panel, socket) + '. Include the panel or room.';
        }
      }
    }
  }
}

/** Preserve the immutable plan returned to other readers, especially historical and locked copies. */
export function editWiringPath(plan: WiringPlan, edit: WiringPathEdit): WiringPlan | null {
  if (pathProblem(plan, edit)) return null;
  const { feed, ...details } = edit.path ?? {};
  const path: WiringPath = {};
  for (const key of pathFields) if (details[key]) path[key] = details[key]!.trim();
  return { ...plan, panels: plan.panels.map(panel => {
    if (panel.deviceId !== edit.deviceId) return panel;
    const update = (socket: WiringSocket) => {
      if (socket.number !== edit.number) return socket;
      const updated = { ...socket };
      if (Object.keys(path).length) updated.path = path;
      else delete updated.path;
      return updated;
    };
    const next: WiringPanel = { ...panel, sockets: panel.sockets.map(update) };
    if (panel.sfpSockets) next.sfpSockets = panel.sfpSockets.map(update);
    if (feed === null) delete next.feed;
    else if (feed) next.feed = feed.trim();
    return next;
  }) };
}

/** Rehydrate by the assigned endpoint. A replacement in the same numbered hole gets no old route. */
export function carryWiringPaths(before: WiringPlan, panels: WiringPanel[], warnings: Set<string>) {
  const key = (p: WiringPanel, s: WiringSocket) => JSON.stringify([p.kind, s.sourceKey, s.reserved ? p.sourceKey : null]);
  const byEnd = new Map<string, WiringSocket | null>();
  for (const p of panels) for (const s of panelSockets(p)) if (s.sourceKey) {
    const id = key(p, s);
    byEnd.set(id, byEnd.has(id) ? null : s);
  }
  for (const p of before.panels) {
    if (p.feed) {
      const next = panels.filter(n => n.kind === p.kind && n.sourceKey === p.sourceKey);
      if (next.length === 1 && next[0].name.replace(/^U\d+ · /,'') === p.name.replace(/^U\d+ · /,'')) next[0].feed = p.feed;
      else warnings.add(p.name + ' — review the previous feed ' + p.feed + ' after the equipment change.');
    }
    for (const socket of panelSockets(p)) if (socket.path && socket.sourceKey) {
      // Manual map links are applied after automatic planning. Their own
      // installer paths are restored there once both jacks are validated.
      if (p.kind === 'network' && before.network?.links.some(link => link.manual &&
        [link.a, link.b].some(end => socket.interconnect
          ? end.unit === p.sourceKey && end.port === 'socket-' + socket.number
          : end.unit === socket.sourceKey && end.port === socket.endpointPort))) continue;
      const dest = byEnd.get(key(p, socket));
      // A validated injector from Network Planner may already occupy the
      // route. Keep field terminations and flag any conflicting injector.
      if (dest?.path?.injector && (!socket.path.injector || matches(dest.path.injector, socket.path.injector))) {
        dest.path = { ...socket.path, ...dest.path };
      } else if (!dest || dest.path) {
        warnings.add(socket.label + ' — check the previous route from ' + point(p, socket) + '.');
      } else dest.path = { ...socket.path };
    }
  }
}

/**
 * A technician may connect a switch cable starting at either end. Orient its
 * two jacks from the one gateway in that connected group, independent of edit
 * order. A free-text feed is a fallback only when the group has no gateway.
 * Operates on a fresh plan, never on a historical snapshot.
 */
export function orientNetwork(plan: WiringPlan): void {
  const switches = plan.panels.filter(p => p.kind === 'network' && !p.cameraOnly);
  const byId = new Map(switches.map(p => [p.deviceId, p]));
  const visited = new Set<WiringPanel>();
  for (const first of switches) {
    if (visited.has(first)) continue;
    const group = new Set([first]);
    const edges: { a: WiringPanel; b: WiringPanel; jack: WiringSocket; peer: WiringSocket }[] = [];
    let manual = false;
    for (const a of group) {
      visited.add(a);
      for (const jack of panelSockets(a)) {
        if (jack.manual && jack.interconnect) manual = true;
        if (jack.interconnect !== 'switch' || !jack.pairedDeviceId) continue;
        const b = byId.get(jack.pairedDeviceId);
        if (!b || visited.has(b)) continue;
        const peer = panelSockets(b).find(s => s.number === jack.pairedNumber &&
          s.interconnect === 'switch' && s.pairedDeviceId === a.deviceId && s.pairedNumber === jack.number);
        if (!peer) continue;
        edges.push({ a, b, jack, peer });
        group.add(b);
      }
    }
    if (!manual || !edges.length) continue;
    const gateways = [...group].flatMap(p => panelSockets(p).filter(s => s.interconnect === 'gateway').map(() => p));
    const roots = gateways.length ? gateways : [...group].filter(p => p.feed);
    if (roots.length !== 1 || edges.length !== group.size - 1) {
      plan.warnings.push(first.name + ' — confirm a single upstream feed before tracing switch links.');
      continue;
    }
    const direct = (s: WiringSocket, downstream: boolean) => {
      if (!s.manual && !!s.downstream !== downstream) {
        const key = s.autoLabel != null ? 'autoLabel' : 'label';
        const original = s[key]!.replace(/^Uplink · /, '');
        s[key] = downstream ? original : 'Uplink · ' + original;
      }
      s.downstream = downstream;
    };
    const connected = new Set(roots);
    for (const parent of connected) for (const { a, b, jack, peer } of edges) {
      if (a !== parent && b !== parent) continue;
      const child = a === parent ? b : a;
      if (connected.has(child)) continue;
      direct(jack, a === parent);
      direct(peer, b === parent);
      connected.add(child);
    }
  }
}

// A manually drawn pair without an established direction is a cable, not
// evidence that an upstream network service exists on either switch.
const isUplink = (s: WiringSocket) => s.reserved && !s.downstream &&
  !(s.manual && s.interconnect === 'switch' && s.downstream == null);

export interface SocketTrace {
  /** Signal or AC segments, upstream first. A switch's AC supply is separate from its data path. */
  steps: string[];
  powerSteps?: string[];
  warnings: string[];
}

function segments(path?: WiringPath) {
  const names = { patch:'Patch', run:'Run', jack:'Jack', injector:'Injector', adapter:'Adapter' };
  return pathFields.flatMap(key => path?.[key] ? [names[key] + ' · ' + path[key]] : []);
}

/** Never infer physical links from similar names, or turn a reserved uplink into a confirmed one. */
export function traceSocket(plan: WiringPlan, panel: WiringPanel, socket: WiringSocket): SocketTrace {
  const warnings = new Set<string>();
  type Edge = { panel: WiringPanel; socket: WiringSocket };
  const feeds = (kind: WiringPanel['kind'], target: string) => plan.panels.flatMap(p =>
    p.kind !== kind ? [] : panelSockets(p).filter(s => (!s.reserved || s.downstream) && s.sourceKey === target).map(s => ({ panel:p, socket:s })));
  const check = (p: WiringPanel, s: WiringSocket) => {
    const ac = p.kind === 'power';
    const units = ac ? 'AC' : 'PoE';
    if (s.estimate || (ac && s.watts == null)) warnings.add(s.label + ' — check the actual ' + units + ' load.');
    if (s.path?.injector) warnings.add('Verify the injector supply, PoE settings and device requirements. Any switch allowance remains reserved.');
    if (!ac && (s.watts ?? 0) > (s.poeMaxW ?? 0)) warnings.add(point(p,s) + ' — check the PoE port limit.');
    if (p.budgetW == null && (ac || p.usedW > 0)) warnings.add(p.name + ' — ' + units + ' capacity unknown.');
    if (p.budgetW != null && p.usedW > p.budgetW) warnings.add(p.name + ' — ' + units + ' budget exceeded.');
  };
  const follow = (edge: Edge): string[] => {
    const seen = new Set<string>();
    const path: string[] = [];
    let current: Edge | undefined = edge;
    while (current) {
      const p: WiringPanel = current.panel;
      const s: WiringSocket = current.socket;
      if (seen.has(p.sourceKey)) {
        warnings.add('Loop at ' + p.name + '. Check its upstream connection.');
        break;
      }
      seen.add(p.sourceKey);
      check(p,s);
      const uplink = p.kind === 'network' && isUplink(s);
      if (uplink) path.unshift(...segments(s.path).reverse(), point(p,s));
      else path.unshift(point(p,s), ...segments(s.path));
      if (current === edge && !uplink) path.push(s.label);
      const parents = feeds(p.kind,p.sourceKey);
      if (parents.length > 1) {
        warnings.add('Multiple upstream connections for ' + p.name + '. Confirm the correct feed.');
        break;
      }
      current = parents[0];
      const upstream = p.kind === 'network' && !p.cameraOnly ? panelSockets(p).find(isUplink) : null;
      if (!uplink && upstream && (current || upstream.sourceKey || p.feed))
        path.unshift(...segments(upstream.path).reverse(), point(p,upstream));
      if (p.feed) path.unshift('Feed · ' + p.feed);
      else if (!current && upstream?.sourceKey) path.unshift(upstream.label);
    }
    return path;
  };
  if (!socket.sourceKey) return { steps:[point(panel,socket)], warnings:['No assigned endpoint.'] };
  const steps = follow({panel,socket});
  // These are explicit device-to-device cables. Leave the original switch
  // route and its field label intact, including when no such cables exist.
  if (panel.kind === 'network' && !socket.reserved && plan.network) {
    const map = plan.network;
    const name = (unit: string, port: string) => {
      const d = map.devices.find(device => device.key === unit);
      const jack = d?.profile.ports.find(p => p.id === port);
      return d && jack && d.name + ' · ' + jack.label;
    };
    const seen = new Set<string>([socket.sourceKey]);
    for (const unit of seen) {
      const cables = map.links.filter(l => l.sonosFeed && l.a.unit === unit);
      if (!cables.length) break;
      const { a, b } = cables[0];
      const left = name(a.unit, a.port), right = name(b.unit, b.port);
      if (cables.length !== 1 || seen.has(b.unit) || !left || !right) {
        warnings.add('Review the downstream Sonos cable at ' + (left || socket.label) + '.');
        break;
      }
      steps.push(left, right);
      seen.add(b.unit);
    }
  }
  if (!socket.reserved && feeds(panel.kind, socket.sourceKey).length > 1)
    warnings.add('Multiple assignments for ' + socket.label + '. Check the destination.');
  const power = panel.kind === 'network' ? feeds('power',panel.sourceKey) : [];
  if (power.length > 1) warnings.add('Multiple AC assignments for ' + panel.name + '. Check the feed.');
  const powerSteps = power.length === 1 ? follow(power[0]) : undefined;
  return { steps, ...(powerSteps && {powerSteps}), warnings:[...warnings] };
}
