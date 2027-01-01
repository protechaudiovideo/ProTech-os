import type { SignalKind } from '@shared/signal-types';

// All geometry is in panel coordinates as viewed from the connection side.
// A port can have several mutually exclusive functions. Draw one target per
// physical terminal, and keep its alternative functions in the named list.
export type Jack = 'rca-red' | 'rca-white' | 'rj11' | 'input-orange' | 'input-blue' | 'output-blue' | 'ir-window' | 'ac-pair-h' | 'composite' | 'iec-2-v' | 'usb-stack' |
  'component' | 'block6' | 'xlr-pair' | 'output-v' | 'posts-rev' | 'line-rev' | 'midi' | 'combo' | 'fan' | 'xlr' | 'xlr-m' | 'trs' | 'speakon' | 'powercon' | 'bnc' | 'pin' | 'block5' | 'block4' | 'posts-v' | 'sfp' | 'vga' | 'hdmi' | 'hdmi-v' | 'rj45' | 'serial' | 'ir' | 'optical' | 'line' | 'coax' |
  'stereo' | 'ac-pair' | 'iec-v' | 'knob' | 'dip' | 'phoenix' | 'db9' | 'usb-v' | 'ac-three' |
  'rca' | 'input' | 'output' | 'usb-b' | 'usb-c' | 'usb-a' | 'posts' | 'iec' | 'dc' | 'vent' | 'gpio';

export interface Socket {
  jack: Jack;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  id?: string;
  kind?: SignalKind;
  roles?: string[];
}

export interface TerminalLayout {
  width: number;
  height: number;
  sockets: Socket[];
  name: string;
  split?: number;
}

export function socket(jack: Jack, x: number, y: number, w: number, h: number, text = '',
  id?: string, kind?: SignalKind, roles?: string[]): Socket {
  return { jack, x, y, w, h, text, id, kind, roles };
}
