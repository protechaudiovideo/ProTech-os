import { reference } from './rack-models';

// A compact endpoint can have detailed artwork without consuming a rack bay.
// The single MaxColor boxes are distinct from the MC-TX1-RACK assembly.
export const interfaceModels = [
  reference('Sonifex', 'RB-UL4', 'audio', { ru: 1, depthIn: 4.3, weightLb: 2.9, watts: 6, networkPorts: 0 },
    ['RB-UL4 Unbal to Bal Convertor', 'RB-UL4 Quad Stereo Unbalanced to Balanced Converter (1 RU)'],
    'https://sonifex.co.uk/product/rb-ul4/',
    'Four stereo RCA pairs in and eight balanced XLR outputs. Filtered IEC, 6 W max.'),
  reference('URC', 'MRX-5', 'control', { ru: null, width: 'half', depthIn: 3.98, weightLb: 0.375, networkPorts: 1 },
    ['MRX-5 Network System Controller', 'URC-MRX-5', '656787701519', 'MRX-5 Network System Controller URC-MRX-5'],
    'https://www.urc-automation.com/product/mrx-5/',
    'Compact controller with wall mounting plate and 12 V DC adapter. Verify location before allocating shelf space.'),
  reference('Just Add Power', 'MC-TX1', 'source', { ru: null, width: 'half', depthIn: 5, weightLb: 1, networkPorts: 1 },
    ['683615347489', 'JZ-MCTX1', 'MC-TX1 683615347489', 'MaxColor 4K Transmitter'],
    'https://www.justaddpower.com/wp-content/uploads/2023/02/jp-mc-tx1-spec.pdf#page=3',
    'Single encoder with HDMI input. IEEE 802.3af PoE or optional 5–18 V DC, 10 W. Confirm power source and location.'),
  { ...reference('Just Add Power', 'MC-RX1', 'source', { ru: null, width: 'half', depthIn: 5, weightLb: 0.95, networkPorts: 1 },
    ['683615347472', 'JZ-MCRX1', 'MC-RX1 683615347472', 'MaxColor 4K Receiver'],
    'https://www.justaddpower.com/wp-content/uploads/2023/02/jp-mc-rx1-spec.pdf#page=3',
    'Current 157 mm decoder, IEEE 802.3af PoE only. HDMI output at display. Check revision on older installations.'), rackMountable: false },
];
