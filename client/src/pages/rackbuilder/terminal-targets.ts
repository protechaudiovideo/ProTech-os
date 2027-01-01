import { networkConnectors, networkModel, networkTerminalProfile, type NetworkProfile } from '@shared/network-connectors';
import type { SignalUnit } from '@shared/signal-types';
import type { Socket, TerminalLayout } from './terminal-parts';

export type DiagramTarget = Pick<Socket, 'x' | 'y' | 'w' | 'h'> & {
  kind: 'signal' | 'network' | 'power' | 'reference';
  id: string;
  label: string;
  roles?: string[];
  note?: string;
};

type Action = Omit<DiagramTarget, 'x' | 'y' | 'w' | 'h'>;

// Match the reviewed legend, never all jacks of a given shape. An RJ45 can
// carry serial data, audio, a point-to-point extender or a video stream.
const legends = new Map([
  ['LAN', 'network-1'], ['LAN A', 'network-1'], ['LAN B', 'network-2'], ['LAN OUT', 'lan-1'],
  ['NETWORK', 'network-1'], ['IP CONTROL', 'network-1'], ['TCP/IP', 'network-1'], ['REMOTE', 'network-1'],
  ['PoE IN', 'network-1'], ['PoE', 'network-1'], ['THRU', 'lan-1'], ['DANTE', 'network-2'],
  ['PRI', 'network-2'], ['SEC', 'network-3'], ['2.5 GbE', 'network-1'], ['10G SFP+', 'network-2'],
]);

function networkActions(unit: SignalUnit, sockets: Socket[], profile?: NetworkProfile) {
  const actions = new Map<Socket, Action>();
  if (!profile?.source || profile.positionUnknown) return actions;
  const signal = networkTerminalProfile(profile.model);
  if (!signal || signal.label !== unit.label || signal.part !== unit.part || signal.source !== unit.source ||
      (unit.label === 'Apple TV 4K' && signal.note !== unit.note)) return actions;
  const device = networkModel(profile.model);
  const current = device && networkConnectors(device);
  const jacks = sockets.filter(s => !s.id && (s.jack === 'rj45' || s.jack === 'sfp'));
  if (!current || !jacks.length || current.positionUnknown || current.model !== profile.model ||
      current.source !== profile.source || current.face !== profile.face ||
      current.ports.length !== profile.ports.length || current.ports.length !== jacks.length) return actions;

  // Port and Connect:Amp use two unnumbered jacks. Their network detail
  // numbers them left to right as seen from behind the unit.
  const dualLan = profile.model === 'Port' || profile.model === 'Connect:Amp';
  const left = Math.min(...jacks.map(s => s.x));
  const ids = new Set<string>();
  for (const s of jacks) {
    const id = dualLan && s.text === 'LAN' ? (s.x === left ? 'network-1' : 'network-2')
      : /^[1-8]$/.test(s.text) ? 'camera-' + s.text : legends.get(s.text);
    const p = current.ports.find(p => p.id === id);
    const saved = profile.ports.find(p => p.id === id);
    if (!p || !saved || ids.has(p.id) || p.media !== (s.jack === 'sfp' ? 'fiber' : 'copper') ||
        p.role !== saved.role || p.media !== saved.media || p.format !== saved.format ||
        p.reference !== saved.reference || p.face !== saved.face || p.number !== saved.number) {
      actions.clear();
      break;
    }
    ids.add(p.id);
    actions.set(s, { kind: 'network', id: p.id, label: p.label, note: p.note });
  }
  return actions;
}

// Distinguish repeated, unnumbered contacts without inventing channel IDs.
function position(s: Socket, bank: Socket[]) {
  const vertical = bank.some(t => t.y !== s.y) ? (bank.some(t => t.y < s.y) ? 'lower' : 'upper') : '';
  const horizontal = bank.some(t => t.x !== s.x) ? (bank.some(t => t.x < s.x) ? 'right' : 'left') : '';
  return [vertical, horizontal].filter(Boolean).join(' ');
}

// Unnumbered host sockets get planning numbers in rear-view order. Reuse
// the actual unit's named ports, never manufacture missing ones on a saved rack.
function controlAction(unit: SignalUnit, s: Socket, sockets: Socket[]): Action | undefined {
  const flex = unit.label === 'Q-SYS Core 8 Flex';
  const qsys = flex || unit.label === 'Q-SYS Core Nano';
  const core5 = unit.label === 'Control4 CORE 5';
  if ((core5 && s.jack === 'usb-v') || (qsys && s.jack === 'usb-a')) {
    const bank = sockets.filter(t => t.jack === s.jack && !t.id).sort((a,b) => a.x - b.x || a.y - b.y);
    const index = bank.indexOf(s);
    const id = (core5 ? 'usb-' : 'usb-a-') + (index + 1);
    const port = unit.ports.find(p => !p.manual && p.kind === 'usb' && p.id === id);
    if (!port || bank.length !== (core5 ? 2 : 4)) return;
    return {kind:'signal', id, label:port.label + ' · ' + position(s, bank),
      note:'The USB sockets are unnumbered. These numbers identify their positions in this drawing.'};
  }
  if (flex && s.jack === 'gpio' && (s.text === 'GPIO IN' || s.text === 'GPIO OUT')) {
    const input = s.text === 'GPIO IN';
    const ids = Array.from({ length: 8 }, (_, i) => (input ? 'gpio-in-' : 'gpio-out-') + (i+1));
    if (!ids.every(id => unit.ports.some(p => !p.manual && p.id === id && p.kind === (input ? 'contact' : 'other')))) return;
    return { kind:'signal', id:ids[0], roles:ids.slice(1), label:input ? 'GPIO inputs 1–8' : 'GPIO outputs 1–8',
      note:'Choose the channel marked on the terminal block.' };
  }
}

function powerAction(unit: SignalUnit, s: Socket): Action | undefined {
  const {jack, text} = s;
  if (['iec','iec-v','iec-2-v','ac-three','ac-pair','ac-pair-h'].includes(jack) ||
      (jack === 'powercon' && text === 'AC IN'))
    return {kind:'power', id:'power-in', label:'AC power input'};
  if (jack === 'usb-c' && (text === 'POWER' || text === '5V 2A'))
    return {kind:'power', id:'power-in', label:'USB-C power input' + (text === 'POWER' ? '' : ' · 5 V 2 A')};
  if (jack === 'phoenix' && text === '24V IN')
    return {kind:'power', id:'power-in', label:'24 V power input', note:'Check whether the unit uses PoE or an external supply.'};
  // Some antenna connectors also use the barrel illustration.
  if (jack !== 'dc' || !/^(?:DC|POWER|(?:DC )?\d+(?:–\d+)?V)$/.test(text)) return;
  const label = 'DC power input' + (text === 'DC' || text === 'POWER' ? '' : ' · ' + text.replace(/^DC /, '').replace(/V$/, ' V'));
  if (unit.part?.startsWith('rx') && unit.label.includes('OREI'))
    return {kind:'reference', id:'power-aux', label,
      note:'Check power from the matrix before using a local supply. The rack outlet belongs to the matrix.'};
  return {kind:'power', id:'power-in', label, note:unit.part && unit.label.includes('Binary')
    ? 'Check which end uses the kit power supply. Both ends share one kit in the plan.' : undefined};
}

function reference(unit: SignalUnit, s: Socket, sockets: Socket[]): Action {
  const {jack, text} = s;
  const id = 'ref-' + jack + '-' + s.x + '-' + s.y;
  let label = text;
  let note = 'Confirm the connector and its function on the installed unit.';
  if (jack === 'rj45' || jack === 'sfp') {
    if (/^[1-8]$/.test(text)) label = 'Camera PoE ' + text;
    note = 'Check the network profile before assigning this jack.';
  } else if (jack === 'pin') {
    label = text === 'G' || text === 'GND' ? 'Ground' : 'Supply pin · ' + text;
    note = 'Part of the control terminal block. Check the pinout before wiring.';
  } else if (text === 'RESERVED' || (unit.label.startsWith('Q-SYS Core 110f') && jack === 'usb-a')) {
    label = jack === 'hdmi' ? 'HDMI' : 'Rear USB-A';
    note = 'Reserved for future use. Leave this socket open.';
  } else if (jack === 'usb-a' && text === 'POWER') {
    label = 'USB power output';
    note = 'Power only. Use the front USB socket for media.';
  } else if (jack === 'usb-v' || jack === 'usb-a') label = 'USB-A';
  else if (jack === 'usb-c' && text === 'CTRL') label = 'USB-C control';
  else if (jack === 'powercon' && text === 'LINK') label = 'Power link output';
  else if (text === 'DC BACKUP') label = 'DC backup input';
  else if (text === '24V OUT') label = '24 V power output';
  else if (text === '12V') label = '12 V terminal';
  else if (jack === 'coax' && text === 'WI-FI') label = 'Wi-Fi antenna';
  else if (jack === 'stereo') label = 'Analog outputs · ' + text;
  else if (jack === 'output') label = 'Control terminals · ' + text;
  else if (jack === 'ir' && text.startsWith('AMP ')) label = 'Amplifier control ' + text.slice(-1);
  const bank = sockets.filter(t => !t.id && t.jack === jack && t.text === text);
  if (bank.length > 1) label += ' · ' + position(s, bank);
  return {kind:'reference', id, label:label || 'Connector', note};
}

// Some original legends extend a little past the neighboring jack (CORE 1,
// CORE 5, Q-SYS and Episode). Trim only intersecting hit boxes along the
// shorter overlap. Keep the exact illustrated centers and the drawing intact.
function separate(targets: DiagramTarget[]) {
  for (let i=0; i<targets.length; i++) for (let j=0; j<i; j++) {
    const a = targets[i], b = targets[j];
    const dx = (a.w+b.w)/2 - Math.abs(a.x-b.x);
    const dy = (a.h+b.h)/2 - Math.abs(a.y-b.y);
    if (dx <= 0 || dy <= 0) continue;
    if (dx <= dy) { a.w -= dx; b.w -= dx; }
    else { a.h -= dy; b.h -= dy; }
  }
}

export function terminalTargets(unit: SignalUnit, layout: TerminalLayout, network?: NetworkProfile): DiagramTarget[] {
  const sockets = layout.sockets.filter(s => !['vent','fan','dip','knob'].includes(s.jack));
  const lan = networkActions(unit, sockets, network);
  const targets = sockets.map((s): DiagramTarget => {
    const {x,y,w,h} = s;
    if (s.id) {
      const port = unit.ports.find(p => !p.manual && p.id === s.id && p.kind === s.kind);
      if (port) return {x,y,w,h, kind:'signal', id:port.id, label:port.label, roles:s.roles};
      return {x,y,w,h, ...reference(unit, s, sockets)};
    }
    const action = lan.get(s) ?? controlAction(unit, s, sockets) ?? powerAction(unit, s) ?? reference(unit, s, sockets);
    return {x,y,w,h, ...action};
  });
  separate(targets);
  return targets;
}
