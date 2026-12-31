import { reference } from './rack-models';

const fios = 'https://www.verizon.com/support/residential/tv/equipment/stb-dvr/fios-tv-one';

export const playerModels = [
  reference('Panasonic', 'DP-UB820-K', 'source', { ru: 2, weightLb: 5.3, depthIn: 8.19, watts: 31, networkPorts: 1 },
    ['DP-UB820 4K Ultra HD Blu-ray Player', 'DP-UB820 4K Ultra HD Blu-ray Player DP-UB820-K'],
    'https://help.na.panasonic.com/wp-content/uploads/2023/02/DPUB820_TQBS0255_4_ENG.pdf#page=9',
    'Shelf player, 430 × 62 × 208 mm. Keep the flip-down front clear. HDMI audio-only and video are separate.'),
  reference('Sony', 'UBPX700U', 'source', { ru: 2, weightLb: 3.13, depthIn: 8.54, watts: 15, networkPorts: 1 },
    ['UBP-X700/U', 'UBP-X700U 4K Ultra HD Blu-ray player with HDMI cable'],
    'https://electronics.sony.com/tv-video/blu-ray-dvd-players/all-blu-ray/p/ubpx700u',
    'Shelf player with a 12 V external adapter. At 45 mm tall it exceeds one rack unit. Keep the tray clear.'),
  // The Verizon models are different widths. The main box is wider than half a standard shelf.
  // Do not assume the physical Ethernet jack carries the service.
  reference('Verizon', 'Fios TV One', 'source', { ru: 1 },
    ['Fios TV One (VMS4100)', 'VMS4100', 'ARRIS VMS4100'], fios,
    'Shelf allowance for the VMS4100. Check usable height and ventilation. Use coax for service.'),
  reference('Verizon', 'Fios TV One Mini', 'source', { ru: 1, width: 'half' },
    ['Fios TV One Mini (IPC4100)', 'IPC4100', 'ARRIS IPC4100'], fios,
    'IPC4100 shelf allowance. Confirm the room location and whether this client uses wireless, coax or Ethernet.'),
];
