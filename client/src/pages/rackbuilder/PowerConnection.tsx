import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { socketName, type WiringPlan } from '@shared/rack-wiring';

export type OpenPanel = (id:string,n?:number)=>void;

// Use the same source key as the planner, never the model name. Two identical
// amps may be connected to different outlets, including on different PDUs.
export function PowerConnection({wiring,sourceKey,label,note,busy,open}:{
  wiring: WiringPlan; sourceKey?: string; label: string; note?: string; busy: boolean; open: OpenPanel;
}) {
  const panels = wiring.panels.filter(p=>p.kind==='power');
  const feed = panels.find(p=>p.sourceKey===sourceKey)?.feed;
  const outlets = panels.flatMap(p=>p.sockets.filter(s=>sourceKey && s.sourceKey===sourceKey).map(s=>({p,s})));
  return <div aria-live="polite" className="border-y py-2" data-testid="power-connection">
    <div className="font-semibold text-brand">{label}</div>
    {outlets.map(({p,s})=><Button key={p.deviceId+':'+s.number} surface="item" size="sm" disabled={busy}
      className="flex w-full items-center justify-between gap-1 whitespace-normal text-left" onClick={()=>open(p.deviceId,s.number)}>
      {[p.name,socketName(p,s),s.path?.adapter].filter(Boolean).join(' · ')}<ChevronRight/>
    </Button>)}
    {feed && <p>Feed · {feed}</p>}
    {sourceKey && !feed && !outlets.length && <p className="text-small">No rack outlet assigned.</p>}
    {note && <p className="text-small text-muted-foreground">{note}</p>}
  </div>;
}
