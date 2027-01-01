import type { SignalPlan, SignalUnit, SignalPort, Terminal, SignalLink, SignalEdit } from './signal-types';

export const same = (a: Terminal, b: Terminal) => a.unit === b.unit && a.port === b.port;
export const attached = (link: SignalLink, terminal: Terminal) => same(link.from, terminal) || same(link.to, terminal);
export const opposite = (link: SignalLink, terminal: Terminal) => same(link.from, terminal) ? link.to : link.from;
export function resolve(plan: SignalPlan, t: Terminal) {
  const unit = plan.units.find(u => u.id === t.unit);
  const port = unit?.ports.find(p => p.id === t.port);
  return unit && port ? {unit, port} : undefined;
}
export function describe(plan: SignalPlan, t: Terminal) {
  const result = resolve(plan, t);
  return result ? result.unit.name + ' · ' + result.port.label : 'Unavailable terminal';
}

// A return-only soundbar or extractor uses the TV's ARC socket. Its HDMI
// jack is on the source side of the video cable even when audio runs back.
export function mates(a: SignalPort, b: SignalPort) {
  if (a.direction === b.direction && a.direction !== 'both') return false;
  if (a.kind !== b.kind) return (a.kind === 'relay' && b.kind === 'contact') ||
    (a.kind === 'contact' && b.kind === 'relay');
  if (a.kind === 'hdmi' && ([a.protocol,b.protocol].some(p => p === 'return-only' || p === 'return-tv')))
    return !!a.arc && !!b.arc && a.protocol !== b.protocol;
  if (['hdmiCat','avip','other'].includes(a.kind)) return !!a.protocol && a.protocol === b.protocol;
  return !(a.protocol || b.protocol) || a.protocol === b.protocol;
}
export function blocked(plan: SignalPlan, u: SignalUnit, p: SignalPort, ignore?: SignalLink) {
  const claims = new Set([p.id, ...p.claims ?? []]);
  let powered = 0;
  for (const link of plan.links) {
    if (link === ignore) continue;
    const end = link.from.unit === u.id ? link.from : link.to.unit === u.id ? link.to : null;
    if (!end) continue;
    const other = u.ports.find(k => k.id === end.port);
    if (claims.has(end.port) || other?.claims?.some(c => claims.has(c))) return 'In use · ' + (other?.label ?? 'Check wiring');
    if (other?.kind === 'speaker' && other.direction === 'out') powered++;
  }
  if (p.kind === 'speaker' && p.direction === 'out' && u.maxPowered && powered >= u.maxPowered)
    return 'All amplified channels are in use';
}
function used(plan: SignalPlan, port: Terminal) {
  return plan.links.find(link => attached(link, port));
}
// Exclude occupied destinations. A change replaces only the selected cable,
// so a stale edit can never displace a cable at another input.
export function choices(plan: SignalPlan, selected: Terminal) {
  const source = resolve(plan, selected);
  const ignore = used(plan, selected);
  if (!source || blocked(plan, source.unit, source.port, ignore)) return [];
  return plan.units.filter(u => u.id !== selected.unit).flatMap(unit =>
    unit.ports.filter(port => mates(source.port, port) && !blocked(plan, unit, port, ignore))
      .map(port => ({ unit, port })));
}

export function incompatible(plan: SignalPlan, link: SignalLink, ignore?: SignalLink) {
  const a = resolve(plan, link.from), b = resolve(plan, link.to);
  if (!a || !b) return 'Device or terminal removed';
  if (a.unit.id === b.unit.id || !mates(a.port,b.port)) return 'Check signal and direction';
  return blocked(plan,a.unit,a.port,ignore) ?? blocked(plan,b.unit,b.port,ignore);
}
export function connect(plan: SignalPlan, edit: SignalEdit): SignalPlan | null {
  const {terminal, connect, label} = edit;
  const previous = used(plan, terminal);
  const links = plan.links.filter(l => l !== previous);
  if (!connect) return previous ? { ...plan, links } : null;
  const a = resolve(plan, terminal), b = resolve(plan, connect);
  if (!a || !b) return null;
  const reverse = a.port.direction === 'in' || b.port.direction === 'out';
  const [from, to] = reverse ? [connect, terminal] : [terminal, connect];
  const link: SignalLink = { from, to, ...(label?.trim() && {label:label.trim()}) };
  if (incompatible(plan, link, previous)) return null;
  return { ...plan, links:[...links, link] };
}

// Keep point-to-point HDMI chains together even when an IR controller is
// also connected to the transmitter. Never infer routing through a switch.
export function signalRuns(plan: SignalPlan): SignalLink[][] {
  const byId = new Map(plan.units.map(u => [u.id,u]));
  const input = new Map<string, SignalLink[]>(), output = new Map<string, SignalLink[]>();
  const video = (t: Terminal) => {
    const p = byId.get(t.unit)?.ports.find(x=>x.id===t.port);
    return p && (p.kind === 'hdmiCat' || (p.kind === 'hdmi' && !p.protocol));
  };
  for (const l of plan.links) if (!l.issue && video(l.from) && video(l.to)) {
    input.set(l.to.unit, [...input.get(l.to.unit) ?? [],l]);
    output.set(l.from.unit, [...output.get(l.from.unit) ?? [],l]);
  }
  const next = new Map<SignalLink, SignalLink>();
  for (const [id, incoming] of input) {
    const outgoing = output.get(id);
    const unit = byId.get(id);
    if (incoming.length === 1 && outgoing?.length === 1 && unit?.ports.some(p => p.kind === 'hdmiCat'))
      next.set(incoming[0],outgoing[0]);
  }
  const tails = new Set(next.values());
  const seen = new Set<SignalLink>();
  const runs: SignalLink[][] = [];
  for (const start of [...plan.links.filter(l=>!tails.has(l)), ...tails]) {
    const run: SignalLink[] = [];
    let l: SignalLink | undefined = start;
    while (l && !seen.has(l)) {
      run.push(l); seen.add(l); l=next.get(l);
    }
    if (run.length) runs.push(run);
  }
  return runs.sort((a,b)=>b.length-a.length);
}
