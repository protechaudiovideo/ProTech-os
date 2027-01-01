import { rackArtModel } from './rack-art';
import type { SignalIdentity, SignalKind, SignalPort, SignalProfile } from './signal-types';

function jack(id: string, label: string, kind: SignalKind, direction: SignalPort['direction'], connector: string,
  options: Partial<SignalPort> = {}): SignalPort {
  return { id, label, kind, direction, connector, face: 'rear', ...options };
}
const bank = (count: number, make: (n: number) => SignalPort) => Array.from({ length: count }, (_, i) => make(i + 1));
const speaker = (n: number, connector: string) => jack('out' + n, 'Channel ' + n, 'speaker', 'out', connector);
const balanced = (n: number, connector: string) => jack('in' + n, 'Input ' + n, 'balanced', 'in', connector);
const line = (id: string, label: string, direction: 'in' | 'out') => jack(id, label + ' L/R', 'analog', direction, 'Stereo RCA');
const optical = () => jack('optical', 'Optical in', 'optical', 'in', 'TOSLINK');
const stereo = (connector: string) => [
  jack('left', 'Left', 'speaker', 'out', connector), jack('right', 'Right', 'speaker', 'out', connector),
];
const trigger = (id: string, name: string, dir: 'in' | 'out') => jack(id + '-trigger-' + dir, name + ' trigger ' + dir, 'trigger', dir, '12 V DC');

// Channels sharing a multi-pole plug remain separate speaker circuits. These
// are channel labels, not a guessed physical order or pin assignment.
const kommander = new Map<string, [number, string]>([
  ['KA02 I', [4, 'KA02I_DS_3.0.pdf']], ['KA04', [4, 'Kommander_KA04_DS.pdf']],
  ['Kommander-KA14', [4, 'KA14_datasheet_3.0.pdf']], ['KA18', [8, 'KA18_DS.pdf']],
  ['Kommander-KA28', [8, 'KA28_DS.pdf']], ['Kommander-KA34', [4, 'KA34_DS_0.2.pdf']],
  ['KA68', [8, 'KA68_DS.pdf']],
]);

function kArray(model: string, [count, file]: [number, string]): SignalProfile {
  const compact = model === 'KA02 I' || model === 'KA04';
  const original = model === 'Kommander-KA14';
  const connector = compact ? '4-pin Euroblock' : original ? 'NL4 speakON' : '4-pin PC 4/4-ST-7,62';
  const ports = bank(count, n => original
    ? { ...speaker(n, connector), label: 'Output ' + ['A1','A2','B1','B2'][n-1] }
    : speaker(n, connector));
  ports.push(...bank(original ? 2 : count, n => balanced(n, compact ? '3-pin Euroblock' : 'XLR-F')));
  if (compact) ports.push(jack('aux', 'Aux in L/R', 'analog', 'in', '3.5 mm'), optical());
  if (original) ports.push(...bank(3, n => line('line' + n, 'Line in ' + n, 'in')), line('loop', 'Line out', 'out'),
    jack('usb', 'Remote USB', 'usb', 'in', 'USB-B', { note: 'K-Framework control.' }),
    jack('rs485', 'RS-485', 'serial', 'in', '4-pin Phoenix', { protocol: 'rs485' }));
  if (model === 'Kommander-KA34') ports.push(...bank(4, n => jack('link' + n, 'Link ' + n, 'balanced', 'out', 'XLR-M')));
  return {
    label: 'K-Array ' + model, ports, source: original
      ? 'https://public-files.k-array.com/downloads/user_guides/ka/KA14_uguide_1.3.pdf#page=10'
      : 'https://public-files.k-array.com/downloads/datasheet/ka/' + file,
    note: (original ? 'Original KA14 only. Check the revision. ' : '') +
      'Two channels per speaker connector. Check the printed pin labels and DSP preset before wiring.',
  };
}

// Selectable 70/100 V and low-impedance modes occupy the same output channel.
// Smart Power Bridge on the LEA models does not reserve the adjacent channel.
function selectable(count: number, connector: string) {
  return [...bank(count, n => speaker(n, connector)), ...bank(count, n =>
    jack('distributed' + n, '70/100 V ' + n, 'distributed', 'out', connector, { claims: ['out' + n] }))];
}
const modeNote = 'Confirm each output mode, speaker impedance and total tap load on distributed circuits.';

function fourZones(russound: boolean): SignalProfile {
  const ports: SignalPort[] = [];
  for (let n = 1; n <= 4; n++) {
    const zone = 'Zone ' + n;
    const prefix = 'zone' + n;
    ports.push(jack(prefix + 'L', zone + ' left', 'speaker', 'out', 'Speaker terminals'),
      jack(prefix + 'R', zone + ' right', 'speaker', 'out', 'Speaker terminals'),
      jack(prefix + 'B', zone + ' bridged', 'speaker', 'out', 'Speaker terminals', {
        claims: [prefix + 'L', prefix + 'R'], note: 'Check the bridge setting and the specified load for this zone.',
      }));
    if (russound) ports.push(line('in' + n, zone + ' in', 'in'), trigger(prefix, zone, 'in'), trigger(prefix, zone, 'out'));
  }
  if (russound) return {
    label: 'Russound D850', source: 'https://russound.com/document-center/d850-d1650-product-manual-pdf/download/#page=4',
    ports: [...ports, line('bus-in', 'Bus in', 'in'), line('bus-out', 'Bus out', 'out'),
      trigger('bus', 'Bus', 'in'), trigger('bus', 'Bus', 'out')],
    note: 'Check the zone input switch. Bus outputs pass the bus input through to another amplifier.',
  };
  return {
    label: 'Autonomic MA4', source: 'https://autonomic.biz/content/spec_sheets/Autonomic%20MA4%20Spec%20Sheet.pdf#page=2',
    ports: [...ports, line('pre', 'Pre out', 'out'), ...bank(2, n => line('in' + n, 'Analog in ' + n, 'in')),
      ...bank(2, n => jack('coax' + n, 'Coax in ' + n, 'coax', 'in', 'RCA')),
      ...bank(4, n => jack('preset-' + n, 'Preset in ' + n, 'trigger', 'in', '5–24 V AC/DC')),
      ...[...'ABCDEF'].map(ch => jack('trigger-' + ch, 'Trigger out ' + ch, 'trigger', 'out', '12 V DC, 100 mA'))],
    note: 'Four amplified zones. The preamp output requires an external amplifier.',
  };
}

const xlrOut = (id: string, label: string) => jack(id, label, 'balanced', 'out', 'XLR');
const ultranet = () => jack('ultranet', 'Ultranet', 'other', 'out', 'RJ45', { protocol: 'ultranet' });
const midi = () => (['in', 'out'] as const).map(dir =>
  jack('midi-' + dir, 'MIDI ' + dir, 'other', dir, '5-pin DIN', { protocol: 'midi' }));
const phones = () => jack('phones', 'Headphones', 'other', 'out', '¼″ stereo', { face: 'front', protocol: 'headphones' });
const storage = (face: 'front' | 'rear') => jack('usb', 'USB storage', 'usb', 'out', 'USB-A host',
  { face, protocol: 'usb-storage', note: 'Use USB storage only.' });

function profile(model: string): SignalProfile | undefined {
  const k = kommander.get(model);
  if (k) return kArray(model, k);
  switch (model) {
    case 'EA-300-LYNK': return {
      label: 'Episode Lynk', source: 'https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Sources/Cutsheets/Episode_Lynk_DataSheet.pdf#page=2',
      ports: [
        jack('analog', 'Analog out L/R', 'analog', 'out', '3.5 mm', { claims: ['combo'] }),
        jack('optical', 'Optical out', 'optical', 'out', '3.5 mm with optical adapter', { claims: ['combo'] }),
      ],
      note: 'Choose analog or optical for the single combination jack.',
    };
    case 'D850': return fourZones(true);
    case 'MA4': return fourZones(false);
    case 'LEA-CONNECT-354':
    case 'CS168':
    case 'LEA-CONNECT-168D': {
      const dante = model === 'LEA-CONNECT-168D';
      const count = model === 'LEA-CONNECT-354' ? 4 : 8;
      return {
        label: 'LEA Connect ' + (count === 4 ? '354' : dante ? '168D' : '168'),
        source: 'https://leaprofessional.com/products/' +
          (count === 4 ? 'network-connect/354n/' : dante ? 'dante-connect/168d/' : 'network-connect/168n/'),
        ports: [...selectable(count, '2-pin terminal'), ...bank(count, n => balanced(n, '3-pin terminal'))],
        note: modeNote + (dante ? ' Check the input count on this revision. Dante routing is separate.' : ''),
      };
    }
    case 'HEOS AMP HS2': return {
      label: 'HEOS Amp HS2', source: 'https://assets.denon.com/DocumentMaster/us/HEOSAMPHS2_ALL_EN_08052020.pdf#page=11',
      ports: [...stereo('Speaker terminals'), jack('sub', 'Subwoofer', 'sub', 'out', 'RCA'),
        line('line-in', 'Line in', 'in'), jack('aux', 'Aux in L/R', 'analog', 'in', '3.5 mm'), optical(), storage('rear')],
    };
    case 'XLS 1502': return {
      label: 'Crown XLS 1502', source: 'https://www.crownaudio.com/en-US/products/xls-1502',
      ports: [...bank(2, n => speaker(n, 'Binding posts')),
        ...bank(2, n => jack('nl4-' + n, 'speakON ' + n, 'speaker', 'out', '4-pole speakON', { claims: ['out' + n] })),
        jack('bridge', 'Bridge mono', 'speaker', 'out', 'Binding posts or speakON 1', {
          claims: ['out1', 'out2'], note: 'Use input 1 only. Verify the bridge pinout and minimum load in the manual.',
        }),
        ...bank(2, n => balanced(n, 'XLR')),
        ...bank(2, n => jack('trs' + n, 'TRS in ' + n, 'balanced', 'in', '¼″ TRS', { claims: ['in' + n] })),
        ...bank(2, n => jack('loop' + n, 'Loop through ' + n, 'balanced', 'out', '¼″ TRS', { claims: ['trs' + n] })),
        jack('sleep', 'Sleep', 'contact', 'in', 'Aux pins 1 and 2'),
        ...bank(2, n => jack('rca' + n, 'RCA ' + n, 'analog', 'in', 'RCA', { claims: ['in' + n] }))],
      note: 'Use one source per channel. Confirm stereo, input Y or bridge mode and terminal markings.',
    };
    case 'DSP 2-750 MKIII': return {
      label: 'Sonance DSP 2-750 MKIII', source: 'https://sonance.com/products/93540',
      ports: [...stereo('Speaker terminals'),
        ...['left', 'right'].map(side => jack('distributed-' + side, '70 V ' + side, 'distributed', 'out',
          'Speaker terminals', { claims: [side], note: 'Verify the total 70 V tap load before wiring.' })),
        jack('bridge', 'Bridge mono', 'speaker', 'out', 'Speaker terminals', { claims: ['left', 'right'], note: '8 Ω only in bridge mode.' }),
        line('primary', 'Primary in', 'in'), line('loop', 'Loop out', 'out'),
        jack('coax-in', 'Coax in', 'coax', 'in', 'RCA', { claims: ['primary'] }),
        jack('optical-in', 'Optical in', 'optical', 'in', 'TOSLINK', { claims: ['primary'] }),
        jack('coax-out', 'Coax out', 'coax', 'out', 'RCA'),
        jack('optical-out', 'Optical out', 'optical', 'out', 'TOSLINK'),
        jack('ir', 'IR in', 'ir', 'in', 'Mono mini jack'), jack('ir-out', 'IR out', 'ir', 'out', 'Mini jack'),
        jack('trigger-in', 'Voltage trigger in', 'trigger', 'in', '3–12 V DC'),
        jack('trigger-out', 'Voltage trigger out', 'trigger', 'out', 'Terminal block')],
      note: 'Hybrid module shown. Confirm the installed module and use one input type at a time.',
    };
    case 'CSMA 2120': return {
      label: 'JBL CSMA 2120', source: 'https://adn.harmanpro.com/product_documents/documents/1778_1378481607/MNL_JBL_CSMA_090413_Print_original.pdf#page=10',
      ports: [...selectable(2, 'Speaker terminals'), ...bank(8, n => balanced(n, n === 1 || n === 5 ? '5-pin Euroblock' : '3-pin Euroblock')),
        ...[1,5].map(n => jack('priority' + n, 'Priority ' + n, 'contact', 'in', '5-pin Euroblock, pins 4 and 5')),
        ...bank(2, n => jack('aux' + n, 'Aux out ' + n, 'balanced', 'out', '3-pin Euroblock')),
        ...[2,3,4,6,7,8].map(n => jack('rca' + n, 'RCA in ' + n, 'analog', 'in', 'RCA pair', {
          claims: ['in' + n], note: 'Left and right sum to mono. Use RCA or Euroblock on this channel.',
        })),
        ...bank(2, n => jack('csr' + n, 'Remote ' + n, 'other', 'in', 'RJ45', { protocol: 'csr-v' }))],
      note: modeNote + ' The two remote jacks accept CSR-V wall controls only.',
    };
    case 'ESP-880A': return {
      label: 'Bose ControlSpace ESP-880A',
      source: 'https://boseprofessional.com/products/processors/open-architecture/esp-880a/controlspace-esp-880a',
      ports: [...bank(8, n => balanced(n, '6-pin Euroblock')),
        ...bank(8, n => jack('out' + n, 'Line out ' + n, 'balanced', 'out', '6-pin Euroblock')),
        jack('amplink', 'AmpLink out', 'other', 'out', 'RJ45', { protocol: 'amplink' }),
        jack('serial', 'RS-232', 'serial', 'both', 'DB9M'),
        ...bank(5, n => jack('gpi' + n, 'Control in ' + n, 'contact', 'in', '6-pin Euroblock', { note: 'Switch closure to ground.' })),
        ...bank(5, n => jack('gpo' + n, 'Control out ' + n, 'other', 'out', '6-pin Euroblock', { protocol: 'bose-esp-gpo' })),
        jack('cc16', 'CC-16', 'serial', 'both', 'RS-485 · 3-pin Euroblock', { protocol: 'bose-cc16' })],
      note: 'Two channels per audio block. Check phantom power on each input. Keep AmpLink separate from Ethernet.',
    };
    case 'RB-UL4': return {
      label: 'Sonifex RB-UL4', source: 'https://sonifex.co.uk/product/rb-ul4/',
      ports: [...bank(4, n => line('in' + n, 'Input ' + n, 'in')),
        ...bank(4, n => xlrOut('out' + n + 'L', 'Output ' + n + ' left')),
        ...bank(4, n => xlrOut('out' + n + 'R', 'Output ' + n + ' right'))],
    };
    case 'Renegade 2K-2': return {
      label: 'Zero-Ohm Renegade 2K-2', source: 'https://zohms.com/images/manual/EN/manual_2k2.pdf#page=4',
      ports: ['A', 'B'].flatMap(channel => [
        jack('in' + channel, 'Amplifier in ' + channel, 'speaker', 'in', 'NL4'),
        jack('out' + channel, 'Speaker out ' + channel + '1', 'speaker', 'out', 'NL4'),
        jack('out' + channel + '2', 'Speaker out ' + channel + '2', 'speaker', 'out', 'NL4'),
      ]),
      note: 'Two sockets share each channel. Confirm the hardware revision and NL4 input and output pin assignments before wiring.',
    };
    case 'XR18': return {
      label: 'Behringer XR18', source: 'https://behringer.com/en/products/0605-AAD',
      ports: [...bank(18, n => balanced(n, n > 16 ? '¼″ TRS' : 'XLR / ¼″ combo')),
        ...bank(6, n => xlrOut('aux' + n, 'Aux out ' + n)),
        xlrOut('left', 'Main left'), xlrOut('right', 'Main right'), ultranet(),
        jack('usb', 'USB audio', 'usb', 'in', 'USB-B'), ...midi(), phones()].map(p => ({ ...p, face: 'front' })),
    };
    case 'X32 RACK': return {
      label: 'Behringer X32 Rack', source: 'https://behringer.com/en/products/0604-AAA',
      ports: [...bank(16, n => balanced(n, 'XLR')), ...bank(8, n => xlrOut('out' + n, 'Output ' + n)),
        jack('talkback', 'Talkback', 'balanced', 'in', 'XLR'),
        ...bank(6, n => jack('aux-in' + n, 'Aux in ' + n, 'balanced', 'in', '¼″ TRS')),
        ...bank(6, n => jack('aux-out' + n, 'Aux out ' + n, 'balanced', 'out', '¼″ TRS')),
        ...['L','R'].map(ch => jack('monitor' + ch, 'Monitor ' + ch, 'balanced', 'out', '¼″ TRS')),
        ...['A','B'].map(ch => jack('aes50' + ch, 'AES50 ' + ch, 'other', 'both', 'RJ45', { protocol: 'aes50' })),
        jack('aux-rca-in', 'Aux in 5/6', 'analog', 'in', 'RCA pair', { claims: ['aux-in5','aux-in6'] }),
        jack('aux-rca-out', 'Aux out 5/6', 'analog', 'out', 'RCA pair', { claims: ['aux-out5','aux-out6'] }),
        ultranet(), ...midi(), storage('front'), phones()],
      note: 'Check the expansion card. Keep AES50 and Ultranet separate from the remote Ethernet port.',
    };
  }
}

export function proProfiles(item: SignalIdentity): SignalProfile[] {
  const model = rackArtModel(item)?.model;
  const result = model && profile(model);
  return result ? [result] : [];
}
