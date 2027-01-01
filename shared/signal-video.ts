import type { SignalIdentity, SignalPort, SignalProfile } from './signal-types';

// The plug name alone does not identify a signal. An extender run, direct
// Ethernet, AV over IP and a serial port can all use the same RJ45 socket.
type Flow = 'in' | 'out';
const port = (id: string, label: string, kind: SignalPort['kind'], direction: SignalPort['direction'],
  connector?: string, extra?: Partial<SignalPort>): SignalPort => ({ id, label, kind, direction, connector, ...extra });
const series = (count: number, make: (i: number) => SignalPort) =>
  Array.from({ length: count }, (_, i) => make(i + 1));
const hdmi = (flow: Flow, i = 1, label = 'HDMI ' + flow, extra?: Partial<SignalPort>) =>
  port('hdmi-' + flow + '-' + i, label, 'hdmi', flow, 'HDMI', extra);
const bank = (flow: Flow, count: number, extra?: Partial<SignalPort>) =>
  series(count, i => hdmi(flow, i, 'HDMI ' + flow + ' ' + i, extra));
const serial = (connector = '3-pin terminal') => port('serial', 'RS-232', 'serial', 'both', connector);
const ir = (flow: Flow) => port('ir-' + flow, 'IR ' + flow, 'ir', flow, '3.5 mm');
const optical = (flow: Flow) => port('optical-' + flow, 'Optical ' + flow, 'optical', flow, 'TOSLINK');
const coax = (flow: Flow) => port('coax-' + flow, 'Digital coax ' + flow, 'coax', flow, 'RCA');
const line = (flow: Flow, connector = 'RCA L/R') => port('audio-' + flow, 'Audio ' + flow, 'analog', flow, connector);
const returnOnly = (flow: Flow) => hdmi(flow, 1, 'HDMI eARC', {
  protocol: 'return-only', arc: 'earc', note: 'Audio return only. HDMI direction follows the video path.',
});
const manuals = 'https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/MediaDistribution/ManualsAndGuides/';
const avpro = 'https://www.avproglobal.com/products/';
const orei = 'https://www.orei.com/products/';
const maxcolor = 'https://www.justaddpower.com/wp-content/uploads/';
const patch = (flow: Flow, protocol: string, label: string, i = 1, audio = false) =>
  port('cat-' + flow + '-' + i, label + ' ' + flow, audio ? 'other' : 'hdmiCat', flow, 'RJ45', {
    protocol, note: 'Point-to-point cable. Keep this link off the Ethernet switch.',
  });

function extender(protocol: string, source: string, link: string, sender: SignalPort[], receiver: SignalPort[],
  audio = false): SignalProfile[] {
  const model = (protocol.startsWith('b-') ? 'Binary ' : protocol === 'ac-aex-kit' ? 'AVPro Edge ' : 'OREI ') + protocol.toUpperCase();
  return [
    { part: 'tx', label: 'Transmitter · ' + model, source, ports: [...sender, patch('out', protocol, link, 1, audio)] },
    { part: 'rx', label: 'Receiver · ' + model, source, ports: [patch('in', protocol, link, 1, audio), ...receiver] },
  ];
}

function oreiMatrix(hdbt: boolean): SignalProfile[] {
  const source = orei + (hdbt
    ? '4x4-hdmi-extender-with-hdbaset-over-cat5e-6-7-upto-400-ft-ir-control-edid-management-uhd44-exb400r-k'
    : 'ultrahd-4k-60hz-over-single-cat6-7-cable-with-hdr-switcher');
  const protocol = hdbt ? 'uhd44-exb400r-k' : 'uhd48-ex230-k';
  const link = hdbt ? 'HDBaseT' : 'CAT';
  const control = (flow: Flow) => series(hdbt ? 5 : 4, i =>
    port('ir-' + flow + '-' + i, 'IR ' + flow + ' ' + (i === 5 ? 'all' : i), 'ir', flow, '3.5 mm'));
  const matrix: SignalProfile = {
    label: 'OREI ' + protocol.toUpperCase() + ' · Matrix', part: 'tx', source,
    note: 'Each numbered HDMI output mirrors the corresponding ' + link + ' output.',
    ports: [
      ...bank('in', 4), ...bank('out', 4), ...series(4, i => patch('out', protocol, link + ' ' + i, i)),
      ...control('out'), serial(hdbt ? 'DB9' : '3-pin terminal'),
      ...hdbt ? [
        ...control('in'),
        ...series(4, i => port('coax-' + i, 'Digital coax ' + i, 'coax', 'out', '3.5 mm')),
        ...series(4, i => port('balanced-' + i, 'Audio out ' + i, 'balanced', 'out', '5-pin terminal')),
      ] : [],
    ],
  };
  return [matrix, ...Array.from({ length: 4 }, (_, i) => ({
    label: 'Receiver ' + (i + 1) + ' · OREI ' + protocol.toUpperCase(), part: 'rx' + (i + 1), source,
    ports: [patch('in', protocol, link), hdmi('out'), ir('in'), ...hdbt ? [ir('out'), serial(), line('out', '3.5 mm')] : []],
  }))];
}

function binaryMatrix(count: 4 | 8): SignalProfile {
  return {
    label: 'Binary B-660-MTRX-' + count + 'x' + count, source: manuals + (count === 4 ? 'UM_B-660-MTRX-4x4_v1.0.4.2_400424.pdf'
      : 'B-660-MTRX-8x8_v1.0.2-Install-manual.pdf'),
    ports: [
      ...bank('in', count), ...bank('out', count, { arc: 'arc' }),
      ...series(count, i => port('audio-' + i, 'Audio out ' + i, 'analog', 'out', 'RCA L/R')),
      ...count === 8 ? series(2, i => port('balanced-' + (i + 6), 'Balanced out ' + (i + 6), 'balanced', 'out', '5-pin terminal')) : [],
      // Manual 4.2. Only the 4x4 has an IR jack and an RJ45 serial port.
      // Keep the 8x8 IR endpoint for an emitter on the front receiver.
      serial(count === 4 ? 'RJ45' : '3-pin terminal'),
      count === 4 ? ir('in') : port('ir-in', 'Front IR window', 'ir', 'in', 'IR emitter', {
        face: 'front', note: 'Use a stick-on emitter over the front IR window. There is no rear IR jack.',
      }),
    ],
    note: 'Audio outputs can follow the HDMI output or its TV audio return. Confirm the selected routing.',
  };
}

function maxColor(rx: boolean, rack: boolean): SignalProfile {
  const connector = rack || rx ? '3-pin Euroblock' : '3.5 mm';
  return {
    label: 'Just Add Power ' + (rx ? 'MC-RX1' : rack ? 'MC-TX1-RACK' : 'MC-TX1'),
    source: maxcolor + (rack ? '2025/08/MC-TX1_Rack_Spec.pdf' : rx ? '2023/02/jp-mc-rx1-spec.pdf' : '2023/02/jp-mc-tx1-spec.pdf'),
    note: 'AV over IP. Assign the physical LAN cable on the switch and confirm stream routing on the network.',
    ports: Array.from({ length: rack ? 3 : 1 }, (_, index) => {
      const i = index + 1;
      const suffix = rack ? ' ' + i : '';
      return [
        hdmi(rx ? 'out' : 'in', i, (rx ? 'HDMI out' : 'HDMI in') + suffix),
        port('stream-' + i, 'MaxColor stream' + suffix, 'avip', rx ? 'in' : 'out', 'IP', { protocol: 'maxcolor' }),
        port('audio-' + i, 'Stereo out' + suffix, 'analog', 'out', connector),
        port('ir-' + i, 'IR out' + suffix, 'ir', 'out', connector),
        port('serial-' + i, 'RS-232' + suffix, 'serial', 'both', connector),
      ];
    }).flat(),
  };
}

// Only include published US variants. Preserve the distinction between the
// physical display and any external connection box in the installation note.
function samsung(code: string): SignalProfile | undefined {
  const size = code.slice(2).match(/^\d+/)?.[0];
  let slug: string;
  let inputs = 4;
  let hasOptical = true;
  let hasSerial = true;
  let note = 'Check the HDMI jack marked eARC before assigning an audio return.';
  switch (code) {
    case 'UN43M70HAFXZA':
      slug = 'tvs/mini-led-tv/43-inch-mini-led-4k-tv-m70h';
      inputs = 3; hasOptical = false; hasSerial = false;
      break;
    case 'QN65QN70HAFXZA':
      slug = 'tvs/qled-tv/65-inch-neo-qled-4k-qn70h';
      inputs = 3; hasSerial = false;
      break;
    case 'QN100QN80FFXZA':
      slug = 'tvs/neo-qled/100-class-neo-qled-4k-tv-qn80f';
      break;
    case 'QN43Q8FAAFXZA': case 'QN50Q8FAAFXZA': case 'QN55Q8FAAFXZA':
      slug = 'tvs/qled-tv/' + size + '-inch-qled-q8f-4k-tv';
      inputs = 3; hasSerial = false;
      break;
    case 'QN42S90FAEXZA': case 'QN55S90FAFXZA': case 'QN65S90FAFXZA':
    case 'QN83S90FAEXZA': case 'QN83S85FAEXZA':
      slug = 'tvs/oled-tv/' + size + '-class-oled-tv' + code.slice(4, 8).toLowerCase();
      break;
    case 'QN65S95FAFXZA': case 'QN83S95FAEXZA':
      slug = 'tvs/oled-tv/' + size + '-class-oled-tv-s95f';
      hasOptical = hasSerial = code === 'QN83S95FAEXZA';
      break;
    case 'QN100QN80HFXZA':
      slug = 'tvs/qled-tv/100-inch-neo-qled-4k-tv-qn80h';
      break;
    case 'QN55S85HAEXZA': case 'QN65S85HAEXZA': case 'QN83S85HAEXZA':
    case 'QN65S90HAEXZA': case 'QN77S90HAEXZA': case 'QN83S90HAEXZA':
    case 'QN55S95HAFXZA': case 'QN65S95HAFXZA': case 'QN77S95HAFXZA': case 'QN83S95HAEXZA':
      slug = 'tvs/oled-tv/' + size + '-inch-oled-4k-tv-' + code.slice(4, 8).toLowerCase();
      hasSerial = code !== 'QN65S90HAEXZA';
      break;
    case 'QN55LST7DAFXZA': case 'QN75LST7DAFXZA':
      slug = 'lifestyle-tvs/the-terrace/' + size + '-class-the-terrace-partial-sun-samsung-neo-qled-4k-lst7d';
      inputs = 3;
      break;
    case 'QN43LS03FAFXZA': case 'QN55LS03FAFXZA': case 'QN65LS03FAFXZA':
    case 'QN65LS03HEFXZA': case 'QN85LS03HEFXZA':
      slug = 'lifestyle-tvs/the-frame/' + size + '-inch-the-frame-qled-4k-tv-' + code.slice(4, 10).toLowerCase();
      hasSerial = code !== 'QN43LS03FAFXZA';
      note = 'Check the connection box and panel labels. ' + note;
      break;
    case 'QN65LS03FWFXZA': case 'QN75LS03FWFXZA': case 'QN85LS03FWFXZA':
    case 'QN55LS03HWFXZA': case 'QN65LS03HWFXZA': case 'QN75LS03HWFXZA':
      slug = 'lifestyle-tvs/the-frame/' + size + '-inch-' + (code.includes('LS03FW') ? 'class-' : '') +
        'the-frame-pro-neo-qled-4k-tv-' + code.slice(4, 10).toLowerCase();
      inputs = 5;
      hasSerial = code === 'QN75LS03FWFXZA' || code === 'QN55LS03HWFXZA' || code === 'QN75LS03HWFXZA';
      note = 'Check the Wireless One Connect box and TV for the numbered jacks. ' + note;
      break;
    default: return;
  }
  return {
    label: 'Samsung TV ' + code, source: 'https://www.samsung.com/us/' + slug + '-sku-' + code.toLowerCase() + '/', note,
    ports: [
      ...series(inputs, i => hdmi('in', i, 'HDMI ' + i)), ...hasOptical ? [optical('out')] : [],
      ...hasSerial ? [port('serial', 'Ex-Link', 'serial', 'both', 'RS-232C')] : [],
    ],
  };
}

const key = (value: string) => (value ?? '').toUpperCase().replace(/[\s\u2010-\u2013/_-]+/g, '');

// Allow the descriptive model titles used on proposal lines when the SKU is
// missing. Never infer hardware from a broad category or an accessory title.
const aliases = new Map<string, string>([
  ['360 Series 4K HDR Economy Extender with IR', 'B-360-1CAT-30'],
  ['540 Slim 4K Ultra HD HDBaseT Extender', 'B-540-EXT-70-SLIM'],
  ['660 Series 4K HDR HDMI Matrix Switcher - 4x4', 'B-660-MTRX-4x4'],
  ['660 Series 4K HDR HDMI Matrix Switcher - 8x8', 'B-660-MTRX-8x8'],
  ['18Gbps 4x2 Auto Switching HDMI Matrix Switcher', 'AC-MX-42'],
  ['100M Uncompressed Audio Extender', 'AC-AEX-KIT'],
  ['eARC & SPDIF Audio only HDMI Extender Balun', 'eARC-EX330-K'],
  ['eARC/ARC HDMI to Optical/Coaxial Audio Extractor', 'DA41'],
  ['4K HDMI & USB-C Extender with Wall Plate', 'UHD-WPE165-K'],
  ['TV 4K 128 GB (Wi-Fi and Ethernet)', 'A2843'],
  ['TV 4K Wi-Fi + Ethernet with 128GB storage', 'A2843'],
  ['TV 4K (1st generation)', 'A1842'],
  ['TV 4K (1st Gen)', 'A1842'],
  ['MN893LL/A', 'A2843'],
  ['65 inch Class OLED S90H 4K Samsung Vision AI Smart TV (2026)', 'QN65S90HAEXZA'],
  ['77 Inch Class OLED S90H 4K Samsung Vision AI Smart TV (2026)', 'QN77S90HAEXZA'],
  ['83 Inch Class OLED S90H 4K Vision AI Smart TV (2026)', 'QN83S90HAEXZA'],
  ['65" Class The Frame LS03HE 4K Vision AI Smart TV', 'QN65LS03HEFXZA'],
  ['85" Class The Frame 4K Vision AI Smart TV (2026)', 'QN85LS03HEFXZA'],
  ['198957269882', 'QN55S85HAEXZA'],
  ['198957275777', 'QN55LS03HWFXZA'],
  ['683615347472', 'MC-RX1'],
  ['683615347489', 'MC-TX1'],
].map(([alias, code]) => [key(alias), key(code)]));

function match(brand: string, code: string): SignalProfile[] {
  if (brand === 'SAMSUNG') {
    const profile = samsung(code);
    return profile ? [profile] : [];
  }
  if ((brand === 'LG' || brand === 'LGELECTRONICS') && (code === 'OLED65C6PUA' || code === 'OLED65C4PUA' || code === 'OLED77C5PUA')) {
    return [{
      label: 'LG TV ' + code, source: 'https://www.lg.com/us/tvs/lg-' + code.toLowerCase() + '-oled-4k-tv',
      ports: [
        ...series(4, i => i === 2 ? hdmi('in', i, 'HDMI 2 · eARC', { arc: 'earc' }) : hdmi('in', i, 'HDMI ' + i)),
        optical('out'), port('rf', 'Antenna / cable', 'antenna', 'in', 'F-type'),
      ],
    }];
  }
  if (brand === 'BINARY') {
    switch (code) {
      case 'B3601CAT30':
        return extender('b-360-1cat-30', manuals + 'B-360-1CAT-30%29_V1.0.5-Manual.pdf#page=7',
          'UTP', [hdmi('in'), ir('out')], [hdmi('out'), ir('in')]);
      case 'B540EXT70SLIM': case 'B660EXT44440': {
        const slim = code === 'B540EXT70SLIM';
        const ref = slim ? 'B-540-EXT-70-SLIM_Manual.pdf#page=5' : 'B-660-EXT-444-40%28UM_EX0101-N617%26N618-S00%29_V1.0.8.pdf#page=7';
        const chassis = (flow: Flow) => [hdmi(flow), ir('in'), ir('out'), serial(slim ? '3-pin terminal' : 'RJ45')];
        return extender(slim ? 'b-540-ext-70-slim' : 'b-660-ext-444-40', manuals + ref, 'HDBaseT', chassis('in'), chassis('out'));
      }
      case 'B660MTRX4X4': return [binaryMatrix(4)];
      case 'B660MTRX8X8': return [binaryMatrix(8)];
      case 'B260HDMI2A': return [{
        label: 'Binary B-260-HDMI-2A', source: manuals + 'B-260-HDMI-2A_Manual.pdf#page=7',
        ports: [{ ...hdmi('in'), face: 'front' }, { ...hdmi('out'), face: 'rear' },
          { ...optical('out'), face: 'rear' }, { ...line('out'), face: 'rear' }],
      }];
    }
  }
  if (brand === 'OREI') {
    switch (code) {
      case 'UHD44EXB400RK': return oreiMatrix(true);
      case 'UHD48EX230K': return oreiMatrix(false);
      case 'UHDEXB400RK':
        return extender('uhd-exb400r-k', 'https://support.orei.com/hc/en-us/articles/42251646133527-UHD-EXB400R-K-Overview-and-Use-Cases', 'HDBT',
          [hdmi('in'), hdmi('out', 1, 'HDMI out · Local loop'), ir('in'), ir('out'), serial('Phoenix')],
          [hdmi('out'), line('out', '3.5 mm stereo'), ir('in'), ir('out'), serial('Phoenix')]);
      case 'UHDWPE165K':
        return extender('uhd-wpe165-k', orei + '4k-hdmi-usb-c-extender-over-single-cat6-cat7-cable-wall-plate-transmitter-4k-60hz-ultrahd-with-hdr-ir-control-up-to-165-ft', 'CAT',
          [{ ...hdmi('in'), face: 'front' }, port('usb-video', 'USB-C video in', 'usb', 'in', 'USB-C', { face: 'front', protocol: 'dp-alt-mode' })],
          [hdmi('out'), ir('in')]);
      case 'EARCEX330K':
        return extender('earc-ex330-k', orei + 'hdmi-arc-s-pdif-audio-extender-up-to-100m-using-cat-6-7-earc-ex330-k', 'Audio CAT',
          [optical('in'), returnOnly('out')], [optical('out'), { ...returnOnly('in'), protocol: 'return-tv' }], true);
      case 'DA41': return [{
        label: 'OREI DA41', source: orei + 'hdmi-earc-arc-to-digital-audio-converter-dts-5-1-da41',
        ports: [returnOnly('out'), optical('out'), coax('out')],
      }];
    }
  }
  if (brand === 'AVPROEDGE' || brand === 'AVPRO' || brand === 'AVPROGLOBAL') {
    switch (code) {
      case 'ACMX42': return [{
        label: 'AVPro Edge AC-MX-42', source: avpro + 'ac-mx-42',
        ports: [...bank('in', 4), ...bank('out', 2), optical('out'), line('out'), serial()],
      }];
      case 'ACMV41': return [{
        label: 'AVPro Edge AC-MV-41', source: avpro + 'ac-mv-41',
        ports: [
          ...bank('in', 4), hdmi('out', 1, 'Multiview out'),
          ...series(4, i => port('loop-' + i, 'HDMI loop ' + i, 'hdmi', 'out', 'HDMI')),
          // The first bank and the multiview output retain the original
          // unnumbered port IDs so existing cable assignments still resolve.
          ...series(4, i => port(i === 1 ? 'audio-in' : 'audio-in-' + i, 'Audio in ' + i, 'analog', 'in', 'RCA L/R')),
          ...series(4, i => port('audio-loop-' + i, 'Audio out ' + i, 'balanced', 'out', '5-pin terminal')),
          port('audio-out', 'Multiview audio out', 'balanced', 'out', '5-pin terminal'), optical('out'), serial(),
        ],
      }];
      case 'ACAEXKIT': {
        const audio = (flow: Flow) => [optical(flow), coax(flow), port('audio-' + flow, 'Analog ' + flow, 'analog', flow)];
        return extender('ac-aex-kit', avpro + 'ac-aex-kit', 'Audio CAT', audio('in'), audio('out'), true);
      }
    }
  }
  if (brand === 'JUSTADDPOWER' || brand === 'JAP') {
    if (code === 'MCRX1' || code === 'MCTX1RACK' || code === 'MCTX1')
      return [maxColor(code === 'MCRX1', code === 'MCTX1RACK')];
  }
  if (brand === 'APPLE' && ['A1842', 'A2169', 'A2737', 'A2843'].includes(code)) {
    // Ethernet and HDMI swap positions on the third-generation Ethernet model.
    const page = code === 'A1842' ? '111929' : code === 'A2169' ? '111922' : '111839';
    return [{ label: 'Apple TV 4K', source: 'https://support.apple.com/en-us/' + page,
      ports: [hdmi('out')], note: code === 'A2737' ? 'A2737 · Wi-Fi only' : code }];
  }
  if (brand === 'BARCO' && code === 'CLICKSHAREC10')
    return [{
      label: 'Barco ClickShare C-10', source: 'https://www.barco.com/en/product/clickshare-c-10',
      note: 'Check the generation before using USB-C for video. Only Gen 2 supports DisplayPort over USB-C.',
      ports: [
        hdmi('out', 1, 'HDMI out', { face: 'rear' }),
        port('usb-a', 'USB-A', 'usb', 'out', 'USB-A', { face: 'front' }),
        port('usb-c', 'USB-C', 'usb', 'out', 'USB-C', { face: 'front' }),
      ],
    }];
  if (brand === 'PANASONIC' && code === 'DPUB820K')
    return [{
      label: 'Panasonic DP-UB820-K', source: 'https://help.na.panasonic.com/wp-content/uploads/2023/02/DPUB820_TQBS0255_4_ENG.pdf#page=9',
      ports: [hdmi('out', 1, 'HDMI video'), hdmi('out', 2, 'HDMI audio only', { protocol: 'audio-only' }), optical('out'), line('out'),
        port('usb-front', 'Front USB', 'usb', 'out', 'USB-A 2.0', { face: 'front' }),
        port('usb-rear', 'Rear USB', 'usb', 'out', 'USB-A 3.0', { face: 'rear' })],
    }];
  if (brand === 'SONY' && code === 'UBPX700U')
    return [{
      label: 'Sony UBP-X700/U', source: 'https://www.sony.com/electronics/support/res/manuals/5045/33f93cdc6f99772031d6f8b2f8c6e208/50458691M.pdf#page=8',
      ports: [hdmi('out', 1, 'HDMI 1 · A/V'), hdmi('out', 2, 'HDMI 2 · audio only', { protocol: 'audio-only' }),
        coax('out'), port('usb-front', 'Front USB', 'usb', 'out', 'USB-A', { face: 'front' })],
    }];
  return [];
}

export function videoProfiles(item: SignalIdentity): SignalProfile[] {
  const brand = key(item.brand);
  if (!brand) return [];
  for (const input of [item.sku, item.model, item.name]) {
    const id = key(input);
    if (!id) continue;
    for (const candidate of id.startsWith(brand) ? [id, id.slice(brand.length)] : [id]) {
      const selected = match(brand, aliases.get(candidate) ?? candidate);
      if (selected.length) return selected;
    }
  }
  return [];
}
