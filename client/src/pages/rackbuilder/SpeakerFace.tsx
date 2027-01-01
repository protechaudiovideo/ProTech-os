import { Button } from '@/components/ui/button';
import type { SignalUnit } from '@shared/signal-types';
import { MountedArt } from './MountedArt';

import type { ReactNode } from 'react';
import { speakerLayout } from './speaker-layout';

export function hasSpeakerFace(unit: SignalUnit) {
  return !!speakerLayout(unit);
}

export function SpeakerFace({ unit, selected, onSelect, disabled, layout, children }: {
  unit: SignalUnit;
  layout: NonNullable<ReturnType<typeof speakerLayout>>;
  children: ReactNode;
  selected: string;
  onSelect: (portId: string) => void;
  disabled: boolean;
}) {
  const { width, height, first, pitch, top, bottom, outputs } = layout;
  return <div className="mx-auto w-full max-w-lg" role="group" aria-label={unit.label + ' rear ports'} data-testid="speaker-face">
    <div className="relative" style={{ aspectRatio: width + ' / ' + height }}>
      <MountedArt device={{ manufacturer: 'Sonos', model: layout.model, ru: 2 }} face="rear" mounted={false} />
      {children}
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
