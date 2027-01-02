import { DisclosureSummary } from '@/components/ui/disclosure';
// Gallery and elevation share the same renderer and SKU lookup. See rack-art.md for sources.
import { ChoiceField } from '@/components/ui/choice-field';
import { useState } from 'react';
import { rackArtModel, rackArtwork, rackModels } from '@shared/rack-art';
import { EquipmentFigure, type ArtDevice } from './EquipmentFigure';
export type { ArtDevice } from './EquipmentFigure';

export function EquipmentArt({ device, face, mounted }: Parameters<typeof EquipmentFigure>[0]) {
  const [failed, setFailed] = useState<string>();
  const custom = device.artworkUrl;
  if (face === 'front' && custom && custom !== failed) {
    return <img src={custom} alt="" draggable={false} decoding="async" onError={() => setFailed(custom)}
      className="pointer-events-none block h-full w-full object-contain object-bottom" />;
  }
  return <EquipmentFigure device={device} face={face} mounted={mounted} />;
}

// The library and the gallery use the same model list, including mount variants.
export const galleryExamples: readonly ArtDevice[] = rackModels.map(d => ({
  manufacturer: d.manufacturer, model: d.model, ru: d.ru ?? null, width: d.width ?? 'full',
}));

const title = (d: ArtDevice) => [d.manufacturer, d.model].filter(Boolean).join(' ');
export function EquipmentGallery({ devices = [] }: { devices?: ArtDevice[] }) {
  const [selection, setSelection] = useState('');
  const options = new Map([...galleryExamples, ...devices].map(d => [title(d), d]));
  const device = options.get(selection) ?? galleryExamples[0]!;
  const name = title(device);
  const art = rackArtwork({ ...device, isRackItem: true });
  const half = (device.width ?? rackArtModel(device)?.width) === 'half' && art.artKey !== 'core-3' && art.artKey !== 'sonos-amp-multi';
  const face = /\bWB-800-IPVM/i.test(name) ? 'rear' : 'front';
  return <details className="min-w-0 border-t pt-2">
    <DisclosureSummary density="row">Equipment gallery</DisclosureSummary>
    <ChoiceField className="mb-2 block w-full truncate"
      aria-label="Preview equipment" value={name} onChange={e => setSelection(e.target.value)}>
      {[...options.keys()].map(item => <option key={item}>{item}</option>)}
    </ChoiceField>
    <div className="flex h-32 items-center justify-center rounded-md bg-zinc-950 px-2">
      <div className="[&>span]:mx-auto" style={{ width: half ? '46%' : '100%', height: device.ru ? Math.min(114, 30 * device.ru) : 114 }}>
        <EquipmentArt device={device} face={face} />
      </div>
    </div>
    <p className="mt-2 text-xs text-muted-foreground">{art.status === 'pending'
      ? 'Illustration pending. Check the exact model and product photos before installation.'
      : 'Illustrations show equipment at a glance. Use Wiring for outlet and port assignments.'}</p>
  </details>;
}
