import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { DeviceModel } from '@/pages/rackbuilder/lib/rack/types';
import { cn } from '@/lib/utils';

interface Props {
  model: DeviceModel;
  name: string;
  heightPx: number;
  uText?: string;
  selected?: boolean;
  warning?: string;
  lifted?: boolean;
}

/** Schematic faceplate: rack ears, category stripe, legible label. Always drawn on the dark rack interior. */
export function DeviceFace({ model, name, heightPx, uText, selected, warning, lifted }: Props) {
  const cat = `var(--cat-${model.category})`;
  const tall = heightPx >= 40;
  const isPassive = model.face === 'blank' || model.face === 'vent';
  const [artFailed, setArtFailed] = useState(false);
  if (model.artworkUrl && !artFailed) {
    return (
      <div className={cn('relative h-full w-full overflow-hidden rounded-[2px] select-none bg-[hsl(222_14%_12%)]', lifted && 'shadow-[0_12px_28px_hsl(220_40%_4%/.55)]')}
        style={{ boxShadow: selected ? 'inset 0 0 0 1.5px hsl(var(--primary)), 0 0 0 2px hsl(var(--primary) / .35)' : 'inset 0 0 0 1px hsl(220 8% 30%)' }}>
        <img src={model.artworkUrl} alt={`${model.name} front panel`} draggable={false} onError={() => setArtFailed(true)} className="absolute inset-0 h-full w-full object-fill pointer-events-none" data-testid={`img-device-art-${model.id}`} />
        <div className="absolute inset-y-0 right-1 flex items-center gap-1">
          {warning && <AlertTriangle className="h-3.5 w-3.5 text-[hsl(var(--warn))]" aria-label={warning} />}
          {uText && <span className="font-mono text-[10.5px] tnum px-1 rounded-sm bg-black/55 text-[hsl(215_16%_82%)]">{uText}</span>}
        </div>
        <span className="sr-only">{name}</span>
      </div>
    );
  }
  return (
    <div
      className={cn(
        'relative h-full w-full flex items-stretch overflow-hidden rounded-[2px] select-none',
        lifted && 'shadow-[0_12px_28px_hsl(220_40%_4%/.55)]',
      )}
      style={{
        background: isPassive
          ? 'linear-gradient(180deg, hsl(220 8% 24%), hsl(220 9% 18%))'
          : `linear-gradient(180deg, hsl(${cat} / .34), hsl(${cat} / .2)), hsl(222 14% 15%)`,
        boxShadow: selected
          ? `inset 0 0 0 1.5px hsl(var(--primary)), 0 0 0 2px hsl(var(--primary) / .35)`
          : `inset 0 0 0 1px hsl(${isPassive ? '220 8% 34%' : `${cat} / .65`}), inset 0 1px 0 hsl(0 0% 100% / .08)`,
      }}
    >
      <Ear />
      <div className={cn('relative flex-1 min-w-0 flex items-center gap-2 px-2', model.face === 'vent' && 'vent-slots', model.face === 'blank' && 'brushed')}>
        {!isPassive && <span className="self-stretch w-[3px] my-[3px] rounded-full shrink-0" style={{ background: `hsl(${cat})` }} />}
        <div className={cn('min-w-0 flex-1', tall ? 'flex flex-col justify-center' : 'flex items-baseline gap-2')}>
          <span
            className={cn('truncate font-medium leading-tight text-[12px]', isPassive ? 'text-[hsl(220_8%_70%)]' : 'text-[hsl(210_30%_94%)]')}
            style={isPassive ? { textShadow: '0 1px 2px #0009' } : undefined}
          >
            {name}
          </span>
          {!isPassive && (
            <span className="truncate text-[10.5px] leading-tight text-[hsl(215_16%_70%)]">{model.name}</span>
          )}
        </div>
        {model.source !== 'db' && (
          <span className="shrink-0 rounded-sm px-1 text-[10px] font-semibold uppercase tracking-wider bg-[hsl(var(--warn))] text-[hsl(30_60%_12%)]">{model.source === 'sample' ? 'Legacy' : 'Missing'}</span>
        )}
        {warning && <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--warn))]" aria-label={warning} />}
        {model.face === 'shelf' && tall && (
          <span className="absolute left-3 right-3 bottom-1 h-[3px] rounded-sm bg-[hsl(220_8%_45%)]" />
        )}
        {uText && (
          <span className="shrink-0 font-mono text-[10.5px] tnum px-1 rounded-sm bg-black/35 text-[hsl(215_16%_78%)]">{uText}</span>
        )}
      </div>
      <Ear />
    </div>
  );
}

function Ear() {
  return (
    <div className="w-[14px] shrink-0 flex flex-col items-center justify-center gap-[6px] bg-[hsl(220_8%_30%)] border-x border-black/40">
      <span className="h-[5px] w-[5px] rounded-full bg-[hsl(220_10%_14%)] shadow-[inset_0_1px_0_#fff3]" />
    </div>
  );
}
