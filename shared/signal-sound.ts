import { rackArtModel } from './rack-art';
import type { SignalIdentity, SignalKind, SignalPort, SignalProfile } from './signal-types';

const sonos = 'https://www.sonos.com/en-us/guides/';
const origin = 'https://docs.originacoustics.com/wp-content/uploads/';
const episode = 'https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Amplifiers/';
const triad = 'https://docs.control4.com/docs/product/';

function jack(id: string, label: string, kind: SignalKind, direction: SignalPort['direction'], connector: string,
  options: Pick<SignalPort, 'claims' | 'protocol' | 'note' | 'arc'> = {}): SignalPort {
  return { id, label, kind, direction, connector, face: 'rear', ...options };
}

// A stereo patch is one cable in the plan. Each amplified channel has its own +/- pair.
const stereoIn = () => jack('line-in', 'Line in L/R', 'analog', 'in', 'Stereo RCA');
const stereoOut = () => jack('line-out', 'Line out L/R', 'analog', 'out', 'Stereo RCA');
const subOut = () => jack('sub', 'Sub out', 'sub', 'out', 'RCA', { note: 'Powered sub or subwoofer amp input.' });
const triggerOut = () => jack('trigger-out', '12 V trigger out', 'trigger', 'out', '3.5 mm');
const triggers = () => [jack('trigger-in', '12 V trigger in', 'trigger', 'in', '3.5 mm'), triggerOut()];
const stereoSpeakers = (connector: string) => [
  jack('left', 'Left', 'speaker', 'out', connector), jack('right', 'Right', 'speaker', 'out', connector),
];
const returnAudio = (arc: 'arc' | 'earc') => jack('arc', arc === 'arc' ? 'HDMI ARC' : 'HDMI eARC', 'hdmi', 'out', 'HDMI', {
  protocol: 'return-only', arc, note: 'Connect to a TV input marked ARC or eARC. Audio returns from the TV.',
});
const adapterIn = () => jack('adapter', 'Adapter line in', 'analog', 'in', '3.5 mm via USB-C', {
  note: 'Requires the Sonos Line-In Adapter and a 3.5 mm audio lead.',
});

function sonosRack(model: string): SignalProfile | undefined {
  const label = 'Sonos ' + model;
  switch (model) {
    case 'Amp': return {
      label, source: sonos + 'amp',
      note: 'Check stereo or dual mono in Sonos. Verify the total speaker load on each pair.',
      ports: [...stereoSpeakers('Banana plugs'), stereoIn(), subOut(), returnAudio('arc')],
    };
    case 'Amp Multi': return {
      label, source: sonos + 'sonosampmulti',
      note: 'Eight independent outputs in up to four Sonos zones. Check zone membership and stereo or mono in Sonos.',
      ports: [...Array.from({ length: 8 }, (_, i) => jack('out' + (i + 1), 'Output ' + (i + 1), 'speaker', 'out', 'Banana plugs or wire')),
        stereoIn(), subOut(), adapterIn()],
    };
    case 'Port': return {
      label, source: sonos + 'port',
      ports: [stereoOut(), jack('digital', 'Digital out', 'coax', 'out', 'Coaxial RCA'), triggerOut(), stereoIn()],
    };
    case 'Connect:Amp': return {
      label, source: 'https://www.sonos.com/pdfs/productguides/en-us/connectampguide.pdf#page=83',
      ports: [...stereoSpeakers('Speaker wire'), stereoIn(), subOut()],
    };
  }
}

// Some project lines carry a distributor SKU in place of a model.
const sonosAliases = new Map([
  ['SONOS-ARC-2-BL', 'Arc Ultra'], ['SONOS-ARC-2-WH', 'Arc Ultra'],
  ['SONOS-BEAM2-BL', 'Beam Gen 2'], ['BMULTUS1BLK', 'Beam Ultra'],
  ['SONOS-ERA-100-BL', 'Era 100'], ['SONOS-MOVE-2-BL', 'Move 2'],
]);

// Only match known product identifiers. A wall mount or wireless Sub has no passive speaker input.
function sonosEndpoint(item: SignalIdentity): SignalProfile | undefined {
  if (!/^sonos$/i.test(item.brand.trim()) || /\b(?:wall|mount|stand|adapter|bracket|kit|cable|accessories|cover)\b/i.test(
    [item.model, item.sku, item.name, item.category].join(' '))) return;
  const raw = (item.model || item.sku || item.name).trim();
  const model = (sonosAliases.get(raw.toUpperCase()) ?? raw).toLowerCase().replace(/^sonos\s+/, '')
    .replace(/(?:\s*(?:-|,|\|)\s*|\s+|\s*\()(?:black|white)\)?$/, '').trim();
  if (model === 'era 100' || model === 'move 2') return {
    label: model === 'era 100' ? 'Sonos Era 100' : 'Sonos Move 2',
    source: sonos + model.replace(' ', ''), ports: [adapterIn()],
  };
  if (model === 'arc ultra') return { label: 'Sonos Arc Ultra', source: sonos + 'arcultra', ports: [returnAudio('earc')] };
  if (model === 'beam ultra' || model === 'beam ultra soundbar') return {
    label: 'Sonos Beam Ultra', source: 'https://www.sonos.com/en-us/shop/beam-ultra', ports: [returnAudio('earc')],
  };
  if (/^beam \(?gen 2\)?$/.test(model) || (model === 'beam' && /^SONOS-BEAM2-(?:BL|WH)$/i.test(item.sku))) return {
    label: 'Sonos Beam (Gen 2)', source: sonos + 'beam', ports: [returnAudio('earc')],
  };
}

function proAmp(model: string, groups: number): SignalProfile {
  const channels = groups * 2;
  const ports: SignalPort[] = [];
  for (let i = 1; i <= channels; i++) {
    ports.push(jack('out' + i, 'Channel ' + i, 'speaker', 'out', 'Euroblock', {
      claims: ['out' + i], note: 'Lo-Z mode. Confirm speaker impedance before landing the pair.',
    }));
  }
  // Every paired mode occupies BOTH adjacent outputs, including when the second
  // channel has no discrete cable. Keep them exclusive with the individual taps.
  for (let i = 1; i < channels; i += 2) {
    const claims = ['out' + i, 'out' + (i + 1)];
    const pair = i + ' + ' + (i + 1);
    ports.push(
      jack('bridge' + i, 'Bridge ' + pair, 'speaker', 'out', 'Euroblock', { claims,
        note: 'Lo-Z BTL uses both channels. Confirm bridge mode and rated load.' }),
      jack('line' + i, 'Hi-Z ' + pair, 'distributed', 'out', 'Euroblock', { claims,
        note: 'Match 70 V or 100 V to the line. Verify every tap and the total shared power in Origin.' }),
    );
  }
  // Page 3 of each series sheet explicitly labels CH1–CH8 on the full-width
  // eight-channel chassis. The common manual illustrates only CH1–CH4.
  const inputs = channels === 8 ? 8 : 4;
  for (let i = 1; i <= inputs; i++) {
    ports.push(jack('bal' + i, 'Balanced ' + i, 'balanced', 'in', 'Euroblock', { claims: ['input' + i] }));
  }
  // Balanced and RCA jacks feed the same input stages. Present the common stereo cabling option.
  for (let i = 1; i <= inputs; i += 2) {
    ports.push(jack('rca' + i, 'Line in ' + i + '/' + (i + 1), 'analog', 'in', 'Stereo RCA', {
      claims: ['input' + i, 'input' + (i + 1)], note: 'Shares the corresponding balanced inputs.',
    }));
  }
  ports.push(jack('coax-in', 'S/PDIF in', 'coax', 'in', 'Coaxial RCA'), jack('coax-out', 'S/PDIF out', 'coax', 'out', 'Coaxial RCA'));
  const tall = /^PROA1(?:000|200)/.test(model);
  const panel = tall ? 'https://originpro.com/wp-content/uploads/2025/02/2RU_OriginPRO_Datasheets-8-channel_02-14-25.pdf#page=3'
    : origin + '2025/08/OriginPRO_1RU-Amps_2-4-8-Channels-Datasheet_08-28-25.pdf#page=3';
  return {
    label: 'Origin ' + model, ports,
    source: channels === 8 ? panel : tall ? 'https://originpro.com/wp-content/uploads/2025/02/OriginPRO-2RU-Amps-Manual_02-17-25.pdf#page=12'
      : 'https://originpro.com/wp-content/uploads/2024/06/OriginPRO-1RU-Amps-Manual_w-8channel_05-01-24.pdf#page=12',
    note: 'Use the configured output mode. Bridge and Hi-Z each reserve a pair. Check tap totals and shared power in Origin.' +
      (channels === 8 ? ' Use the eight-channel rear view on page 3. Verify CH5–8 on this chassis.' : '') +
      (model.endsWith('D') ? ' Dante and control use separate network jacks.' : ''),
  };
}

function stereoZones(zones: number, connector = 'Phoenix'): SignalPort[] {
  const ports: SignalPort[] = [];
  for (let z = 1; z <= zones; z++) {
    for (const side of ['Left', 'Right']) {
      const id = 'z' + z + '-' + side.toLowerCase();
      ports.push(jack(id, 'Zone ' + z + ' ' + side, 'speaker', 'out', connector, { claims: [id] }));
    }
  }
  for (let z = 1; z <= zones; z++) {
    ports.push(jack('bridge' + z, 'Zone ' + z + ' bridge', 'speaker', 'out', connector, {
      claims: ['z' + z + '-left', 'z' + z + '-right'], note: 'Confirm bridge mode before using both channels as mono.',
    }));
  }
  return ports;
}

// The Global In on these models is also the Zone 1 local input.
function globalZones(label: string, zones: number, source: string): SignalProfile {
  const ports = stereoZones(zones);
  for (let z = 1; z <= zones; z++) {
    ports.push(jack('in' + z, z === 1 ? 'Zone 1 / Global in' : 'Zone ' + z + ' in', 'analog', 'in', 'Stereo RCA'));
  }
  ports.push(jack('loop', 'Global out', 'analog', 'out', 'Stereo RCA'), ...triggers());
  return { label, source, ports, note: 'Check the global input and bridge switches for each zone. A bridge reserves both channels.' };
}

function originAmp(model: string): SignalProfile | undefined {
  const match = /^PROA(?:125|250|1000|1200)\.([124])D?$/.exec(model);
  if (match) return proAmp(model, Number(match[1]));
  if (model === 'A1650') return globalZones('Origin A1650', 8,
    origin + '2026/05/A1650_Quickstart_03-27-26_Online.pdf#page=3');
  if (model === 'SUBA150') return {
    label: 'Origin SUBA150', source: origin + '2022/12/SUBA_150_AMP_MANUAL_12-14-22.pdf#page=8',
    note: 'Both passive sub outputs share a load. Verify at least 4 Ω total.',
    ports: [
      jack('sub1', 'Sub 1', 'speaker', 'out', 'Binding posts', { protocol: 'passive-sub' }),
      jack('sub2', 'Sub 2', 'speaker', 'out', 'Binding posts', { protocol: 'passive-sub' }),
      jack('lfe', 'Left / LFE in', 'sub', 'in', 'RCA', { claims: ['left-in'] }),
      { ...stereoIn(), claims: ['left-in', 'right-in'] }, stereoOut(), ...triggers(),
    ],
  };
}

function triadAudio(model: string): SignalProfile | undefined {
  const label = 'Triad ' + model;
  if (model === 'TS-PAMP4-125-V2' || model === 'TS-PAMP8-125-V2') {
    return globalZones(label, model === 'TS-PAMP4-125-V2' ? 4 : 8,
      triad + 'triad-4-zone-power-amplifier-v2/installation-guide/english/latest/triad-4-zone-power-amplifier-v2-installation-guide-rev-a.pdf#page=3');
  }
  if (model === 'TS-SA1-200') return {
    label, source: triad + 'triad-sa1/installation-guide/english/latest/triad-sa1-installation-guide-rev-b.pdf#page=1',
    ports: [...stereoSpeakers('Binding posts'), stereoIn(), stereoOut(), subOut(), returnAudio('earc'),
      jack('optical', 'Optical in', 'optical', 'in', 'TOSLINK', { claims: ['digital'], note: 'Stereo PCM only.' }),
      jack('coax', 'Coax in', 'coax', 'in', 'Coaxial RCA', { claims: ['digital'], note: 'Stereo PCM only.' }),
      jack('usb', 'USB storage', 'usb', 'out', 'USB host', { note: 'USB-A 2.0 for local media storage.' }),
      jack('ir1', 'IR 1', 'ir', 'out', '3.5 mm'), jack('ir2', 'IR 2', 'ir', 'out', '3.5 mm')],
  };
  if (model !== 'TS-AMS8-V2' && model !== 'TS-AMS16') return;
  const count = model === 'TS-AMS8-V2' ? 8 : 16;
  const ports: SignalPort[] = [];
  for (let i = 1; i <= count; i++) {
    const claims = ['source' + i];
    ports.push(jack('in' + i, 'Line in ' + i, 'analog', 'in', 'Stereo RCA', { claims }));
    if (i > count / 2) ports.push(
      jack('coax' + i, 'Coax ' + i, 'coax', 'in', 'Coaxial RCA', { claims }),
      jack('optical' + i, 'Optical ' + i, 'optical', 'in', 'TOSLINK', { claims }),
    );
  }
  for (let i = 1; i <= count; i++) {
    ports.push(jack('out' + i, 'Zone ' + i, 'analog', 'out', 'Stereo RCA'));
  }
  for (let i = 1; i <= count / 8; i++) ports.push(jack('trigger' + i, 'Trigger ' + i, 'trigger', 'out', '3.5 mm'));
  ports.push(jack('assignable', 'Assignable trigger', 'trigger', 'out', '3.5 mm'));
  return {
    label, ports, source: triad + 'audio-matrix-switch-v2/triad-data-sheet/english/revision/A/audio-matrix-switch-v2-triad-data-sheet-rev-a.pdf#page=2',
    note: 'Inputs ' + (count / 2 + 1) + '–' + count + ' share analog, coax and optical positions. Digital sources must use stereo PCM.',
  };
}

function globalInputs() {
  return ['A', 'B'].flatMap(id => [
    jack('global' + id, 'Global ' + id + ' in', 'analog', 'in', 'Stereo RCA'),
    jack('loop' + id, 'Global ' + id + ' loop', 'analog', 'out', 'Stereo RCA'),
  ]);
}

function episodeAmp(model: string): SignalProfile | undefined {
  const label = 'Episode ' + model;
  const match = /^EA-(RSP|DYN)-(2|8|12|16)D-(?:100|200)$/.exec(model);
  if (match) {
    const response = match[1] === 'RSP';
    const zones = Number(match[2]) / 2;
    const ports = stereoZones(zones, zones === 1 ? 'Binding posts' : 'Speaker terminals');
    for (let z = 1; z <= zones; z++) {
      ports.push(jack('in' + z, 'Zone ' + z + ' in', 'analog', 'in', 'Stereo RCA'));
      ports.push(jack('sub' + z, 'Zone ' + z + ' sub', 'sub', 'out', 'RCA'));
      if (response) ports.push(jack('loop' + z, 'Loop out ' + z, 'analog', 'out', 'Stereo RCA'));
    }
    if (response) ports.push(jack('ir-in', 'IR in', 'ir', 'in', '3.5 mm'), jack('ir-out', 'IR out', 'ir', 'out', '3.5 mm'));
    else {
      ports.push(...globalInputs(), jack('optical-in', 'Optical in', 'optical', 'in', 'TOSLINK'),
        jack('optical-out', 'Optical loop', 'optical', 'out', 'TOSLINK'));
    }
    ports.push(...triggers());
    return {
      label, ports, source: episode + 'ManualsAndGuides/' + (response ?
        '200-00692-A_ResponseAmp_Install_Final.pdf#page=14' : 'EA-DYN-XD-X00_191023_1520.pdf#page=8'),
      note: 'Verify the source and bridge mode per zone. A bridge reserves both channels.',
    };
  }
  if (model === 'EA-AMP-HYB-2D-1000') {
    const claims = ['out1', 'out2'];
    const ports: SignalPort[] = [];
    for (const i of [1, 2]) {
      ports.push(jack('out' + i, 'Channel ' + i, 'speaker', 'out', 'Screw terminals', { claims: ['out' + i] }));
      ports.push(jack('line' + i, '70 V ' + i, 'distributed', 'out', 'Screw terminals', { claims: ['out' + i] }));
      ports.push(jack('balanced' + i, 'Balanced in ' + i, 'balanced', 'in', 'Screw terminals', { claims: ['in' + i] }));
      ports.push(jack('balanced-out-' + i, 'Balanced loop ' + i, 'balanced', 'out', 'Screw terminals'));
    }
    ports.push(jack('bridge', 'Bridge 1 + 2', 'speaker', 'out', 'Screw terminals', { claims }),
      jack('rca', 'Line in 1/2', 'analog', 'in', 'Stereo RCA', { claims: ['in1', 'in2'] }),
      jack('loop', 'Line out 1/2', 'analog', 'out', 'Stereo RCA'),
      jack('coax-in', 'Digital in', 'coax', 'in', 'Coaxial RCA'),
      jack('coax-out', 'Digital out', 'coax', 'out', 'Coaxial RCA'),
      jack('serial', 'RS-232', 'serial', 'both', 'RJ45'), ...triggers());
    return {
      label, ports, source: episode + 'ManualsAndGuides/EA-AMP-HYB-2D-X000_Manual_190403_1120.pdf#page=7',
      note: 'Verify each channel mode and the total 70 V tap load. Bridge mode uses both channels.',
    };
  }
  if (model === 'EA-AMP-8D-70A') return {
    label, source: episode + 'ManualsAndGuides/EA-AMP-8-12D-70A_Manual_170301-1130.pdf#page=6',
    ports: [
      ...Array.from({ length: 8 }, (_, i) => jack('out' + (i + 1), 'Channel ' + (i + 1), 'speaker', 'out', 'Speaker terminals')),
      ...Array.from({ length: 4 }, (_, i) => {
        const odd = 2 * i + 1;
        const even = odd + 1;
        return jack('bridge' + (i + 1), 'Bridge ' + odd + ' + ' + even, 'speaker', 'out', 'Speaker terminals', {
          claims: ['out' + odd, 'out' + even],
          note: '8 Ω minimum. Use input ' + even + ' and check the bridge markings on page 9 of the manual.',
        });
      }),
      ...Array.from({ length: 4 }, (_, i) => jack('in' + (i + 1),
        'Line in ' + (2 * i + 1) + '/' + (2 * i + 2), 'analog', 'in', 'Stereo RCA')),
      ...globalInputs(), ...triggers(),
    ],
    note: 'Confirm bridge mode before assigning a pair. A bridge reserves both channels and requires an 8 Ω minimum load.',
  };
}

export function soundProfiles(item: SignalIdentity): SignalProfile[] {
  // Use the same exact model and supplier SKU aliases as the rack renderer.
  const model = rackArtModel(item)?.model;
  const result = model ? sonosRack(model) ?? originAmp(model) ?? triadAudio(model) ?? episodeAmp(model) : sonosEndpoint(item);
  return result ? [result] : [];
}
