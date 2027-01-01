import { rackArtModel } from './rack-art';
import type { SignalIdentity, SignalPort, SignalProfile } from './signal-types';

// Power and LAN are already assigned on the electrical and switch panels.
// Each mode of a shared jack uses the same claim, independent of its printed number.
function port(id: string, label: string, kind: SignalPort['kind'], direction: SignalPort['direction'],
  connector: string, options: Partial<SignalPort> = {}): SignalPort {
  return { id, label, kind, direction, connector, face: 'rear', ...options };
}
function bank(count: number, make: (n: number) => SignalPort): SignalPort[] {
  return Array.from({ length: count }, (_, i) => make(i + 1));
}

const coreModels = {
  lite: { name: 'Lite', ir: 3, shared: 1, dedicated: 0, contacts: 0, coax: 0, analog: 0 },
  1: { name: '1', ir: 4, shared: 2, dedicated: 0, contacts: 0, coax: 1, analog: 0 },
  3: { name: '3', ir: 6, shared: 3, dedicated: 0, contacts: 1, coax: 1, analog: 2 },
  5: { name: '5', ir: 8, shared: 2, dedicated: 2, contacts: 4, coax: 3, analog: 3 },
};
type CoreModel = keyof typeof coreModels;
function core(model: CoreModel): SignalProfile {
  const m = coreModels[model];
  const lite = model === 'lite';
  const source = 'https://docs.control4.com/docs/product/core-' + model +
    (lite ? '/installation-guide/english/latest/' : '/dealer-installation-guide/english/latest/');
  const ports: SignalPort[] = [
    port('hdmi-out', 'HDMI out', 'hdmi', 'out', 'HDMI 2.0a', { note: lite ? '1080p60 with audio' : '4K60 with audio' }),
    ...bank(m.ir, i => port('ir-' + i, 'IR ' + i, 'ir', 'out', '3.5 mm', i <= m.shared
      ? { claims: ['jack-' + i], note: 'Shares a jack with Serial ' + (i + m.dedicated) + '.' } : {})),
    ...bank(m.dedicated, i => port('serial-' + i, 'Serial ' + i, 'serial', 'out', 'DB9 · RS-232')),
    ...bank(m.shared, i => {
      const n = m.dedicated + i;
      return port('serial-' + n, 'Serial ' + n + ' (IR ' + i + ')', 'serial', 'out', '3.5 mm · RS-232', {
        claims: ['jack-' + i], note: 'Use the Control4 serial cable and confirm the mode in Composer Pro.',
      });
    }),
    ...bank(m.contacts, i => port('relay-' + i, 'Relay ' + i, 'relay', 'out', 'COM / NC / NO')),
    ...bank(m.contacts, i => port('contact-' + i, 'Contact ' + i, 'contact', 'in', '+12 / SIG / GND')),
    ...bank(m.analog, i => port('analog-out-' + i, 'Audio out ' + i, 'analog', 'out', model === 3 ? '3.5 mm stereo' : 'RCA pair')),
    ...bank(m.coax, i => port('coax-out-' + i, 'Digital coax out ' + i, 'coax', 'out', 'RCA · S/PDIF')),
    ...bank(model === 5 ? 2 : 1, i => port('usb-' + i, 'USB ' + i, 'usb', 'out', 'USB 2.0 host', {
      note: 'Storage or optional Wi-Fi adapter.',
    })),
  ];
  if (model === 5) ports.push(port('analog-in', 'Audio in', 'analog', 'in', 'RCA pair'));
  if (model === 3 || model === 5) {
    ports.push(port('coax-in', 'Digital coax in', 'coax', 'in', 'RCA · S/PDIF'),
      port('zwave', 'Z-Wave', 'antenna', 'both', 'RP-SMA', { protocol: 'zwave' }));
  }
  if (!lite) ports.push(port('zigbee', 'Zigbee', 'antenna', 'both', 'RP-SMA', { protocol: 'zigbee' }));
  return {
    label: 'Control4 CORE ' + m.name, source, ports,
    note: 'Shared IR and serial jacks take one cable each. The front IR learner is wireless.',
  };
}

const qsys = 'https://help.qsys.com/Content/Hardware/';
function gpio(n: number): SignalPort[] {
  return [
    ...bank(n, i => port('gpio-in-' + i, 'GPIO in ' + i, 'contact', 'in', 'Terminal block', { note: 'Contact closure mode.' })),
    ...bank(n, i => port('gpio-out-' + i, 'GPIO out ' + i, 'other', 'out', 'Open collector', { protocol: 'gpio-open-collector' })),
  ];
}
function lineIO(n: number, firstMic = 1): SignalPort[] {
  return [
    ...bank(n, i => port('mic-in-' + i, 'Mic/line in ' + (firstMic + i - 1), 'balanced', 'in', 'Euroblock')),
    ...bank(n, i => port('line-out-' + i, 'Line out ' + i, 'balanced', 'out', 'Euroblock')),
  ];
}
function qCore(model: 'Nano' | '8 Flex' | '110f' | '110f v2'): SignalProfile {
  const large = model === '110f' || model === '110f v2';
  const ports: SignalPort[] = [
    ...bank(large ? 1 : 2, i => port('serial-' + i, large ? 'RS-232' : 'RS-232 ' + (i === 1 ? 'A' : 'B'),
      'serial', 'both', large ? '5 mm Euroblock' : '3.5 mm Euroblock')),
    port('usb-b', 'USB-B device', 'usb', 'in', 'USB-B', large ? {} : { claims: ['usb-device'] }),
  ];
  if (!large) {
    ports.push(
      ...bank(4, i => port('usb-a-' + i, 'USB-A ' + i, 'usb', 'out', 'USB-A host')),
      port('usb-c-host', 'USB-C host', 'usb', 'out', 'USB-C', { claims: ['usb-c'] }),
      port('usb-c-device', 'USB-C device', 'usb', 'in', 'USB-C', {
        claims: ['usb-c', 'usb-device'], note: 'Available only if USB-B is unused.',
      }),
      port('usb-c-video', 'DisplayPort', 'video', 'out', 'USB-C', { claims: ['usb-c'], protocol: 'displayport' }),
    );
  } else {
    ports.push(...lineIO(8), port('phone', 'Telephone', 'other', 'both', 'RJ11', { protocol: 'pstn' }));
    // V2 removed the front USB and GPIO. Rear USB-A and HDMI are reserved.
    if (model === '110f') {
      ports.push(...gpio(16), ...bank(2, i => port('front-usb-' + i, 'Front USB ' + i, 'usb', 'out', 'USB-A host', { face: 'front' })));
    }
  }
  if (model === '8 Flex') ports.push(...gpio(8));
  if (model !== 'Nano') ports.push(...bank(8, i => port('flex-' + i, 'Flex ' + i, 'balanced', 'both', 'Euroblock',
    { note: 'Check input or output mode in Q-SYS Designer.' })));
  return {
    label: 'Q-SYS Core ' + model, source: qsys + 'Processing/Core_' + (large ? '110f' : model.replace(' ', '_')) + '.htm',
    ports, note: large ? 'Confirm the hardware revision. V2 omits GPIO and front USB.' : 'USB-C device mode shares the USB-B device interface.',
  };
}

function mixer(): SignalProfile {
  return {
    label: 'QSC MP-M80',
    source: 'https://www.qsys.com/resource-files/productresources/mix/mp-m_series/q_mix_mp_m40_m80_usermanual.pdf#page=8',
    ports: [
      ...lineIO(8),
      ...bank(8, i => port('rca-in-' + i, 'RCA in ' + (i + 8), 'analog', 'in', 'RCA pair', { note: 'Summed to mono.' })),
      port('hold', 'Music on hold', 'balanced', 'out', 'Euroblock'),
      ...bank(2, i => port('gpi-' + i, 'GPI ' + i, 'contact', 'in', 'Terminal block')),
      ...bank(2, i => port('mfc-' + i, 'MFC ' + i, 'other', 'out', 'RJ45 · MP-MFC', { protocol: 'mp-mfc' })),
      port('usb', 'Rear USB', 'usb', 'out', 'USB-A host'),
      port('front-usb', 'Front USB', 'usb', 'out', 'USB-A host', { face: 'front' }),
      port('cue', 'Cue', 'other', 'out', '3.5 mm stereo', { face: 'front', protocol: 'headphones' }),
    ],
  };
}

function crestron(): SignalProfile {
  return {
    label: 'Crestron CP4',
    source: 'https://www.crestron.com/Products/Catalog/Control-and-Management/Control-System/Rack-Mount/CP4',
    ports: [
      ...bank(3, i => port('com-' + i, 'COM ' + i, 'serial', 'out', i === 1 ? '5-pin · RS-232/422/485' : '3-pin · RS-232')),
      ...bank(8, i => port('ir-' + i, 'IR ' + i, 'ir', 'out', 'Terminal block', { claims: ['ir-serial-' + i] })),
      ...bank(8, i => port('ttl-' + i, 'Serial (IR ' + i + ')', 'other', 'out', 'One-way · TTL', {
        claims: ['ir-serial-' + i], protocol: 'serial-ttl', note: 'Check voltage and cable compatibility.',
      })),
      ...bank(8, i => port('relay-' + i, 'Relay ' + i, 'relay', 'out', 'Normally open')),
      ...bank(8, i => port('io-' + i, 'I/O ' + i, 'other', 'both', 'Versiport', { protocol: 'versiport' })),
      port('cresnet', 'NET', 'other', 'both', '4-pin · Cresnet', { protocol: 'cresnet' }),
      port('usb', 'USB storage', 'usb', 'out', 'USB-A host'),
      port('console', 'Computer', 'usb', 'in', 'USB-B', { face: 'front', note: 'Setup only.' }),
    ],
  };
}

function itach(poe: boolean): SignalProfile {
  return {
    label: 'Global Caché iTach ' + (poe ? 'IP2IR-P' : 'IP2IR'),
    source: 'https://www.globalcache.com/products/itach/itach-ip/',
    ports: [
      ...bank(3, i => port('ir-' + i, 'IR ' + i, 'ir', 'out', '3.5 mm', { claims: ['jack-' + i] })),
      ...bank(3, i => port('sensor-' + i, 'Sensor ' + i, 'other', 'in', '3.5 mm', {
        protocol: 'itach-sensor', claims: ['jack-' + i],
      })),
    ],
    note: 'Each jack supports an IR emitter or a compatible sensor.',
  };
}

function zigbeeIO(): SignalProfile {
  // Option 3 is the only mixed mode. It uses R1 on C1/C2 plus contacts on
  // C3/C4. R2 is available only in relay-only modes, so it excludes all inputs.
  const pins = ['c1', 'c2', 'c3', 'c4'];
  const pair = (n: number) => n === 1 ? 'C1 / C2' : 'C3 / C4';
  return {
    label: 'Control4 Zigbee IO',
    source: 'https://docs.control4.com/docs/product/z2io/dealer-installation-guide/english/latest/',
    note: 'Match the Composer IO option. Mixed mode uses relay 1 and pins C3 and C4 for contacts.',
    ports: [
      ...bank(2, i => port('ir-' + i, 'IR ' + i, 'ir', 'out', '3.5 mm', { face: 'side' })),
      ...bank(4, i => port('contact-' + i, 'Contact pin C' + i, 'contact', 'in', 'C' + i + ' / Cm',
        { face: 'side', claims: [pins[i - 1]] })),
      ...bank(2, i => port('relay-' + i, 'Relay ' + i, 'relay', 'out', pair(i),
        { face: 'side', claims: i === 1 ? pins.slice(0, 2) : ['c3', 'c4', 'contact-1', 'contact-2'] })),
      port('coupled', 'Relay 1 + 2', 'relay', 'out', 'C1–C4', { face: 'side', claims: pins, note: 'SPDT or DPST mode.' }),
      port('temperature', 'External thermistor', 'other', 'in', 'T / Cm', { face: 'side', protocol: 'c4-thermistor' }),
    ],
  };
}

function decoder(): SignalProfile {
  return {
    label: 'Control4 Vibrant 5-channel DMX decoder',
    source: 'https://docs.control4.com/docs/product/vibrant-5-channel-dmx-decoder/dealer-installation-guide/english/latest/',
    note: 'Track signal channels only. Verify the DMX mode, supply, load and common conductor separately.',
    ports: [
      port('dmx-in', 'DMX in', 'other', 'in', 'D+ / D− / GND', { face: 'side', protocol: 'dmx512' }),
      port('dmx-out', 'DMX thru', 'other', 'out', 'D+ / D− / GND', { face: 'side', protocol: 'dmx512' }),
      ...bank(5, i => port('pwm-' + i, 'PWM ' + i, 'other', 'out', 'Terminal block',
        { protocol: 'vibrant-pwm', face: 'side' })),
    ],
  };
}

const key = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
export function controlProfiles(item: SignalIdentity): SignalProfile[] {
  if (/\b(?:software|drivers?)\b/i.test(item.category)) return [];
  // Use the same alias registry as the rack drawing. Supplement it only
  // with exact IDs for project endpoints, alternate revisions and bundles.
  const brand = key(item.brand);
  const keys = (item.sku || item.model ? [item.sku, item.model] : [item.name]).map(key);
  const is = (...aliases: string[]) => aliases.some(alias => keys.includes(key(alias)));
  if (!brand || brand === 'control4' || brand === 'c4') {
    if (is('C4-CORE1-RMK', 'Control4 CORE 1 Rack Kit (1U)', 'CORE 1 Rack-Mount Kit | 1U')) return [];
    if (is('C4-CORE-LITE-V-BL', 'C4-CORE-LITE-TS-V-BL', 'Single Room Bundle with CORE Lite + Halo',
      'Single Room Bundle with CORE Lite + Halo Touch - Black')) return [core('lite')];
    if (is('C4-USBWIFI', 'C4-USBWIFI-1')) return [{
      label: 'Control4 Wi-Fi adapter', source: 'https://docs.control4.com/docs/product/core-3/dealer-installation-guide/english/latest/',
      ports: [port('usb', 'USB plug', 'usb', 'in', 'USB adapter', { face: undefined })],
    }];
    if (is('C4-CBLIRF-BULK', '876389002771')) return [{
      label: 'Control4 IR emitters', source: 'https://www.snapav.com/shop/en/snapav/c4-accessories/c4-cblirf-bulk',
      ports: bank(5, i => port('ir-' + i, 'Emitter ' + i, 'ir', 'in', 'IR emitter', { face: undefined })),
      note: 'Five-pack. Label each emitter with the equipment it controls.',
    }];
    if (is('C4-Z2IO') || (brand && is('ZigBee IO'))) return [zigbeeIO()];
    if (is('C4-DX-DEC-5', 'Vibrant 5-Channel DMX Decoder')) return [decoder()];
    if (is('C4-LP-RGBW-98', 'Vibrant Lighting Performance RGBW Linear Light (98.4 ft)')) return [{
      label: 'Control4 Vibrant RGBW',
      source: 'https://docs.control4.com/docs/product/vibrant-performance-rgbw-linear-light/dealer-installation-guide/english/latest/',
      ports: ['Red', 'Green', 'Blue', 'White'].map(color =>
        port('pwm-' + color.toLowerCase(), color, 'other', 'in', 'Tape lead', { face: undefined, protocol: 'vibrant-pwm' })),
      note: 'Signal channels only. Confirm the 24 V common and use the same decoder for each color.',
    }];
  }
  if ((!brand || brand === 'creativelighting') && is('CRE-EDIDIO-10-1X', 'DMX Universe Digital Lighting Gateway')) return [{
    label: 'Creative Lighting eDIDIO DMX',
    source: 'https://www.snapav.com/shop/en/snapav/cre-edidio-10-1x',
    ports: [port('dmx-out', 'DMX universe 1', 'other', 'out', 'Terminal block', { face: undefined, protocol: 'dmx512' })],
  }];
  if ((!brand || brand === 'globalcache') && is('IP2IR-P', 'iTach IP2IR-P')) return [itach(true)];
  if (!brand || brand === 'qsc' || brand === 'qsys') {
    if (is('Core 110f v2', 'Q-SYS Core 110f v2', 'QSC Core 110f v2')) return [qCore('110f v2')];
  }
  switch (rackArtModel(item)?.model) {
    case 'CORE Lite': return [core('lite')];
    case 'CORE 1': return [core(1)];
    case 'CORE 3': return [core(3)];
    case 'CORE 5': return [core(5)];
    case 'CP4': return [crestron()];
    case 'IP2IR': return [itach(false)];
    case 'SPA-QF 60X4': return [{
      label: 'Q-SYS SPA-Qf 60x4',
      source: 'https://www.qsys.com/products-solutions/power-amplifiers/installed/network/spa-q-series/spa-q-60x4/',
      note: 'Check Flex channels, bridge mode and speaker loads in Q-SYS Designer.',
      ports: [
        ...['A','B','C','D'].map(c => port(c,'Channel '+c,'speaker','out','Euroblock')),
        ...['AB','CD'].map(pair=>port('bridge-'+pair,'Bridge '+pair,'speaker','out','Euroblock',{claims:[...pair]})),
        ...bank(2,i=>port('flex-'+i,'Flex '+i,'balanced','both','Euroblock')),
        ...bank(4,i=>port('gpio-'+i,'GPIO '+i,'other','both','Terminal block',{protocol:'qsys-gpio'})),
      ],
    }];
    case 'Core Nano': return [qCore('Nano')];
    case 'CORE 8 FLEX': return [qCore('8 Flex')];
    case 'Core 110f': return [qCore('110f')];
    case 'QIO-GP8X8': return [{
      label: 'Q-SYS QIO-GP8x8', source: qsys + 'IO_Expanders/QIO-GP8x8.htm', ports: gpio(8),
    }];
    case 'QIO-ML2X2': return [{
      label: 'Q-SYS QIO-ML2x2', source: qsys + 'IO_Expanders/QIO-ML2x2.htm', ports: lineIO(2),
    }];
    case 'MP-M80': return [mixer()];
    case 'EA-COM-DSP-8-4': return [{
      label: 'Episode EA-COM-DSP-8-4',
      source: 'https://help.snapone.com/ebms/Content/Topics-Hardware/OverviewDSPs.htm',
      // Preserve existing mic-in-1…4 references. This chassis numbers its inputs across both banks.
      ports: [...lineIO(4, 5), ...bank(4, i => port('rca-in-' + i, 'RCA in ' + i, 'analog', 'in', 'RCA')),
        port('remote', 'Remote contact closure', 'contact', 'in', '2-pin terminal')],
      note: 'RCA inputs 1–4 and balanced inputs 5–8. Confirm MoIP streams in the DSP routing.',
    }];
    default: return [];
  }
}
