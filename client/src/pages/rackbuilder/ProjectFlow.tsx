import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Maximize, Minus, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ChoiceField } from '@/components/ui/choice-field';
import { SearchField } from '@/components/ui/search-field';
import { LayoutRow } from '@/components/ui/layout-stack';
import { LoadError } from '@/components/load-error';
import { useIsMobile } from '@/hooks/use-mobile';
import { get } from '@/lib/api';
import { draw } from '@shared/project-flow/draw';
import { layers, type Device, type Layer, type WiringPlan } from '@shared/project-flow/model';
import { flowView, sheets, type Filter } from '@shared/project-flow/view';
import { wireTitle } from '@shared/wire-labels';
import { API } from './api';

const names:Record<Layer,string> = {
  video:'Video', audio:'Audio', speaker:'Speakers', network:'Network', power:'Power', control:'Control', other:'Other',
};
const count = (n:number, noun:string) => n+' '+noun+(n===1?'':'s');
const locationOf = (d:Device) => d.rack || d.room;

export function ProjectFlow({rackId}:{rackId:string}) {
  const query = useQuery({
    queryKey:['rb-project-flow',rackId],
    queryFn:()=>get<WiringPlan>(API+'/racks/'+rackId+'/flow'),
    gcTime:0, staleTime:0, retry:false,
  });
  if (query.error) return <LoadError label="project flow" error={query.error} retry={()=>void query.refetch()}/>;
  if (!query.data) return <p role="status" className="text-small text-muted-foreground">Tracing project connections…</p>;
  // A fresh graph can reuse a cable reference for a different connection.
  return <FlowExplorer key={query.dataUpdatedAt} plan={query.data} rackId={rackId}/>;
}

function Drawing({plan,selected,zoom,select}:{
  plan:WiringPlan; selected?:string; zoom:number; select:(id:string)=>void;
}) {
  const mobile = useIsMobile();
  const markup = useMemo(()=>({__html:draw(plan,{mobile,selected})}),[plan,mobile,selected]);
  function activate(target:EventTarget) {
    if (!(target instanceof Element)) return;
    const node = target.closest<SVGGElement>('[data-cable],[data-device],[data-wire]');
    const id = node?.dataset.cable || node?.dataset.device || node?.dataset.wire;
    if (id) select(id);
  }
  // Keep logical diagram coordinates independent of the sheet width. The
  // drawing escapes all project text. Only generated SVG is inserted here.
  return <div className="overflow-auto rounded-xl border" tabIndex={0} role="region" aria-label="Interactive wiring drawing">
    <div className="mx-auto" style={{width:zoom+'%'}} onClick={e=>activate(e.target)} onKeyDown={e=>{
      if ((e.key==='Enter'||e.key===' ') && e.target!==e.currentTarget) {
        e.preventDefault();
        activate(e.target);
      }
    }} dangerouslySetInnerHTML={markup}/>
  </div>;
}

function FlowExplorer({rackId,plan}:{rackId:string;plan:WiringPlan}) {
  const [filter,setFilter] = useState<Filter>('all');
  const [search,setSearch] = useState('');
  const [selected,setSelected] = useState<string>();
  const [zoom,setZoom] = useState(100);
  const [step,setStep] = useState<string>();
  const viewport=useRef<HTMLDivElement>(null);
  const back=useRef<HTMLButtonElement>(null);
  const last = useRef<{id:string;scroll:number}|undefined>(undefined);
  const view = useMemo(()=>flowView(plan,filter,search,selected),[plan,filter,search,selected]);
  const sections = useMemo(()=>sheets(view),[view]);
  const devices = useMemo(()=>new Map(plan.devices.map(d=>[d.id,d])),[plan]);
  const device = selected ? devices.get(selected) : undefined;
  const run = view.cables.find(c=>c.id===step) ||
    (device && view.cables.find(c=>c.to.device===device.id || c.from.device===device.id)) || view.cables[0];
  const owner = plan.racks.find(r=>r.id===run?.rackId);
  const available = new Set(plan.cables.map(c=>c.layer));
  const assigned = new Set(plan.cables.flatMap(c=>[c.from.device,c.to.device]));
  const select = (id:string)=>{
    if (!selected) last.current={id,scroll:viewport.current?.scrollTop ?? 0};
    setZoom(100);setSelected(id);setStep(id);
  };
  useLayoutEffect(()=>{
    const el = viewport.current;
    if (!el) return;
    if (selected) {
      el.scrollTop=0;
      el.closest('[role="dialog"]')?.scrollTo(0,0);
      back.current?.focus({preventScroll:true});
    } else if (last.current) {
      const {id,scroll} = last.current;
      el.scrollTop=scroll;
      el.querySelector<SVGGElement>('[data-cable="'+CSS.escape(id)+'"],[data-device="'+CSS.escape(id)+'"]')?.focus({preventScroll:true});
      last.current=undefined;
    } else el.scrollTop=0;
  },[selected,filter,search]);
  useLayoutEffect(()=>{
    if (selected && step && step!==selected) {
      const el=viewport.current;
      const node=el?.querySelector<SVGGElement>('[data-cable="'+CSS.escape(step)+'"]');
      if (node && el) node.scrollIntoView({block:'nearest',inline:'nearest'});
    }
  },[selected,step]);
  if (!plan.devices.length) return <p className="text-small text-muted-foreground">No wiring devices in this project yet.</p>;
  const endpoint = (id:string,port:string|null)=>{
    const d=devices.get(id)!;
    return <Button surface="item" size="sm" onClick={()=>select(id)} className="flex min-w-0 flex-1 flex-col items-start whitespace-normal text-left">
      <span className="block font-semibold">{d.name}</span>
      <span className="block text-small text-muted-foreground">{locationOf(d)}</span>
      <span className="block text-small text-brand">{port || 'Check terminal'}</span>
    </Button>;
  };
  return <div data-testid="project-flow" className="min-w-0 space-y-2">
    {selected ? <div className="space-y-2" data-testid="flow-trace">
      <LayoutRow wrap={false}>
        <Button ref={back} size="sm" variant="secondary" onClick={()=>setSelected(undefined)}><ArrowLeft/>Back</Button>
        <h3 className="min-w-0 flex-1 text-sm font-semibold" aria-live="polite">
          {device ? device.name+' · '+locationOf(device) : 'Cable trace'} · {count(view.cables.length,'connection')}
        </h3>
      </LayoutRow>
      {view.cables.length>1 && <ChoiceField aria-label="Connection on this trace" className="w-full truncate"
        value={run.id} onChange={e=>setStep(e.target.value)}>
        {view.cables.map(c=><option key={c.id} value={c.id}>
          {c.id} · {wireTitle(c.type)} · {c.label || devices.get(c.to.device)?.name}
        </option>)}
      </ChoiceField>}
      {run && <div className="rounded-xl border p-2 text-small" data-testid="trace-connection">
        <div className="flex flex-wrap items-baseline justify-between gap-1 font-semibold">
          <span>{run.id} · {wireTitle(run.type)}</span>
          <span className="text-muted-foreground">{run.state==='open'?'Check Connection':run.status || 'Planned'}{run.locked && ' · Locked'}</span>
        </div>
        <LayoutRow wrap={false}>
          {endpoint(run.from.device,run.from.port)}
          <ArrowRight aria-hidden className="size-icon shrink-0 text-brand"/>
          {endpoint(run.to.device,run.to.port)}
        </LayoutRow>
        {run.label && <p className="font-medium">{run.label}</p>}
        {run.paths.length>0 && <p className="text-muted-foreground">{run.paths.join(' → ')}</p>}
        {run.note && <p className="text-warn">{run.note}</p>}
        {owner && owner.id!==rackId && <a className="text-brand" href={'/rack-builder/racks/'+owner.id+'?wiring=diagram'}>Open {owner.name} ↗</a>}
      </div>}
    </div> : <LayoutRow wrap={false}>
      <SearchField inToolbar className="flex-1" label="Find a device, room or cable" value={search} onChange={e=>setSearch(e.target.value)}/>
      <ChoiceField className="w-auto max-w-[40%] truncate" aria-label="Wiring layer" value={filter} onChange={e=>{
        setFilter(e.target.value as Filter);setZoom(100);
      }}>
        <option value="all">All layers</option>
        {layers.filter(l=>available.has(l)).map(l=><option key={l} value={l}>{names[l]}</option>)}
        {assigned.size<plan.devices.length && <option value="unassigned">Unassigned</option>}
      </ChoiceField>
    </LayoutRow>}
    {!sections.length ? <div role="status" className="text-small">No matching connections.{' '}
      <Button size="inline" variant="link" onClick={()=>{setFilter('all');setSearch('');}}>Clear filters</Button>
    </div> : <>
      <LayoutRow wrap={false} space="tight">
        <span className="min-w-0 flex-1 text-small text-muted-foreground" aria-live="polite">
          {selected?'Tap another device or cable':count(plan.racks.length,'rack')+' · '+count(view.devices.length,'device')+' · '+count(view.cables.length,'connection')}
        </span>
        <Button variant="ghost" size="sm" iconOnly="always" aria-label="Zoom out" disabled={zoom<=75} onClick={()=>setZoom(zoom-25)}><Minus/></Button>
        <Button variant="ghost" size="sm" iconOnly="always" aria-label="Fit width" onClick={()=>setZoom(100)}><Maximize/></Button>
        <Button variant="ghost" size="sm" iconOnly="always" aria-label="Zoom in" disabled={zoom>=300} onClick={()=>setZoom(zoom+25)}><Plus/></Button>
      </LayoutRow>
      <div ref={viewport} className="max-h-[55dvh] space-y-3 overflow-y-auto" data-testid="flow-canvas">
        {sections.map(({title,plan:sheet})=><section key={title} className="space-y-1">
          <h4 className="text-small font-semibold">{title} · {sheet.cables.length || sheet.devices.length}</h4>
          <Drawing plan={sheet} selected={selected && (device && step===device.id ? device.id : run?.id)} zoom={zoom} select={select}/>
        </section>)}
      </div>
      {!selected && <p className="text-small text-muted-foreground">Tap a cable to trace its path or a device to see all its connections.</p>}
    </>}
  </div>;
}
