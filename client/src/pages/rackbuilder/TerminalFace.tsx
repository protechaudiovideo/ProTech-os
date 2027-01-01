import { Button } from '@/components/ui/button';
import type { SignalUnit } from '@shared/signal-types';
import { terminalLayout } from './terminal-layout';
import { TerminalDrawing } from './TerminalDrawing';

export function hasTerminalFace(unit: SignalUnit) {
  return !!terminalLayout(unit);
}

export function TerminalFace({unit,selected,disabled,onSelect}: {
  unit: SignalUnit; selected: string; disabled: boolean; onSelect: (id: string) => void;
}) {
  const layout = terminalLayout(unit);
  if (!layout) return null;
  const {width,height,sockets} = layout;
  return <>
    {layout.name.startsWith('Connector guide') && <p className="text-small text-warn">{layout.name}</p>}
    <div className="relative" role="group" data-testid="terminal-face"
    aria-label={unit.label+' · '+layout.name} style={{aspectRatio: width+' / '+height}}>
    <TerminalDrawing layout={layout} />
    {sockets.map(({id,x,y,w,h,roles})=>{
      const port = id && unit.ports.find(p=>p.id===id);
      if (!port) return null;
      const pressed = selected === port.id || !!roles?.includes(selected);
      return <div key={id} className="absolute" style={{
        left:(x-w/2)/width*100+'%',top:(y-h/2)/height*100+'%',width:w/width*100+'%',height:h/height*100+'%',
      }}>
        <Button type="button" surface="cell" data-tap="inline" className="absolute inset-0 group"
          data-testid={'face-'+id} disabled={disabled} aria-pressed={pressed} aria-label={port.label}
          title={port.label} onClick={()=>onSelect(port.id)}>
          <span className="absolute inset-0 rounded-sm group-aria-pressed:bg-brand/20 group-aria-pressed:ring-1 group-aria-pressed:ring-inset group-aria-pressed:ring-brand group-focus-visible:outline-2 group-focus-visible:outline-white"/>
        </Button>
      </div>;
    })}
  </div></>;
}
