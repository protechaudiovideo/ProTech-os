import { rackArtModel } from './rack-art';
import type { SignalIdentity, SignalKind, SignalPort, SignalProfile } from './signal-types';

// North American manuals. Use the physical jack number even if Input Assign or
// Amp Assign changes its job. Product comparison tables can describe a sibling.
const manual = (maker: string, id: string) =>
  `https://manuals.${maker}.com/${id}/NA/EN/pdf/${id}_NA_EN.pdf`;
const denonFiles = 'https://www.denon.com/on/demandware.static/-/Library-Sites-denon_northamerica_shared/default/';
const surround = ['Front', 'Center', 'Surround', 'Surround back'];
const heights = [...surround, 'Height 1', 'Height 2'];

interface Layout {
  source: string;
  roles: string[];
  maxPowered?: number;
  speakerNote: string;
  hdmi: number;
  monitor: 'Monitor' | 'TV' | 'Single';
  zoneHDMI?: boolean;
  analog: number;
  optical: number;
  coax: number;
  subs: number;
  pre?: 'main' | 'channels' | 'processor';
  zonePre?: number;
  serial?: boolean;
  remote?: 'denon' | 'marantz';
  triggers?: number;
  video?: boolean;
  xlrIn?: boolean;
  stereo?: boolean;
}
const seven = {
  roles: surround, maxPowered: 7, hdmi: 6, analog: 4, optical: 2, coax: 1, subs: 2,
  speakerNote: 'Confirm Amp Assign. Surround back may feed height speakers or Zone 2. For one surround back, use left.',
};
const nine = {
  roles: heights, maxPowered: 9, hdmi: 6, analog: 5, optical: 2, coax: 2, subs: 4,
  pre: 'channels', zonePre: 1, serial: true, triggers: 1,
  speakerNote: 'Nine amplified channels across eleven terminal pairs. Check Speaker Layout and use pre-outs for additional channels.',
} as const;
const processor = {
  hdmi: 7, monitor: 'TV', zoneHDMI: true, optical: 2, coax: 2, subs: 4, pre: 'processor',
  zonePre: 2, serial: true, remote: 'marantz', triggers: 3, video: true,
} as const;
const layouts: Record<string, Layout> = {
  'AVR-X2800H': { ...seven, source: manual('denon', 'AVRX2800H'), monitor: 'Monitor', zonePre: 1, serial: true, remote: 'denon' },
  'AVR-S970H': { ...seven, source: manual('denon', 'AVRS970H'), monitor: 'Monitor' },
  'AVR-S980H': { ...seven, source: denonFiles + 'dw9d6abc2c/downloads/Denon-AVRS980H-Manual-eng-NA.pdf', monitor: 'TV' },
  // X3900H manual pp. 43–44 and 194. Two TVs, no Zone 2 HDMI output.
  'AVR-X3900H': { ...nine, source: denonFiles + 'dw63870764/downloads/AVR-X3900H_NA_ENG_MANUAL.pdf', monitor: 'TV', remote: 'denon' },
  'CINEMA 50': { ...nine, source: manual('marantz', 'CINEMA50'), monitor: 'Monitor', zoneHDMI: true, remote: 'marantz' },
  'AVR-X6800H': {
    ...nine, source: manual('denon', 'AVRX6800H'), roles: [...heights, 'Height 3 / Front wide'], maxPowered: 11,
    hdmi: 7, monitor: 'TV', zoneHDMI: true, analog: 6, zonePre: 2, remote: 'denon', triggers: 3, video: true,
    speakerNote: 'Eleven amplified channels across thirteen pairs. Check Amp Assign before using Height 3 / Front wide or a second zone.',
  },
  'STEREO 70s': {
    source: manual('marantz', 'STEREO70s'), roles: ['Speaker A', 'Speaker B'], stereo: true,
    hdmi: 6, monitor: 'Single', analog: 3, optical: 1, coax: 1, subs: 2, pre: 'main', zonePre: 1, remote: 'marantz',
    speakerNote: 'A and B share the same two channels. Check the impedance setting before using both together. Zone 2 uses a pre-out.',
  },
  // Manual pp. 44–48 and Input Assign tables. The AV 20 exposes 15
  // physical pre-outs per format but processes at most 13 main channels.
  'AV 20': {
    ...processor, source: manual('marantz', 'AV20'), roles: [...heights, 'Height 3', 'Height 4 / Front wide'], analog: 6, xlrIn: true,
    speakerNote: 'External amplification required. Confirm Speaker Layout for up to 13 active channels and four subs. RCA and XLR carry the same roles.',
  },
  'AV 30': {
    ...processor, source: manual('marantz', 'AV30'), roles: heights, analog: 5,
    speakerNote: 'External amplification required. Surround back can serve Height 3. Check Speaker Layout and the input selector on each amp.',
  },
};

function jack(id: string, label: string, kind: SignalKind, direction: SignalPort['direction'],
  connector: string, extra?: Partial<SignalPort>): SignalPort {
  return { id, label, kind, direction, connector, face: 'rear', ...extra };
}

function channels(roles: string[]) {
  return roles.flatMap(role => role === 'Center' ? [role] : [role + ' left', role + ' right']);
}
const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '-');

function hdmiInputs(count: number, limited8K = false) {
  return Array.from({ length: count }, (_, i) => jack('hdmi-in-' + (i + 1), 'HDMI in ' + (i + 1), 'hdmi', 'in', 'HDMI',
    limited8K && i >= 3 ? { note: '8K capable. Check the HDMI signal format.' } : undefined));
}

function ports(l: Layout): SignalPort[] {
  const list: SignalPort[] = [];
  const processorOnly = l.pre === 'processor';
  const labels = channels(l.roles);
  if (!processorOnly) {
    for (const label of labels) list.push(jack('speaker-' + slug(label), label, 'speaker', 'out', 'Binding posts ±'));
  }
  list.push(...hdmiInputs(l.hdmi, l.maxPowered === 7 || l.stereo));
  const single = l.monitor === 'Single';
  list.push(jack('hdmi-out-1', single ? 'HDMI out 1 · ARC' : `HDMI out · ${l.monitor} 1 eARC`,
    'hdmi', 'out', 'HDMI', { arc: single ? 'arc' : 'earc' }));
  if (!single) list.push(jack('hdmi-out-2', `HDMI out · ${l.monitor} 2`, 'hdmi', 'out', 'HDMI'));
  if (l.zoneHDMI) list.push(jack('hdmi-zone-2', 'HDMI out · Zone 2', 'hdmi', 'out', 'HDMI'));

  for (let n = 1; n <= l.subs; n++) {
    list.push(jack('sub-' + n, 'Subwoofer ' + n + (processorOnly ? ' RCA' : ''), 'sub', 'out', 'RCA'));
    if (processorOnly) list.push(jack('sub-xlr-' + n, 'Subwoofer ' + n + ' XLR', 'sub', 'out', 'XLR', { protocol: 'xlr' }));
  }
  if (l.pre === 'main') list.push(jack('pre-main', 'Main pre-out', 'analog', 'out', 'Stereo RCA'));
  if (l.pre === 'channels' || processorOnly) {
    for (const label of labels) {
      list.push(jack('pre-' + slug(label), 'Pre-out · ' + label + (processorOnly ? ' RCA' : ''), 'analog', 'out', 'Mono RCA'));
      if (processorOnly) list.push(jack('xlr-' + slug(label), 'Pre-out · ' + label + ' XLR', 'balanced', 'out', 'XLR'));
    }
  }
  for (let n = 2; n <= (l.zonePre ?? 0) + 1; n++)
    list.push(jack('zone-' + n, 'Zone ' + n + ' pre-out', 'analog', 'out', 'Stereo RCA'));

  for (let n = 1; n <= l.optical; n++) list.push(jack('optical-' + n, 'Optical in ' + n, 'optical', 'in', 'TOSLINK'));
  for (let n = 1; n <= l.coax; n++) list.push(jack('coax-' + n, 'Digital coax in ' + n, 'coax', 'in', 'RCA'));
  for (let n = 1; n <= l.analog; n++) list.push(jack('line-' + n, 'Analog in ' + n, 'analog', 'in', 'Stereo RCA'));
  list.push(jack('phono', 'Phono · MM', 'analog', 'in', 'Stereo RCA', { protocol: 'phono-mm' }));
  if (l.xlrIn) list.push(jack('xlr-in', 'Balanced in', 'balanced', 'in', 'Stereo XLR', { note: 'Enable XLR in Input Assign.' }));
  if (l.video) {
    list.push(jack('component', 'Component in', 'video', 'in', '3 RCA', { protocol: 'component' }));
    for (const n of [1, 2]) list.push(jack('composite-' + n, 'Composite in ' + n, 'video', 'in', 'RCA', { protocol: 'composite' }));
  }

  if (l.serial) list.push(jack('serial', 'RS-232C', 'serial', 'in', 'RS-232C'));
  if (l.remote === 'marantz') list.push(jack('flasher', 'Flasher in', 'ir', 'in', 'IR'));
  if (l.remote) {
    const marantz = l.remote === 'marantz';
    for (const dir of ['in', 'out'] as const)
      list.push(jack('remote-' + dir, 'Remote control ' + dir, marantz ? 'other' : 'ir', dir,
        marantz ? 'Marantz bus' : 'IR', marantz ? { protocol: 'marantz-remote' } : undefined));
  }
  for (let n = 1; n <= (l.triggers ?? 0); n++) list.push(jack('trigger-' + n, 'Trigger out ' + n, 'trigger', 'out', '12 V'));
  list.push(jack('usb-media', 'USB · Media', 'usb', 'out', 'USB-A',
    { face: l.stereo ? 'rear' : 'front', protocol: 'storage', note: 'USB storage only.' }));
  return list;
}

function episode(): SignalProfile {
  return {
    label: 'Episode EA-MINI-5.1D-200',
    source: 'https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Amplifiers/ManualsAndGuides/200-EA-MINI-5.1D-200-A_IG_Final2.pdf#page=9',
    note: 'AUX and optical share one jack. Keep IR power off when connected directly to a control system.',
    maxPowered: 5,
    ports: [
      ...channels(['Front', 'Center', 'Surround']).map(label => jack('speaker-' + slug(label), label, 'speaker', 'out', 'Phoenix ±')),
      ...hdmiInputs(3),
      jack('hdmi-out-1', 'HDMI out · ARC', 'hdmi', 'out', 'HDMI', { arc: 'arc' }),
      jack('lfe', 'LFE out', 'sub', 'out', 'RCA'),
      jack('aux', 'AUX in', 'analog', 'in', '3.5 mm', { claims: ['aux-optical'] }),
      jack('optical', 'Optical in', 'optical', 'in', '3.5 mm optical adapter', { claims: ['aux-optical'] }),
      jack('ir', 'IR in', 'ir', 'in', '3.5 mm', { note: 'Disable IR power before connecting a controller.' }),
    ],
  };
}

export function avrProfiles(item: SignalIdentity): SignalProfile[] {
  const match = rackArtModel(item);
  if (!match) return [];
  if (match.model === 'EA-MINI-5.1D-200') return [episode()];
  const layout = layouts[match.model];
  if (!layout) return [];
  return [{ label: match.manufacturer + ' ' + match.model, source: layout.source, note: layout.speakerNote,
    ...(layout.maxPowered && { maxPowered: layout.maxPowered }), ports: ports(layout) }];
}
