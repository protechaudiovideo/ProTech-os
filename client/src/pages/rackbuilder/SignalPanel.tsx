import { FieldCheck, FloorLocation } from './FieldCheck';
import { TerminalFace } from './TerminalFace';
import { CircuitEditor } from './CircuitEditor';
import { RouteEditor } from './RouteEditor';
import { WiringReview } from './WiringReview';
import { floorLink, socketFloorLink, type FloorLinks } from '@shared/signal-floor-links';
import { circuitIssue, circuitSummary, circuitBranches } from '@shared/signal-circuit';
import { routeIssue, routeSummary } from '@shared/signal-routing';
import { traceSocket } from '@shared/wiring-paths';
import { inspectionLabels } from '@shared/signal-types';
import { useRef, useState } from 'react';
import { ArrowDown, ArrowRight, ChevronRight, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ChoiceField } from '@/components/ui/choice-field';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { cn } from '@/lib/utils';
import { FIELD_TYPES, signalNames, type FieldPortEdit, type SignalChange, type SignalPlan,
  type SignalPort, type SignalUnit, type Terminal } from '@shared/signal-types';
import { attached, blocked, branch, protectedLink, streamLink, choices, describe, opposite, resolve, same, signalRuns } from '@shared/signal-wiring';
import { socketName, type WiringPlan } from '@shared/rack-wiring';
import { CoreFace, SpeakerFace, hasSpeakerFace } from './SpeakerFace';

interface Props {
  unit: SignalUnit;
  floorLinks?:FloorLinks;
  plan: SignalPlan;
  busy: boolean;
  portId?: string;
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

export function SignalPanel({unit,plan,busy,onOpen,onEdit,portId,floorLinks}:Props) {
  const [id,select] = useState(portId ?? unit.ports[0]?.id);
  const port = unit.ports.find(p => p.id === id) ?? unit.ports[0];
  const selected = {unit:unit.id,port:port?.id ?? ''};
  const link = plan.links.find(l => attached(l,selected));
  const other = link && opposite(link,selected);
  const secondary = link && branch(link,selected);
  const readOnly = protectedLink(link) || unit.peer?.locked;
  const reason = link?.owner ? 'Edit in ' + link.owner.name :
    link?.frozenBy || unit.peer?.locked ? 'Locked for installation' :
    secondary ? 'Edit this speaker from the amplifier circuit.' : port && blocked(plan,unit,port,link);
  const [mode,setMode] = useState<'assign'|'port'|'remove'|'disconnect'>();
  const [label,setLabel] = useState('');
  const [query,setQuery] = useState('');
  const [target,setTarget] = useState<Terminal>();
  const [error,setError] = useState('');
  const top = useRef<HTMLDivElement>(null);
  const reset = () => { setMode(undefined); setError(''); setQuery(''); setTarget(undefined); };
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
  const filtered = options.filter(x => (x.unit.name+' '+x.port.label).toLowerCase().includes(query.trim().toLowerCase()));
  const groups = new Map<string,typeof options>();
  for (const option of filtered) {
    const group = groups.get(option.unit.id) ?? [];
    group.push(option); groups.set(option.unit.id,group);
  }
  const valid = target && options.some(x=>x.unit.id===target.unit && x.port.id===target.port);
  const heading = hasSpeakerFace(unit) ? 'Speaker outputs' : 'Connections';
  return <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]" data-testid="signal-panel">
    <div ref={top} className="flex items-center justify-between gap-2">
      <h3 className="font-semibold">{heading}</h3>
      <span className="text-small text-muted-foreground">{plan.links.filter(l=>l.from.unit===unit.id || l.to.unit===unit.id).length} connected</span>
    </div>
    {unit.peer && <p className="text-small text-muted-foreground">Other rack · {unit.peer.name}</p>}
    <TerminalFace unit={unit} selected={selected.port} disabled={busy || !!mode} onSelect={choose}/>
    <CoreFace unit={unit} selected={selected.port} disabled={busy || !!mode} onSelect={choose}/>
    {hasSpeakerFace(unit) && <SpeakerFace unit={unit} selected={selected.port} disabled={busy || !!mode} onSelect={choose}/>}
    {mode === 'port' ? <FieldEditor busy={busy} save={fieldPort => void save({unit:unit.id,fieldPort})} cancel={reset} /> :
    port && <div className="space-y-2 border-y py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold text-brand">{port.label}</div>
          <div className="text-small text-muted-foreground">{info(port)}</div>
        </div>
        {onEdit && !mode && !reason && <Button size="sm" disabled={busy} onClick={() => {
          const paired = !other && unit.part && (port.kind === 'hdmiCat' || port.kind === 'other') ?
            choices(plan,selected).filter(c=>c.unit.sourceKey===unit.sourceKey) : [];
          setTarget(paired.length===1 ? {unit:paired[0].unit.id,port:paired[0].port.id} : other); setLabel(link?.label ?? ''); setMode('assign');
        }}>{link?'Change':'Assign'}</Button>}
      </div>
      {port.note && <p className="text-small text-muted-foreground">{port.note}</p>}
      {reason && <p className="text-small text-warn">{reason}</p>}
      {link?.issue && <p className="text-small text-warn">{link.issue}</p>}
      {other && !mode && <Button surface="row" disabled={busy || !resolve(plan,other)} onClick={()=>onOpen(other)}
        className="flex w-full items-center gap-2 text-left">
        <ArrowRight/><span className="min-w-0 flex-1 whitespace-normal">{describe(plan,other)}{link?.label && <span className="block text-small text-muted-foreground">{link.label}</span>}</span><ChevronRight/>
      </Button>}
      {!mode && <>
        {link && !link.issue && <FloorLocation target={floorLink(floorLinks,link.label)}/>}
        {link && <CircuitEditor plan={plan} link={link} busy={busy}
          onSave={onEdit && !readOnly && !secondary ? circuit=>onEdit({terminal:link.from,circuit}) : undefined}/>}
        <RouteEditor plan={plan} selected={selected} busy={busy} onSave={onEdit && !readOnly ? save : undefined}/>
      </>}
      {mode === 'assign' && <form className="space-y-2" onSubmit={e=>{e.preventDefault(); if(target && valid) void save({terminal:selected,connect:target,label:label.trim()||undefined});}}>
        {options.length ? <>
          {options.length > 8 && <label className="block text-small">Find a room or device
            <Input value={query} onChange={e=>{setQuery(e.target.value);setTarget(undefined);}}/>
          </label>}
          <label className="block text-small">Connect to
            <ChoiceField className="min-w-0 w-full truncate" aria-label="Connect to" value={target ? JSON.stringify([target.unit,target.port]) : ''}
              onChange={e=>{const [unit,port] = JSON.parse(e.target.value || '[]');setTarget(unit?{unit,port}:undefined);}}>
              <option value="">{filtered.length?'Choose a free port':'No matches'}</option>
              {Array.from(groups,([key,list])=><optgroup key={key} label={list[0].unit.name}>
                {list.map(x=><option key={x.port.id} value={JSON.stringify([key,x.port.id])}>{x.unit.name} · {x.port.label}</option>)}
              </optgroup>)}
            </ChoiceField>
          </label>
          {target && valid && <p className="text-small">{describe(plan,target)} · {info(resolve(plan,target)!.port)}</p>}
          <label className="block text-small">Cable label (optional)
            <Input maxLength={120} placeholder={port.kind==='speaker'?'Ceiling speaker – Kitchen left':'Living room'} value={label} onChange={e=>setLabel(e.target.value)}/>
          </label>
          {other && target && !same(other,target) && <p className="text-small text-warn">Replaces {describe(plan,other)}.{link?.circuit && ' Clears the speaker circuit and all its drops.'}{link?.inspection && ' Clears the field check.'}</p>}
        </> : <p className="text-small">No compatible free port. Check the other device, its ports and existing connections.</p>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {link && <Button variant="ghost" className="mr-auto" type="button" disabled={busy} onClick={()=>setMode('disconnect')}>Disconnect</Button>}
          <Button variant="ghost" type="button" disabled={busy} onClick={reset}>Cancel</Button>
          <Button type="submit" disabled={busy || !valid}>Save</Button>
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
            {cable ? cable.issue || cable.label || describe(plan,opposite(cable,t)) : unavailable || (hasSpeakerFace(unit) && p.kind==='speaker' ? 'Available' : [p.face,signalNames[p.kind],p.direction==='both'?'in/out':p.direction].filter(Boolean).join(' · '))}
          </span>
          <ChevronRight className="shrink-0 text-muted-foreground"/>
        </Button>;
      })}
    </div>
    {onEdit && !unit.peer && !mode && <Button variant="ghost" size="sm" disabled={busy} onClick={()=>{setMode('port');top.current?.scrollIntoView({block:'start'});}}><Plus/>Add a verified port</Button>}
  </div>;
}

// Follow cables through devices, keeping each physical connection separate.
// A matrix's active crosspoint is deliberately not inferred from its cables.
export function Schematic({wiring,open,panel,busy,edit,floorLinks}:{
  wiring:WiringPlan;floorLinks?:FloorLinks;open:(terminal:Terminal)=>void;panel:(id:string,n?:number)=>void;
  busy:boolean;edit?:Props['onEdit'];
}) {
  const plan = wiring.signals ?? {units:[],links:[]};
  const [filter,setFilter] = useState('');
  const [error,setError] = useState('');
  const [confirm,setConfirm] = useState<Terminal>();
  const routes = plan.routes ?? [];
  const matches = (s:string)=>s.toLowerCase().includes(filter.trim().toLowerCase());
  const selected = signalRuns(plan, l=>matches([l.label,l.description,l.issue,l.inspection?.note,
    l.circuit?.zone, l.circuit?.role, inspectionLabels[l.inspection?.state ?? 'planned'], floorLink(floorLinks,l.label)?.roomName,
    ...circuitBranches(l).map(t=>describe(plan,t))].join(' '))).flat();
  const streams = selected.filter(l=>streamLink(plan,l)).length;
  return <div data-testid="schematic" className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
    <label className="block text-small">Find a device, room or cable
      <Input value={filter} onChange={e=>setFilter(e.target.value)}/>
    </label>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <h3 className="font-semibold">Signal cables · {selected.length-streams}{streams>0 && ' · Streams · '+streams}</h3>
    {!selected.length && <p className="text-small text-muted-foreground">{filter?'No matching signal cables.':'Assign a port on a device to see both ends here.'}</p>}
    <div className="divide-y">
      {selected.map(l=>{
        const a=resolve(plan,l.from);
        const title = (streamLink(plan,l) ? 'Stream · ' : '') + (l.label || (a && signalNames[a.port.kind]) || 'Signal cable');
        const loadIssue = l.circuit && circuitIssue(plan,l);
        return <div key={JSON.stringify([l.from,l.to,l.owner?.id])} className="py-2">
          <FieldCheck key={l.inspection?.at} link={l} title={title} busy={busy} loadIssue={loadIssue}
            onSave={edit && !protectedLink(l) ? edit : undefined}/>
          {l.owner && <a className="text-small text-brand" href={'/rack-builder/racks/'+l.owner.id+'?wiring=1'}>Open {l.owner.name} ↗</a>}
          {!l.issue && <FloorLocation target={floorLink(floorLinks,l.label)}/>}
          {l.circuit && <p className={cn('text-small',loadIssue && 'text-warn')}>{circuitSummary(plan,l)}</p>}
          {l.issue ? <div className="space-y-2">
            <p>{l.description}</p><p className="text-small text-warn">{l.issue}</p>
            {edit && !protectedLink(l) && (confirm && same(confirm,l.from) ?
              <div className="flex gap-2">
                <Button variant="ghost" disabled={busy} onClick={()=>setConfirm(undefined)}>Cancel</Button>
                <Button variant="destructive" disabled={busy} onClick={async()=>{
                  try {await edit({terminal:l.from,connect:null}); setConfirm(undefined);setError('');}
                  catch(e){setError((e as Error).message);}
                }}>Confirm removal</Button>
              </div> :
              <Button size="sm" disabled={busy} variant="ghost" onClick={()=>setConfirm(l.from)}>Remove connection</Button>)}
          </div> : [l.from,l.to,...circuitBranches(l)].map((t,i)=><div key={i}>
            {i===1 && <ArrowDown aria-hidden className="ml-2 size-4 text-brand"/>}
            {i>1 && <span className="text-small text-muted-foreground">Additional speaker</span>}
            <Button surface="item" size="sm" className="flex w-full items-center justify-between gap-2 text-left whitespace-normal" disabled={busy} onClick={()=>open(t)}>
              <span className="min-w-0">{resolve(plan,t)?.unit.name} · <strong className="inline-block max-w-full text-brand">{resolve(plan,t)?.port.label}</strong></span>
              <ChevronRight className="shrink-0"/>
            </Button>
          </div>)}
        </div>;
      })}
    </div>
    {routes.length>0 && <details>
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
    {!filter && <WiringReview wiring={wiring} busy={busy} onOpen={open} onApply={edit} onPanel={panel}/>}
    {wiring.panels.map(p=>{
      const sockets = p.sockets.filter(s=>s.sourceKey && matches([p.name,s.label,socketName(p,s),
        socketFloorLink(floorLinks,s)?.roomName,...(filter?traceSocket(wiring,p,s).steps:[])].join(' ')));
      return !!sockets.length && <details key={p.deviceId} open={!!filter || undefined}>
        <DisclosureSummary>{p.name} · {sockets.length}</DisclosureSummary>
        {sockets.map(s=><Button key={s.number} surface="item" size="sm" onClick={()=>panel(p.deviceId,s.number)} className="flex w-full items-center gap-2 text-left whitespace-normal">
          <span className="shrink-0 text-small text-brand">{socketName(p,s)}</span><span className="min-w-0">{s.label}</span>
        </Button>)}
      </details>;
    })}
  </div>;
}
