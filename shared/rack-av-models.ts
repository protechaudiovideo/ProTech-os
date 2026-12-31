import { reference } from './rack-models';

// Exact legacy and current models found in inventory. Never substitute a similarly
// named product from the same series or use packed shipping weight as rack weight.
export const avModels = [
  reference('Russound', 'D850', 'amplification', { ru: 2, depthIn: 16.14, watts: 600 },
    ['D850 Digital Power Amplifier', 'D850 Eight-Channel Digital Amplifier'],
    'https://digitalworld.nz/wp-content/uploads/2019/02/D850_D1650_Manual.pdf#page=4',
    'D850 US model. 16.81 × 3.46 in. face. Remove feet and use the supplied rack ears. 600 W maximum input.'),
  reference('Binary', 'B-660-MTRX-4x4', 'source',
    { ru: 1, depthIn: 11.81, weightLb: 7.14, watts: 26, networkPorts: 1 },
    ['660 Series 4K HDR HDMI Matrix Switcher - 4x4', 'Binary™ 660 Series 4K HDR HDMI Matrix Switcher - 4x4',
      '660 Series 4×4 HDMI Matrix', '660 Series 4K HDR HDMI Matrix Switcher - 4x4 B-660-MTRX-4x4'],
    'https://www.snapav.com/shop/en/snapav/b-660-mtrx-4x4',
    '17.32 × 1.71 in. face. Four HDMI inputs, four outputs. The RS-232 jack is not a second LAN port.'),
  reference('Binary', 'B-660-MTRX-8X8', 'source',
    { ru: 1, depthIn: 11.81, weightLb: 8.05, watts: 31, networkPorts: 1 },
    ['660 Series 4K HDR HDMI Matrix Switcher - 8x8', 'Binary™ 660 Series 4K HDR HDMI Matrix Switcher - 8x8',
      '660 Series 4K HDR HDMI Matrix Switcher - 8x8 B-660-MTRX-8X8'],
    'https://www.snapav.com/shop/en/snapav/b-660-mtrx-8x8',
    '17.32 × 1.71 in. face. Eight HDMI inputs, eight outputs.'),
  reference('Sonos', 'Connect:Amp', 'amplification',
    { ru: 2, width: 'half', depthIn: 8.15, weightLb: 5.1, networkPorts: 2 }, [],
    'https://www.sonos.com/pdfs/productguides/en-us/connectampguide.pdf#page=82',
    'Shelf device. 7.28 × 3.5 in. face fills 2U even before shelf thickness. Allow additional clearance above.'),
  reference('Apple', 'A1842', 'source',
    { ru: 1, width: 'half', depthIn: 3.9, weightLb: 0.94, networkPorts: 1 },
    ['TV 4K (1st Gen)', 'TV 4K (1st generation)'], 'https://support.apple.com/en-us/111929',
    'Apple TV 4K (1st generation). Shelf device. 3.9 × 1.4 in. face. HDMI 2.0a and Gigabit Ethernet.'),
];
