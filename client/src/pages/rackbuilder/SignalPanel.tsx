import { FieldCheck, FloorLocation } from './FieldCheck';
import { DestinationSearch } from './DestinationSearch';
import { TerminalFace } from './TerminalFace';
import { CircuitEditor } from './CircuitEditor';
import { RouteEditor } from './RouteEditor';
import { WiringReview } from './WiringReview';
import { floorLink, type FloorLinks } from '@shared/signal-floor-links';
import { circuitIssue } from '@shared/signal-circuit';
import { routeIssue, routeSummary } from '@shared/signal-routing';
import { schematicSelection } from '@shared/schematic-search';
import { wireTitle, speakerWireName } from '@shared/wire-labels';
import { SPEAKER_WIRES, type SpeakerWire } from '@shared/signal-types';
import { useRef, useState } from 'react';
import { ArrowRight, ChevronRight, EthernetPort, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { ProjectFlow } from './ProjectFlow';
import { CableDiagram } from './CableDiagram';
import { SearchField } from '@/components/ui/search-field';
import { Input } from '@/components/ui/input';
import { ChoiceField } from '@/components/ui/choice-field';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { cn } from '@/lib/utils';
import { FIELD_TYPES, signalNames, type FieldPortEdit, type SignalChange, type SignalPlan,
  type SignalPort, type SignalUnit, type Terminal } from '@shared/signal-types';
import { attached, blocked, branch, protectedLink, choices, describe, opposite, resolve, same } from '@shared/signal-wiring';
import { networkPartner, type NetworkEnd } from '@shared/network-ports';
import { type WiringPlan } from '@shared/rack-wiring';
import { hasSpeakerFace } from './SpeakerFace';
import { portDrawing, targetKey, ownsTarget } from './port-drawing';
import { PowerConnection, type OpenPanel } from './PowerConnection';
import { signalCable } from '@shared/wiring-cables';
import type { NetworkDevice } from '@shared/network-ports';

interface Props {
  unit: SignalUnit;
  floorLinks?:FloorLinks;
  plan: SignalPlan;
  busy: boolean;
  portId?: string;
  wiring: WiringPlan;
  device?:NetworkDevice;
  onPanel:OpenPanel;
  onNetwork?:(id?:string)=>void;
  onEdit?: (edit: SignalChange) => Promise<unknown>;
  onOpen: (terminal: Terminal) => void;
}

type Field = NonNullable<FieldPortEdit['fieldPort']>;
function FieldEditor({busy,save,cancel}: {busy:boolean;save:(field: Field)=>void;cancel:()=>void}) {
  const [field,set] = useState<Field>({label:'',kind:'hdmi',face:'rear',direction:'in'});
  return <form className="space-y-2" onSubmit={e => {
    e.preventDefault();
    if (field.label.trim()) save({...field,label:field.label.trim()});
  }}>
    <p className="text-small text-muted-foreground">Confirm the jack on this device. This port stays with this rack.</p>
    <label className="block text-small">Printed label
      <Input required autoFocus maxLength={120} value={field.label} onChange={e => set({...field,label:e.target.value})} />
    </label>
    <div className="grid grid-cols-2 gap-2">
      <label className="text-small">Signal
        <ChoiceField value={field.kind} onChange={e=>set({...field,kind:e.target.value as Field['kind'],arc:undefined})}>
          {FIELD_TYPES.map(k=><option key={k} value={k}>{signalNames[k]}</option>)}
        </ChoiceField>
      </label>
      <label className="text-small">Direction
        <ChoiceField value={field.direction} onChange={e=>set({...field,direction:e.target.value as Field['direction']})}>
          <option value="in">Input</option><option value="out">Output</option><option value="both">Both</option>
        </ChoiceField>
      </label>
      <label className="text-small">Panel
        <ChoiceField value={field.face} onChange={e=>set({...field,face:e.target.value as Field['face']})}>
          <option value="rear">Rear</option><option value="front">Front</option><option value="side">Side</option>
        </ChoiceField>
      </label>
      {field.kind === 'hdmi' && <label className="text-small">Audio return
        <ChoiceField value={field.arc ?? ''} onChange={e=>set({...field,arc:(e.target.value || undefined) as Field['arc']})}>
          <option value="">None</option><option value="arc">ARC</option><option value="earc">eARC</option>
        </ChoiceField>
      </label>}
    </div>
    <div className="flex justify-end gap-2">
      <Button variant="ghost" type="button" disabled={busy} onClick={cancel}>Cancel</Button>
      <Button type="submit" disabled={busy || !field.label.trim()}>Add port</Button>
    </div>
  </form>;
}

function info(port: SignalPort) {
  return [port.face,port.connector || signalNames[port.kind],port.direction === 'both' ? 'in/out' : port.direction,
    port.arc === 'earc' ? 'eARC' : port.arc?.toUpperCase(),port.manual && 'Field added'].filter(Boolean).join(' · ');
}

function terminalLabel(plan:SignalPlan,t:Terminal) {
  const end = resolve(plan,t);
  if (end && end.port.direction==='in' && ['speaker','distributed'].includes(end.port.kind)) {
    return speakerWireName(end.unit)+' · '+wireTitle(end.port.label);
  }
  return wireTitle(describe(plan,t));
}

export function SignalPanel({unit,plan,busy,onOpen,onEdit,portId,floorLinks,onNetwork,wiring,device,onPanel}:Props) {
  const [id,select] = useState(portId ?? unit.ports[0]?.id);
  const drawing = portDrawing(unit,device?.profile);
  const picked = drawing?.targets.find(t=>ownsTarget(t,id ?? ''));
  const extra = picked && (picked.kind==='power' || picked.kind==='reference') ? picked : undefined;
  const port = extra ? undefined : unit.ports.find(p=>p.id===id) ?? unit.ports[0];
  const selected = {unit:unit.id,port:port?.id ?? ''};
  const link = plan.links.find(l => attached(l,selected));
  const other = link && opposite(link,selected);
  const secondary = link && branch(link,selected);
  const readOnly = protectedLink(link) || unit.peer?.locked;
  const reason = link?.owner ? 'Edit in ' + link.owner.name :
    link?.frozenBy || unit.peer?.locked ? 'Locked for installation' :
    secondary ? 'Edit this speaker from the amplifier circuit.' : port && blocked(plan,unit,port,link);
  const [mode,setMode] = useState<'assign'|'port'|'remove'|'disconnect'>();
  const [wire,setWire] = useState<SpeakerWire | ''>('');
  const speaker = port?.kind==='speaker' || port?.kind==='distributed';
  const projectWire = plan.speakerWires?.length===1 && plan.speakerWires[0];
  const [label,setLabel] = useState('');
  const [destination,setDestination] = useState('');
  const [error,setError] = useState('');
  const top = useRef<HTMLDivElement>(null);
  const reset = () => { setMode(undefined); setError(''); setDestination(''); };
  const save = async (edit: SignalChange) => {
    if (!onEdit || busy) return;
    try {
      const result = await onEdit(edit) as {wiring: WiringPlan};
      if ('fieldPort' in edit && edit.fieldPort) {
        const added = result.wiring.signals?.units.find(u=>u.id===unit.id)?.ports.find(p=>p.manual && p.label===edit.fieldPort?.label);
        if (added) select(added.id);
      }
      reset();
    } catch (e) { setError((e as Error).message); }
  };
  const choose = (value: string) => {
    select(value); reset();
    top.current?.scrollIntoView({block:'nearest'});
  };
  const options = mode === 'assign' ? choices(plan,selected) : [];
  const destinations = options.map(({unit,port})=>({
    id: JSON.stringify([unit.id,port.id]),
    label: unit.name + ' · ' + port.label,
    detail: [unit.location && !unit.name.includes(unit.location) && unit.location,unit.peer?.name].filter(Boolean).join(' · '),
    terminal: {unit:unit.id,port:port.id},
  }));
  const target = destinations.find(d=>d.id===destination)?.terminal;
  const count = plan.links.filter(l=>l.from.unit===unit.id || l.to.unit===unit.id).length;
  const additional = drawing?.targets.filter(t=>t.kind!=='signal') ?? [];
  return <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]" data-testid="signal-panel">
    <div ref={top} className="flex items-center justify-between gap-1">
      <h3 className="font-semibold">{drawing?'Tap a port':'Connections'}</h3>
      {onNetwork && <Button variant="secondary" tone="brand" size="inline" inset="compact" disabled={busy || !!mode}
        aria-label="Network ports" onClick={()=>onNetwork()}><EthernetPort/>Network</Button>}
      <span className="text-small text-muted-foreground">{count} linked</span>
    </div>
    {unit.peer && <p className="text-small text-muted-foreground">Other rack · {unit.peer.name}</p>}
    {drawing && <TerminalFace unit={unit} drawing={drawing} selected={extra ? targetKey(extra) : selected.port}
      disabled={busy || !!mode} onSelect={t=>{
        if (t.kind==='network') return onNetwork?.(t.id);
        const wired = t.roles && [t.id,...t.roles].find(p=>plan.links.some(l=>attached(l,{unit:unit.id,port:p})));
        choose(wired ?? targetKey(t));
      }}/>}
    {mode === 'port' ? <FieldEditor busy={busy} save={fieldPort => void save({unit:unit.id,fieldPort})} cancel={reset} /> :
    extra?.kind==='power' ? <PowerConnection wiring={wiring} sourceKey={unit.peer ? undefined : unit.sourceKey}
      note={unit.peer ? 'Check power in '+unit.peer.name : extra.note} label={extra.label} busy={busy} open={onPanel}/> :
    extra ? <div className="border-y py-2" aria-live="polite">
      <div className="font-semibold text-brand">{extra.label}</div>
      <p className="text-small text-muted-foreground">{extra.note}</p>
    </div> :
    port && <div className="space-y-2 border-y py-2">
      {!!picked?.roles?.length && <ChoiceField aria-label="Jack function" disabled={busy || !!mode} value={port.id}
        onChange={e=>choose(e.target.value)}>
        {[picked.id,...picked.roles].map(p=>unit.ports.find(o=>o.id===p)).map(p=>p && <option key={p.id} value={p.id}>{p.label}</option>)}
      </ChoiceField>}
      {picked?.note && <p className="text-small text-muted-foreground">{picked.note}</p>}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold text-brand">{port.label}</div>
          <div className="text-small text-muted-foreground">{info(port)}</div>
        </div>
        {onEdit && !mode && !reason && <Button size="sm" disabled={busy} onClick={() => {
          const paired = !other && unit.part && (port.kind === 'hdmiCat' || port.kind === 'other') ?
            choices(plan,selected).filter(c=>c.unit.sourceKey===unit.sourceKey) : [];
          const initial = paired.length===1 ? {unit:paired[0].unit.id,port:paired[0].port.id} : other;
          setDestination(initial ? JSON.stringify([initial.unit,initial.port]) : '');
          setWire(link?.speakerWire ?? ''); setLabel(link?.label ?? ''); setMode('assign');
        }}>{link?'Change':'Assign'}</Button>}
      </div>
      {port.note && <p className="text-small text-muted-foreground">{port.note}</p>}
      {reason && <p className="text-small text-warn">{reason}</p>}
      {link?.issue && <p className="text-small text-warn">{link.issue}</p>}
      {other && !mode && <Button surface="row" disabled={busy || !resolve(plan,other)} onClick={()=>onOpen(other)}
        className="flex w-full items-center gap-2 text-left">
        <ArrowRight/><span className="min-w-0 flex-1 whitespace-normal">{terminalLabel(plan,other)}{link && <span className="block text-small text-muted-foreground">{[wireTitle(signalCable(plan,link)),link.label && wireTitle(link.label)].filter(Boolean).join(' · ')}</span>}</span><ChevronRight/>
      </Button>}
      {!mode && <>
        {link && !link.issue && <FloorLocation target={floorLink(floorLinks,link.label)}/>}
        {link && <CircuitEditor plan={plan} link={link} busy={busy}
          onSave={onEdit && !readOnly && !secondary ? circuit=>onEdit({terminal:link.from,circuit}) : undefined}/>}
        <RouteEditor plan={plan} selected={selected} busy={busy} onSave={onEdit && !readOnly ? save : undefined}/>
      </>}
      {mode === 'assign' && <form className="space-y-2" onSubmit={e=>{e.preventDefault(); if(target) void save({terminal:selected,connect:target,label:label.trim()||undefined,
          ...(speaker && {speakerWire:wire || null})});}}>
        {options.length ? <>
          <DestinationSearch options={destinations} value={destination} onChange={setDestination} disabled={busy}/>
          {target && <p className="text-small">{terminalLabel(plan,target)} · {info(resolve(plan,target)!.port)}</p>}
          {speaker && <label className="block text-small">Speaker cable
            <ChoiceField aria-label="Speaker cable" value={wire} disabled={busy} onChange={e=>setWire(e.target.value as SpeakerWire | '')}>
              <option value="">{projectWire ? 'Project · '+projectWire+' Speaker Cable' : 'Choose Speaker Cable'}</option>
              {SPEAKER_WIRES.map(w=><option key={w} value={w}>{w} Speaker Cable</option>)}
            </ChoiceField>
          </label>}
          {speaker && link?.inspection && (link.speakerWire ?? '')!==wire &&
            <p className="text-small text-warn">Changing the cable clears the field check.</p>}
          <label className="block text-small">Cable label (optional)
            <Input maxLength={120} placeholder={port.kind==='speaker'?'In-Ceiling Speaker – Kitchen Left':'Living room'} value={label} onChange={e=>setLabel(e.target.value)}/>
          </label>
          {other && target && !same(other,target) && <p className="text-small text-warn">Replaces {terminalLabel(plan,other)}.{link?.circuit && ' Clears the speaker circuit and all its drops.'}{link?.inspection && ' Clears the field check.'}</p>}
        </> : <p className="text-small">No compatible free port. Check the other device, its ports and existing connections.</p>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {link && <Button variant="ghost" className="mr-auto" type="button" disabled={busy} onClick={()=>setMode('disconnect')}>Disconnect</Button>}
          <Button variant="ghost" type="button" disabled={busy} onClick={reset}>Cancel</Button>
          <Button type="submit" disabled={busy || !target}>Save</Button>
        </div>
      </form>}
      {mode && ['remove','disconnect'].includes(mode) && <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto text-small">{mode==='remove'?'Remove this port?':link?.circuit?'Disconnect this circuit and all its speaker drops?':'Disconnect this cable?'}</span>
        <Button variant="ghost" disabled={busy} onClick={reset}>Cancel</Button>
        <Button variant="destructive" disabled={busy} onClick={()=>void save(mode==='remove'?{unit:unit.id,fieldPort:null,remove:port.id}:{terminal:selected,connect:null})}>Confirm</Button>
      </div>}
      {onEdit && !unit.peer && !link && !mode && port.manual && <Button variant="link" size="inline" disabled={busy} onClick={()=>setMode('remove')}>Remove port</Button>}
    </div>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {unit.review && <p className="text-small text-muted-foreground">{unit.note}</p>}
    {unit.portEvidence && <details data-testid="wiring-evidence">
      <DisclosureSummary>Check manufacturer ports</DisclosureSummary>
      <p className="text-small text-muted-foreground">Confirm the label and panel before adding a port. Counts alone cannot identify a jack.</p>
      {unit.portEvidence.groups.map((g,i)=><div className="text-small" key={i}>
        {[g.count+' × '+g.label, g.direction==='unknown'?'Check direction':g.direction,g.face,
          g.source==='page'?'Product page':g.source==='sheet'?'Data sheet':'Check source'].filter(Boolean).join(' · ')}
      </div>)}
      {unit.portEvidence.conflicts.map(c=><p key={c} className="text-small text-warn">Conflicting counts · {c}</p>)}
      <div className="flex flex-wrap gap-3 text-small text-brand">
        <a href={unit.portEvidence.url} target="_blank" rel="noreferrer">Product page ↗</a>
        {unit.portEvidence.sheet && <a href={unit.portEvidence.sheet} target="_blank" rel="noreferrer">Data sheet ↗</a>}
      </div>
    </details>}
    {!unit.review && (unit.source || unit.note) && <details>
      <DisclosureSummary data-tap="inline" density="inline" className="text-sm">Setup and source</DisclosureSummary>
      <p className="text-small text-muted-foreground">{unit.note}</p>
      {unit.source && <a className="text-small text-brand" href={unit.source} target="_blank" rel="noreferrer">Manufacturer documentation ↗</a>}
    </details>}
    <div className="divide-y">
      {unit.ports.map(p=>{
        const t = {unit:unit.id,port:p.id};
        const cable = plan.links.find(l=>attached(l,t));
        const unavailable = blocked(plan,unit,p,cable);
        return <Button key={p.id} surface="item" size="sm" disabled={busy || !!mode} onClick={()=>choose(p.id)}
          aria-pressed={p.id===port?.id} data-testid={'terminal-'+p.id}
          className="flex w-full items-center gap-3 text-left whitespace-normal group">
          <span className="w-1/3 shrink-0 font-semibold group-aria-pressed:text-brand">{p.label}</span>
          <span className={cn('min-w-0 flex-1',!cable && 'text-muted-foreground')}>
            {cable ? cable.issue || (cable.label && wireTitle(cable.label)) || terminalLabel(plan,opposite(cable,t)) : unavailable || (hasSpeakerFace(unit) && p.kind==='speaker' ? 'Available' : [p.face,signalNames[p.kind],p.direction==='both'?'in/out':p.direction].filter(Boolean).join(' · '))}
          </span>
          <ChevronRight className="shrink-0 text-muted-foreground"/>
        </Button>;
      })}
    </div>
    {!!additional.length && <details>
      <DisclosureSummary density="inline" data-tap="inline" className="text-sm">Other connectors · {additional.length}</DisclosureSummary>
      <div className="divide-y">
        {additional.map(t=>{
          const partner = t.kind==='network' && device && networkPartner(wiring,{unit:device.key,port:t.id});
          return <Button key={targetKey(t)} surface="item" size="sm" disabled={busy || !!mode} aria-pressed={targetKey(t)===id}
            onClick={()=>t.kind==='network' ? onNetwork?.(t.id) : choose(targetKey(t))}
            className="flex w-full items-center justify-between gap-2 whitespace-normal text-left">
            <span>{t.label}{partner && <span className="block text-small text-muted-foreground">{partner}</span>}</span>
            <ChevronRight className="shrink-0 text-muted-foreground"/>
          </Button>;
        })}
      </div>
    </details>}
    {onEdit && !unit.peer && !mode && <Button variant="ghost" size="sm" disabled={busy} onClick={()=>{setMode('port');top.current?.scrollIntoView({block:'start'});}}><Plus/>Add a verified port</Button>}
  </div>;
}

// Follow cables through devices, keeping each physical connection separate.
// A matrix's active crosspoint is deliberately not inferred from its cables.
export function Schematic({wiring,open,panel,busy,edit,floorLinks,network,onDevices,focus,rackId,flow,setFlow}:{
  rackId:string; flow:boolean; setFlow:(value:boolean)=>void;
  onDevices:()=>void; focus?:string;
  network:(end:NetworkEnd)=>void;
  wiring:WiringPlan;floorLinks?:FloorLinks;open:(terminal:Terminal)=>void;panel:(id:string,n?:number)=>void;
  busy:boolean;edit?:Props['onEdit'];
}) {
  const [filter,setFilter] = useState('');
  const [error,setError] = useState('');
  const [confirm,setConfirm] = useState<Terminal>();
  const selection = schematicSelection(wiring,filter,floorLinks);
  const {plan} = selection;
  const routes = plan.routes ?? [];
  return <Tabs data-testid="schematic" className="min-w-0 [overflow-wrap:anywhere]"
    value={flow?'project':'rack'} onValueChange={value=>setFlow(value==='project')}>
    <div className="flex items-center justify-between gap-2">
      <TabsList aria-label="Schematic view">
        <TabsTrigger value="rack" density="compact">Rack</TabsTrigger>
        <TabsTrigger value="project" density="compact">Project Flow</TabsTrigger>
      </TabsList>
      <Button variant="link" size="inline" disabled={busy} onClick={onDevices}>Devices</Button>
    </div>
    <TabsContent value="project"><ProjectFlow rackId={rackId}/></TabsContent>
    <TabsContent value="rack" className="mt-1 space-y-1">
    <SearchField inToolbar label="Find a device, room or cable" value={filter} onChange={e=>setFilter(e.target.value)}/>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <CableDiagram {...selection} {...{wiring,focus,open,panel,network,busy}} filter={filter.trim()}
      details={(l,port)=>{
        const title = wireTitle(l.label || port || '');
        const loadIssue = l.circuit && circuitIssue(plan,l);
        return <div key={JSON.stringify([l.from,l.to,l.owner?.id])}>
          <FieldCheck key={l.inspection?.at} link={l} title={title} busy={busy} loadIssue={loadIssue}
            onSave={edit && !protectedLink(l) ? edit : undefined}/>
          {l.owner && <a className="text-small text-brand" href={'/rack-builder/racks/'+l.owner.id+'?wiring=1'}>Open {l.owner.name} ↗</a>}
          {!l.issue && <FloorLocation target={floorLink(floorLinks,l.label)}/>}
          {l.issue && <div className="space-y-2">
            {edit && !protectedLink(l) && (confirm && same(confirm,l.from) ?
              <div className="flex gap-2">
                <Button variant="ghost" disabled={busy} onClick={()=>setConfirm(undefined)}>Cancel</Button>
                <Button variant="destructive" disabled={busy} onClick={async()=>{
                  try {await edit({terminal:l.from,connect:null}); setConfirm(undefined);setError('');}
                  catch(e){setError((e as Error).message);}
                }}>Confirm removal</Button>
              </div> :
              <Button size="sm" disabled={busy} variant="ghost" onClick={()=>setConfirm(l.from)}>Remove connection</Button>)}
          </div>}
        </div>;
      }}/>
    {!filter.trim() && routes.length>0 && <details>
      <DisclosureSummary>Video routes · {routes.length}</DisclosureSummary>
      {routes.map(r=>{
        const issue=routeIssue(plan,r);
        return <div className="py-1 text-small" key={JSON.stringify([r.owner?.id,r.output])}>
          {resolve(plan,r.output) ? <Button size="inline" variant="link" className="whitespace-normal text-left"
            onClick={()=>open(r.output)}>{routeSummary(plan,r)}</Button> : r.description}
          {issue && <p className="text-warn">{issue}</p>}
          {issue && edit && !r.owner && !resolve(plan,r.output) && <Button size="sm" variant="ghost" disabled={busy} onClick={async()=>{
            try {await edit({route:r.output,input:null});setError('');} catch(e){setError((e as Error).message);}
          }}>Clear missing route</Button>}
        </div>;
      })}
    </details>}
    {!filter.trim() && <WiringReview wiring={wiring} busy={busy} onOpen={open} onApply={edit} onPanel={panel}/>}
    </TabsContent>
  </Tabs>;
}
