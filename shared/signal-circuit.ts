import type { SignalPlan, SignalUnit, SignalPort, Terminal, SignalLink } from './signal-types';
import { blocked, mates, protectedLink, resolve, same } from './signal-wiring';

// One cable leaves the output. The first drop is always that cable's existing
// destination. The remaining inputs belong to the same physical circuit.
export interface SignalCircuit {
  mode: 'parallel' | '70V' | '100V';
  /** Planned playback settings. Changing a zone never moves the cable. */
  zone?: string;
  role?: 'left' | 'right' | 'mono';
  /** Approved minimum load (Ω) or usable output budget (W) after reserve. */
  limit?: number;
  drops: { terminal: Terminal; value?: number }[];
}
export const MAX_DROPS = 128;
export const circuitBranches = (link: SignalLink): Terminal[] =>
  link.circuit?.drops.slice(1).map(d => d.terminal) ?? [];

export function circuitModes(port: SignalPort): SignalCircuit['mode'][] {
  if (port.direction !== 'out') return [];
  if (port.kind === 'speaker') return ['parallel'];
  if (port.kind !== 'distributed') return [];
  if (/^70\s*V\b/i.test(port.label)) return ['70V'];
  if (/^100\s*V\b/i.test(port.label)) return ['100V'];
  return ['70V','100V'];
}

// Only a single nominal rating is unambiguous. A sub/satellite assembly,
// selectable impedance or transformer bypass needs an explicit field value.
export function nominalLoad(unit: SignalUnit) {
  const match = unit.speaker?.impedance?.match(/^\s*(\d+(?:\.\d+)?)\s*(?:[ΩΩ]|ohms?)\s*$/i);
  return unit.speaker?.low && match && Number(match[1]) > 0 ? Number(match[1]) : undefined;
}

export function tapOptions(unit: SignalUnit, mode: SignalCircuit['mode']): number[] {
  // The Origin catalog also includes separate Sub and Sat taps. Do not
  // combine them or guess which input an individual speaker uses.
  return [...new Set((unit.speaker?.taps ?? []).flatMap(s => {
    const m = s.match(/^(70|100)\s*V\s+(\d+(?:\.\d+)?)\s*W$/i);
    return m && m[1] + 'V' === mode && Number(m[2]) > 0 ? [Number(m[2])] : [];
  }))].sort((a,b) => a-b);
}

// These are planning boundaries for the exact stock profiles, not a
// programmed amp setting. The corresponding source is linked on each profile.
// Sonos Amp and Amp Multi guides: do not assume the Architectural exception.
// Origin PRO 1RU manual §3, 2RU manual §3 and §8 (BTL and line voltage).
export function outputRating(unit: SignalUnit, port: SignalPort, mode: SignalCircuit['mode']) {
  if (port.manual || !unit.source) return;
  if (mode === 'parallel') {
    if (/^Sonos Amp( Multi)?$/.test(unit.label) || unit.label === 'Origin SUBA150') return 4;
    // Origin A1650 quick-start, p. 4. The bridge carries a single 8 Ω load.
    if (unit.label === 'Origin A1650') return port.id.startsWith('bridge') ? 8 : 4;
  }
  const pro = /^Origin PROA(125|250|1000|1200)\.[124]D?$/.exec(unit.label);
  if (!pro) return;
  const series = Number(pro[1]);
  if (mode === 'parallel') {
    if (port.id.startsWith('bridge')) return series >= 1000 ? 4 : undefined;
    return series >= 1000 ? 2 : 4;
  }
  return series === 1200 && mode === '100V' ? 1500 : series;
}

// Amp Multi guide, Setup and Zone settings. The classic Amp uses one
// stereo or dual-mono setting across its L/R terminals (Sonos Dual Mono).
export function sonosRoles(unit: SignalUnit, port: SignalPort): NonNullable<SignalCircuit['role']>[] {
  if (port.manual || !unit.source || port.kind !== 'speaker') return [];
  if (unit.label === 'Sonos Amp Multi') return ['left','right','mono'];
  if (unit.label === 'Sonos Amp' && (port.id === 'left' || port.id === 'right')) return [port.id,'mono'];
  return [];
}
export const roleNames = { left:'Left', right:'Right', mono:'Mono' } as const;
const zoneKey = (zone?:string) => zone?.trim().replace(/\s+/g,' ').toLowerCase();

function sonosCheck(plan: SignalPlan, link: SignalLink, unit: SignalUnit, port: SignalPort, circuit: SignalCircuit) {
  const roles = sonosRoles(unit,port);
  if (!roles.length) return circuit.zone || circuit.role ? {error:'Use an assigned Sonos speaker output.'} : {};
  const multi = unit.label === 'Sonos Amp Multi';
  if (circuit.role && !roles.includes(circuit.role)) return { error:'Check the printed Sonos channel.' };
  const zone = zoneKey(circuit.zone);
  const sameAmp = plan.links.filter(l=>l !== link && l.from.unit===unit.id && l.circuit).map(l=>l.circuit!);
  const zones = new Set([...sameAmp.map(c=>zoneKey(c.zone)),zone].filter(Boolean));
  if (zones.size > (multi ? 4 : 1)) return { error: multi ? 'Amp Multi allows four local zones.' : 'Use the same zone on both Amp outputs.' };
  if (multi && !zone) return circuit.role ? { review:'Confirm the Sonos zone.' } : {};
  const group = [...sameAmp.filter(c=>!multi || zoneKey(c.zone)===zone),circuit];
  const stereo = group.filter(c=>c.role==='left'||c.role==='right');
  if (!stereo.length) return {};
  if (group.length>2) return { error:'More than two outputs in a Sonos zone require mono.' };
  if (group.some(c=>c.role==='mono')) return {error:'Use one playback mode for the Sonos zone.'};
  if (stereo.length===2 && stereo[0].role===stereo[1].role) return {error:'Use separate left and right outputs.'};
  return stereo.length===1 ? { review:'Confirm the other stereo channel.' } : {};
}

interface Assessment {
  summary: string;
  error?: string;
  review?: string;
}

const fmt = (n: number) => n < 0.001 ? '<0.001' : Number(n.toFixed(3)).toString();
const conflict = (message: string): Assessment => ({ summary: 'Check circuit', error: message });

// Using the original link for the ignore argument allows an editor to change
// one branch without claiming its own ports twice. Other links stay reserved.
export function assessCircuit(plan: SignalPlan, link: SignalLink, circuit: SignalCircuit): Assessment {
  const source = resolve(plan, link.from);
  if (!source || !circuitModes(source.port).includes(circuit.mode))
    return conflict('Check the output and its operating mode.');
  if (!circuit.drops.length || circuit.drops.length > MAX_DROPS || !same(circuit.drops[0].terminal, link.to))
    return conflict('Keep the connected speaker first.');
  if (blocked(plan, source.unit, source.port, link))
    return conflict('This output shares channels with another assignment.');

  const sonos = sonosCheck(plan,link,source.unit,source.port,circuit);
  if (sonos.error) return conflict(sonos.error);
  const parallel = circuit.mode === 'parallel';
  const rating = outputRating(source.unit, source.port, circuit.mode);
  const ceiling = parallel ? 128 : 10000;
  const invalid = (value: number) => !Number.isFinite(value) || value <= 0 || value > ceiling;
  if (circuit.limit !== undefined) {
    if (invalid(circuit.limit)) return conflict('Enter a positive amplifier limit within range.');
    if (rating && (parallel ? circuit.limit < rating : circuit.limit > rating))
      return conflict(parallel ? 'Use a minimum of at least ' + rating + ' Ω.' : 'The output rating is ' + rating + ' W.');
  }

  const claimed = new Map<string, Set<string>>();
  let total = 0;
  let unknown = 0;
  for (const drop of circuit.drops) {
    const dest = resolve(plan,drop.terminal);
    if (!dest || dest.unit.id === source.unit.id || dest.port.direction !== 'in' || !mates(source.port,dest.port))
      return conflict('Check the speaker and its input type.');
    if (blocked(plan,dest.unit,dest.port,link))
      return conflict(dest.unit.name + ' is already assigned.');
    const seen = claimed.get(dest.unit.id) ?? new Set<string>();
    for (const id of new Set([dest.port.id, ...dest.port.claims ?? []])) {
      if (seen.has(id)) return conflict('Choose each speaker input only once.');
      seen.add(id);
    }
    claimed.set(dest.unit.id,seen);

    const data = dest.unit.speaker;
    if (data && !(parallel ? data.low : data.distributed))
      return conflict('Check the speaker mode for ' + dest.unit.name + '.');
    const value = drop.value;
    const nominal = nominalLoad(dest.unit);
    if (value !== undefined && invalid(value)) return conflict('Enter a positive speaker value within range.');
    if (parallel && nominal && value !== undefined && value !== nominal)
      return conflict(dest.unit.name + ' is rated at ' + nominal + ' Ω.');
    if (!parallel && data?.taps.length) {
      const available = tapOptions(dest.unit,circuit.mode);
      if (!available.length || (value !== undefined && !available.includes(value)))
        return conflict('Check the ' + circuit.mode + ' tap for ' + dest.unit.name + '.');
    }
    const load = value ?? (parallel ? nominal : undefined);
    if (load === undefined) unknown++;
    else total += parallel ? 1 / load : load;
  }

  // Yamaha PA Beginners Guide, parallel impedance. JBL Distributed Speaker
  // Systems 101, tap totals. Never report a partial sum as the actual load.
  // Origin SUBA150 manual pp. 9, 11. Its two output jacks share a single
  // parallel load. Neither jack has an independent 4 Ω budget.
  let count = circuit.drops.length;
  if (source.unit.label === 'Origin SUBA150' && source.port.protocol === 'passive-sub') {
    const other = plan.links.find(l => l!==link && l.from.unit===source.unit.id &&
      resolve(plan,l.from)?.port.protocol==='passive-sub');
    if (count !== 1) return conflict('Assign each subwoofer to its own SUBA150 output.');
    if (other) {
      const dest = resolve(plan,other.to);
      const otherLoad = other.circuit?.drops[0]?.value ?? (dest && nominalLoad(dest.unit));
      if ((total && total > 1/8) || (otherLoad !== undefined && otherLoad < 8))
        return conflict('The SUBA150 requires at least 8 Ω per subwoofer when both outputs are used.');
      if (otherLoad === undefined) unknown++;
      else total += 1/otherLoad;
      count++;
    }
  }
  const label = count + (count === 1 ? ' speaker' : ' speakers');
  const actual = parallel ? 1 / total : total;
  const loadText = unknown ? 'Load incomplete' : fmt(actual) + (parallel ? ' Ω' : ' W');
  const summary = [circuit.zone,circuit.role && roleNames[circuit.role],label, parallel ? 'Parallel' : circuit.mode,
    loadText].filter(Boolean).join(' · ');
  const limit = circuit.limit ?? rating;
  // Even an incomplete set can already exceed the allowable load. Additional
  // parallel branches only lower impedance, and more taps only add wattage.
  if (limit && total > 0 && (parallel ? actual < limit - 1e-9 : actual > limit + 1e-9)) {
    return { summary, error: parallel ? 'Below the ' + limit + ' Ω minimum.' : 'Exceeds the ' + limit + ' W budget.' };
  }
  if (unknown) return { summary, review: parallel ? 'Confirm every speaker impedance.' : 'Confirm every tap.' };
  if (!parallel && !circuit.limit) return { summary, review:'Confirm the usable output budget after reserve.' };
  if (!limit) return { summary, review:'Confirm the minimum impedance for this output mode.' };
  if (sonos.review) return {summary,review:sonos.review};
  return { summary: summary + (parallel ? ' · Min ' + limit + ' Ω' : ' of ' + limit + ' W') };
}

export function circuitIssue(plan: SignalPlan, link: SignalLink): string | undefined {
  if (!link.circuit) return;
  const {error,review} = assessCircuit(plan,link,link.circuit);
  return error ?? (review && 'Needs verification · ' + review);
}

export function circuitSummary(plan: SignalPlan, link: SignalLink): string {
  if (!link.circuit) return '';
  const {summary,error,review} = assessCircuit(plan,link,link.circuit);
  return [summary,error || (review && 'Needs verification')].filter(Boolean).join(' · ');
}

export function setCircuit(plan: SignalPlan, terminal: Terminal, circuit: SignalCircuit | null): SignalPlan | null {
  const link = plan.links.find(l => same(l.from,terminal));
  if (!link || protectedLink(link) || resolve(plan,link.from)?.unit.peer?.locked) return null;
  const inputs = [link.to,...circuitBranches(link),...(circuit?.drops.map(d=>d.terminal) ?? [])];
  if (inputs.some(t => resolve(plan,t)?.unit.peer?.locked)) return null;
  if (resolve(plan,link.from)?.unit.peer && circuit?.drops.some(d => resolve(plan,d.terminal)?.unit.peer)) return null;
  if (circuit ? assessCircuit(plan,link,circuit).error : !link.circuit) return null;
  const next = { ...link };
  if (circuit) {
    // Preserve the actual nominal readings used. A catalog change must make
    // an old value reviewable instead of silently replacing a tested load.
    next.circuit = { ...circuit, drops:circuit.drops.map(d => {
      const dest = resolve(plan,d.terminal);
      const nominal = circuit.mode === 'parallel' && dest ? nominalLoad(dest.unit) : undefined;
      return nominal === undefined ? d : { ...d,value:nominal };
    }) };
  } else delete next.circuit;
  return { ...plan, links: plan.links.map(l => l === link ? next : l) };
}
