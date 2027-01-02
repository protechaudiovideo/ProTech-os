// Shared installer text. Cable type follows the physical endpoints, never an
// editable wire label, an equipment name or a catalog description.
import { mates, resolve } from './signal-wiring';
import type { SignalLink, SignalPlan, SignalPort } from './signal-types';
import { networkPeer, switchEnd, type NetworkEnd } from './network-ports';
import { panelSockets, type WiringPanel, type WiringPlan, type WiringSocket } from './rack-wiring';
import type { NetworkConnector } from './network-connectors';

const verify = 'Verify cable';

// signal-video's protocol keys identify the transport for paired extenders.
// Keep point-to-point category runs distinct from Ethernet and AV streams.
const hdBaseT = new Set(['b-540-ext-70-slim', 'b-660-ext-444-40', 'uhd-exb400r-k', 'uhd44-exb400r-k', 'hdbaset']);
const audioExtenders = new Set(['ac-aex-kit', 'earc-ex330-k']);

function audioCable(a: SignalPort, b: SignalPort) {
  const connectors = [a.connector, b.connector].map(c=>c?.trim().toLowerCase());
  if (connectors.every(c=>c==='stereo rca' || c==='rca l/r')) return 'Stereo RCA cable';
  if (connectors.every(c=>c==='rca')) return a.kind==='sub' ? 'RCA subwoofer cable' : 'RCA audio cable';
  if (connectors.every(c=>c==='xlr')) return 'XLR cable';
  if (connectors.every(c=>c==='3.5 mm')) return '3.5 mm audio cable';
  const name = a.kind==='sub' ? 'Subwoofer' : a.kind==='balanced' ? 'Balanced audio' : 'Analog audio';
  return name+' cable'+(connectors[0]!==connectors[1] || !connectors[0] ? ' · check ends' : '');
}

// Use one unambiguous job material as a plan, never as field verification.
// Multiple spools do not tell us which one serves a particular run.
export function plannedSpeakerWire(plan:SignalPlan, link:SignalLink) {
  return link.speakerWire ?? (plan.speakerWires?.length===1 ? plan.speakerWires[0] : undefined);
}

export function signalCable(plan: SignalPlan, link: SignalLink): string {
  const a = resolve(plan, link.from)?.port;
  const b = resolve(plan, link.to)?.port;
  if (!a || !b || !mates(a,b) || link.from.unit===link.to.unit) return verify;
  if (link.circuit?.drops.some(drop=>{
    const input = resolve(plan,drop.terminal)?.port;
    return !input || !mates(a,input);
  })) return verify;
  const protocol = a.protocol ?? '';
  switch (a.kind) {
    case 'speaker':
    case 'distributed': {
      const spec = plannedSpeakerWire(plan,link);
      const label = spec ? spec+' Speaker Cable' : 'Choose Speaker Cable';
      return label+(link.circuit && link.circuit.mode!=='parallel' ? ' · '+link.circuit.mode : '');
    }
    case 'hdmi':
      if (a.arc && b.arc) return a.arc==='earc' && b.arc==='earc' ? 'HDMI cable · eARC' : 'HDMI cable · ARC';
      return 'HDMI cable';
    case 'hdmiCat':
      return hdBaseT.has(protocol) ? 'Category cable · HDBaseT' : 'Category cable · HDMI extender';
    case 'avip': return 'AV stream · no direct cable';
    case 'analog': case 'balanced': case 'sub': return audioCable(a,b);
    case 'optical': return 'Optical audio cable';
    case 'coax': return 'Digital coax cable'+(a.connector!==b.connector ? ' · check ends' : '');
    case 'aes': return 'AES digital audio cable';
    case 'ir':
      if (protocol==='marantz-remote') return 'Marantz remote cable';
      return [a.connector,b.connector].includes('IR emitter') ? 'IR emitter cable' : 'IR control cable';
    case 'serial':
      if (protocol.startsWith('rs485') || protocol==='bose-cc16') return 'RS-485 cable';
      if (protocol==='serial-ttl') return 'TTL serial cable · check ends';
      return 'Serial cable'+(a.connector!==b.connector ? ' · check ends' : '');
    case 'relay': case 'contact': return 'Contact closure cable';
    case 'trigger': return 'Trigger cable';
    case 'usb': return protocol==='dp-alt-mode' ? 'USB-C video cable' : 'USB cable';
    case 'antenna': return 'Antenna cable';
    case 'video':
      if (protocol==='component') return 'Component video cable';
      if (protocol==='composite') return 'Composite video cable'+(a.connector!==b.connector ? ' · check ends' : '');
      if (protocol==='vga') return 'VGA cable';
      if (protocol==='displayport') return a.connector==='USB-C' && b.connector==='USB-C'
        ? 'USB-C video cable' : 'DisplayPort cable · check ends';
      return 'Video cable · check ends';
    case 'other':
      if (audioExtenders.has(protocol)) return 'Category cable · audio extender';
      if (protocol==='midi') return 'MIDI cable';
      if (protocol==='dmx512') return 'DMX cable';
      if (protocol==='cresnet') return 'Cresnet cable';
      if (protocol==='qsys-gpio') return 'GPIO control cable';
      if (protocol==='mp-mfc') return 'MP-MFC control cable';
      if (protocol==='pstn') return 'Telephone cable';
      if (protocol==='fios-coax') return 'Coax cable';
      if (protocol==='aes50') return 'AES50 cable';
      if (protocol==='amplink') return 'AmpLink cable';
      if (protocol==='ultranet') return 'ULTRANET cable';
      return verify;
    default: return verify;
  }
}

type Jack = Pick<NetworkConnector,'media'|'role'|'format'|'reference'> & { socket?: WiringSocket };

function jack(plan: WiringPlan, end: NetworkEnd): Jack | undefined {
  const panel = plan.panels.find(p=>p.kind==='network' && p.sourceKey===end.unit);
  const socket = panel && panelSockets(panel).find(s=>'socket-'+s.number===end.port);
  if (socket) return { socket, role:'lan', media:socket.medium ? 'fiber' : 'copper', format:socket.medium };
  return plan.network?.devices.find(d=>d.key===end.unit)?.profile.ports.find(p=>p.id===end.port);
}

function copper(plan: WiringPlan, socket?: WiringSocket, peers: string[] = []) {
  // Use the planned device role. A renamed wire or a room called 'Camera'
  // must never change the company's color assignment.
  const client = plan.cat6Colors && plan.networkClients?.find(c=>socket?.sourceKey
    ? c.sourceKey===socket.sourceKey : peers.includes(c.sourceKey) && (c.camera || c.accessPoint));
  const color = client?.camera ? plan.cat6Colors?.camera : client?.accessPoint ? plan.cat6Colors?.accessPoint : undefined;
  return ['Cat6',color,socket?.path?.injector && 'PoE injector'].filter(Boolean).join(' · ');
}

export function networkCable(plan: WiringPlan, a: NetworkEnd, b: NetworkEnd): string {
  const one = jack(plan,a), two = jack(plan,b);
  if (!one || !two || one.reference || two.reference || a.unit===b.unit) return verify;
  if (one.media==='serial' || two.media==='serial') {
    if (one.media!==two.media || one.role!==two.role) return verify;
    const ports = [a.port,b.port];
    if (one.role==='ups' && ports.includes('ups-1') && ports.includes('interface-1')) return 'UPS link cable';
    if (one.role==='accessory' && ports.includes('accessory-1') && ports.some(p=>/^pdu-[1-3]$/.test(p)))
      return 'Faceplate control cable';
    return verify;
  }
  if (one.media==='fiber' || two.media==='fiber') {
    // A cage alone tells us neither the optics nor the fiber type.
    const format = (one.format || two.format)?.toUpperCase();
    if (!format) return verify;
    if (one.media==='fiber' && two.media==='fiber') {
      return one.format===two.format ? 'Fiber or direct attach cable · '+format : verify;
    }
    return one.media==='copper' || two.media==='copper' ? 'Cat6 · check '+format+' module' : verify;
  }
  if (one.media!=='copper' || two.media!=='copper' || one.role==='bypass' || two.role==='bypass') return verify;
  return copper(plan,one.socket ?? two.socket,[a.unit,b.unit]);
}

export function panelCable(plan: WiringPlan, panel: WiringPanel, socket: WiringSocket): string {
  if (!socket.sourceKey) return '';
  if (panel.kind==='power') return socket.path?.adapter ? 'Power cord · adapter' : 'Power cord';
  const end = switchEnd(panel,socket);
  const peer = networkPeer(plan,end);
  if (peer) return networkCable(plan,end,peer);
  // Older plans only retain the assignment on the switch socket.
  if (socket.pairedNumber!=null) return networkCable(plan,end,{unit:socket.sourceKey,port:'socket-'+socket.pairedNumber});
  const port = socket.pairedPort ?? socket.endpointPort;
  if (port && plan.network) return networkCable(plan,end,{unit:socket.sourceKey,port});
  return socket.medium ? verify : copper(plan,socket);
}
