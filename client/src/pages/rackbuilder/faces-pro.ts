import type { SignalUnit } from '@shared/signal-types';
import { socket, type TerminalLayout, type Socket } from './terminal-parts';

// Rear views read left to right from behind the rack. Coordinates are local to
// each panel. Adjacent channel pairs on the same terminal block are tappable
// independently. A multi-channel speakON uses the channel list for the second pair.
const rear = (width: number, height: number, sockets: Socket[]): TerminalLayout =>
  ({ width, height, sockets, name: 'Rear panel' });

// LEA Professional product rear elevations, CS354 / CS168 / CS168D.
// The four-channel chassis has the output bank BEFORE the input bank.
function lea(count: 4 | 8, dante = false): TerminalLayout {
  const four = count === 4;
  const sockets: Socket[] = [
    socket('iec', 76, 61, 102, 76, 'AC IN'),
    socket('knob', 163, 67, 35, 40),
    socket('input-blue', 208, 75, 46, 47, 'I/O'),
    socket('rj45', 826, 69, 58, 68, 'LAN'),
  ];
  if (four) {
    sockets.push(socket('vent', 567, 18, 794, 23));
  } else {
    sockets.push(socket('vent', 208, 22, 64, 24), socket('vent', 703, 22, 512, 24));
    if (dante) sockets.push(socket('rj45', 880, 69, 44, 68, 'PRI'), socket('rj45', 929, 69, 54, 68, 'SEC'));
  }
  for (let i = 0; i < count; i++) {
    const n = String(i + 1);
    sockets.push(
      socket('output-blue', four ? 266 + 50*i : 468 + 37*i, 73, four ? 48 : 36, four ? 79 : 55,
        'CH' + n, 'out' + n, 'speaker', ['distributed' + n]),
      socket('input-blue', four ? 496 + i*74 : 268 + (i%4)*49, four ? 75 : i < 4 ? 30 : 77,
        four ? 66 : 48, four ? 74 : 46, 'IN' + n, 'in' + n, 'balanced'),
    );
  }
  return rear(990, 118, sockets);
}

// K-array KA02 I DS 3.0 and KA04 DS, page 1. DC inlet and optical jack
// placement differ on the small chassis. Both have four horizontal inputs.
function compact(dc: boolean): TerminalLayout {
  const sockets: Socket[] = [
    socket('rj45', 292, 118, 96, 105, 'LAN'),
    socket('ir', 772, 68, 68, 80, 'AUX', 'aux', 'analog'),
    socket('optical', dc ? 598 : 463, 163, 74, 84, 'OPT', 'optical', 'optical'),
  ];
  for (const x of [116, 201]) for (const y of [111, 148]) sockets.push(socket('usb-a', x, y, 80, 34));
  if (dc) {
    sockets.push(socket('knob', 448, 156, 80, 90, 'POWER'), socket('dc', 523, 158, 62, 88, '24V'));
  } else {
    sockets.push(socket('powercon', 923, 117, 174, 170, 'AC IN'));
  }
  for (let i = 0; i < 4; i++) {
    sockets.push(socket('input', 421 + i*88, 66, 85, 83, 'IN ' + (i+1), 'in' + (i+1), 'balanced'),
      socket('output', (dc ? 716 : 587) + i*52, 165, 51, 78, 'CH' + (i+1), 'out' + (i+1), 'speaker'));
  }
  return rear(1040, 212, sockets);
}

// Original touchscreen KA14 user guide v1.3 p.10. The three right/left
// inputs are summed. The fourth RCA pair is the analog recording output.
function legacy(): TerminalLayout {
  return rear(858, 180, [
    socket('iec-v', 98, 92, 90, 120, 'AC IN'),
    socket('usb-b', 415, 98, 46, 64, 'USB', 'usb', 'usb'),
    socket('xlr', 483, 62, 46, 80, 'IN 1', 'in1', 'balanced'),
    socket('xlr', 529, 62, 46, 80, 'IN 2', 'in2', 'balanced'),
    socket('stereo', 568, 65, 28, 76, '1', 'line1', 'analog'),
    socket('stereo', 596, 65, 28, 76, '2', 'line2', 'analog'),
    socket('stereo', 624, 65, 28, 76, '3', 'line3', 'analog'),
    socket('stereo', 653, 65, 28, 76, 'OUT', 'loop', 'analog'),
    socket('block4', 666, 152, 56, 45, 'RS485', 'rs485', 'serial'),
    socket('speakon', 781, 65, 98, 58, 'A1 / A2', 'out1', 'speaker', ['out2']),
    socket('speakon', 781, 123, 98, 58, 'B1 / B2', 'out3', 'speaker', ['out4']),
  ]);
}

// KA18/28/34/68 datasheets, p.1. The upper output contacts are even,
// the lower ones odd. On KA34 the lower XLR row is link, not inputs 5–8.
function kommander(four: boolean): TerminalLayout {
  const sockets: Socket[] = [
    socket('rj45', 361, 164, 62, 68, 'LAN'),
    socket('powercon', 841, 86, 78, 111, 'AC IN'),
    socket('powercon', 919, 86, 77, 111, 'LINK'),
  ];
  for (const x of [352, 372]) for (const y of [64, 107]) sockets.push(socket('usb-v', x, y, 19, 41));
  for (let i = 0; i < 4; i++) {
    const x = 85 + i*66;
    sockets.push(
      socket('xlr', x, 56, 65, 92, 'IN ' + (i+1), 'in' + (i+1), 'balanced'),
      socket(four ? 'xlr-m' : 'xlr', x, 155, 65, 92, four ? 'LINK ' + (i+1) : 'IN ' + (i+5),
        four ? 'link' + (i+1) : 'in' + (i+5), 'balanced'),
    );
    if (four && i > 1) continue;
    const output = 464 + i*63;
    sockets.push(
      socket('output-v', output, 73, 62, 54, String(i*2+2), 'out' + (i*2+2), 'speaker'),
      socket('output-v', output, 128, 62, 54, String(i*2+1), 'out' + (i*2+1), 'speaker'),
    );
  }
  return rear(1048, 212, sockets);
}

// Crown XLS DriveCore 2 operation manual, p.6. CH2 is on the left of
// both banks. CH1 is the speakON jack used for the bridge connection.
function crown(): TerminalLayout {
  return rear(1370, 272, [
    socket('knob', 104, 99, 61, 70, 'RESET'), socket('iec', 104, 188, 135, 106, 'AC IN'),
    socket('input', 225, 216, 70, 73, 'SLEEP', 'sleep', 'contact'),
    socket('speakon', 307, 189, 91, 143, 'CH2', 'nl4-2', 'speaker'),
    socket('speakon', 400, 189, 92, 143, 'CH1', 'nl4-1', 'speaker', ['bridge']),
    socket('posts-rev', 504, 199, 115, 118, 'CH2', 'out2', 'speaker', ['bridge']),
    socket('posts', 622, 199, 117, 118, 'CH1', 'out1', 'speaker', ['bridge']),
    socket('fan', 836, 138, 272, 244),
    socket('trs', 1004, 220, 58, 90, '2', 'trs2', 'balanced', ['loop2']),
    socket('xlr', 1073, 196, 77, 135, 'CH2', 'in2', 'balanced'),
    socket('rca-white', 1147, 165, 68, 65, '1', 'rca1', 'analog'),
    socket('rca-red', 1147, 234, 68, 66, '2', 'rca2', 'analog'),
    socket('xlr', 1219, 196, 76, 135, 'CH1', 'in1', 'balanced'),
    socket('trs', 1290, 220, 64, 90, '1', 'trs1', 'balanced', ['loop1']),
  ]);
}

// Zero-Ohm Systems 2K-2 manual p.4. Outputs flank the central inputs.
function renegade(): TerminalLayout {
  return rear(790, 114, [
    socket('speakon', 69, 64, 63, 93, 'B2', 'outB2', 'speaker'),
    socket('speakon', 133, 64, 63, 93, 'B1', 'outB', 'speaker'),
    socket('vent', 246, 57, 90, 80),
    socket('speakon', 358, 64, 72, 93, 'IN B', 'inB', 'speaker'),
    socket('speakon', 432, 64, 72, 93, 'IN A', 'inA', 'speaker'),
    socket('vent', 541, 57, 90, 80),
    socket('speakon', 660, 64, 63, 93, 'A2', 'outA2', 'speaker'),
    socket('speakon', 724, 64, 63, 93, 'A1', 'outA', 'speaker'),
  ]);
}

// JBL Commercial CSMA 2120 operation manual, figure 1.4, pp.10–11.
// Upper row reads 4→1 and lower 8→5. Channels 1 and 5 have priority pins.
function jbl(): TerminalLayout {
  const sockets: Socket[] = [socket('iec', 113, 96, 162, 145, 'AC IN')];
  for (let row = 0; row < 2; row++) {
    const y = 54 + row*90;
    const amp = String(row + 1);
    sockets.push(
      socket('block5', 328, y, 129, 84, 'AMP ' + amp, 'out' + amp, 'speaker', ['distributed' + amp]),
      socket('rj45', 450, y, 91, 88, 'CSR ' + amp, 'csr' + amp, 'other'),
      socket('dip', 552, y, 102, 60),
      socket('input', 678, y, 107, 84, 'AUX ' + amp, 'aux' + amp, 'balanced'),
    );
    for (let i = 0; i < 4; i++) {
      const ch = String(4 - i + row*4);
      const x = 800 + i*245;
      if (i === 3) {
        sockets.push(socket('input', x - 19, y, 84, 88, 'IN ' + ch, 'in' + ch, 'balanced'),
          socket('phoenix', x + 54, y, 62, 88, 'PRI ' + ch, 'priority' + ch, 'contact'));
      } else {
        sockets.push(socket('input', x, y, 100, 88, 'IN ' + ch, 'in' + ch, 'balanced'));
      }
      if (i < 3) sockets.push(socket('line', x + 119, y, 122, 88, 'SUM ' + ch, 'rca' + ch, 'analog'));
    }
    sockets.push(socket('knob', 1700, y, 65, 75, 'VOX'));
  }
  return rear(1810, 200, sockets);
}

export function proFace(unit: SignalUnit): TerminalLayout | undefined {
  switch (unit.label) {
    case 'LEA Connect 354': return lea(4);
    case 'LEA Connect 168': return lea(8);
    case 'LEA Connect 168D': return lea(8, true);
    case 'K-Array KA02 I': return compact(true);
    case 'K-Array KA04': return compact(false);
    case 'K-Array Kommander-KA14': return legacy();
    case 'K-Array KA18':
    case 'K-Array Kommander-KA28':
    case 'K-Array KA68': return kommander(false);
    case 'K-Array Kommander-KA34': return kommander(true);
    case 'Crown XLS 1502': return crown();
    case 'Zero-Ohm Renegade 2K-2': return {...renegade(), name:'Connector guide · confirm revision against chassis'};
    case 'JBL CSMA 2120': return jbl();
  }
}
