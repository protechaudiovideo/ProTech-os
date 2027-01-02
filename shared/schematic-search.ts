import { circuitBranches } from './signal-circuit';
import { floorLink, socketFloorLink, type FloorLinks } from './signal-floor-links';
import { inspectionLabels } from './signal-types';
import { resolve, signalRuns } from './signal-wiring';
import { networkName, networkPeer, switchEnd } from './network-ports';
import { panelSockets, socketName, type WiringPlan } from './rack-wiring';
import { signalCable, networkCable, panelCable } from './wiring-cables';
import { wireName, speakerWireName } from './wire-labels';

const normalize = (s:string) => s.toLowerCase().replace(/[–—-]/g,' ').replace(/\s*\/\s*/g,'/').replace(/\s+/g,' ').trim();
const sourceName = (s?:string) => s?.split(/\s+[–—-]\s+/)[0];

// Search a single branch, not its complete route. A rack location shared by
// every output (or the router upstream of a switch) isn't the room of a drop.
export function schematicSelection(wiring:WiringPlan, query:string, floors?:FloorLinks) {
  const plan = wiring.signals ?? {units:[],links:[]};
  const tokens = normalize(query).split(' ').filter(Boolean);
  const matches = (...values:unknown[]) => {
    const haystack = normalize(values.filter(Boolean).join(' '));
    return tokens.every(t=>haystack.includes(t));
  };
  const selected = signalRuns(plan).flat().filter(l=>{
    if (!tokens.length) return true;
    const source = resolve(plan,l.from);
    const ends = [l.to,...circuitBranches(l)].flatMap(t=>{
      const end = resolve(plan,t);
      if (!end) return [];
      const {unit,port} = end;
      return [unit.name,unit.location,port.label,port.kind==='speaker' || port.kind==='distributed'
        ? speakerWireName(unit) : wireName(unit.name)];
    });
    return matches(sourceName(source?.unit.name),source?.port.label,l.label,l.issue && l.description,
      l.issue,l.inspection?.note,signalCable(plan,l),l.circuit?.zone,l.circuit?.role,
      inspectionLabels[l.inspection?.state ?? 'planned'],floorLink(floors,l.label)?.roomName,...ends);
  });
  const direct = (wiring.network?.links ?? []).filter(({a,b,note})=>
    !a.port.startsWith('socket-') && !b.port.startsWith('socket-') &&
    (!tokens.length || matches(networkCable(wiring,a,b),networkName(wiring,a),networkName(wiring,b),note)));
  const panels = wiring.panels.map(panel=>({panel,sockets:panelSockets(panel).filter(s=>{
    if (!s.sourceKey) return false;
    if (!tokens.length) return true;
    const peer = panel.kind==='network' && networkPeer(wiring,switchEnd(panel,s));
    return matches(sourceName(panel.name),s.label,s.autoLabel,s.note,socketName(panel,s),
      peer && networkName(wiring,peer),panelCable(wiring,panel,s),socketFloorLink(floors,s)?.roomName,
      ...Object.values(s.path ?? {}));
  })})).filter(g=>g.sockets.length);
  return {plan,selected,direct,panels};
}
