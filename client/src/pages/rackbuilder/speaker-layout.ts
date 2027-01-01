import type { SignalUnit } from '@shared/signal-types';

// Rear view coordinates in MountedArt's SVG units. Each pair of binding
// posts shares one control, centered halfway between the two posts.
const multi = {
  model: 'Amp Multi', width: 1000, height: 180, first: 48 + 194 + 21.5, pitch: 86, top: 86, bottom: 150, // design-exception: Amp Multi rear SVG viewBox.
  outputs: Array.from({ length: 8 }, (_, i) => ({ id: 'out' + (i + 1), text: String(i + 1) })),
};
const stereo = {
  model: 'Amp', width: 448, height: 132, first: 267 + 21.5, pitch: 87, top: 60, bottom: 114, // design-exception: Amp rear SVG viewBox.
  // Looking at the back, the right speaker is the first pair on the left.
  outputs: [{ id: 'right', text: 'Right' }, { id: 'left', text: 'Left' }],
};

export function speakerLayout(unit: SignalUnit) {
  const layout = unit.label === 'Sonos Amp Multi' ? multi : unit.label === 'Sonos Amp' ? stereo : undefined;
  if (layout?.outputs.every(({ id }) => unit.ports.some(port =>
    !port.manual && port.id === id && port.kind === 'speaker' && port.direction === 'out' && (!port.face || port.face === 'rear')))) return layout;
}

export const coreTargets: [string, number, number, number, number][] = [
    ['relay-1',87.5,61,14,40],['contact-1',101.5,61,14,40],
    ...Array.from({length:6},(_,i):[string,number,number,number,number] =>
      ['ir-'+(i+1),119+Math.floor(i/2)*20,i%2 ? 66 : 42,20,24]),
    ['coax-in',182,59,24,38],['analog-out-1',205,42,20,24],['analog-out-2',205,66,20,24],
    ['coax-out-1',228,59,24,38],['usb-1',254,59,24,38],['hdmi-out',286,66,38,34],
    ['zwave',336,59,24,38],['zigbee',427,59,24,38],
  ]; // Relative positions in the existing 454 by 90 drawing.
