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
const point = (panel: WiringPanel, socket: WiringSocket) =>
  panel.name + (panel.kind === 'power' ? ' · Outlet ' : ' · Port ') + socket.number;

export function pathProblem(plan: WiringPlan, edit: WiringPathEdit): string | undefined {
  const p = plan.panels.find(item => item.deviceId === edit.deviceId);
  const s = p?.sockets.find(item => item.number === edit.number);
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
    for (const socket of panel.sockets) {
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
    const next: WiringPanel = { ...panel, sockets: panel.sockets.map(socket => {
      if (socket.number !== edit.number) return socket;
      const updated = { ...socket };
      if (Object.keys(path).length) updated.path = path;
      else delete updated.path;
      return updated;
    }) };
    if (feed === null) delete next.feed;
    else if (feed) next.feed = feed.trim();
    return next;
  }) };
}

/** Rehydrate by the assigned endpoint. A replacement in the same numbered hole gets no old route. */
export function carryWiringPaths(before: WiringPlan, panels: WiringPanel[], warnings: Set<string>) {
  const key = (p: WiringPanel, s: WiringSocket) => JSON.stringify([p.kind, s.sourceKey, s.reserved ? p.sourceKey : null]);
  const byEnd = new Map<string, WiringSocket | null>();
  for (const p of panels) for (const s of p.sockets) if (s.sourceKey) {
    const id = key(p, s);
    byEnd.set(id, byEnd.has(id) ? null : s);
  }
  for (const p of before.panels) {
    if (p.feed) {
      const next = panels.filter(n => n.kind === p.kind && n.sourceKey === p.sourceKey);
      if (next.length === 1 && next[0].name.replace(/^U\d+ · /,'') === p.name.replace(/^U\d+ · /,'')) next[0].feed = p.feed;
      else warnings.add(p.name + ' — review the previous feed ' + p.feed + ' after the equipment change.');
    }
    for (const socket of p.sockets) if (socket.path && socket.sourceKey) {
      const dest = byEnd.get(key(p, socket));
      if (!dest || dest.path) {
        warnings.add(socket.label + ' — check the previous route from ' + point(p, socket) + '.');
      } else dest.path = { ...socket.path };
    }
  }
}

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
    p.kind !== kind ? [] : p.sockets.filter(s => !s.reserved && s.sourceKey === target).map(s => ({ panel:p, socket:s })));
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
      const uplink = p.kind === 'network' && s.reserved;
      if (uplink) path.unshift(...segments(s.path).reverse(), point(p,s));
      else path.unshift(point(p,s), ...segments(s.path));
      if (current === edge && !uplink) path.push(s.label);
      const parents = feeds(p.kind,p.sourceKey);
      if (parents.length > 1) {
        warnings.add('Multiple upstream connections for ' + p.name + '. Confirm the correct feed.');
        break;
      }
      current = parents[0];
      const upstream = p.kind === 'network' && !p.cameraOnly ? p.sockets.find(u => u.reserved) : null;
      if (!uplink && upstream && (current || upstream.sourceKey || p.feed))
        path.unshift(...segments(upstream.path).reverse(), point(p,upstream));
      if (p.feed) path.unshift('Feed · ' + p.feed);
      else if (!current && upstream?.sourceKey) path.unshift(upstream.label);
    }
    return path;
  };
  if (!socket.sourceKey) return { steps:[point(panel,socket)], warnings:['No assigned endpoint.'] };
  const steps = follow({panel,socket});
  if (!socket.reserved && feeds(panel.kind, socket.sourceKey).length > 1)
    warnings.add('Multiple assignments for ' + socket.label + '. Check the destination.');
  const power = panel.kind === 'network' ? feeds('power',panel.sourceKey) : [];
  if (power.length > 1) warnings.add('Multiple AC assignments for ' + panel.name + '. Check the feed.');
  const powerSteps = power.length === 1 ? follow(power[0]) : undefined;
  return { steps, ...(powerSteps && {powerSteps}), warnings:[...warnings] };
}
