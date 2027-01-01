import type { SignalUnit } from '@shared/signal-types';
import { socket, type Socket, type TerminalLayout } from './terminal-parts';

// Q-SYS rear drawings. A GPIO bank has eight addressable signals between
// its supply and ground. Neither end is a programmable contact.
function gpioRow(x: number, y: number, pitch: number, input: boolean, offset = 0): Socket[] {
  const pins = [socket('pin', x, y, pitch - 1, 66, '+12V')];
  for (let i = 1; i <= 8; i++) {
    pins.push(socket('pin', x + i * pitch, y, pitch - 1, 66,
      (input ? 'IN ' : 'OUT ') + (i + offset), (input ? 'gpio-in-' : 'gpio-out-') + (i + offset),
      input ? 'contact' : 'other'));
  }
  pins.push(socket('pin', x + 9 * pitch, y, pitch - 1, 66, 'GND'));
  return pins;
}

// Core 110f. Rear HDMI and host USB are reserved for future use. The
// original Core has two active USB hosts on the front, removed on v2.
function core110(v2: boolean): TerminalLayout {
  const sockets: Socket[] = [];
  if (!v2) {
    sockets.push(socket('usb-v', 46, 84, 70, 110, 'FRONT 1', 'front-usb-1', 'usb'),
      socket('usb-v', 120, 84, 70, 110, 'FRONT 2', 'front-usb-2', 'usb'));
  }
  const start = v2 ? 0 : 176;
  for (let i = 0; i < 8; i++) {
    const x = start + 40 + (i % 4) * 62;
    const y = i < 4 ? 44 : 124;
    const n = i + 1;
    sockets.push(
      socket('input-orange', x, y, 60, 72, 'IN ' + n, 'mic-in-' + n, 'balanced'),
      socket('input-blue', x + 260, y, 60, 72, 'FLEX ' + n, 'flex-' + n, 'balanced'),
      socket('input', x + 520, y, 60, 72, 'OUT ' + n, 'line-out-' + n, 'balanced'));
  }
  if (!v2) {
    for (const input of [true, false]) {
      const x = start + (input ? 804 : 1140);
      sockets.push(...gpioRow(x, 44, 32, input), ...gpioRow(x, 124, 32, input, 8));
    }
  }
  // Left and right halves are shown separately in Q-SYS Help. Retain
  // the unused space between the audio and control groups on v2.
  const right = start + 1456;
  sockets.push(
    socket('rj11', right + 46, 113, 76, 86, 'TEL', 'phone', 'other'),
    socket('output', right + 142, 113, 72, 86, '12V'),
    socket('serial', right + 224, 113, 88, 86, 'RS-232', 'serial-1', 'serial'),
    socket('hdmi', right + 322, 113, 96, 86, 'RESERVED'),
    socket('usb-b', right + 412, 113, 76, 86, 'USB B', 'usb-b', 'usb'),
    socket('iec', right + 706, 84, 122, 130, 'AC'));
  for (let i = 0; i < 2; i++) {
    const x = right + 502 + 90 * i;
    sockets.push(socket('rj45', x, 37, 84, 66, i ? 'LAN B' : 'LAN A'),
      socket('usb-a', x, 94, 84, 44), socket('usb-a', x, 139, 84, 44));
  }
  return { name: v2 ? 'Rear panel' : 'Front USB and rear panel',
    width: right + 780, height: 168, split: v2 ? undefined : 166, sockets }; // design-exception: Core 110f drawing coordinates.
}

// SPA-Qf 60x4. Each pair shares one four-position plug. Bridge mode uses
// both numbered positions in the row, never a separate physical output.
function spa(): TerminalLayout {
  const sockets: Socket[] = [
    socket('vent', 191, 110, 48, 160), socket('vent', 470, 165, 464, 44),
    socket('pin', 246, 52, 29, 70, '+'), socket('pin', 401, 52, 29, 70, 'GND'),
    socket('input-blue', 494, 52, 76, 78, 'FLEX 1', 'flex-1', 'balanced'),
    socket('input-blue', 573, 52, 76, 78, 'FLEX 2', 'flex-2', 'balanced'),
    socket('rj45', 687, 69, 100, 100, 'LAN'), socket('vent', 776, 108, 52, 160),
    socket('iec', 918, 108, 164, 160, 'AC'),
  ];
  for (const [i, id] of [...'ABCD'].entries()) {
    sockets.push(socket('output', 51 + 73 * (i % 2), i < 2 ? 52 : 162, 71, 88, id, id, 'speaker',
      [i < 2 ? 'bridge-AB' : 'bridge-CD']),
    socket('pin', 277 + i * 31, 52, 29, 70, 'IO ' + (i + 1), 'gpio-' + (i + 1), 'other'));
  }
  return { name: 'Rear panel', width: 1020, height: 216, sockets }; // design-exception: SPA-Qf drawing coordinates.
}

// QIO-ML2x2 and QIO-GP8x8 both have THRU above PoE and power OUT above IN.
function qio(gpio: boolean): TerminalLayout {
  const sockets: Socket[] = [
    socket('vent', 37, 125, 48, 206), socket('vent', 490, 114, 46, 84),
    socket('rj45', 619, 69, 130, 112, 'THRU'), socket('rj45', 619, 182, 130, 112, 'PoE'),
    socket('phoenix', 750, 69, 84, 108, '24V OUT'), socket('phoenix', 750, 182, 84, 108, '24V IN'),
    socket('vent', 822, 125, 24, 206),
  ];
  if (gpio) {
    sockets.push(...gpioRow(95, 69, 38, true), ...gpioRow(95, 182, 38, false));
  } else {
    sockets.push(socket('vent', 261, 61, 370, 82));
    for (let i = 0; i < 2; i++) {
      sockets.push(socket('input-orange', 120 + i*94, 182, 92, 106, 'IN ' + (i + 1), 'mic-in-' + (i + 1), 'balanced'),
        socket('input', 308 + i*94, 182, 92, 106, 'OUT ' + (i + 1), 'line-out-' + (i + 1), 'balanced'));
    }
  }
  return { name: 'Rear panel', width: 850, height: 250, sockets }; // design-exception: QIO drawing coordinates.
}

// MP-M80. The top line in each terminal group reads 1, 2, 5, 6.
// The mono-summing RCA pairs are marked 9–16 on the unit.
function mpm80(): TerminalLayout {
  const sockets: Socket[] = [
    socket('ir', 44, 63, 70, 104, 'CUE', 'cue', 'other'),
    socket('usb-a', 132, 63, 96, 104, 'FRONT', 'front-usb', 'usb'),
    socket('input', 880, 33, 50, 54, 'MOH', 'hold', 'balanced'),
    socket('usb-a', 950, 33, 62, 54, 'USB', 'usb', 'usb'), socket('rj45', 950, 93, 62, 54, 'LAN'),
    socket('phoenix', 1010, 33, 38, 54, 'GPI 1', 'gpi-1', 'contact'),
    socket('phoenix', 1050, 33, 38, 54, 'GPI 2', 'gpi-2', 'contact'),
    socket('rj45', 1115, 33, 68, 54, 'MFC 1', 'mfc-1', 'other'),
    socket('rj45', 1115, 93, 68, 54, 'MFC 2', 'mfc-2', 'other'),
    socket('iec', 1250, 74, 114, 92, 'AC'),
  ];
  for (let i = 0; i < 8; i++) {
    const x = 233 + (i % 2) * 44 + (i >= 4 ? 99 : 0);
    const y = i % 4 < 2 ? 33 : 93;
    const n = i + 1;
    sockets.push(socket('input-orange', x, y, 43, 54, 'IN ' + n, 'mic-in-' + n, 'balanced'),
      socket('stereo', 424 + i * 31, 63, 31, 112, String(i + 9), 'rca-in-' + n, 'analog'),
      socket('input', x + 448, y, 43, 54, 'OUT ' + n, 'line-out-' + n, 'balanced'));
  }
  return { name: 'Front controls and rear panel', width: 1330, height: 126, split: 193, sockets }; // design-exception: MP-M80 drawing coordinates.
}

// ControlSpace ESP-880A. Each six-pin audio block carries two channels.
// Control inputs and outputs each have a separate ground position.
function bose(): TerminalLayout {
  const sockets: Socket[] = [
    socket('rj45', 547, 105, 92, 90, 'AMPLINK', 'amplink', 'other'),
    socket('db9', 910, 42, 116, 76, 'RS-232', 'serial', 'serial'),
    socket('input', 947, 122, 80, 70, 'CC-16', 'cc16', 'serial'),
    socket('rj45', 1097, 105, 90, 90, 'LAN'), socket('iec', 1310, 74, 134, 126, 'AC'),
  ];
  for (let i = 0; i < 8; i++) {
    const x = 48 + (i % 4) * 51 + (i % 4 > 1 ? 12 : 0);
    const y = i < 4 ? 42 : 122;
    const n = i + 1;
    sockets.push(socket('input', x, y, 50, 70, 'IN ' + n, 'in' + n, 'balanced'),
      socket('input-orange', x + 251, y, 50, 70, 'OUT ' + n, 'out' + n, 'balanced'));
  }
  for (let i = 0; i < 6; i++) {
    const x = 627 + i*36;
    if (i === 5) sockets.push(socket('pin', x, 42, 34, 70, 'GND'), socket('pin', x, 122, 34, 70, 'GND'));
    else sockets.push(socket('pin', x, 42, 34, 70, 'IN ' + (i+1), 'gpi' + (i+1), 'contact'),
      socket('pin', x, 122, 34, 70, 'OUT ' + (i+1), 'gpo' + (i+1), 'other'));
  }
  return { name: 'Rear panel', width: 1400, height: 164, sockets }; // design-exception: ControlSpace drawing coordinates.
}

// Behringer X32 Rack Quick Start Guide, Controls, pp. 16–17. The rear
// input and output labels run right to left. The card slot can vary.
function x32(): TerminalLayout {
  const sockets: Socket[] = [
    socket('usb-a', 70, 287, 100, 88, 'FRONT USB', 'usb', 'usb'),
    socket('trs', 198, 202, 88, 88, 'PHONES', 'phones', 'other'),
    socket('xlr', 332, 83, 96, 132, 'TALK', 'talkback', 'balanced'),
    socket('trs', 425, 46, 84, 74, 'MON L', 'monitorL', 'balanced'),
    socket('trs', 425, 123, 84, 74, 'MON R', 'monitorR', 'balanced'),
    socket('iec', 348, 366, 116, 104, 'AC'),
    socket('rj45', 981, 366, 80, 104, 'REMOTE'),
    socket('midi', 1068, 366, 90, 104, 'MIDI IN', 'midi-in', 'other'),
    socket('midi', 1163, 366, 90, 104, 'MIDI OUT', 'midi-out', 'other'),
    socket('rj45', 1259, 366, 92, 104, 'ULTRANET', 'ultranet', 'other'),
    socket('rj45', 1359, 366, 96, 104, 'AES50 B', 'aes50B', 'other'),
    socket('rj45', 1460, 366, 96, 104, 'AES50 A', 'aes50A', 'other'),
  ];
  for (const input of [true, false]) {
    const y = input ? 46 : 123;
    const side = input ? 'in' : 'out';
    sockets.push(socket('line-rev', 581, y, 80, 74, '6 R   5 L', 'aux-rca-' + side, 'analog'));
    for (let i = 0; i < 6; i++) {
      const n = 6 - i;
      sockets.push(socket('trs', i === 0 ? 505 : 590 + i * 65, y, 62, 74,
        'AUX ' + side.toUpperCase() + ' ' + n, 'aux-' + side + n, 'balanced'));
    }
  }
  for (let i = 0; i < 8; i++) {
    const n = 8 - i;
    sockets.push(socket('xlr-m', 325 + i * 86, 233, 84, 132, 'OUT ' + n, 'out' + n, 'balanced'),
      socket('xlr', 1015 + i * 86, 83, 84, 132, 'IN ' + n, 'in' + n, 'balanced'),
      socket('xlr', 1015 + i * 86, 233, 84, 132, 'IN ' + (n + 8), 'in' + (n + 8), 'balanced'));
  }
  return { name: 'Front USB and phones · rear panel', width: 1680, height: 438, split: 263, sockets }; // design-exception: X32 drawing coordinates.
}

// XR18 front panel, distinct from the X18 desktop layout.
function xr18(): TerminalLayout {
  const sockets: Socket[] = [
    socket('rj45', 64, 64, 96, 100, 'REMOTE'),
    socket('midi', 280, 64, 102, 100, 'MIDI IN', 'midi-in', 'other'),
    socket('midi', 388, 64, 102, 100, 'MIDI OUT', 'midi-out', 'other'),
    socket('usb-b', 496, 64, 102, 100, 'USB', 'usb', 'usb'),
    socket('rj45', 604, 64, 102, 100, 'ULTRANET', 'ultranet', 'other'),
    socket('trs', 928, 326, 106, 124, '17 L/MONO', 'in17', 'balanced'),
    socket('trs', 1036, 326, 106, 124, '18 R', 'in18', 'balanced'),
    socket('trs', 928, 458, 106, 124, 'PHONES', 'phones', 'other'),
    socket('knob', 1036, 458, 106, 124, 'LEVEL'),
  ];
  for (let i = 0; i < 8; i++) {
    const x = 64 + 108 * i;
    const n = i + 1;
    sockets.push(socket('combo', x, 194, 106, 124, 'IN ' + n, 'in' + n, 'balanced'),
      socket('combo', x, 326, 106, 124, 'IN ' + (n + 8), 'in' + (n + 8), 'balanced'),
      socket('xlr-m', x, 458, 106, 124, i < 6 ? 'AUX ' + n : i === 6 ? 'MAIN L' : 'MAIN R',
        i < 6 ? 'aux' + n : i === 6 ? 'left' : 'right', 'balanced'));
  }
  return { name: 'Front panel', width: 1100, height: 540, sockets }; // design-exception: XR18 drawing coordinates.
}

// Sonifex RB-UL4. Each stereo input sits to the left of its own pair
// of balanced XLR outputs. White above red.
function sonifex(): TerminalLayout {
  const sockets: Socket[] = [socket('iec', 731, 49, 86, 82, 'AC')];
  for (let i = 0; i < 4; i++) {
    const n = i + 1;
    const x = 29 + i * 164;
    sockets.push(socket('stereo', x, 49, 36, 86, 'IN ' + n, 'in' + n, 'analog'),
      socket('xlr-m', x + 64, 49, 52, 82, n + ' L', 'out' + n + 'L', 'balanced'),
      socket('xlr-m', x + 118, 49, 52, 82, n + ' R', 'out' + n + 'R', 'balanced'));
  }
  return { name: 'Rear panel', width: 799, height: 98, sockets }; // design-exception: RB-UL4 drawing coordinates.
}

export function mixersFace(unit: SignalUnit): TerminalLayout | undefined {
  switch (unit.label) {
    case 'Q-SYS Core 110f': return core110(false);
    case 'Q-SYS Core 110f v2': return core110(true);
    case 'Q-SYS SPA-Qf 60x4': return spa();
    case 'QSC MP-M80': return mpm80();
    case 'Q-SYS QIO-GP8x8': return qio(true);
    case 'Q-SYS QIO-ML2x2': return qio(false);
    case 'Bose ControlSpace ESP-880A': return bose();
    case 'Behringer X32 Rack': return x32();
    case 'Behringer XR18': return xr18();
    case 'Sonifex RB-UL4': return sonifex();
  }
}
