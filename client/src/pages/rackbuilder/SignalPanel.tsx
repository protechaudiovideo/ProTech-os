import { useRef, useState } from 'react';
import { ArrowDown, ArrowRight, ChevronRight, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ChoiceField } from '@/components/ui/choice-field';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { cn } from '@/lib/utils';
import { FIELD_TYPES, signalNames, type FieldPortEdit, type SignalChange, type SignalPlan,
  type SignalPort, type SignalUnit, type Terminal } from '@shared/signal-types';
import { attached, blocked, choices, describe, opposite, resolve, same, signalRuns } from '@shared/signal-wiring';
import { socketName, type WiringPlan } from '@shared/rack-wiring';
import { CoreFace, SpeakerFace, hasSpeakerFace } from './SpeakerFace';

interface Props {
  unit: SignalUnit;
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

export function SignalPanel({unit,plan,busy,onOpen,onEdit,portId}:Props) {
  const [id,select] = useState(portId ?? unit.ports[0]?.id);
  const port = unit.ports.find(p => p.id === id) ?? unit.ports[0];
  const selected = {unit:unit.id,port:port?.id ?? ''};
  const link = plan.links.find(l => attached(l,selected));
  const other = link && opposite(link,selected);
  const reason = port && blocked(plan,unit,port,link);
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
  return <div className="min-w-0 space-y-3 [overflow-wrap:anywhere]" data-testid="signal-panel">
    <div ref={top} className="flex items-center justify-between gap-2">
      <h3 className="font-semibold">{heading}</h3>
      <span className="text-small text-muted-foreground">{plan.links.filter(l=>l.from.unit===unit.id || l.to.unit===unit.id).length} connected</span>
    </div>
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
      {mode === 'assign' && <form className="space-y-2" onSubmit={e=>{e.preventDefault(); if(target && valid) void save({terminal:selected,connect:target,label:label.trim()||undefined});}}>
        {options.length ? <>
          {options.length > 8 && <label className="block text-small">Find a room or device
            <Input value={query} onChange={e=>{setQuery(e.target.value);setTarget(undefined);}}/>
          </label>}
          <label className="block text-small">Connect to
            <ChoiceField aria-label="Connect to" value={target ? JSON.stringify([target.unit,target.port]) : ''}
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
          {other && target && !same(other,target) && <p className="text-small text-warn">Replaces {describe(plan,other)}</p>}
        </> : <p className="text-small">No compatible free port. Check the other device, its ports and existing connections.</p>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {link && <Button variant="ghost" className="mr-auto" type="button" disabled={busy} onClick={()=>setMode('disconnect')}>Disconnect</Button>}
          <Button variant="ghost" type="button" disabled={busy} onClick={reset}>Cancel</Button>
          <Button type="submit" disabled={busy || !valid}>Save</Button>
        </div>
      </form>}
      {mode && ['remove','disconnect'].includes(mode) && <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto text-small">{mode==='remove'?'Remove this port?':'Disconnect this cable?'}</span>
        <Button variant="ghost" disabled={busy} onClick={reset}>Cancel</Button>
        <Button variant="destructive" disabled={busy} onClick={()=>void save(mode==='remove'?{unit:unit.id,fieldPort:null,remove:port.id}:{terminal:selected,connect:null})}>Confirm</Button>
      </div>}
      {onEdit && !link && !mode && port.manual && <Button variant="link" size="inline" disabled={busy} onClick={()=>setMode('remove')}>Remove port</Button>}
    </div>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {unit.review && <p className="text-small text-muted-foreground">{unit.note}</p>}
    {!unit.review && (unit.source || unit.note) && <details>
      <DisclosureSummary>Setup and source</DisclosureSummary>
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
    {onEdit && !mode && <Button variant="ghost" size="sm" disabled={busy} onClick={()=>{setMode('port');top.current?.scrollIntoView({block:'start'});}}><Plus/>Add a verified port</Button>}
  </div>;
}

// Follow cables through devices, keeping each physical connection separate.
// A matrix's active crosspoint is deliberately not inferred from its cables.
export function Schematic({wiring,open,panel,busy,edit}:{
  wiring:WiringPlan;open:(terminal:Terminal)=>void;panel:(id:string)=>void;
  busy:boolean;edit?:Props['onEdit'];
}) {
  const plan = wiring.signals ?? {units:[],links:[]};
  const [filter,setFilter] = useState('');
  const [error,setError] = useState('');
  const [confirm,setConfirm] = useState<Terminal>();
  const runs = signalRuns(plan);
  const matches = (s:string)=>s.toLowerCase().includes(filter.trim().toLowerCase());
  const selected = runs.filter(run=>run.some(l=>matches([l.label,l.description,l.issue].join(' ')))).flat();
  return <div data-testid="schematic" className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
    <label className="block text-small">Find a device, room or cable
      <Input value={filter} onChange={e=>setFilter(e.target.value)}/>
    </label>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <h3 className="font-semibold">Signal cables · {selected.length}</h3>
    {!selected.length && <p className="text-small text-muted-foreground">{filter?'No matching signal cables.':'Assign a port on a device to see both ends here.'}</p>}
    <div className="divide-y">
      {selected.map(l=>{
        const a=resolve(plan,l.from);
        return <div key={JSON.stringify(l.from)} className="py-2">
          <div className="flex items-center justify-between gap-2 text-small font-medium text-muted-foreground">
            {l.label || (a && signalNames[a.port.kind]) || 'Signal cable'}
          </div>
          {l.issue ? <div className="space-y-2">
            <p>{l.description}</p><p className="text-small text-warn">{l.issue}</p>
            {edit && (confirm && same(confirm,l.from) ?
              <div className="flex gap-2">
                <Button variant="ghost" disabled={busy} onClick={()=>setConfirm(undefined)}>Cancel</Button>
                <Button variant="destructive" disabled={busy} onClick={async()=>{
                  try {await edit({terminal:l.from,connect:null}); setConfirm(undefined);setError('');}
                  catch(e){setError((e as Error).message);}
                }}>Confirm removal</Button>
              </div> :
              <Button size="sm" disabled={busy} variant="ghost" onClick={()=>setConfirm(l.from)}>Remove connection</Button>)}
          </div> : [l.from,l.to].map((t,i)=><div key={i}>
            {!!i && <ArrowDown aria-hidden className="ml-2 size-4 text-brand"/>}
            <Button surface="item" size="sm" className="flex w-full items-center justify-between gap-2 text-left whitespace-normal" disabled={busy} onClick={()=>open(t)}>
              <span className="min-w-0">{resolve(plan,t)?.unit.name} · <strong className="inline-block max-w-full text-brand">{resolve(plan,t)?.port.label}</strong></span>
              <ChevronRight className="shrink-0"/>
            </Button>
          </div>)}
        </div>;
      })}
    </div>
    {wiring.panels.map(p=>{
      const sockets = p.sockets.filter(s=>s.sourceKey && matches(p.name+' '+s.label+' '+socketName(p,s)));
      return !!sockets.length && <details key={p.deviceId} open={!!filter || undefined}>
        <DisclosureSummary>{p.name} · {sockets.length}</DisclosureSummary>
        {sockets.map(s=><Button key={s.number} surface="item" size="sm" onClick={()=>panel(p.deviceId)} className="flex w-full items-center gap-2 text-left whitespace-normal">
          <span className="shrink-0 text-small text-brand">{socketName(p,s)}</span><span className="min-w-0">{s.label}</span>
        </Button>)}
      </details>;
    })}
  </div>;
}
