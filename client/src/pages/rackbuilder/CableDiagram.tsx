import { ArrowRight, Cable, EthernetPort, Plug, Server } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { circuitBranches, circuitIssue, circuitSummary } from '@shared/signal-circuit';
import { wireName, wireTitle, speakerWireName } from '@shared/wire-labels';
import { type SignalLink, type SignalPlan, type Terminal } from '@shared/signal-types';
import { resolve } from '@shared/signal-wiring';
import { networkPeer, switchEnd, type NetworkEnd } from '@shared/network-ports';
import { panelSockets, socketName, type WiringPanel, type WiringPlan, type WiringSocket } from '@shared/rack-wiring';
import { signalCable, networkCable, panelCable } from '@shared/wiring-cables';
import type { OpenPanel } from './PowerConnection';
import { portDrawing, targetKey } from './port-drawing';
import { araknisPanel } from './panel-diagram';

export interface CableSelection {
  details: (link:SignalLink,port?:string)=>React.ReactNode;
  plan: SignalPlan;
  wiring: WiringPlan;
  selected: SignalLink[];
  direct: {a:NetworkEnd; b:NetworkEnd; note?:string}[];
  panels: {panel: WiringPanel; sockets: WiringSocket[]}[];
  open: (t:Terminal)=>void;
  network: (end:NetworkEnd)=>void;
  panel: OpenPanel;
}

interface Destination { name:string; port?:string; jump?:()=>void }
interface Wire {
  port:string; cable:string; jump?:()=>void; ends:Destination[];
  details?: React.ReactNode; description?:string; note?:string; issue?:string;
}
interface Group {
  name:string; kind:'signal'|'network'|'power'; focused:boolean; wires:Wire[];
}

// One branch per physical connection. A multi-drop speaker circuit shares a
// single source and every drop can be inspected from its own terminal.
function diagramGroups({plan,wiring,selected,direct,panels,open,network,panel,details}:CableSelection,focus?:string) {
  const groups = new Map<string,Group>();
  function add(kind:Group['kind'],key:string,name:string,focused:boolean,wire:Wire) {
    const id = kind+':'+key;
    const group:Group = groups.get(id) ?? {name,kind,focused,wires:[]};
    group.wires.push(wire);
    group.focused ||= focused;
    groups.set(id,group);
  }
  for (const link of selected) {
    const source = resolve(plan,link.from);
    const ends = [link.to,...circuitBranches(link)].map(t=>{
      const end = resolve(plan,t);
      const name = !end ? 'Unavailable device' : ['speaker','distributed'].includes(end.port.kind)
        ? speakerWireName(end.unit) : wireName(end.unit.name);
      const port = link.label || link.circuit || link.issue ? end?.port.label : undefined;
      return {name,port,jump:end && (()=>open(t))};
    });
    add('signal',link.from.unit,source?.unit.name ?? 'Unavailable device',
      link.from.unit===focus || source?.unit.sourceKey===focus,{
        port:source?.port.label ?? 'Check port', cable:signalCable(plan,link),
        jump:source && (()=>open(link.from)), ends,
        details:details(link,link.circuit ? undefined : resolve(plan,link.to)?.port.label),
        note:link.issue ? link.description : link.circuit ? circuitSummary(plan,link) : undefined,
        issue:link.issue || (link.circuit && circuitIssue(plan,link)),
      });
  }
  function endpoint(end:NetworkEnd):Destination | undefined {
    const bank = wiring.panels.find(p=>p.kind==='network' && p.sourceKey===end.unit);
    const socket = bank && panelSockets(bank).find(s=>'socket-'+s.number===end.port);
    if (bank && socket) return {name:bank.name,port:socketName(bank,socket),jump:()=>panel(bank.deviceId,socket.number)};
    const device = wiring.network?.devices.find(d=>d.key===end.unit);
    const port = device?.profile.ports.find(p=>p.id===end.port);
    if (device && port) return {name:device.name,port:port.label,jump:()=>network(end)};
  }
  for (const {a,b,note} of direct) {
    const source=endpoint(a);
    add('network',a.unit,source?.name ?? 'Unavailable device',a.unit===focus,{
      port:source?.port ?? 'Check port',jump:source?.jump,cable:networkCable(wiring,a,b),
      ends:[endpoint(b) ?? {name:'Check destination'}],note,
    });
  }
  function powerEnd(socket:WiringSocket):Destination | undefined {
    // A room label can be edited. Trace the key of the actual load and do
    // not choose one end of a kit that may have more than one power inlet.
    const unit=plan.units.find(u=>!u.peer && !u.part && u.placementId && u.sourceKey===socket.sourceKey);
    const inlet=unit && portDrawing(unit)?.targets.find(t=>t.kind==='power');
    if (unit && inlet) return {name:wireTitle(socket.label),port:inlet.label,jump:()=>open({unit:unit.id,port:targetKey(inlet)})};
    const load=wiring.panels.find(p=>p.sourceKey===socket.sourceKey);
    const layout=load && araknisPanel(load);
    if (load && layout && !layout.front) return {name:wireTitle(socket.label),port:'AC power input',jump:()=>panel(load.deviceId,0)};
  }
  const seen = new Set<string>();
  for (const {panel:p,sockets} of panels) {
    for (const s of sockets) {
      const from=switchEnd(p,s);
      const other=p.kind==='network' && networkPeer(wiring,from);
      // A switch-to-switch link appears on both panels. Draw the cable once.
      if (other && other.port.startsWith('socket-')) {
        const key=JSON.stringify([[from.unit,from.port],[other.unit,other.port]].sort());
        if (seen.has(key)) continue;
        seen.add(key);
      }
      const jump=()=>panel(p.deviceId,s.number);
      const end=p.kind==='power' ? powerEnd(s) : other && endpoint(other);
      // A rack device's port profile often omits the room on its wire label.
      const room = (s.autoLabel || s.label).split(' – ')[1]?.split(' · ')[0];
      if (end && room && !end.name.includes(room)) end.name += ' – '+room;
      add(p.kind,p.sourceKey,p.name,p.sourceKey===focus,{
        port:socketName(p,s), jump, cable:panelCable(wiring,p,s),
        ends:[end || {name:wireTitle(s.label),jump}],
        description:end && s.autoLabel && end.name!==s.label ? s.label : undefined, note:s.note,
      });
    }
  }
  // Keep the order of routed signals. Put the current source first within a section.
  return [...groups.values()].sort((a,b)=>Number(b.kind==='signal')-Number(a.kind==='signal') ||
    Number(b.focused)-Number(a.focused));
}

function Branch({wire,busy}: {wire:Wire;busy:boolean}) {
  return <div className="group/branch relative ml-4 flex items-center gap-1 pl-3 pr-2">
    <span aria-hidden className="absolute inset-y-0 left-0 border-l-2 border-brand/60 group-last/branch:bottom-1/2"/>
    <span aria-hidden className="absolute left-0 top-1/2 w-2 border-t-2 border-brand/60"/>
    <div className="w-1/3 shrink-0 sm:w-1/4">
      <Button surface="item" size="sm" disabled={busy || !wire.jump} onClick={wire.jump}
        className="flex w-full flex-col items-start whitespace-normal text-left">
        <span className="text-sm font-semibold text-brand">{wireTitle(wire.port)}</span>
        <span className="text-small text-muted-foreground">{wireTitle(wire.cable)}</span>
      </Button>
    </div>
    <span aria-hidden className="flex w-4 shrink-0 items-center text-brand sm:w-10">
      <span className="flex-1 border-t border-current"/><ArrowRight className="-ml-1 size-icon"/>
    </span>
    <div className="min-w-0 flex-1 border-b py-1.5 group-last/branch:border-b-0">
      {wire.ends.map((end,i)=><Button key={i} surface="item" size="sm" onClick={end.jump} disabled={busy || !end.jump}
        className="flex w-full flex-col items-start whitespace-normal text-left">
        <span className="text-pretty text-sm font-medium">{wireTitle(end.name)}</span>
        {end.port && <span className="text-small text-muted-foreground">{wireTitle(end.port)}</span>}
      </Button>)}
      {wire.description && <p className="text-small text-brand">{wireTitle(wire.description)}</p>}
      {wire.details}
      {wire.note && <p className="text-small text-muted-foreground">{wire.note}</p>}
      {wire.issue && <p className="text-small text-warn">{wire.issue}</p>}
    </div>
  </div>;
}

export function CableDiagram({focus,busy,filter,...selection}:CableSelection & {focus?:string;busy:boolean;filter:string}) {
  const groups = diagramGroups(selection,focus);
  return <div data-testid="cable-diagram" className="space-y-3">
    {!groups.length && <p className="text-small text-muted-foreground">{filter?
      'No matching connections.':'Assign a port on a device to draw its connections here.'}</p>}
    {groups.map((group,i)=>{
      const Icon = group.kind==='power'?Plug:group.kind==='network'?EthernetPort:Server;
      return <details key={group.kind+':'+group.name+':'+i}
        open={!!filter || group.focused || group.kind==='signal' || !i}
        className="rounded-xl border">
        <DisclosureSummary className="bg-surface-sunk px-2" contentClassName="flex items-center gap-2">
          <Icon aria-hidden className="size-icon shrink-0 text-brand"/>
          <span className="min-w-0 flex-1 font-semibold">{wireTitle(group.name)}</span>
          <span className="flex items-center gap-1 text-small text-muted-foreground">
            <Cable className="size-icon" aria-hidden/>{group.wires.length}
          </span>
        </DisclosureSummary>
        {group.wires.map((wire,n)=><Branch key={wire.port+':'+n} wire={wire} busy={busy}/>)}
      </details>;
    })}
  </div>;
}
