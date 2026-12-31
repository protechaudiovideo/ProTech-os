// Gallery and elevation share the same renderer and SKU lookup. See rack-art.md for sources.
import { ChoiceField } from '@/components/ui/choice-field';
import { useState } from 'react';
import type { DeviceSpec } from '@shared/rackbuilder-rules';
import { rackArtModel, rackArtwork, rackModels } from '@shared/rack-art';
import { matrixArt } from './MatrixEquipmentArt';
import { studioMixerArt } from './StudioMixerArt';
import { modemArt } from './ModemArt';
import { interfaceArt } from './InterfaceArt';
import { playerArt } from './PlayerArt';
import { networkArt } from './NetworkArt';
import { switchArt } from './SwitchArt';
import { receiverArt } from './ReceiverArt';
import { powerArt } from './PowerArt';
import { audioArt } from './AudioArt';
import { processorArt } from './ProcessorArt';
import { gatewayArt } from './GatewayArt';
import { wirelessArt } from './WirelessArt';
import { originArt } from './OriginArt';
import { kommanderArt } from './KommanderArt';
import { MountedArt } from './MountedArt';
import { specialArt } from './SpecialArt';
import { RackPanelArt } from './RackPanelArt';
import { sourceDetailsArt } from './SourceDetailsArt';
import { sourceFront } from './SourceArt';
import { compactFront } from './CompactEquipmentArt';

type Face = 'front' | 'rear';
export type ArtDevice = Pick<DeviceSpec, 'model' | 'manufacturer' | 'ru'> &
  Partial<Pick<DeviceSpec, 'category' | 'width' | 'networkPorts' | 'outletCount'>> & { artworkUrl?: string | null };

export function EquipmentArt({ device, face, mounted }: { device: ArtDevice; face: Face; mounted?: boolean }) {
  const [failed, setFailed] = useState<string>();
  const custom = device.artworkUrl;
  if (face === 'front' && custom && custom !== failed) {
    return <img src={custom} alt="" draggable={false} decoding="async" onError={() => setFailed(custom)}
      className="pointer-events-none block h-full w-full object-contain object-bottom" />;
  }
  // Keep the actual dimensions, port counts and placement. Normalize only identity.
  const model = rackArtModel(device);
  if (model) device = { ...device, manufacturer: model.manufacturer, model: model.model };
  const detailed = MountedArt({ device, face, mounted })
    ?? networkArt(device, face)
    ?? switchArt(device, face)
    ?? receiverArt(device, face)
    ?? powerArt(device, face)
    ?? audioArt(device, face)
    ?? processorArt(device, face)
    ?? gatewayArt(device, face)
    ?? wirelessArt(device, face)
    ?? originArt(device, face)
    ?? kommanderArt(device, face)
    ?? sourceDetailsArt(device, face)
    ?? matrixArt(device, face)
    ?? studioMixerArt(device, face)
    ?? modemArt(device, face)
    ?? interfaceArt(device, face)
    ?? playerArt(device, face)
    ?? specialArt(device, face);
  if (detailed) return detailed;
  if (face === 'front') {
    const front = compactFront(device) ?? sourceFront(device);
    if (front) return front;
  }
  return <RackPanelArt device={device} face={face} />;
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
    <summary className="cursor-pointer py-2 text-sm font-medium">Equipment gallery</summary>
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
