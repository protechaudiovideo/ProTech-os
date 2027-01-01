import { orientNetwork } from './wiring-paths';
// Both ends of a cable are addressed by an inventory unit (never a model) and
// physical port. Only field changes persist as instructions for the next plan.
import { networkConnectors, type NetworkConnector, type NetworkProfile } from './network-connectors';
import { panelSockets, socketName, type WiringPanel, type WiringPlan, type WiringSocket, type RackEndpoint } from './rack-wiring';
import type { DeviceSpec, RackDoc } from './rackbuilder-rules';

export interface NetworkEnd { unit:string; port:string }
export interface NetworkEdit { network:NetworkEnd; target:NetworkEnd | null }
export interface NetworkDevice { key:string; name:string; profile:NetworkProfile; deviceId?:string }
export interface NetworkLink {
  a:NetworkEnd; b:NetworkEnd; note?:string; manual?:boolean;
  /** A manual, directional cable. a is the spare Amp jack, b is the downstream player. */
  sonosFeed?:true;
}
export interface NetworkMap {
  devices:NetworkDevice[];
  links:NetworkLink[];
  detached?:NetworkLink[];
}

export const switchEnd = (p:WiringPanel,s:WiringSocket):NetworkEnd => ({unit:p.sourceKey,port:'socket-'+s.number});
const same = (a:NetworkEnd,b:NetworkEnd) => a.port===b.port && a.unit===b.unit;
const contains = (l:NetworkLink,e:NetworkEnd) => same(l.a,e) || same(l.b,e);
const linkAt = (plan:WiringPlan,e:NetworkEnd) => plan.network?.links.find(l=>contains(l,e));
export function networkPeer(plan:WiringPlan,end:NetworkEnd) {
  const link = linkAt(plan,end);
  return link && (same(link.a,end) ? link.b : link.a);
}
export const networkNote = (plan:WiringPlan,e:NetworkEnd) => linkAt(plan,e)?.note;
function switchPort(plan:WiringPlan,e:NetworkEnd) {
  const panel = plan.panels.find(p=>p.kind==='network' && p.sourceKey===e.unit);
  const socket = panel && panelSockets(panel).find(s=>'socket-'+s.number===e.port);
  if (panel && socket) return { panel,socket };
}
export function networkName(plan:WiringPlan,e:NetworkEnd) {
  const sw = switchPort(plan,e);
  if (sw) return sw.panel.name+' · '+socketName(sw.panel,sw.socket);
  const device = plan.network?.devices.find(d=>d.key===e.unit);
  const port = device?.profile.ports.find(p=>p.id===e.port);
  return device && port ? device.name+' · '+port.label : undefined;
}
export function networkPartner(plan:WiringPlan,end:NetworkEnd) {
  const other = networkPeer(plan,end);
  return other && networkName(plan,other);
}

function describe(plan:WiringPlan,end:NetworkEnd) {
  const sw = switchPort(plan,end);
  if (sw) {
    const {panel,socket} = sw;
    const jack:NetworkConnector = {id:end.port,label:socketName(panel,socket),role:'lan',
      media:socket.medium?'fiber':'copper',format:socket.medium};
    return { ...sw, jack,device:undefined };
  }
  const device = plan.network?.devices.find(d=>d.key===end.unit);
  const jack = device?.profile.ports.find(p=>p.id===end.port);
  if (device && jack) return {device,jack,panel:undefined,socket:undefined};
}

// Walk linked network equipment only. A second patch between two switches
// would create a loop. The planner does not configure link aggregation.
function wouldLoop(plan:WiringPlan,from:NetworkEnd,to:NetworkEnd) {
  const seen = new Set([from.unit]);
  const remaining = plan.network!.links.filter(l=>!contains(l,from) && !contains(l,to) &&
    !['serial','coax'].includes(describe(plan,l.a)?.jack.media ?? ''));
  for (const unit of seen) {
    for (const link of remaining) {
      if (unit===link.a.unit) seen.add(link.b.unit);
      if (unit===link.b.unit) seen.add(link.a.unit);
    }
  }
  return seen.has(to.unit);
}

// https://www.sonos.com/en-us/guides/amp (Ethernet) and
// https://www.sonos.com/en-us/guides/sonos-pro/amp (rack installation).
// The Amp can feed one additional Sonos player through its spare jack.
// Never infer an extra cable, a PoE source, or a second switch connection.
const sonosNote = 'Sonos Ethernet · data only. Connect up to four players in a row.';
function sonosLink(plan:WiringPlan, from:NetworkEnd, to:NetworkEnd, restoring = false): NetworkLink | undefined {
  const left = describe(plan,from), right = describe(plan,to);
  if (!left?.device?.profile.sonos || !right?.device?.profile.sonos || from.unit === to.unit) return;
  if ([left,right].some(d=>d.jack.reference || d.jack.media!=='copper' || d.jack.role!=='network')) return;
  if (plan.networkClients?.some(c=>(c.sourceKey===from.unit || c.sourceKey===to.unit) &&
    (c.poeRequired || (c.watts??0)>0))) return;
  if (linkAt(plan,to) || wouldLoop(plan,from,to)) return;
  // Ignore the cable being replaced, but never replace an occupied target.
  const remaining = plan.network!.links.filter(l=>!contains(l,from));
  const fed = (unit:string) => remaining.some(l=>l.b.unit===unit || (!l.sonosFeed && l.a.unit===unit));
  const [a,b,source] = restoring || fed(from.unit) ? [from,to,left] : [to,from,right];
  if (source.device.profile.sonos!=='amp' || fed(b.unit)) return;
  // Restore physical downstream cables even if their feed was disconnected.
  // An unconnected group must be fed again before it can be extended.
  const players = new Set([a.unit,b.unit]);
  for (const unit of players) for (const l of remaining) if (l.sonosFeed && (l.a.unit===unit || l.b.unit===unit)) {
    players.add(l.a.unit);
    players.add(l.b.unit);
    if (players.size > 4) return;
  }
  if (!restoring && !remaining.some(l=>!l.sonosFeed && (players.has(l.a.unit) || players.has(l.b.unit)))) return;
  return {a,b,manual:true,sonosFeed:true,note:sonosNote};
}

function compatible(plan:WiringPlan,from:NetworkEnd,to:NetworkEnd) {
  if (!plan.network || from.unit===to.unit || linkAt(plan,to)) return false;
  const a = describe(plan,from), b = describe(plan,to);
  if (!a || !b || a.jack.reference || b.jack.reference) return false;
  for (const [end,d] of [[from,a],[to,b]] as const) {
    if (d.socket && (d.socket.sourceKey || d.socket.reserved) && !linkAt(plan,end)) return false;
    if (d.jack.combo && d.device?.profile.ports.some(p=>p.combo===d.jack.combo && p.id!==d.jack.id &&
        linkAt(plan,{unit:end.unit,port:p.id}))) return false;
  }
  if (a.jack.media==='serial' || b.jack.media==='serial') {
    const ids = [a.jack.id,b.jack.id];
    return (ids.includes('ups-1') && ids.includes('interface-1')) ||
      (ids.includes('accessory-1') && ids.some(id=>/^pdu-[1-3]$/.test(id)));
  }
  if ([a,b].some(d=>d.jack.media==='coax' || d.jack.role==='bypass')) return false;
  if (a.jack.role==='wan' || b.jack.role==='wan') {
    const peer = a.jack.role==='wan'?b:a;
    return !!peer.device?.profile.modem && peer.jack.role==='network' && !wouldLoop(plan,from,to);
  }
  if (a.device?.profile.modem || b.device?.profile.modem) return false;
  if (a.jack.role==='network' && b.jack.role==='network') return !!sonosLink(plan,from,to);
  const [feed,load,consumer] = a.jack.role==='lan' ? [a,b,to] : [b,a,from];
  if (feed.jack.role!=='lan') return false;
  if (load.jack.role==='lan' && !(a.socket || b.socket)) return false;
  if (load.jack.role==='lan' && [a,b].some(d=>d.device?.profile.ports.some(j=>j.role==='network'))) return false;
  if (load.jack.role==='lan' && (a.panel?.cameraOnly || b.panel?.cameraOnly)) return false;
  if (a.jack.format && b.jack.format && a.jack.format!==b.jack.format) return false;
  // Never repurpose a camera recorder jack as a general LAN port, or
  // imply an unpowered port or an optical adapter can run a PoE client.
  const client = plan.networkClients?.find(c=>c.sourceKey===consumer.unit);
  if (feed.panel?.cameraOnly && !client?.camera) return false;
  const watts = client?.watts ?? 0;
  if (client?.poeRequired || watts>0) {
    if (!feed.socket?.poeMaxW || watts>feed.socket.poeMaxW) return false;
    if (feed.panel.budgetW!=null && feed.panel.usedW-(feed.socket.watts ?? 0)+watts>feed.panel.budgetW) return false;
  }
  if (load.jack.role==='network' && load.device?.profile.ports.some(p=>{
    if (p.role!=='network' || p.id===load.jack.id) return false;
    const link = linkAt(plan,{unit:consumer.unit,port:p.id});
    return link && !(link.sonosFeed && link.a.unit===consumer.unit);
  })) return false;
  return !wouldLoop(plan,from,to);
}

function moduleNote(plan:WiringPlan,a:NetworkEnd,b:NetworkEnd) {
  const p = describe(plan,a)?.jack, q = describe(plan,b)?.jack;
  if (!p || !q) return;
  if (p.role==='network' && q.role==='network') return sonosNote;
  if (p.format && q.format) return 'Confirm matching optics or a compatible direct attach cable.';
  const format = p.format || q.format;
  if (format) return 'Use a compatible RJ45 to '+format.toUpperCase()+' transceiver. Verify the negotiated speed.';
}
export function networkChoices(plan:WiringPlan,end:NetworkEnd) {
  const options:{end:NetworkEnd;label:string;detail?:string}[] = [];
  if (!plan.network) return options;
  const consider = (other:NetworkEnd) => {
    if (!compatible(plan,end,other)) return;
    const label = networkName(plan,other);
    const sw = switchPort(plan,other);
    if (label) options.push({end:other,label,detail:moduleNote(plan,end,other) ||
      (sw?.socket.poeMaxW ? 'PoE · '+sw.socket.poeMaxW+' W' : undefined)});
  };
  for (const d of plan.network.devices) for (const p of d.profile.ports) consider({unit:d.key,port:p.id});
  for (const p of plan.panels) if (p.kind==='network') for (const s of panelSockets(p)) consider(switchEnd(p,s));
  // Present dedicated uplinks first for the same topology the planner uses.
  if (describe(plan,end)?.jack.role==='lan') {
    const rank = (candidate:NetworkEnd) => {
      const d = describe(plan,candidate);
      return d?.jack.role==='lan' ? d.jack.format ? 0 : 1 : 2;
    };
    options.sort((a,b)=>rank(a.end)-rank(b.end));
  }
  return options;
}

// Hold field choices before allocation so the same client can never be given
// an automatic second cable, and its watts count toward the actual switch.
export function networkReservations(previous?:WiringPlan|null) {
  if (!previous?.network) return;
  const sourceKeys = new Set<string>();
  const sockets:{deviceId:string;number:number;watts?:number}[] = [];
  for (const l of [...previous.network.links.filter(l=>l.manual),...previous.network.detached??[]]) {
    for (const end of [l.a,l.b]) {
      const d = describe(previous,end);
      // A manual downstream cable does not replace the Amp's own LAN feed.
      if (d?.jack.role==='network' && !(l.sonosFeed && end===l.a)) sourceKeys.add(end.unit);
      if (d?.socket && l.manual) {
        const client = previous.networkClients?.find(c=>c.sourceKey===(end===l.a?l.b:l.a).unit);
        sockets.push({deviceId:d.panel.deviceId,number:d.socket.number,watts:client?.watts});
      }
    }
  }
  return { sourceKeys,sockets };
}

function clear(sw:NonNullable<ReturnType<typeof switchPort>>) {
  const {socket:s,panel:p} = sw;
  const next:WiringSocket = { number:s.number, label:'Spare', medium:s.medium, poeMaxW:s.poeMaxW };
  p.usedW = Math.round((p.usedW-(s.watts??0))*1000)/1000;
  if (s.medium) p.sfpSockets = p.sfpSockets!.map(o=>o===s?next:o);
  else p.sockets = p.sockets.map(o=>o===s?next:o);
}

function patch(plan:WiringPlan,l:NetworkLink,previous?:WiringPlan|null) {
  for (const end of [l.a,l.b]) {
    const sw = switchPort(plan,end);
    if (!sw) continue;
    const other = end===l.a?l.b:l.a;
    const {panel,socket} = sw, remote = describe(plan,other)!;
    const interconnect = remote.jack.role==='lan';
    const client = !interconnect && plan.networkClients?.find(c=>c.sourceKey===other.unit);
    const label = networkName(plan,other)!;
    const prior = previous && switchPort(previous,end)?.socket;
    const carry = prior?.sourceKey===other.unit && prior.endpointPort===other.port ? prior :
      !interconnect ? previous?.panels.filter(p=>p.kind==='network').flatMap(panelSockets)
        .find(s=>s.sourceKey===other.unit && s.endpointPort===other.port && !s.reserved) : undefined;
    const assignment:WiringSocket = {number:socket.number,medium:socket.medium,poeMaxW:socket.poeMaxW,
      manual:true,sourceKey:other.unit,endpointPort:other.port,label,note:l.note,
      ...(client && {watts:client.watts,estimate:client.estimate,poeRequired:client.poeRequired}),
      ...(interconnect && {reserved:true,interconnect:remote.socket?'switch':'gateway',
        pairedDeviceId:remote.panel?.deviceId ?? remote.device?.deviceId,pairedPort:other.port,pairedNumber:remote.socket?.number}),
      ...(carry?.autoLabel!=null && {label:carry.label,autoLabel:label}),
      ...(carry?.previousLabel && {previousLabel:carry.previousLabel}),
      ...(carry?.path && {path:carry.path})};
    // Replace, rather than merge, so a retired reservation or old spare
    // label is never inherited by a new cable in the same socket.
    if (socket.medium) panel.sfpSockets = panel.sfpSockets!.map(s=>s===socket?assignment:s);
    else panel.sockets = panel.sockets.map(s=>s===socket?assignment:s);
    panel.usedW = Math.round((panel.usedW+(assignment.watts??0))*1000)/1000;
  }
}
export function editNetwork(plan:WiringPlan,edit:NetworkEdit):WiringPlan|null {
  const {network:a,target:b} = edit;
  const old = linkAt(plan,a);
  if (!plan.network || (!b && !old) || (b && !compatible(plan,a,b))) return null;
  // This plan is freshly generated under the rack row lock. The caller
  // re-plans from these explicit instructions before saving the new version.
  const map = plan.network;
  if (old) {
    map.links = map.links.filter(l=>l!==old);
    if (!map.detached?.some(l=>contains(l,old.a) && contains(l,old.b)))
      (map.detached ??= []).push({a:old.a,b:old.b,sonosFeed:old.sonosFeed});
  }
  if (b) map.links.push(sonosLink(plan,a,b) ?? {a,b,manual:true,note:moduleNote(plan,a,b)});
  return plan;
}

export function connectNetwork(plan:WiringPlan,doc:RackDoc,specs:Map<string,DeviceSpec>,endpoints:RackEndpoint[],previous?:WiringPlan|null) {
  const map:NetworkMap = {devices:[],links:[]};
  plan.network = map;
  const panels = plan.panels.filter(p=>p.kind==='network');
  const devices = new Map<string,NetworkDevice>();
  const add = (key:string,d?:RackDoc['devices'][number],e?:RackEndpoint) => {
    if (devices.has(key) || plan.networkSkips?.some(c=>c.sourceKey===key) || panels.some(p=>p.sourceKey===key && !p.cameraOnly)) return;
    const spec = d && specs.get(d.modelId);
    const found = networkConnectors({manufacturer:spec?.manufacturer||e?.manufacturer,model:spec?.model||e?.model,
      sku:e?.sku,name:e?.name||d?.name});
    const client = plan.networkClients?.find(c=>c.sourceKey===key);
    const count = spec?.networkPorts || (client ? 1 : 0);
    if (!found && (!count || count<1 || count>96)) return;
    const name = d ? 'U'+d.uBottom+' · '+d.name : client?.label || [e?.name || e?.model,e?.location].filter(Boolean).join(' – ');
    const profile:NetworkProfile = found ?? {model:spec?.model||e?.model||name,source:'',face:'rear',
      ports:Array.from({length:count},(_,i)=>({id:'network-'+(i+1),label:count===1?'Ethernet':'Ethernet '+(i+1),
        role:'network',media:'copper',note:'Verify the jack position on site.'}))};
    devices.set(key,{key,name,deviceId:d?.id,profile});
  };
  for (const d of doc.devices) {
    const key = d.sourceKey || 'placement:'+d.id;
    add(key,d,endpoints.find(e=>e.sourceKey===key));
  }
  for (const e of endpoints) add(e.sourceKey,undefined,e);
  for (const c of plan.networkClients??[]) add(c.sourceKey);
  map.devices = [...devices.values()];
  // A detached uplink suppresses that exact generated pair only. A later
  // assignment on either socket is a new cable and may use a different peer.
  const detached = (previous?.network?.detached??[]).filter(l=>describe(plan,l.a) && describe(plan,l.b));
  if (detached.length) map.detached = detached.map(({a,b,sonosFeed})=>({a,b,sonosFeed}));
  const suppressed = (l:NetworkLink) => detached.some(d=>contains(d,l.a) && contains(d,l.b));
  for (const p of panels) for (const s of panelSockets(p)) {
    if (!s.sourceKey) continue;
    const a = switchEnd(p,s);
    if (linkAt(plan,a)) continue;
    const peer = devices.get(s.sourceKey);
    const port = s.pairedNumber ? 'socket-'+s.pairedNumber : s.pairedPort || s.endpointPort ||
      peer?.profile.ports.find(o=>o.role==='network' && !o.reference && o.media==='copper')?.id;
    if (!port) continue;
    const b = {unit:s.sourceKey,port};
    const link = {a,b,note:s.note};
    if (!describe(plan,b) || linkAt(plan,b)) continue;
    if (suppressed(link)) {
      clear({panel:p,socket:s});
      const paired = switchPort(plan,b);
      if (paired) clear(paired);
      continue;
    }
    if (!s.interconnect) s.endpointPort = port;
    map.links.push(link);
  }
  const controls = plan.panels.filter(p=>p.kind==='power' && devices.get(p.sourceKey)?.profile.ports.some(j=>j.id==='accessory-1'));
  const defaultFaceplates = controls.map(p=>[p,p.faceplate] as const);
  for (const [p] of defaultFaceplates) delete p.faceplate;
  for (const link of previous?.network?.links.filter(l=>l.manual)??[]) {
    const a = {unit:link.a.unit,port:link.a.port}, b = {unit:link.b.unit,port:link.b.port};
    const manual = link.sonosFeed ? sonosLink(plan,a,b,true) :
      compatible(plan,a,b) ? {a,b,manual:true,note:moduleNote(plan,a,b)} : undefined;
    if (!manual || linkAt(plan,a)) {
      plan.warnings.push('Review a changed network cable for '+(networkName(plan,a)||networkName(plan,b)||'removed equipment')+'. No substitute assigned.');
      continue;
    }
    patch(plan,manual,previous);
    map.links.push(manual);
  }
  for (const {a,sonosFeed} of map.links) {
    if (sonosFeed && !map.links.some(l=>l.b.unit===a.unit || (!l.sonosFeed && l.a.unit===a.unit)))
      plan.warnings.push(networkName(plan,a) + ' — downstream Sonos cable has no wired uplink. Reconnect the Amp to the network.');
  }
  for (const [p,faceplate] of defaultFaceplates) {
    const a = {unit:p.sourceKey,port:'accessory-1'};
    if (faceplate && !linkAt(plan,a)) {
      const device = map.devices.find(d=>d.profile.model==='WB-800-FP' && d.name.startsWith(faceplate.split(' · ').at(-1)+' · '));
      if (device) {
        const b = {unit:device.key,port:'pdu-1'};
        if (!linkAt(plan,b) && !suppressed({a,b})) map.links.push({a,b});
      }
    }
    const peer = networkPeer(plan,a);
    if (peer) p.faceplate = 'WattBox faceplate · '+devices.get(peer.unit)!.name.split(' · ')[0]+' · PDU '+peer.port.slice(4);
    else if (faceplate) plan.warnings.push(p.name+' — verify faceplate control cable. Accessory is disconnected.');
  }
  orientNetwork(plan);
}
