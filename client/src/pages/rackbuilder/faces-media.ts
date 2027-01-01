import type { SignalUnit } from '@shared/signal-types';
import { socket, type Socket, type TerminalLayout } from './terminal-parts';

function rear(width: number, height: number, sockets: Socket[]): TerminalLayout {
  return { width, height, sockets, name: 'Rear panel' };
}

// Sonos user guide, Port and Connect:Amp connector drawings (PDF pp. 77, 83).
function port(): TerminalLayout {
  return rear(555, 188, [
    socket('rj45', 139, 49, 82, 78, 'LAN'),
    socket('rj45', 231, 49, 82, 78, 'LAN'),
    socket('ir', 323, 49, 88, 78, '12V', 'trigger-out', 'trigger'),
    socket('dc', 48, 137, 79, 82, 'POWER'),
    socket('line', 185, 137, 178, 82, 'IN', 'line-in', 'analog'),
    socket('line', 369, 137, 178, 82, 'OUT', 'line-out', 'analog'),
    socket('coax', 504, 137, 84, 82, 'DIGITAL', 'digital', 'coax'),
  ]);
}

function connectAmp(): TerminalLayout {
  return rear(514, 208, [
    socket('rj45', 64, 53, 86, 86, 'LAN'),
    socket('rj45', 153, 53, 86, 86, 'LAN'),
    socket('line', 266, 53, 130, 86, 'IN', 'line-in', 'analog'),
    socket('coax', 373, 53, 78, 86, 'SUB', 'sub', 'sub'),
    socket('posts-rev', 111, 152, 174, 96, 'RIGHT', 'right', 'speaker'),
    socket('posts-rev', 296, 152, 174, 96, 'LEFT', 'left', 'speaker'),
    socket('ac-pair-h', 451, 152, 79, 93, 'AC'),
  ]);
}

// HEOS Link and Amp HS2, Back panel. The Link has R then L horizontally.
// The Amp's two speaker channels both run positive to negative.
function linkHS2(): TerminalLayout {
  return rear(643, 222, [
    socket('ir', 133, 56, 64, 87, 'IR OUT', 'ir-out', 'ir'),
    socket('ir', 201, 56, 66, 87, '12V', 'trigger', 'trigger'),
    socket('coax', 277, 56, 82, 87, 'COAX', 'coax-out', 'coax'),
    socket('optical', 365, 56, 87, 87, 'OPT OUT', 'optical-out', 'optical'),
    socket('optical', 455, 56, 86, 87, 'OPT IN', 'optical-in', 'optical'),
    socket('usb-v', 530, 56, 60, 96, 'USB', 'usb', 'usb'),
    socket('rj45', 599, 56, 74, 87, 'LAN'),
    socket('ac-pair-h', 78, 161, 79, 92, 'AC'),
    socket('line-rev', 235, 161, 169, 96, 'PRE OUT', 'pre-out', 'analog'),
    socket('coax', 365, 161, 87, 96, 'SUB', 'sub-out', 'sub'),
    socket('line-rev', 493, 161, 164, 96, 'LINE IN', 'line-in', 'analog'),
    socket('ir', 604, 174, 54, 72, 'AUX', 'aux-in', 'analog'),
  ]);
}

function ampHS2(): TerminalLayout {
  return rear(541, 200, [
    socket('ac-pair', 40, 96, 67, 103, 'AC'),
    socket('posts', 137, 140, 120, 106, 'RIGHT', 'right', 'speaker'),
    socket('posts', 260, 140, 120, 106, 'LEFT', 'left', 'speaker'),
    socket('coax', 355, 156, 66, 74, 'SUB', 'sub', 'sub'),
    socket('stereo', 415, 145, 49, 90, 'LINE IN', 'line-in', 'analog'),
    socket('ir', 470, 162, 58, 62, 'AUX', 'aux', 'analog'),
    socket('optical', 408, 49, 60, 74, 'OPT IN', 'optical', 'optical'),
    socket('usb-v', 457, 49, 35, 82, 'USB', 'usb', 'usb'),
    socket('rj45', 506, 49, 58, 74, 'LAN'),
  ]);
}

// B100S manual pp. 5–8 and quick setup guide show a single 4-pin control
// block, with IR on the left and the +12 V trigger input on the right.
function b100s(): TerminalLayout {
  return rear(641, 211, [
    socket('rj45', 60, 77, 88, 82, 'LAN'),
    socket('usb-a', 60, 162, 88, 75, 'USB', 'usb', 'usb'),
    socket('coax', 150, 56, 81, 84, 'COAX', 'coax-out', 'coax'),
    socket('optical', 150, 152, 81, 87, 'OPT', 'optical-out', 'optical'),
    socket('block6', 269, 63, 138, 91, 'MIC / LINE IN', 'line-in', 'balanced'),
    socket('input', 386, 63, 89, 91, 'SUB', 'sub-out', 'sub'),
    socket('block6', 505, 63, 138, 91, 'LINE OUT', 'line-out', 'balanced'),
    socket('output', 398, 159, 58, 77, 'IR IN', 'ir-in', 'ir'),
    socket('output', 458, 159, 58, 77, '12V IN', 'trigger-in', 'trigger'),
    socket('ac-pair-h', 562, 159, 70, 77, 'AC'),
  ]);
}

// Autonomic MA4 and M3 spec sheets, p. 2. Keep each signal and its return
// together within the shared terminal block. Use the embossed labels.
function presets(start: number, y: number): Socket[] {
  return [1, 2, 3, 4].map((n, i) =>
    socket('phoenix', start + i * 39, y, 38, 46, 'IN ' + n, 'preset-' + n, 'trigger'));
}

function ma4(): TerminalLayout {
  const sockets = [
    socket('rj45', 84, 43, 62, 52, 'LAN'),
    socket('usb-a', 84, 89, 61, 34, 'USB'),
    socket('stereo', 229, 68, 46, 84, 'A1', 'in1', 'analog'),
    socket('stereo', 278, 68, 46, 84, 'A2', 'in2', 'analog'),
    socket('coax', 332, 80, 56, 60, 'COAX 1', 'coax1', 'coax'),
    socket('coax', 390, 80, 56, 60, 'COAX 2', 'coax2', 'coax'),
    socket('stereo', 495, 68, 50, 84, 'PRE 5', 'pre', 'analog'),
    ...presets(29, 164),
    ...Array.from('ABCDEF', (letter, i) => socket('phoenix', 204 + i * 39 + (i > 2 ? 22 : 0),
      164, 38, 46, 'OUT ' + letter, 'trigger-' + letter, 'trigger')),
  ];
  for (let i = 0; i < 4; i++) {
    const zone = 'zone' + (i + 1);
    for (const side of ['L', 'R']) {
      sockets.push(socket('phoenix', 477 + i * 98 + (side === 'R' ? 43 : 0), 164, 42, 56,
        String(i + 1) + side, zone + side, 'speaker', [zone + 'B']));
    }
  }
  sockets.push(socket('ac-three', 891, 150, 83, 85, 'AC'));
  return rear(944, 208, sockets);
}

function m3(): TerminalLayout {
  const sockets = [
    socket('rj45', 58, 35, 59, 54, 'LAN'),
    socket('usb-a', 58, 88, 59, 42, 'USB'),
    ...Array.from('ABC', (letter, i) => socket('phoenix', 133 + i * 39, 33,
      38, 46, 'OUT ' + letter, 'trigger-' + (i + 1), 'trigger')),
    ...presets(109, 88),
    socket('hdmi', 294, 87, 92, 54, 'HDMI', 'hdmi-out', 'hdmi'),
  ];
  for (const [i, letter] of Array.from('ABC').entries()) {
    const x = 371 + i * 105;
    sockets.push(
      socket('stereo', x, 61, 48, 98, 'LINE ' + letter, 'line-' + letter, 'analog'),
      socket('coax', x + 50, 33, 48, 49, 'COAX ' + letter, 'coax-' + letter, 'coax'),
      socket('optical', x + 50, 89, 48, 49, 'OPT ' + letter, 'optical-' + letter, 'optical'),
    );
  }
  sockets.push(
    socket('stereo', 760, 61, 54, 98, 'A1 IN', 'analog-in', 'analog'),
    socket('coax', 820, 83, 58, 60, 'COAX IN', 'coax-in', 'coax'),
    socket('ac-three', 949, 61, 91, 89, 'AC'),
  );
  return rear(1012, 123, sockets);
}

// MMS-1e rear panel, eSeries manual p. 6. The two USB-A sockets share
// one logical USB DAC role, with no dedicated jack specified.
function mms1e(): TerminalLayout {
  return rear(599, 141, [
    socket('usb-stack', 94, 71, 88, 108, 'USB', 'usb-dac', 'usb'),
    socket('line', 217, 71, 142, 99, 'ANALOG', 'line-out', 'analog'),
    socket('coax', 326, 71, 70, 99, 'COAX', 'coax-out', 'coax'),
    socket('hdmi', 414, 82, 101, 77, 'HDMI', 'hdmi-out', 'hdmi'),
    socket('rj45', 501, 72, 69, 90, 'LAN'),
    socket('dc', 563, 82, 51, 77, 'POWER'),
  ]);
}

// Marantz North American manuals pp. 24, 29–32. The USB media socket
// behind the front door is separate from the power-only USB on the back.
function marantz(av20: boolean): TerminalLayout {
  const sockets: Socket[] = [
    socket('coax', 38, 44, 34, 64, 'COAX 1', 'coax-1', 'coax'),
    socket('coax', 75, 44, 34, 64, 'COAX 2', 'coax-2', 'coax'),
    socket('optical', 112, 44, 37, 64, 'OPT 1', 'optical-1', 'optical'),
    socket('optical', 152, 44, 39, 64, 'OPT 2', 'optical-2', 'optical'),
    socket('rj45', 194, 44, 41, 64, 'LAN'),
    ...Array.from({length:7}, (_, i) => socket('hdmi', 243 + i * 51, 44, 50, 64,
      'IN ' + (i + 1), 'hdmi-in-' + (i + 1), 'hdmi')),
    socket('hdmi', 600, 44, 50, 64, 'ZONE 2', 'hdmi-zone-2', 'hdmi'),
    socket('hdmi', 651, 44, 50, 64, 'TV 1 eARC', 'hdmi-out-1', 'hdmi'),
    socket('hdmi', 702, 44, 50, 64, 'TV 2', 'hdmi-out-2', 'hdmi'),
    socket('coax', 751, 44, 39, 64, 'VIDEO 1', 'composite-1', 'video'),
    socket('coax', 792, 44, 39, 64, 'VIDEO 2', 'composite-2', 'video'),
    socket('component', 855, 44, 83, 64, 'COMPONENT', 'component', 'video'),
    socket('iec-2-v', 872, 173, 62, 97, 'AC'),
    socket('usb-a', 956, 203, 82, 74, 'FRONT USB', 'usb-media', 'usb'),
  ];

  const y = av20 ? 109 : 242;
  const triggerX = av20 ? 216 : 142;
  const busX = av20 ? 318 : 260;
  sockets.push(
    socket('usb-a', av20 ? 155 : 124, av20 ? 109 : 160, 62, 48, 'POWER'),
    ...[1, 2, 3].map((n, i) => socket('ir', triggerX + 30 * i, y, 29, 51, 'DC ' + n, 'trigger-' + n, 'trigger')),
    socket('ir', busX, y, 41, 51, 'IR IN', 'flasher', 'ir'),
    socket('ir', busX + 35, y, 27, 51, 'AMP 1'),
    socket('ir', busX + 64, y, 27, 51, 'AMP 2'),
    socket('coax', busX + 98, y, 38, 51, 'RC IN', 'remote-in', 'other'),
    socket('coax', busX + 138, y, 38, 51, 'RC OUT', 'remote-out', 'other'),
    socket('db9', busX + 198, y, 72, 51, 'RS-232C', 'serial', 'serial'),
  );

  const lineX = av20 ? 305 : 199;
  const lineY = av20 ? 185 : 141;
  const inputs = av20 ? 6 : 5;
  sockets.push(
    socket('stereo', 49, lineY, 50, 92, 'PHONO', 'phono', 'analog'),
    ...Array.from({length:inputs}, (_, i) => socket('stereo', lineX + 32 * i, lineY,
      31, 92, 'IN ' + (i + 1), 'line-' + (i + 1), 'analog')),
    ...[2, 3].map((n, i) => socket('stereo', lineX + 32 * (inputs + i), lineY,
      31, 92, 'ZONE ' + n, 'zone-' + n, 'analog')),
  );
  if (av20) sockets.push(socket('xlr-pair', 174, lineY, 117, 91, 'R    XLR IN    L', 'xlr-in', 'balanced'));

  // Physical order is right then left across the XLR bank. The AV 20
  // repeats it directly above in RCA, while AV 30 stacks L over R.
  const channels = [
    ['front', 'F'], ['center', 'C'], ['surround', 'S'], ['surround-back', 'SB'],
    ['height-1', 'H1'], ['height-2', 'H2'], ['height-3', 'H3'], ['height-4-front-wide', 'H4/FW'],
  ];
  let column = 0;
  for (const [i, [channel, tag]] of channels.slice(0, av20 ? 8 : 6).entries()) {
    for (const side of channel === 'center' ? [''] : ['right', 'left']) {
      const suffix = channel + (side ? '-' + side : '');
      const text = tag + (side[0]?.toUpperCase() ?? '');
      const x = av20 ? 114 + 49 * column : 67 + 57 * column;
      sockets.push(
        socket('coax', av20 ? x : 425 + i * 36, av20 ? 268 : side === 'right' ? 169 : 113,
          av20 ? 48 : 35, av20 ? 68 : 53, text, 'pre-' + suffix, 'analog'),
        socket('xlr-m', x, 341, av20 ? 48 : 56, 74, text, 'xlr-' + suffix, 'balanced'),
      );
      column++;
    }
  }
  for (let i = 0; i < 4; i++) {
    const n = i + 1;
    const x = 580 + i * 49;
    sockets.push(
      socket('coax', av20 ? x : 641 + (i % 2) * 36, av20 ? 109 : i < 2 ? 113 : 169,
        av20 ? 48 : 35, 53, 'SUB ' + n, 'sub-' + n, 'sub'),
      socket('xlr-m', av20 ? x : 694 + i * 57, av20 ? 185 : 341,
        av20 ? 48 : 56, 74, 'SUB ' + n, 'sub-xlr-' + n, 'sub'),
    );
  }
  return { ...rear(1009, 393, sockets), split: 905, name: 'Rear panel and front USB' };
}

export function mediaFace(unit: SignalUnit): TerminalLayout | undefined {
  switch (unit.label) {
    case 'Sonos Port': return port();
    case 'Sonos Connect:Amp': return connectAmp();
    case 'Marantz AV 20': return marantz(true);
    case 'Marantz AV 30': return marantz(false);
    case 'Denon HEOS Link HS2': return linkHS2();
    case 'HEOS Amp HS2': return ampHS2();
    case 'Autonomic MA4': return ma4();
    case 'Autonomic M3': return m3();
    case 'Autonomic MMS-1e': return mms1e();
    case 'Bluesound Professional B100S': return b100s();
  }
}
