import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { SignalUnit } from '@shared/signal-types';
import { terminalLayout } from './terminal-layout';
import { TerminalDrawing } from './TerminalDrawing';
import { MountedArt } from './MountedArt';
import { SpeakerFace } from './SpeakerFace';
import { ownsTarget, targetKey, type PortDrawing } from './port-drawing';
import type { DiagramTarget } from './terminal-targets';

export function hasTerminalFace(unit: SignalUnit) {
  return !!terminalLayout(unit);
}

export function TerminalFace({unit,drawing,selected,disabled,onSelect}: {
  unit: SignalUnit; drawing: PortDrawing; selected: string; disabled: boolean; onSelect: (target: DiagramTarget) => void;
}) {
  const { terminal, speaker, width, height, targets, name } = drawing;
  const type = terminal ? 'terminal' : speaker ? 'speaker' : 'core';
  const overlay = targets.map(target=>{
    const {id,x,y,w,h,label,kind} = target;
    if (speaker?.outputs.some(o=>o.id===id)) return null; // The numbered buttons extend over the speaker posts.
    const testId = kind==='network' ? 'network-face-'+id : (type==='core'?'core-':'face-')+id;
    return <div key={targetKey(target)} className="absolute" style={{
      left:(x-w/2)/width*100+'%',top:(y-h/2)/height*100+'%',width:w/width*100+'%',height:h/height*100+'%',
    }}>
      <Button type="button" surface="cell" data-tap="inline" className="absolute inset-0 group"
        data-testid={testId} disabled={disabled} aria-pressed={ownsTarget(target,selected)} aria-label={label}
        title={label} onClick={()=>onSelect(target)}>
        <span className={cn('absolute inset-0 rounded-sm ring-inset group-hover:ring-1 group-hover:ring-brand group-aria-pressed:bg-brand/20 group-aria-pressed:ring-2 group-aria-pressed:ring-brand group-focus-visible:outline-2 group-focus-visible:outline-white',
          kind==='network' && 'ring-1 ring-brand/60')}/>
      </Button>
    </div>;
  });
  if (speaker) return <SpeakerFace unit={unit} layout={speaker} selected={selected} disabled={disabled}
    onSelect={id=>{const target=targets.find(t=>t.id===id);if(target)onSelect(target);}}>{overlay}</SpeakerFace>;
  return <>
    {name.startsWith('Connector guide') && <p className="text-small text-warn">{name}</p>}
    <div className="relative" role="group" data-testid={type+'-face'}
      aria-label={unit.label+' · '+name} style={{aspectRatio: width+' / '+height}}>
      {terminal ? <TerminalDrawing layout={terminal}/> :
        <MountedArt device={{manufacturer:'Control4',model:'CORE 3',ru:1}} face="rear" mounted={false}/>}
      {overlay}
    </div>
  </>;
}
