import { Button } from '@/components/ui/button';
import type { SignalUnit } from '@shared/signal-types';
import { MountedArt } from './MountedArt';

import { coreTargets, speakerLayout } from './speaker-layout';

export function hasSpeakerFace(unit: SignalUnit) {
  return !!speakerLayout(unit);
}

export function SpeakerFace({ unit, selected, onSelect, disabled }: {
  unit: SignalUnit;
  selected: string;
  onSelect: (portId: string) => void;
  disabled: boolean;
}) {
  const layout = speakerLayout(unit);
  if (!layout) return null;
  const { width, height, first, pitch, top, bottom, outputs } = layout;
  return <div className="mx-auto w-full max-w-lg" role="group" aria-label={unit.label + ' rear speaker outputs'} data-testid="speaker-face">
    <div style={{ aspectRatio: width + ' / ' + height }}>
      <MountedArt device={{ manufacturer: 'Sonos', model: layout.model, ru: 2 }} face="rear" mounted={false} />
    </div>
    <div className="relative mt-1 flex items-center">
      <span className="absolute left-0 text-label text-muted-foreground">Rear</span>
      <div className="grid" style={{
        marginLeft: (first - pitch / 2) / width * 100 + '%',
        width: outputs.length * pitch / width * 100 + '%',
        gridTemplateColumns: 'repeat(' + outputs.length + ', minmax(0, 1fr))',
      }}>
        {outputs.map(({ id, text }) => (
          <Button key={id} type="button" surface="count-filter" className="group relative mx-0.5 justify-center focus-visible:z-10"
            data-testid={'speaker-' + id} disabled={disabled} aria-pressed={selected === id}
            aria-label={layout.model === 'Amp Multi' ? 'Output ' + text : text + ' speaker'} onClick={() => onSelect(id)}>
            {/* Extend each numbered button up over its terminals without a duplicate keyboard stop. */}
            <span aria-hidden className="absolute -inset-x-0.5 bottom-full mb-1" style={{ aspectRatio: pitch + ' / ' + (height - top) }}>
              <span className="block rounded-md group-aria-pressed:bg-brand/20 group-aria-pressed:ring-2 group-aria-pressed:ring-inset group-aria-pressed:ring-brand group-focus-visible:outline-2 group-focus-visible:outline-white"
                style={{ height: (bottom - top) / (height - top) * 100 + '%' }} />
            </span>
            <span className="text-small font-semibold tabular-nums">{text}</span>
          </Button>
        ))}
      </div>
    </div>
  </div>;
}

// CORE 3 installation guide, rear view. The IR rows are 1/3/5 above 2/4/6.
// Selecting a shared jack leaves the serial role accessible in the port list.
export function CoreFace({unit,selected,onSelect,disabled}: {
  unit:SignalUnit; selected:string; onSelect:(id:string)=>void; disabled:boolean;
}) {
  if (unit.label !== 'Control4 CORE 3') return null;
  return <div className="relative" data-testid="core-face" role="group" aria-label="Control4 CORE 3 rear ports" style={{aspectRatio:'454 / 90'}}>
    <MountedArt device={{ manufacturer:'Control4', model:'CORE 3', ru:1 }} face="rear" mounted={false}/>
    {coreTargets.map(([id,x,y,w,h])=>{
      const port = unit.ports.find(p=>p.id===id);
      if (!port) return null;
      return <div className="absolute" key={id} style={{left:(x-w/2)/454*100+'%',top:(y-h/2)/90*100+'%',width:w/454*100+'%',height:h/90*100+'%'}}>
        <Button surface="cell" data-tap="inline" disabled={disabled} aria-label={port.label}
        data-testid={'core-'+id} aria-pressed={selected.replace('serial-','ir-')===id}
        className="absolute inset-0 group"
        onClick={()=>onSelect(id)}>
        <span className="absolute inset-0 rounded-sm group-aria-pressed:bg-brand/20 group-aria-pressed:ring-2 group-aria-pressed:ring-inset group-aria-pressed:ring-brand group-focus-visible:outline-2"/>
      </Button></div>;
    })}
  </div>;
}
