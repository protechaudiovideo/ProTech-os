import { panelSockets, socketName, type WiringPanel, type WiringSocket } from '../rack-wiring';
import { networkPeer, switchEnd, type NetworkEnd } from '../network-ports';
import { pathFields } from '../wiring-paths';
import { circuitBranches, circuitIssue, circuitSummary } from '../signal-circuit';
import { routePredecessors } from '../signal-routing';
import { inspectionLabels, type SignalKind, type SignalLink, type SignalUnit } from '../signal-types';
import { resolve } from '../signal-wiring';
import { networkCable, panelCable, signalCable } from '../wiring-cables';
import { signalWireLabel, speakerWireName, wireName, wireTitle } from '../wire-labels';
import type { Cable, Device, FlowRack, Layer, WiringPlan } from './model';

const prefix:Record<Layer,string> = {
  video:'H', speaker:'S', audio:'A', network:'N', power:'P', control:'C', other:'X',
};
function layerFor(kind:SignalKind): Layer {
  switch (kind) {
    case 'speaker': case 'distributed': return 'speaker';
    case 'hdmi': case 'hdmiCat': case 'video': case 'avip': return 'video';
    case 'analog': case 'balanced': case 'optical': case 'sub': case 'coax': case 'aes': return 'audio';
    case 'ir': case 'serial': case 'relay': case 'contact': case 'trigger': return 'control';
    default: return 'other';
  }
}

function role(name:string, unit?:SignalUnit):Device['role'] {
  if (unit?.speaker?.sub || /\bsubwoofer\b/i.test(name)) return 'sub';
  if (unit?.ports.some(p=>p.direction==='in' && layerFor(p.kind)==='speaker')) return 'speaker';
  if (unit?.part==='tx' || /\b(?:Apple TV|TV Box|transmitter|streamer|Blu-ray)\b/i.test(name)) return 'source';
  if (unit?.part || /\b(?:receiver|matrix|avr|amp|amplifier|AC-MX-\d+)\b/i.test(name)) return 'receiver';
  if (/\b(?:television|TV|projector|display)\b/i.test(name)) return 'display';
  if (/\b(?:router|gateway|dream machine)\b/i.test(name)) return 'router';
  if (/\b(?:access point|WAP)\b/i.test(name)) return 'access-point';
  if (/\b(?:control4|controller|processor)\b/i.test(name)) return 'control';
  if (unit?.ports.some(p=>p.direction==='out' && layerFor(p.kind)==='speaker')) return 'receiver';
  return 'other';
}

function segments(s:WiringSocket) {
  const names = {patch:'Patch', run:'Run', jack:'Jack', injector:'Injector', adapter:'Adapter'};
  return pathFields.flatMap(k=>s.path?.[k] ? [names[k]+' · '+s.path[k]] : []);
}

const ref = (prefix:string, n:number) => prefix + String(n).padStart(2,'0');
const key = (rack:string, source:string, part?:string) => JSON.stringify([
  source.startsWith('placement:') ? rack : '', source, part,
]);
type Add = (c:Omit<Cable,'id'>)=>Cable;

export function buildFlow(racks:FlowRack[]):WiringPlan {
  // Project inventory IDs can be shared by several rooms' rack views.
  // Manual placements are local, even if their IDs and models are identical.
  const ordered = [...racks].sort((a,b)=>a.id.localeCompare(b.id));
  const devices = new Map<string,Device>();
  const cables:Cable[] = [];
  const counts = new Map<Layer,number>();
  const add:Add = c=>{
    const n=(counts.get(c.layer) ?? 0)+1;
    counts.set(c.layer,n);
    const cable = {...c,id:ref(prefix[c.layer],n)};
    cables.push(cable);
    return cable;
  };
  const contexts = ordered.map(rack=>{
    const inventory = new Map(rack.endpoints.map(e=>[e.sourceKey,e]));
    const placements = new Map(rack.doc.devices.map(d=>[d.id,d]));
    function device(source:string, fallback:string, placementId?:string, unit?:SignalUnit) {
      const identity = key(rack.id,source,unit?.part);
      const saved = devices.get(identity);
      if (saved && (!placementId || saved.placementId)) return saved;
      const item = inventory.get(source);
      const placement = placementId && placements.get(placementId);
      const location = unit?.location || item?.location || (placement && (rack.doc.rack.location || rack.name));
      const model = item?.model || unit?.label || fallback;
      const kind = role([unit?.label,model,fallback,item?.category].join(' '),unit);
      const raw = kind==='speaker' && unit ? speakerWireName(unit) : fallback;
      const label = raw.replace(/^U\d+ · /,'').split(' – ');
      const room = location || label[1] || '';
      const copy = location && label[1]?.toLowerCase().startsWith(location.toLowerCase()+' ') ? label[1].slice(location.length) : '';
      const name = wireTitle(label[0]+(/^ \d+$/.test(copy) ? copy : ''));
      const result:Device = {
        id:saved?.id ?? ref('D',devices.size+1),name,model,room:wireTitle(room),role:kind,
        ...(placement && {rackId:rack.id,placementId,rack:rack.name+' · U'+placement.uBottom}),
      };
      devices.set(identity,result);
      return result;
    }
    return {rack,device};
  });

  // Register local equipment before following any mirrored remote terminals.
  // Multi-chassis kit halves never collapse into a single pass-through.
  for (const {rack,device} of contexts) {
    for (const unit of rack.wiring.signals?.units ?? []) {
      if (!unit.peer && unit.ports.length) device(unit.sourceKey,unit.name,unit.placementId,unit);
    }
  }
  for (const {rack,device} of contexts) {
    for (const d of rack.wiring.network?.devices ?? []) {
      const node = device(d.key,d.name,d.deviceId);
      if (d.profile.ports.some(p=>p.role==='wan')) node.role='router';
    }
    for (const panel of rack.wiring.panels) {
      const node = device(panel.sourceKey,panel.name,panel.deviceId);
      if (!panel.cameraOnly) node.role=panel.kind==='network'?'switch':'power';
    }
  }

  const signalIds = new Map<string,Cable>();
  const routes = new Map<Cable,string>();
  for (const {rack} of contexts) {
    const signals = rack.wiring.signals;
    if (!signals) continue;
    const previous = routePredecessors(signals);
    const linkKey = (link:SignalLink)=>JSON.stringify([link.owner?.id ?? rack.id,
      link.from.unit,link.from.port,link.to.unit,link.to.port]);
    const node = (unit:SignalUnit)=>{
      const owner=unit.peer?.id ?? rack.id;
      // Peer snapshots qualify their manual source keys with the rack ID.
      const scoped = 'placement:'+owner+':';
      const source = unit.peer && unit.sourceKey.startsWith(scoped)
        ? 'placement:'+unit.sourceKey.slice(scoped.length) : unit.sourceKey;
      return devices.get(key(owner,source,unit.part));
    };
    for (const link of signals.links) {
      if (link.owner) continue; // the owning rack contributes the original
      const source=resolve(signals,link.from);
      const from = source && node(source.unit);
      if (!source || !from) continue;
      const parent = previous.get(link);
      const issue = link.issue || circuitIssue(signals,link);
      const status = link.inspection?.state ?? 'planned';
      const layer = layerFor(source.port.kind);
      const type = signalCable(signals,link);
      const drops = [link.to,...circuitBranches(link)];
      const paths = link.circuit?[circuitSummary(signals,link)]:[];
      let first:Cable|undefined;
      for (const terminal of drops) {
        const target=resolve(signals,terminal);
        const to = target && node(target.unit);
        if (!target || !to || from===to) continue;
        const cable=add({
          layer, type, rackId:rack.id,
          from:{device:from.id,port:wireTitle(source.port.label)},
          to:{device:to.id,port:wireTitle(target.port.label)},
          label:signalWireLabel(signals,{...link,to:terminal}),
          paths,
          state:issue || status==='review' || type==='Verify cable' ? 'open'
            : status==='tested' || status==='landed' ? 'confirmed' : 'suggested',
          status:inspectionLabels[status], locked:rack.locked || !!link.frozenBy,
          ...(issue && {note:issue}),
        });
        first ??= cable;
        if (drops.length>1) cable.circuit=first.id;
        if (parent) routes.set(cable,linkKey(parent));
      }
      if (first) signalIds.set(linkKey(link),first);
    }
  }
  for (const [cable,key] of routes) {
    const parent = signalIds.get(key);
    if (parent && parent.to.device===cable.from.device) cable.upstream=[parent.id];
  }

  // Only explicit feeder relationships allow tracing through a shared box.
  // A device with power and data, or two LAN jacks, is not a bridge.
  const consumers = new Set<Cable>();
  const feeds = new Map<string,Cable[]>();
  for (const {rack,device} of contexts) {
    const wiring = rack.wiring;
    const net = new Map(wiring.network?.devices.map(d=>[d.key,d]));
    const port = (e:NetworkEnd)=>net.get(e.unit)?.profile.ports.find(p=>p.id===e.port);
    const panels = new Map(wiring.panels.filter(p=>p.kind==='network').map(p=>[p.sourceKey,p]));
    const paired = new Set<WiringSocket>();
    const feed = (c:Cable) => {
      const k=c.layer+':'+c.to.device;
      feeds.set(k,[...feeds.get(k)??[],c]);
    };
    function panelRun(panel:WiringPanel,s:WiringSocket) {
      if (!s.sourceKey || paired.has(s)) return;
      const power = panel.kind==='power';
      const peer = !power && networkPeer(wiring,switchEnd(panel,s));
      const targetKey = peer ? peer.unit : s.sourceKey;
      const partner = power ? undefined : panels.get(targetKey);
      const other = partner && panelSockets(partner).find(t=>peer ? peer.port==='socket-'+t.number : t.number===s.pairedNumber);
      if (other) paired.add(other);
      const jack = peer ? peer.port : s.pairedPort || s.endpointPort;
      const targetPort = jack && port({unit:targetKey,port:jack});
      const reverse = !power && (s.interconnect==='gateway' || (s.interconnect==='switch' && !!other && other.downstream===true));
      const local = {device:device(panel.sourceKey,panel.name).id,port:socketName(panel,s)};
      const remote = {device:device(targetKey,s.autoLabel||s.label).id,
        port:other && partner ? socketName(partner,other) : targetPort ? wireTitle(targetPort.label) : power ? 'Power Input' : null};
      if (local.device===remote.device) return;
      const paths = segments(s);
      if (other) paths.push(...segments(other).reverse());
      if (reverse) paths.reverse();
      if (panel.feed) paths.unshift('Feed · '+panel.feed);
      if (!power && (s.poeRequired || s.watts)) paths.push('PoE'+(s.watts?' · '+s.watts+' W':''));
      const type = panelCable(wiring,panel,s);
      const uncertain = s.interconnect==='switch' && (!other || (!s.downstream && !other.downstream));
      const cable = add({
        layer:power?'power':'network', type, rackId:rack.id, locked:rack.locked,
        from:reverse?remote:local, to:reverse?local:remote,
        label:s.autoLabel!=null ? wireTitle(s.label) : other?.autoLabel!=null ? wireTitle(other.label) : wireName(s.label),
        paths,note:s.note || (other && other.note) || undefined,
        state:uncertain || type==='Verify cable' || !remote.port ? 'open' : 'suggested',
      });
      if (cable.state==='open') return;
      if (power || !panel.cameraOnly) consumers.add(cable);
      feed(cable);
    }
    for (const panel of wiring.panels) for (const s of panelSockets(panel)) panelRun(panel,s);
    // A switch jack has already been projected from its panel, including
    // recorded patch/run/jack labels. Include only the remaining direct links.
    for (const {a,b,note,sonosFeed} of wiring.network?.links ?? []) {
      if (a.port.startsWith('socket-') || b.port.startsWith('socket-')) continue;
      const left=port(a), right=port(b);
      if (!left || !right) continue;
      const control=left.media==='serial' || right.media==='serial';
      const reverse=left.role==='wan' || right.role==='lan';
      const end = (e:NetworkEnd,label:string)=>({
        device:device(e.unit,net.get(e.unit)!.name).id,port:wireTitle(label),
      });
      const local=end(a,left.label), remote=end(b,right.label);
      const type=networkCable(wiring,a,b);
      const cable=add({
        layer:control?'control':'network', type, rackId:rack.id,locked:rack.locked,
        from:reverse?remote:local,to:reverse?local:remote,paths:[],note,
        state:type==='Verify cable' ? 'open' : 'suggested',
      });
      if (control || cable.state==='open') continue;
      if (sonosFeed || left.role==='lan' || right.role==='lan') consumers.add(cable);
      feed(cable);
    }
  }
  for (const c of consumers) {
    const parents=feeds.get(c.layer+':'+c.from.device);
    if (parents?.length===1 && parents[0]!==c) c.upstream=[parents[0].id];
  }
  return {
    racks:ordered.map(({id,name,version,locked})=>({id,name,version,locked})),
    devices:[...devices.values()],cables,
  };
}
