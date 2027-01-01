import type { SignalUnit } from '@shared/signal-types';
import { socket, type Socket, type TerminalLayout } from './terminal-parts';

// Coordinates follow the manufacturer drawings from the installer’s viewpoint.
// With no confirmed chassis (e.g. an X1 service description) the target is
// explicitly a connector key. Never infer a location from the port list.
function hdmiGuide(id: string): TerminalLayout {
  return { name: 'Connector guide · positions unverified', width: 470, height: 82, // design-exception: Connector key viewBox.
    sockets: [socket('hdmi', 235, 41, 134, 78, 'HDMI OUT', id, 'hdmi')] };
}

function apple(unit: SignalUnit): TerminalLayout {
  // A1842 and A2169 use the center socket. The A2843 puts HDMI on the
  // right. Earlier saved profiles used one link for every generation.
  const old = unit.note === 'A1842' || unit.note === 'A2169';
  if (!old && unit.note !== 'A2843') return hdmiGuide('hdmi-out-1');
  return { name: 'Rear panel', width: 510, height: 148, sockets: [ // design-exception: Apple port drawing coordinates.
    socket('ac-pair-h', 130, old ? 95 : 78, 110, 102, 'AC'),
    socket('hdmi', old ? 255 : 380, old ? 95 : 78, 120, 104, 'HDMI', 'hdmi-out-1', 'hdmi'),
    socket('rj45', old ? 371 : 255, old ? 85 : 76, 106, 106, 'LAN'),
  ] };
}

function poeBank(x: number): Socket[] {
  // All three recorders have odd camera numbers above even ones.
  return Array.from({ length: 8 }, (_, i) =>
    socket('rj45', x + Math.floor(i / 2) * 72, i % 2 ? 115 : 44, 70, 68, String(i + 1)));
}

function audioPair(x: number): Socket[] {
  return [socket('coax', x, 44, 68, 68, 'OUT', 'audio-out', 'analog'),
    socket('coax', x, 115, 68, 68, 'IN', 'audio-in', 'analog')];
}

// Luma 221 Series 8-channel rear drawing. The two rows have separate
// odd/even alarm numbers. Each output represents a COM/NO pair.
function luma(): TerminalLayout {
  const alarms: Socket[] = [];
  for (let i = 0; i < 8; i++) {
    const y = i % 2 ? 115 : 44;
    if (i < 4) alarms.push(socket('output', 382 + Math.floor(i / 2) * 66, y, 64, 66,
      'OUT ' + (i + 1), 'alarm-out-' + (i + 1), 'relay'));
    alarms.push(socket('pin', 538 + Math.floor(i / 2) * 44, y, 42, 66,
      'IN ' + (i + 1), 'alarm-in-' + (i + 1), 'contact'));
  }
  return { name: 'Rear panel', width: 1480, height: 160, sockets: [ // design-exception: Luma rear panel drawing coordinates.
    socket('vent', 106, 80, 184, 132),
    socket('dc', 242, 110, 72, 78, 'DC'),
    socket('output', 315, 44, 64, 66, 'B A'), socket('output', 315, 115, 64, 66, 'Z Y'),
    ...alarms, socket('pin', 498, 44, 34, 66, 'GND'), socket('pin', 498, 115, 34, 66, 'GND'),
    ...poeBank(738), ...audioPair(1032),
    socket('hdmi', 1120, 108, 94, 80, 'HDMI', 'hdmi-out', 'hdmi'),
    socket('vga', 1222, 108, 104, 80, 'VGA', 'vga', 'video'),
    socket('usb-v', 1308, 101, 62, 104, 'USB 3', 'usb-rear-1', 'usb'),
    socket('usb-v', 1372, 101, 62, 104, 'USB', 'usb-rear-2', 'usb'),
    socket('rj45', 1440, 108, 70, 80, 'LAN'),
  ] };
}

function icRealtime(mx: boolean): TerminalLayout {
  // IC Realtime data sheets page 4. The MX table on page 2 confirms
  // serial interfaces but the rear drawing does not identify their pins.
  // Keep the serial and alarm guide distinct from the physical jacks.
  const sockets: Socket[] = [
    ...mx ? [socket('iec-v', 70, 80, 104, 128, 'AC'), socket('fan', 200, 80, 150, 140)]
      : [socket('dc', 195, 102, 90, 88, 'DC')],
    ...poeBank(321), socket('rj45', 626, 108, 95, 84, 'LAN'),
    socket('vga', 738, 108, 118, 84, 'VGA', 'vga', 'video'),
    ...audioPair(836), socket('hdmi', 930, 108, 110, 84, 'HDMI', 'hdmi-out', 'hdmi'),
    socket('usb-a', 1034, 108, 94, 84, 'REAR USB', 'usb-rear', 'usb'),
  ];
  if (mx) {
    for (let i = 0; i < 4; i++) sockets.push(socket('pin', 1129 + i * 42, 47, 40, 72, 'IN ' + (i + 1), 'alarm-in-' + (i + 1), 'contact'));
    sockets.push(socket('phoenix', 1330, 47, 92, 72, 'OUT 1', 'alarm-out-1', 'relay'),
      socket('phoenix', 1425, 47, 92, 72, 'OUT 2', 'alarm-out-2', 'relay'),
      socket('serial', 1170, 119, 114, 70, 'RS-232', 'rs232', 'serial'),
      socket('serial', 1292, 119, 122, 70, '485 HALF', 'rs485-half', 'serial'),
      socket('block4', 1416, 119, 122, 70, '485 FULL', 'rs485-full', 'serial'));
  }
  const split = mx ? 1512 : 1136;
  sockets.push(socket('usb-a', split + 85, 95, 135, 108, 'FRONT USB', 'usb-front', 'usb'));
  return { name: mx ? 'Connector guide · alarm and serial positions unverified' : 'Rear panel and front USB',
    width: split + 170, height: 160, split, sockets }; // design-exception: IC Realtime rear and separate front USB coordinates.
}

function fios(mini: boolean): TerminalLayout {
  // Verizon 4100 setup guide, pp. 5–6. The Mini A/V cable takes one
  // adapter jack. The main unit breaks this out as yellow / white / red.
  return { name: 'Rear panel', width: 850, height: 120, sockets: mini ? [ // design-exception: Fios television receiver rear drawing.
    socket('coax', 174, 60, 95, 90, 'COAX IN', 'coax-in', 'other'),
    socket('rj45', 302, 60, 114, 90, 'LAN'), socket('ir', 400, 60, 74, 90, 'IR'),
    socket('hdmi', 496, 60, 108, 90, 'HDMI', 'hdmi-out', 'hdmi'),
    socket('ir', 594, 60, 78, 90, 'A/V', 'composite', 'video'),
    socket('usb-a', 682, 60, 92, 90, 'USB'), socket('dc', 778, 60, 86, 90, 'DC'),
  ] : [
    socket('coax', 98, 60, 88, 90, 'COAX IN', 'coax-in', 'other'),
    socket('composite', 225, 60, 164, 104, 'VIDEO + L/R', 'composite', 'video'),
    socket('optical', 351, 60, 82, 90, 'OPTICAL', 'optical-out', 'optical'),
    socket('hdmi', 448, 60, 106, 90, 'HDMI', 'hdmi-out', 'hdmi'),
    socket('usb-a', 545, 60, 82, 90, 'USB'), socket('rj45', 637, 60, 96, 90, 'LAN'),
    socket('ir', 723, 60, 70, 90, 'IR'), socket('dc', 795, 60, 70, 90, 'DC'),
  ] };
}

export function playersFace(unit: SignalUnit): TerminalLayout | undefined {
  switch (unit.label) {
    case 'Apple TV 4K': return apple(unit);
    case 'Xfinity X1 TV Box': return hdmiGuide('hdmi-out');
    case 'Luma LUM-221-NVR-8CH-0T':
    case 'Luma LUM-221-NVR-8CH-4T': return luma();
    case 'IC Realtime NVR-EG08POE-1U4K1': return icRealtime(false);
    case 'IC Realtime NVR-MX08POE-1U16MP1': return icRealtime(true);
    case 'Verizon Fios TV One': return fios(false);
    case 'Verizon Fios TV One Mini': return fios(true);
    case 'UniFi UNVR-G2':
      return { name: 'Rear panel', width: 1170, height: 120, sockets: [ // design-exception: UniFi technical drawing coordinates.
        socket('block6', 134, 60, 178, 97, 'DC BACKUP'), socket('rj45', 275, 60, 92, 97, '2.5 GbE'),
        socket('sfp', 372, 60, 98, 97, '10G SFP+'), socket('hdmi', 482, 60, 114, 97, 'HDMI', 'hdmi-out', 'hdmi'),
        ...[620, 750, 880].map(x => socket('fan', x, 60, 128, 112)), socket('iec', 1060, 60, 146, 108, 'AC'),
      ] };
    case 'Panasonic DP-UB820-K':
      // Panasonic p.9. HDMI AUDIO is to the left of VIDEO, and the 2ch
      // FRONT output shares the first L/R pair of the 7.1 channel bank.
      return { name: 'Rear panel and front USB', width: 1300, height: 174, split: 1140, sockets: [ // design-exception: Panasonic drawing coordinates.
        socket('ac-pair-h', 120, 106, 130, 105, 'AC'), socket('fan', 302, 87, 192, 156),
        socket('hdmi', 463, 113, 119, 102, 'AUDIO', 'hdmi-out-2', 'hdmi'),
        socket('hdmi', 588, 113, 119, 102, 'VIDEO', 'hdmi-out-1', 'hdmi'),
        socket('usb-a', 702, 43, 99, 75, 'USB 3', 'usb-rear', 'usb'), socket('rj45', 702, 124, 99, 80, 'LAN'),
        socket('stereo', 793, 84, 75, 122, 'FRONT', 'audio-out', 'analog'),
        ...['SUB / C','BACK','SURR'].map((label, i) => socket('stereo', 858 + i * 65, 84, 52, 90, label)),
        socket('optical', 1072, 106, 115, 104, 'OPTICAL', 'optical-out', 'optical'),
        socket('usb-a', 1220, 90, 126, 114, 'FRONT USB', 'usb-front', 'usb'),
      ] };
    case 'Sony UBP-X700/U':
      return { name: 'Rear panel and front USB', width: 1000, height: 136, split: 850, sockets: [ // design-exception: Sony pp.7–8.
        socket('coax', 84, 77, 102, 100, 'COAX', 'coax-out', 'coax'),
        socket('hdmi', 212, 77, 132, 100, '2 AUDIO', 'hdmi-out-2', 'hdmi'),
        socket('hdmi', 353, 77, 132, 100, '1 A/V', 'hdmi-out-1', 'hdmi'),
        socket('rj45', 491, 77, 112, 100, 'LAN'), socket('dc', 736, 77, 104, 100, 'DC 12V'),
        socket('usb-a', 925, 77, 124, 100, 'FRONT USB', 'usb-front', 'usb'),
      ] };
  }
}
