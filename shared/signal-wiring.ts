import { SPEAKER_WIRES, type SignalPlan, type SignalUnit, type SignalPort, type Terminal, type SignalLink, type SignalEdit } from './signal-types';

export const same = (a: Terminal, b: Terminal) => a.unit === b.unit && a.port === b.port;
export const branch = (link:SignalLink, t:Terminal) => !!link.circuit?.drops.some((d,i) => i>0 && same(d.terminal,t));
export const attached = (link: SignalLink, terminal: Terminal) => same(link.from, terminal) || same(link.to, terminal) || branch(link,terminal);
export const protectedLink = (link?:SignalLink) => !!(link?.owner || link?.frozenBy);
export const streamLink = (plan:SignalPlan,link:SignalLink) => resolve(plan,link.from)?.port.kind === 'avip';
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
    const ends = link.circuit ? [link.from, link.to, ...link.circuit.drops.slice(1).map(d=>d.terminal)] : [link.from,link.to];
    for (const end of ends) {
      if (end.unit !== u.id) continue;
      const other = u.ports.find(k => k.id === end.port);
      if (claims.has(end.port) || other?.claims?.some(c => claims.has(c))) return 'In use · ' + (other?.label ?? 'Check wiring');
      if (other?.kind === 'speaker' && other.direction === 'out') powered++;
    }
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
  if (!source || source.unit.peer?.locked || protectedLink(ignore) || (ignore && branch(ignore,selected)) ||
      blocked(plan, source.unit, source.port, ignore)) return [];
  return plan.units.filter(u => u.id !== selected.unit && !u.peer?.locked && !(source.unit.peer && u.peer)).flatMap(unit =>
    unit.ports.filter(port => mates(source.port, port) && !(ignore && branch(ignore,{unit:unit.id,port:port.id})) && !blocked(plan, unit, port, ignore))
      .map(port => ({ unit, port })));
}

export function incompatible(plan: SignalPlan, link: SignalLink, ignore?: SignalLink) {
  const a = resolve(plan, link.from), b = resolve(plan, link.to);
  if (!a || !b) return 'Device or terminal removed';
  if (a.unit.id === b.unit.id || !mates(a.port,b.port)) return 'Check signal and direction';
  return blocked(plan,a.unit,a.port,ignore) ?? blocked(plan,b.unit,b.port,ignore);
}
export function connect(plan: SignalPlan, edit: SignalEdit): SignalPlan | null {
  const {terminal, connect, label, speakerWire} = edit;
  const previous = used(plan, terminal);
  if (protectedLink(previous) || (previous && branch(previous,terminal))) return null;
  const links = plan.links.filter(l => l !== previous);
  if (!connect) return previous && speakerWire === undefined ? { ...plan, links } : null;
  const a = resolve(plan, terminal), b = resolve(plan, connect);
  if (!a || !b || a.unit.peer?.locked || b.unit.peer?.locked || (a.unit.peer && b.unit.peer)) return null;
  if (speakerWire !== undefined && (
    (speakerWire !== null && !SPEAKER_WIRES.includes(speakerWire)) ||
    (a.port.kind !== 'speaker' && a.port.kind !== 'distributed') || a.port.kind !== b.port.kind
  )) return null;
  // A rename keeps the same cable. A changed wire specification invalidates
  // the field check, even when edited from the receiving speaker.
  if (previous && same(opposite(previous,terminal),connect)) {
    const renamed = { ...previous };
    if (label?.trim()) renamed.label = label.trim(); else delete renamed.label;
    if (speakerWire !== undefined) {
      if (previous.issue || incompatible(plan, previous, previous)) return null;
      // The specification applies to the common run, including its other drops.
      for (const {terminal:to} of previous.circuit?.drops.slice(1) ?? []) {
        if (resolve(plan,to)?.unit.peer?.locked || incompatible(plan,{from:previous.from,to},previous)) return null;
      }
      if (speakerWire !== (previous.speakerWire ?? null)) {
        delete renamed.inspection;
        if (speakerWire) renamed.speakerWire = speakerWire;
        else delete renamed.speakerWire;
      }
    }
    return { ...plan, links:plan.links.map(l => l===previous ? renamed : l) };
  }
  if (previous && branch(previous,connect)) return null;
  const reverse = a.port.direction === 'in' || b.port.direction === 'out';
  const [from, to] = reverse ? [connect, terminal] : [terminal, connect];
  const link: SignalLink = { from, to, ...(label?.trim() && {label:label.trim()}) };
  if (incompatible(plan, link, previous)) return null;
  if (speakerWire) link.speakerWire = speakerWire;
  return { ...plan, links:[...links, link] };
}

export { routedRuns as signalRuns } from './signal-routing';
