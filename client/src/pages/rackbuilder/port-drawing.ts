// Shared by the Wiring editor and port lookup. Coordinates use the original
// SVG viewBox. A physical connector can have several mutually exclusive uses.
import type { NetworkProfile } from '@shared/network-connectors';
import type { SignalUnit } from '@shared/signal-types';
import { coreTargets, speakerLayout } from './speaker-layout';
import { terminalLayout, type TerminalLayout } from './terminal-layout';
import { terminalTargets, type DiagramTarget } from './terminal-targets';

export interface PortDrawing {
  name: string;
  width: number;
  height: number;
  targets: DiagramTarget[];
  terminal?: TerminalLayout;
  speaker?: NonNullable<ReturnType<typeof speakerLayout>>;
}

export function portDrawing(unit: SignalUnit, network?: NetworkProfile): PortDrawing | undefined {
  const terminal = terminalLayout(unit);
  if (terminal) return { terminal, name:terminal.name, width:terminal.width, height:terminal.height,
    targets:terminalTargets(unit,terminal,network) };
  const speaker = speakerLayout(unit);
  const core = unit.label === 'Control4 CORE 3';
  if (!core && !speaker) return;

  const targets: DiagramTarget[] = [];
  function signal(id:string, x:number, y:number, w:number, h:number) {
    const port = unit.ports.find(p => p.id === id && !p.manual && (!p.face || p.face === 'rear'));
    if (!port) return;
    const roles = unit.ports.filter(p => !p.manual && p.id !== id && p.claims?.some(c=>port.claims?.includes(c))).map(p=>p.id);
    targets.push({kind:'signal', id, label:port.label, x,y,w,h, ...(roles.length ? {roles} : {})});
  }
  function lan(id:string, x:number, y:number, w:number, h:number) {
    const port = network?.ports.find(p=>p.id===id && p.media==='copper' && p.role===(id==='lan-1'?'lan':'network'));
    if (port && network?.model === (core ? 'CORE 3' : speaker?.model) && network?.source &&
        !network.positionUnknown && (port.face ?? network.face)==='rear') {
      targets.push({kind:'network',id,label:port.label,x,y,w,h});
    } else {
      targets.push({kind:'reference',id,label:'Ethernet',x,y,w,h,note:'Verify the network connection on this device.'});
    }
  }
  function power(x:number, y:number, w:number, h:number) {
    targets.push({kind:'power',id:'power-in',label:'AC power',x,y,w,h});
  }
  if (!speaker) {
    for (const t of coreTargets) signal(...t);
    power(54,65,50,41);
    lan('lan-1',364,59,32,38);
    lan('network-1',398,59,32,38);
    return { name:'Rear panel', width:454, height:90, targets }; // design-exception: CORE 3 rear SVG viewBox.
  }
  const {width,height,first,pitch,top,bottom,outputs} = speaker;
  // The two RCA ends form one stereo cable. The adjacent sub output is independent.
  if (speaker.model === 'Amp') {
    power(51,90,58,57);
    signal('arc',136,44,43,44);
    lan('network-1',179,44,43,44);
    lan('network-2',222,44,43,44);
    signal('line-in',157.5,90,86,48);
    signal('sub',222,90,43,48);
  } else {
    // The chassis is translated by (48,27) within the 2U mount.
    power(114,92,84,84);
    signal('line-in',349.5,64,86,44);
    signal('sub',414,64,43,44);
    lan('network-1',457,64,43,44);
    signal('adapter',500.5,64,44,44);
  }
  outputs.forEach(({id},i)=>signal(id,first+i*pitch,(top+bottom)/2,pitch,bottom-top));
  return { name:'Rear panel',width,height,targets,speaker };
}

// Prefix only non-signal actions. Saved terminal IDs and printed names are
// never inferred from array position, and auxiliary controls cannot be saved as cables.
export const targetKey = (t: DiagramTarget) => t.kind === 'signal' ? t.id : t.kind + ':' + t.id;
export const ownsTarget = (t: DiagramTarget, id: string) => targetKey(t)===id || !!t.roles?.includes(id);
