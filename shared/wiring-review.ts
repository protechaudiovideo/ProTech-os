import type { WiringPlan } from './rack-wiring';
import type { SignalPlan, SignalPort, SignalUnit, Terminal } from './signal-types';
import { attached, choices, mates } from './signal-wiring';

export interface SuggestedCable {
  terminal: Terminal;
  connect: Terminal;
  reason: string;
}
const sections = {
  dependency: 'Check connections',
  verify: 'Verify ports',
  mapped: 'Mapped ports',
  service: 'Power and network',
  passive: 'Accessories and software',
};
type ReviewKind = keyof typeof sections;
interface ReviewItem { unit: string; name: string; reason: string }
export interface ConnectionReview {
  suggestions: SuggestedCable[];
  groups: { kind: ReviewKind; title: string; items: ReviewItem[] }[];
}

type End = { unit: SignalUnit; port: SignalPort };
const terminal = (end: End): Terminal => ({ unit: end.unit.id, port: end.port.id });
const roomKey = (unit: SignalUnit) => unit.location?.trim().toLowerCase().replace(/\s+/g, ' ');

// A choice is also allowed to move a wire. Suggestions can only fill unused
// sockets, including unused shared jacks, and never edit a neighboring rack.
function canSuggest(plan: SignalPlan, from: End, to: End) {
  if (from.unit.id === to.unit.id || [from, to].some(end =>
    end.unit.peer || end.unit.review || end.port.manual || !end.unit.source ||
    plan.links.some(link => attached(link, terminal(end))))) return false;
  // Eligibility comes from the same rules as the editor. Only the two units
  // matter here, even on a job with hundreds of room endpoints.
  return choices({ ...plan, units: [from.unit, to.unit] }, terminal(from))
    .some(choice => choice.unit.id === to.unit.id && choice.port.id === to.port.id);
}

function addEnd(map: Map<string, End[]>, key: string, end: End) {
  const list = map.get(key) ?? [];
  list.push(end);
  map.set(key, list);
}

/** Derived from the current revision. Reading the review never assigns a wire. */
export function wiringReview(wiring: WiringPlan): ConnectionReview {
  const plan = wiring.signals;
  const suggestions: SuggestedCable[] = [];
  const groups: ConnectionReview['groups'] = [];
  if (!plan?.units.length) return { suggestions, groups };
  const kits = new Map<string, End[]>();
  const returns = new Map<string, End[]>();
  const needs = new Map<string, string>();
  const uncertainReturn = new Set<string>();
  const amplified = plan.units.flatMap(unit => unit.ports.filter(port =>
    (port.kind === 'speaker' || port.kind === 'distributed') && port.direction === 'out'));
  const panels = new Set(wiring.panels.map(p => p.sourceKey));
  const lan = new Set<string>();
  const power = new Set<string>();
  for (const p of wiring.panels) {
    const service = p.kind === 'network' ? lan : power;
    service.add(p.sourceKey);
    for (const s of p.sockets) if (s.sourceKey) service.add(s.sourceKey);
  }

  for (const unit of plan.units) {
    const room = roomKey(unit);
    // A documented return jack on one TV is not a match if the other TV's
    // jacks in that room are still unknown. Never decide by list order.
    if (room && !unit.ports.some(port => port.arc) &&
        /\b(?:tvs?|televisions?|soundbars?|projectors?|displays?)\b/i.test(unit.label)) uncertainReturn.add(room);
    const speakerInputs = unit.ports.filter(p => (p.kind === 'speaker' || p.kind === 'distributed') && p.direction === 'in');
    if (!unit.peer && speakerInputs.length && !speakerInputs.some(input => amplified.some(output => mates(output, input)))) {
      needs.set(unit.id, 'Check the amplifier and the speaker input mode. No matching output is listed.');
    }
    for (const port of unit.ports) {
      if (unit.part && unit.sourceKey && port.protocol && (port.kind === 'hdmiCat' || port.kind === 'other')) {
        addEnd(kits, unit.sourceKey, { unit, port });
      }
      if (room && port.kind === 'hdmi' && port.arc) addEnd(returns, room, { unit, port });
      if (!unit.peer && port.kind === 'avip' && !lan.has(unit.sourceKey)) {
        needs.set(unit.id, 'Check the physical switch port for the AV stream.');
      }
    }
  }

  // Count all parts before checking occupancy. An unassigned matrix leg does
  // not become a documented pairing just because the other three are used.
  for (const ends of kits.values()) {
    for (const end of ends) {
      if (!end.unit.peer && !ends.some(other => end.unit.id !== other.unit.id && mates(end.port, other.port))) {
        needs.set(end.unit.id, 'Confirm the matching extender and its cable type.');
      }
    }
    const outputs = ends.filter(e => e.port.direction === 'out');
    if (outputs.length > 1 && ends.length !== 2 * outputs.length && !outputs[0].unit.peer) {
      needs.set(outputs[0].unit.id, 'Check the number of receivers in this matrix kit.');
    }
    if (ends.length !== 2) continue;
    const tx = ends.find(e => e.unit.part === 'tx' && e.port.direction === 'out');
    const rx = ends.find(e => e.unit.part === 'rx' && e.port.direction === 'in');
    if (tx && rx && canSuggest(plan, tx, rx)) {
      suggestions.push({ terminal: terminal(tx), connect: terminal(rx),
        reason: 'One transmitter and receiver in this kit. Use a direct cable between them.' });
    }
  }

  // Avoid choosing left/right, HDMI input numbers, matrix routes or a speaker
  // configuration from the order in which project lines happen to appear.
  for (const [room, ends] of returns) {
    const displays = ends.filter(e => e.port.direction === 'in' && !e.port.protocol);
    const sources = ends.filter(e => e.port.direction === 'out');
    for (const end of sources) {
      if (end.unit.peer || end.port.protocol !== 'return-only' || end.unit.part ||
          plan.links.some(link => attached(link, terminal(end)))) continue;
      if (!displays.length && end.unit.ports.length === 1) {
        needs.set(end.unit.id, 'Check the TV’s ARC or eARC jack and room assignment.');
      }
      if (uncertainReturn.has(room) || ends.length !== 2 || displays.length !== 1 || !canSuggest(plan, end, displays[0])) continue;
      suggestions.push({ terminal: terminal(end), connect: terminal(displays[0]),
        reason: 'One audio return device and one marked TV return jack in the same room.' });
    }
  }

  const byKind = new Map<ReviewKind, ReviewItem[]>();
  for (const unit of plan.units) {
    const add = (kind: ReviewKind, reason: string) => {
      const items = byKind.get(kind) ?? [];
      items.push({ unit: unit.id, name: unit.name, reason });
      byKind.set(kind, items);
    };
    const issue = needs.get(unit.id);
    const name = unit.label;
    const network = lan.has(unit.sourceKey), ac = power.has(unit.sourceKey);
    if (issue) add('dependency', issue);
    else if (unit.ports.length) {
      const count = unit.ports.length;
      if (unit.review || !unit.source) add('verify', unit.ports.some(p => p.manual)
        ? 'Field details apply to this unit only. Confirm the remaining ports.'
        : unit.note || 'Check the device label and operating mode.');
      else add('mapped', count + (count === 1 ? ' port role' : ' port roles') +
        (unit.ports.some(p => p.manual) ? ' · Includes field additions' : ''));
    } else if (unit.source && !unit.review && unit.note) {
      add('service', unit.note);
    } else if (panels.has(unit.sourceKey)) {
      add('service', network && ac ? 'Network and power assigned.' : network ? 'Network panel.' : 'Power panel.');
    } else if (/\b(?:stand for|lacing (?:l )?bars?|tv frames?|shel(?:f|ves)|blank panel|rack ears|vented plates?|rack mount kit|rack screws?|software|drivers?|licenses?)\b/i.test(name)) {
      add('passive', 'No signal assignment expected.');
    } else if (/\b(?:access points?|wap|router|gateway|modem|network switch|power conditioner|ups|pdu|wattbox|poe injector|ovrc pro hub|cloud key)\b/i.test(name)
        && !/\b(?:tv|display|nvr|receiver|projector|amplifier)\b/i.test(name)) {
      add('service', network && ac ? 'Network and power assigned.' : network ? 'Network assigned.' :
        ac ? 'Power assigned.' : 'Check the power or network feed.');
    } else {
      // A TV on a switch still needs its own model-specific HDMI evidence.
      add('verify', 'Confirm the model and printed ports.' + (network || ac ? ' ' + (network && ac
        ? 'Network and power assigned.' : network ? 'Network assigned.' : 'Power assigned.') : ''));
    }
  }
  for (const kind of Object.keys(sections) as ReviewKind[]) {
    const items = byKind.get(kind);
    if (items) groups.push({ kind, title: sections[kind], items });
  }
  return { suggestions, groups };
}
