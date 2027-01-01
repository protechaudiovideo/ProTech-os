import type { SignalUnit } from '@shared/signal-types';
import { socket, type Socket, type TerminalLayout } from './terminal-parts';

const rear = (width: number, height: number, sockets: Socket[]): TerminalLayout =>
  ({ width, height, sockets, name: 'Rear panel' });

function globalBank(dynamic: boolean): Socket[] {
  return ['globalA', 'loopA', 'globalB', 'loopB'].map((id, i) => {
    const text = id.slice(-1) + (i % 2 ? ' OUT' : ' IN');
    return dynamic
      ? socket('stereo', 215 + i * 39, 60, 38, 98, text, id, 'analog')
      : socket('line-rev', 81, 51 + i * 48, 90, 46, text, id, 'analog');
  });
}

// EA-AMP-8D-70A. The global bank is R/L, the local inputs are numbered in pairs.
function episode70(): TerminalLayout {
  const sockets = [
    ...globalBank(false),
    socket('dip', 999, 67, 54, 79, 'POWER'),
    socket('iec', 1113, 76, 118, 100, 'AC IN'),
    socket('ir', 1075, 189, 56, 64, '12V IN', 'trigger-in', 'trigger'),
    socket('ir', 1133, 189, 56, 64, '12V OUT', 'trigger-out', 'trigger'),
  ];
  for (let i = 0; i < 4; i++) {
    const x = 220 + i * 139;
    const odd = 2 * i + 1;
    sockets.push(
      socket('knob', x - 25, 50, 48, 61, 'LEVEL'),
      socket('dip', x + 24, 60, 44, 45, 'BRIDGE'),
      socket('line', x, 125, 99, 75, 'IN ' + odd + '/' + (odd + 1), 'in' + (i + 1), 'analog'),
      socket('phoenix', x - 23, 196, 46, 58, 'CH ' + odd, 'out' + odd, 'speaker', ['bridge' + (i + 1)]),
      socket('phoenix', x + 23, 196, 46, 58, 'CH ' + (odd + 1), 'out' + (odd + 1), 'speaker', ['bridge' + (i + 1)]),
    );
  }
  return rear(1200, 240, sockets);
}

// Dynamic p. 8 prints R+ R− L+ L−. Response p. 6 prints L+ L− R− R+.
// Both use one physical block per zone, including in bridged mode.
function zoneBlock(x: number, zone: number, dynamic: boolean): Socket[] {
  const sides = dynamic ? ['right', 'left'] : ['left', 'right'];
  return sides.map((side, i) => socket('phoenix', x + (i ? 21 : -21), 197, 42, 62,
    zone + side[0].toUpperCase(), 'z' + zone + '-' + side, 'speaker', ['bridge' + zone]));
}

function dynamicAmp(zones: number): TerminalLayout {
  const sockets = [
    socket('dip', 52, 69, 61, 66, 'POWER'),
    socket('iec', 52, 152, 89, 86, 'AC IN'),
    socket('optical', 124, 36, 46, 47, 'OUT', 'optical-out', 'optical'),
    socket('optical', 124, 85, 46, 47, 'IN', 'optical-in', 'optical'),
    socket('ir', 171, 36, 45, 47, '12V OUT', 'trigger-out', 'trigger'),
    socket('ir', 171, 85, 45, 47, '12V IN', 'trigger-in', 'trigger'),
    ...globalBank(true),
  ];
  for (let i = 0; i < zones; i++) {
    const x = 374 + 103 * i;
    const n = i + 1;
    sockets.push(
      socket('stereo', x, 60, 42, 98, 'IN ' + n, 'in' + n, 'analog'),
      socket('coax', x + 43, 79, 42, 58, 'SUB ' + n, 'sub' + n, 'sub'),
      socket('dip', x + 35, 136, 66, 46, 'MODE'),
      ...zoneBlock(159 + i * 132, n, true),
    );
  }
  return rear(1200, 240, sockets);
}

function responseControl(x: number, top: number): Socket[] {
  return [
    socket('ir', x, top, 43, 44, 'IR IN', 'ir-in', 'ir'),
    socket('ir', x, top + 46, 43, 44, 'IR OUT', 'ir-out', 'ir'),
    socket('ir', x + 45, top, 43, 44, '12V IN', 'trigger-in', 'trigger'),
    socket('ir', x + 45, top + 46, 43, 44, '12V OUT', 'trigger-out', 'trigger'),
    socket('rj45', x + 99, top + 46, 59, 59, 'LAN'),
  ];
}

function responseAmp(zones: number): TerminalLayout {
  if (zones === 1) return rear(694, 148, [
    socket('stereo', 39, 77, 43, 93, 'IN', 'in1', 'analog'),
    socket('stereo', 84, 77, 43, 93, 'OUT', 'loop1', 'analog'),
    socket('coax', 133, 97, 50, 64, 'SUB', 'sub1', 'sub'),
    socket('posts', 215, 89, 110, 94, 'L', 'z1-left', 'speaker', ['bridge1']),
    socket('posts-rev', 337, 89, 110, 94, 'R', 'z1-right', 'speaker', ['bridge1']),
    ...responseControl(443, 47),
    socket('dip', 631, 34, 69, 40, 'POWER'),
    socket('iec', 631, 100, 100, 82, 'AC IN'),
  ]);
  const sockets = [
    ...responseControl(932, 53),
    socket('dip', 1132, 56, 85, 59, 'POWER'),
    socket('iec', 1132, 176, 99, 90, 'AC IN'),
  ];
  for (let i = 0; i < zones; i++) {
    const n = i + 1;
    // Sources alternate in/loop across the panel. Sub outs count down each column.
    const x = 52 + i * 82;
    sockets.push(
      socket('stereo', x, 80, 40, 98, 'IN ' + n, 'in' + n, 'analog'),
      socket('stereo', x + 41, 80, 40, 98, 'OUT ' + n, 'loop' + n, 'analog'),
      socket('coax', 711 + Math.floor(i / 2) * 44, 56 + (i % 2) * 48, 43, 47, 'SUB ' + n, 'sub' + n, 'sub'),
      // The six-zone unit centers the speaker row one station farther right.
      ...zoneBlock((zones === 6 ? 238 : 107) + 131 * i, n, false),
    );
  }
  return rear(1200, 240, sockets);
}

function hybridAmp(): TerminalLayout {
  // EA-AMP-HYB-2D-1000 rear panel, p. 7. Channel 2 is left of channel 1 on all terminal blocks.
  return rear(1240, 130, [
    socket('rj45', 40, 78, 61, 78, 'LAN'),
    socket('rj45', 103, 78, 61, 78, 'RS-232', 'serial', 'serial'),
    socket('ir', 156, 92, 41, 56, '12V IN', 'trigger-in', 'trigger'),
    socket('ir', 199, 92, 41, 56, '12V OUT', 'trigger-out', 'trigger'),
    socket('input', 249, 87, 55, 71, 'IN 2', 'balanced2', 'balanced'),
    socket('input', 305, 87, 55, 71, 'IN 1', 'balanced1', 'balanced'),
    socket('stereo', 356, 66, 43, 105, 'IN 1/2', 'rca', 'analog'),
    socket('fan', 452, 65, 137, 118),
    socket('stereo', 548, 66, 43, 105, 'OUT 1/2', 'loop', 'analog'),
    socket('input', 599, 87, 55, 71, 'OUT 2', 'balanced-out-2', 'balanced'),
    socket('input', 655, 87, 55, 71, 'OUT 1', 'balanced-out-1', 'balanced'),
    socket('coax', 715, 39, 55, 53, 'IN', 'coax-in', 'coax'),
    socket('coax', 715, 93, 55, 53, 'OUT', 'coax-out', 'coax'),
    socket('phoenix', 781, 87, 59, 71, 'CH 2', 'out2', 'speaker', ['line2', 'bridge']),
    socket('phoenix', 840, 87, 59, 71, 'CH 1', 'out1', 'speaker', ['line1', 'bridge']),
    socket('fan', 966, 65, 137, 118),
    socket('dip', 1090, 65, 64, 81, 'POWER'),
    socket('iec', 1177, 59, 102, 93, 'AC IN'),
  ]);
}

function businessDSP(): TerminalLayout {
  const sockets = [
    socket('iec', 98, 63, 129, 98, 'AC IN'),
    socket('phoenix', 1087, 85, 57, 64, 'REMOTE', 'remote', 'contact'),
    socket('rj45', 1174, 76, 85, 85, 'LAN'),
  ];
  // EA-COM-DSP-8-4. The rear artwork labels the two input banks consecutively.
  for (let i = 0; i < 4; i++) {
    const n = i + 1;
    const dx = Math.floor(i / 2) * 49;
    const y = i % 2 ? 90 : 38;
    sockets.push(
      socket(i % 2 ? 'rca-red' : 'rca-white', 446 + dx, y, 47, 51, 'IN ' + n, 'rca-in-' + n, 'analog'),
      socket('input', 681 + dx, y, 48, 51, 'IN ' + (n + 4), 'mic-in-' + n, 'balanced'),
      socket('input', 941 + dx, y, 48, 51, 'OUT ' + n, 'line-out-' + n, 'balanced'),
    );
  }
  return rear(1240, 128, sockets);
}

function russound(): TerminalLayout {
  const sockets = [
    socket('ir', 70, 35, 42, 42, 'BUS IN', 'bus-trigger-in', 'trigger'),
    socket('ir', 114, 35, 42, 42, 'BUS OUT', 'bus-trigger-out', 'trigger'),
    socket('line-rev', 92, 82, 89, 48, 'BUS IN', 'bus-in', 'analog'),
    socket('line-rev', 92, 132, 89, 48, 'BUS OUT', 'bus-out', 'analog'),
    socket('iec', 1113, 152, 129, 107, 'AC IN'),
  ];
  for (let i = 0; i < 4; i++) {
    // D850 is numbered 4, 3, 2, 1 as viewed from behind.
    const n = 4 - i;
    const x = 204 + i * 220;
    const zone = 'zone' + n;
    sockets.push(
      socket('ir', x - 22, 35, 42, 42, 'IN ' + n, zone + '-trigger-in', 'trigger'),
      socket('ir', x + 22, 35, 42, 42, 'OUT ' + n, zone + '-trigger-out', 'trigger'),
      socket('line-rev', x, 82, 89, 48, 'IN ' + n, 'in' + n, 'analog'),
      socket('knob', x - 46, 142, 38, 48, 'R'),
      socket('knob', x + 46, 142, 38, 48, 'L'),
      socket('dip', x, 142, 48, 48, 'MODE'),
      socket('phoenix', x - 23, 200, 46, 60, n + 'L', zone + 'L', 'speaker', [zone + 'B']),
      socket('phoenix', x + 23, 200, 46, 60, n + 'R', zone + 'R', 'speaker', [zone + 'B']),
    );
  }
  return rear(1200, 244, sockets);
}

// DSP 2-750 MKIII with the factory hybrid module, terminal cover removed (manual fig. 4).
function sonance(): TerminalLayout {
  return rear(1200, 240, [
    socket('line', 78, 124, 89, 53, 'L/R IN', 'primary', 'analog'),
    socket('line', 78, 179, 89, 53, 'L/R OUT', 'loop', 'analog'),
    socket('coax', 147, 124, 47, 53, 'IN', 'coax-in', 'coax'),
    socket('coax', 147, 179, 47, 53, 'OUT', 'coax-out', 'coax'),
    socket('optical', 197, 124, 50, 53, 'IN', 'optical-in', 'optical'),
    socket('optical', 197, 179, 50, 53, 'OUT', 'optical-out', 'optical'),
    socket('fan', 596, 120, 265, 227),
    socket('phoenix', 755, 196, 47, 68, 'L', 'left', 'speaker', ['distributed-left', 'bridge']),
    socket('phoenix', 802, 196, 47, 68, 'R', 'right', 'speaker', ['distributed-right', 'bridge']),
    socket('output', 896, 196, 42, 68, 'TRIG IN', 'trigger-in', 'trigger'),
    socket('output', 938, 196, 42, 68, 'TRIG OUT', 'trigger-out', 'trigger'),
    socket('ir', 983, 140, 45, 48, 'IR IN', 'ir', 'ir'),
    socket('ir', 983, 191, 45, 50, 'IR OUT', 'ir-out', 'ir'),
    socket('rj45', 1038, 185, 63, 74, 'LAN'),
    socket('iec-v', 1141, 106, 99, 118, 'AC IN'),
  ]);
}

export function episodeFace(unit: SignalUnit): TerminalLayout | undefined {
  switch (unit.label) {
    case 'Episode EA-AMP-8D-70A': return episode70();
    case 'Episode EA-DYN-8D-100': return dynamicAmp(4);
    case 'Episode EA-DYN-12D-100': return dynamicAmp(6);
    case 'Episode EA-RSP-2D-200': return responseAmp(1);
    case 'Episode EA-RSP-8D-100': return responseAmp(4);
    case 'Episode EA-RSP-12D-100': return responseAmp(6);
    case 'Episode EA-RSP-16D-100': return responseAmp(8);
    case 'Episode EA-AMP-HYB-2D-1000': return hybridAmp();
    case 'Episode EA-COM-DSP-8-4': return businessDSP();
    case 'Episode Lynk': return rear(410, 110, [
      socket('rj45', 103, 53, 88, 92, 'NETWORK'),
      socket('ir', 205, 64, 91, 79, 'AUX/OPTICAL', 'analog', 'analog', ['optical']),
      socket('usb-c', 316, 65, 79, 76, '5V 2A'),
    ]);
    case 'Russound D850': return russound();
    case 'Sonance DSP 2-750 MKIII': return sonance();
  }
}
