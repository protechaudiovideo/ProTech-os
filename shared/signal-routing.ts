import type { PeerRack, SignalLink, SignalPlan, SignalPort, SignalUnit, Terminal } from './signal-types';

// Confirmed routing inside a device. The two outside ends let us detect a
// repatch without losing a useful record when a label or rack position changes.
export interface SignalRoute {
  owner?: PeerRack;
  output: Terminal;
  input: Terminal;
  source: Terminal;
  destination: Terminal;
  description: string;
}
export interface RouteEdit {
  route: Terminal;
  input: Terminal | null;
}

const same = (a: Terminal, b: Terminal) => a.unit === b.unit && a.port === b.port;
const key = (t: Terminal) => JSON.stringify([t.unit, t.port]);
const video = (p: SignalPort) =>
  (p.kind === 'hdmi' && !p.protocol) || (p.kind === 'hdmiCat' && !!p.protocol) ||
  (p.kind === 'usb' && p.protocol === 'dp-alt-mode') || (p.kind === 'avip' && p.protocol === 'maxcolor');
const switchedInput = (p: SignalPort) => !p.manual && p.direction === 'in' && video(p);
const mirrored = (u: SignalUnit) => /^OREI UHD(44-EXB400R|48-EX230)-K · Matrix$/.test(u.label);
const monitors = (u: SignalUnit) => /^(Denon|Marantz) /i.test(u.label);

function group(unit: SignalUnit, port: string) {
  // Both OREI outputs in the same numbered zone show the same source.
  if (mirrored(unit)) return port.replace(/^(hdmi|cat)-out-/, 'zone-');
  if (monitors(unit) && /^hdmi-out-[12]$/.test(port)) return 'main';
  return port;
}

function switchable(unit: SignalUnit, output: SignalPort) {
  if (output.manual || output.direction !== 'out' || !video(output)) return false;
  if (output.kind !== 'hdmi' && output.kind !== 'hdmiCat') return false;
  // A multiview output can combine four windows. It cannot be reduced to one route.
  if (unit.label === 'AVPro Edge AC-MV-41') return false;
  return unit.ports.filter(switchedInput).length > 1 &&
    (mirrored(unit) || monitors(unit) || /^Binary B-660-MTRX-/.test(unit.label) ||
     ['AVPro Edge AC-MX-42', 'Episode EA-MINI-5.1D-200', 'Transmitter · OREI UHD-WPE165-K'].includes(unit.label));
}

// Only fixed, documented pass-throughs. One connected input does not make a
// multi-input unit a fixed link. The Just Add Power chassis has one encoder per lane.
function fixedInput(unit: SignalUnit, output: SignalPort) {
  if (output.manual || !video(output)) return;
  const inputs = unit.ports.filter(switchedInput);
  if (unit.label === 'Binary B-260-HDMI-2A' && output.kind === 'hdmi')
    return inputs.find(p => p.id === 'hdmi-in-1');
  if (output.kind === 'avip' && output.protocol === 'maxcolor')
    return inputs.find(p => p.id === output.id.replace(/^stream-/, 'hdmi-in-'));
  if (output.kind === 'hdmi' && unit.label === 'Just Add Power MC-RX1')
    return inputs.find(p => p.protocol === 'maxcolor' && p.id === output.id.replace(/^hdmi-out-/, 'stream-'));
  if (unit.label === 'AVPro Edge AC-MV-41' && output.id.startsWith('loop-'))
    return inputs.find(p => p.id === output.id.replace(/^loop-/, 'hdmi-in-'));
  if (unit.part && /^(?:tx|rx\d*)$/.test(unit.part) && inputs.length === 1 &&
      (inputs[0].kind === 'hdmiCat' || unit.ports.some(p => p.kind === 'hdmiCat'))) return inputs[0];
}

function index(plan: SignalPlan) {
  const units = new Map(plan.units.map(u=>[u.id,u]));
  const port = (t: Terminal) => units.get(t.unit)?.ports.find(p=>p.id === t.port);
  const inputs = new Map<string,SignalLink>(), outputs = new Map<string,SignalLink>();
  for (const link of plan.links) {
    const a = port(link.from), b = port(link.to);
    if (link.issue || link.inspection?.state === 'review' || !a || !b || !video(a) || !video(b) || a.kind !== b.kind || a.protocol !== b.protocol) continue;
    inputs.set(key(link.to),link);
    outputs.set(key(link.from),link);
  }
  const routeAt = (output: Terminal) => plan.routes?.find(r=>same(r.output,output));
  function issue(route: SignalRoute) {
    const {input,output} = route;
    const unit = units.get(output.unit), a = port(input), b = port(output);
    if (!unit || input.unit !== output.unit || !a || !b || !switchedInput(a) || !switchable(unit,b))
      return 'Device or routing ports changed';
    const incoming = inputs.get(key(input)), outgoing = outputs.get(key(output));
    if (!incoming || !outgoing) return 'Check missing or changed video cables';
    if (!same(route.source,incoming.from) || !same(route.destination,outgoing.to))
      return 'Cable moved. Confirm the source again.';
    if (plan.routes?.some(r=>r !== route && r.output.unit === unit.id &&
        group(unit,r.output.port) === group(unit,output.port) && !same(r.input,input)))
      return 'Check the source on the paired output';
  }
  function predecessor(link: SignalLink) {
    const unit = units.get(link.from.unit), output = port(link.from);
    if (!unit || !output || outputs.get(key(link.from)) !== link) return;
    const route = routeAt(link.from);
    const input = route ? (!issue(route) ? route.input.port : undefined) : fixedInput(unit,output)?.id;
    return input ? inputs.get(key({unit:unit.id,port:input})) : undefined;
  }
  return {units,port,inputs,outputs,issue,routeAt,predecessor};
}

export function routeIssue(plan: SignalPlan, route: SignalRoute) {
  return index(plan).issue(route);
}

function summary(unit: SignalUnit, input: SignalPort, output: SignalPort) {
  return unit.name + ' · ' + input.label + ' → ' + output.label;
}

export function routeSummary(plan: SignalPlan, route: SignalRoute) {
  const unit = plan.units.find(u=>u.id === route.output.unit);
  const input = unit?.ports.find(p=>p.id === route.input.port);
  const output = unit?.ports.find(p=>p.id === route.output.port);
  return unit && input && output ? summary(unit,input,output) : route.description;
}

function protectedRoute(plan: SignalPlan, output: Terminal, previous?: SignalRoute) {
  return plan.links.some(l => (l.owner || l.frozenBy) &&
    (same(l.from,output) || (previous && same(l.to,previous.input))));
}

export function setRoute(plan: SignalPlan, edit: RouteEdit): SignalPlan | null {
  const {route:output,input} = edit;
  const graph = index(plan);
  const unit = graph.units.get(output.unit);
  const previous = graph.routeAt(output);
  const routes = (plan.routes ?? []).filter(r=>r !== previous);
  const outgoing = graph.outputs.get(key(output));
  if (unit?.peer || previous?.owner || protectedRoute(plan,output,previous)) return null;
  if (!input) return previous ? {...plan,routes} : null;
  const incoming = graph.inputs.get(key(input)), a = graph.port(input), b = graph.port(output);
  if (!unit || !a || !b || !incoming || !outgoing || incoming.frozenBy || incoming.owner) return null;
  const route = {output,input,source:incoming.from,destination:outgoing.to,description:summary(unit,a,b)};
  const result = {...plan,routes:[...routes,route]};
  const updated = index(result);
  if (updated.issue(route)) return null;
  const seen = new Set<SignalLink>();
  for (let l: SignalLink | undefined = outgoing; l; l = updated.predecessor(l)) {
    if (seen.has(l)) return null;
    seen.add(l);
  }
  return result;
}

export function routeOptions(plan: SignalPlan, output: Terminal) {
  const graph = index(plan);
  const unit = graph.units.get(output.unit), port = graph.port(output);
  if (!unit || !port || !switchable(unit,port)) return;
  const current = graph.routeAt(output);
  const outgoing = graph.outputs.get(key(output));
  if (!current && !outgoing) return;
  const options = unit.ports.filter(switchedInput).flatMap(p => {
    const input = {unit:unit.id,port:p.id};
    const link = graph.inputs.get(key(input));
    if (!link) return [];
    return [{port:p,source:graph.units.get(link.from.unit)!.name,sourcePort:graph.port(link.from)!.label,
      available:!!setRoute(plan,{route:output,input})}];
  });
  return {current,options,issue:current && graph.issue(current),
    readOnly:!!(unit.peer || current?.owner || protectedRoute(plan,output,current))};
}

// Use the same fixed pass-through and verified matrix decisions in the
// rack's signal runs and the project-wide graph. Keys are links in this plan.
export function routePredecessors(plan: SignalPlan): Map<SignalLink,SignalLink> {
  const graph = index(plan);
  const prev = new Map<SignalLink,SignalLink>();
  for (const link of plan.links) {
    const incoming = graph.predecessor(link);
    if (incoming) prev.set(link,incoming);
  }
  return prev;
}

// A confirmed route may feed several outputs. Emit each physical cable or
// subscription once, including when branches overlap. A display search follows
// its own ancestors without bringing unrelated sibling displays into the result.
export function routedRuns(plan: SignalPlan, match?: (link: SignalLink)=>boolean): SignalLink[][] {
  const prev = routePredecessors(plan);
  const next = new Map<SignalLink,SignalLink[]>();
  for (const [link,incoming] of prev) {
    next.set(incoming,[...next.get(incoming) ?? [],link]);
  }
  const selected = new Set<SignalLink>();
  if (match) {
    const stack = plan.links.filter(match);
    while (stack.length) {
      const l = stack.pop()!;
      if (selected.has(l)) continue;
      selected.add(l);
      stack.push(...next.get(l) ?? []);
    }
    for (const l of selected) {
      const parent = prev.get(l);
      if (parent) selected.add(parent);
    }
  }
  const seen = new Set<SignalLink>();
  const runs: SignalLink[][] = [];
  for (const first of [...plan.links.filter(l=>!prev.has(l)),...plan.links]) {
    if (seen.has(first)) continue;
    const stack = [first], run: SignalLink[] = [];
    while (stack.length) {
      const l = stack.pop()!;
      if (seen.has(l)) continue;
      seen.add(l);
      if (!match || selected.has(l)) run.push(l);
      stack.push(...next.get(l) ?? []);
    }
    if (run.length) runs.push(run);
  }
  return runs.sort((a,b)=>b.length-a.length);
}
