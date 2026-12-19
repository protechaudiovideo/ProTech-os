// Gallery and elevation share the same renderer and SKU lookup. See rack-art.md for sources.
import { useState } from 'react';
import type { DeviceSpec } from '@shared/rackbuilder-rules';
import { RackPanelArt, RouterMount } from './RackPanelArt';
import { compactFront } from './CompactEquipmentArt';

type Face = 'front' | 'rear';
export type ArtDevice = Pick<DeviceSpec, 'model' | 'manufacturer' | 'ru'> &
  Partial<Pick<DeviceSpec, 'category' | 'width' | 'networkPorts' | 'outletCount'>> & { artworkUrl?: string | null };

const illustrations: [RegExp, string][] = [
  [/\bAN-220-RT\b/i, 'an-220-rt'],
  [/\b(?:C4-|Control\s*4\s+)?CORE[ -]?1\b/i, 'core1'],
  [/\b(?:C4-|Control\s*4\s+)?CORE[ -]?3\b/i, 'core3'],
  [/\b(?:C4-|Control\s*4\s+)?CORE[ -]?5\b/i, 'core5'],
  [/\b(?:apple\s*tv|MN893LL\/A)\b/i, 'apple-tv'],
  [/\b(?:LUM-221-NVR-8CH|Luma.*221.*(?:recorder|NVR))\b/i, 'lum-221'],
  [/\bWB-800-FP\b|WattBox.*(?:faceplate|rack display)/i, 'wb-800-fp'],
  [/\bWB-OVRC-UPS-(?:1100|1500)-1\b|WattBox.*(?:UPS|battery).*1,?[15]00/i, 'wb-ups-1100'],
  [/\b(?:AVR[ -]?)?X2800H\b/i, 'avr-x2800h'],
  [/\b(?:AVR[ -]?)?S970H\b/i, 'avr-s970h'],
  [/\b(?:AVR[ -]?)?S980H\b/i, 'avr-s980h'],
];

function frontImage(device: ArtDevice) {
  const text = [device.manufacturer, device.model].join(' ');
  if (/\b(RMK|rack kit|wall mount|bracket|remote|cord|cable)\b/i.test(text)) return;
  const match = illustrations.find(([pattern]) => pattern.test(text));
  if (match) return '/rack-art/' + match[1] + '.webp';
}

export function EquipmentArt({ device, face }: { device: ArtDevice; face: Face }) {
  const [failed, setFailed] = useState<string[]>([]);
  // Prefer a site-specific upload. Keep the elevation usable if an old asset has gone away.
  const custom = device.artworkUrl && !failed.includes(device.artworkUrl) ? device.artworkUrl : undefined;
  const builtIn = face === 'front' ? frontImage(device) : undefined;
  const src = face === 'front' && custom ? custom : builtIn;
  if (!src || failed.includes(src)) {
    const compact = face === 'front' ? compactFront(device) : undefined;
    return compact ?? <RackPanelArt device={device} face={face} />;
  }
  const apple = src.endsWith('/apple-tv.webp') && device.width === 'half';
  const compact = /\/(apple-tv|core[13])\.webp$/.test(src);
  const image = <img src={src} alt="" draggable={false} decoding="async" onError={() => setFailed(prior => [...prior, src])}
    className="pointer-events-none block h-full w-full"
    style={{ objectFit: apple ? 'fill' : compact || src === custom ? 'contain' : 'fill', objectPosition: 'center bottom' }} />;
  if (apple) return <span className="mx-auto block h-full w-[56%] pt-[3%]">{image}</span>;
  return src.endsWith('/an-220-rt.webp') && device.width !== 'half' ? <RouterMount>{image}</RouterMount> : image;
}

// Heights below are gallery display proportions only, never used by the placement engine.
const samples: [string, string, number][] = [
  ['Araknis', 'AN-220-RT', 1],
  ['Araknis', 'AN-220-SW-R-16-POE', 1],
  ['Araknis', 'AN-220-SW-R-24-POE', 1],
  ['UniFi', 'Dream Machine Pro', 1],
  ['UniFi', 'USW-Pro-Max-24-POE', 1],
  ['WattBox', 'WB-800-IPVM-12', 2],
  ['WattBox', 'WB-800-IPVM-6', 1],
  ['WattBox', 'WB-800-FP', 1],
  ['WattBox', 'WB-100-RSW-8', 1],
  ['WattBox', 'WB-OVRC-UPS-1100-1', 2],
  ['Control4', 'CORE 1', 1],
  ['Control4', 'CORE 3', 1],
  ['Control4', 'CORE 5', 1],
  ['Apple', 'TV 4K', 1],
  ['Q-SYS', 'Core 110f', 1],
  ['QSC', 'Core Nano', 1],
  ['AVPro Edge', 'AC-MX-42', 1],
  ['Barco', 'ClickShare C-10', 1],
  ['Generic', 'Mini PC', 1],
  ['Global Caché', 'IP2IR', 1],
  ['Xfinity', 'X1 TV Box', 1],
  ['Origin Acoustics', 'PROA250.1', 1],
  ['Luma', 'LUM-221-NVR-8CH', 1],
  ['Sonos', 'Port', 1],
  ['Sonos', 'Amp', 2],
  ['Episode', 'EA-DYN-12D-100', 2],
  ['Episode', 'EA-RSP-16D-100', 2],
  ['Denon', 'AVR-X2800H', 4],
  ['Denon', 'AVR-S970H', 4],
  ['Denon', 'AVR-S980H', 4],
  ['Strong', 'SR-SHELF-FIXED-2U', 2],
  ['Strong', 'SR-VENT-1U', 1],
  ['Strong', 'SR-VENT-2U', 2],
  ['ProTech', 'Branded panel', 1],
];
const examples: ArtDevice[] = samples.map(([manufacturer, model, ru]) => ({ manufacturer, model, ru }));

const title = (d: ArtDevice) => [d.manufacturer, d.model].filter(Boolean).join(' ');
export function EquipmentGallery({ devices = [] }: { devices?: ArtDevice[] }) {
  const [selection, setSelection] = useState('');
  const options = new Map([...examples, ...devices].map(d => [title(d), d]));
  const device = options.get(selection) ?? examples[0]!;
  const name = title(device);
  const face = /\bWB-800-IPVM/i.test(name) ? 'rear' : 'front';
  return <details className="min-w-0 border-t pt-2">
    <summary className="cursor-pointer py-2 text-sm font-medium">Equipment gallery</summary>
    <select className="mb-2 block h-11 w-full min-w-0 max-w-full truncate rounded-md border bg-background px-2 text-sm"
      aria-label="Preview equipment" value={name} onChange={e => setSelection(e.target.value)}>
      {[...options.keys()].map(item => <option key={item}>{item}</option>)}
    </select>
    <div className="flex h-32 items-center justify-center rounded-md bg-zinc-950 px-2">
      <div className="[&>span]:mx-auto" style={{ width: device.width === 'half' || /Sonos/.test(name) ? '46%' : '100%', height: Math.min(114, 30 * (device.ru || 1)) }}>
        <EquipmentArt device={device} face={face} />
      </div>
    </div>
    <p className="mt-2 text-xs text-muted-foreground">Illustrations show equipment at a glance. Use Wiring for outlet and port assignments.</p>
  </details>;
}
