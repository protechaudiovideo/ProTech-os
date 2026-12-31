import { reference } from './rack-models';

const qio = 'Quarter-width peripheral. Reserve the QIO-RMK rail when mounted singly. The rack kit is sold separately.';
const lea = 'https://leaprofessional.com/products/';
const qsys = 'https://www.qsys.com/products-solutions/';
const ic = 'https://store.icrealtime.com/';

// Product links identify the illustrated chassis. Archive drive options and
// package SKUs are deliberately not interchangeable with standalone hardware.
export const processorModels = [
  reference('QSC', 'CORE 8 FLEX', 'control', { ru: 1, weightLb: 4, depthIn: 11.3, watts: 40 },
    ['QSC Q-SYS Core 8 Flex Processor', 'Q-SYS Core 8 Flex'], qsys + 'q-sys/processing/core-8-flex/',
    'Half-width processor with extension ear. 40 W typical.'),
  reference('QSC', 'SPA-QF 60X4', 'amplification', { ru: 1, depthIn: 11.25 },
    ['QSC-SPA-QF-60X4', 'SPA-QF 60X4 SPA-Q Series 4-Channel Network Amplifier, 60W',
      'QSC SPA-QF 60X4 SPA-Q Series 4-Channel Network Amplifier, 60W QSC-SPA-QF-60X4',
      'QSC Four-Channel Network Amplifier (60 W)'], qsys + 'q-sys/audio-network-amplifiers/spa-q-series/spa-q-60x4/',
    'Half-width chassis with included mounting hardware.'),
  reference('QSC', 'MP-M80', 'control', { ru: 1, depthIn: 14, weightLb: 7 },
    ['FG-901148-00', 'QSC MP-M80 FG-901148-00', 'QSC 16-Input Music and Paging Mixer'],
    qsys + 'mixers/mp-m-series-premium-business-music-mixers/mp-m80/'),
  reference('QSC', 'QIO-GP8X8', 'control', { ru: 1, depthIn: 5.5, weightLb: 1.18, requiredRackKit: 'QIO-RMK' },
    ['FG-901494-00', 'QSC QIO-GP8X8 FG-901494-00', 'QSC Q-SYS Control Expansion Module'],
    'https://www.qsys.com/products/q-sys/control-io-controllers/qio-series/qio-gp8x8/', qio),
  reference('QSC', 'QIO-ML2X2', 'control', { ru: 1, depthIn: 8.5, weightLb: 1.72, requiredRackKit: 'QIO-RMK' },
    ['FG-901492-00', 'QSC QIO-ML2X2 FG-901492-00', 'QSC Q-SYS Two-Channel Audio Interface'],
    qsys + 'q-sys/audio-io-peripherals/qio/', qio),

  reference('LEA Professional', 'LEA-CONNECT-354', 'amplification', { ru: 1, depthIn: 14.25 },
    ['CS354', 'Connect Series 354', 'Connect Series 354 Power Amplifier | 4-Channel x 350W',
      'LEA Professional Connect Series 354 Power Amplifier | 4-Channel x 350W LEA-CONNECT-354'], lea + 'network-connect/354n/'),
  reference('LEA Professional', 'CS168', 'amplification', { ru: 1, depthIn: 14.25, weightLb: 13.55 },
    ['LEA-CONNECT-168', 'Connect Series 168'], lea + 'network-connect/168n/'),
  reference('LEA Professional', 'LEA-CONNECT-168D', 'amplification', { ru: 1, depthIn: 14.25, weightLb: 13.55 },
    ['CS168D', 'Connect Series 168D', 'LEA Professional Connect Eight-Channel Dante Amplifier (160 W)'], lea + 'dante-connect/168d/'),
  reference('Bose Professional', 'ESP-880A', 'control', { ru: 1, watts: 35, depthIn: 8.5, weightLb: 5.8 },
    ['812862-1110', 'Bose ControlSpace Audio Processor', 'Bose Professional ESP-880A 812862-1110', 'ControlSpace ESP-880A'],
    'https://boseprofessional.com/products/processors/open-architecture/esp-880a/controlspace-esp-880a'),

  // The dimensions include the feet and exceed 1U despite the model designations.
  reference('IC Realtime', 'NVR-EG08POE-1U4K1', 'source', { ru: 2, networkPorts: 8, poeBudgetW: 72, depthIn: 9.16 },
    ['8 Channel NVR w/ PoE - 2TB', 'IC Realtime 8 Channel NVR w/ PoE - 2TB NVR-EG08POE-1U4K1',
      'IC Realtime 8-Channel Video Recorder (2 TB)'], ic + 'NVR-EG08POE-1U4K1',
    'Allow shelf space for the 1.87 inch high recorder and external power supply.'),
  reference('IC Realtime', 'NVR-MX08POE-1U16MP1-10TB', 'source', { ru: 2, networkPorts: 8, poeBudgetW: 130, depthIn: 12.96 },
    [], ic + 'NVR-MX08POE-1U16MP1', 'Allow shelf space for the 2.09 inch high recorder.'),
  reference('Control4', 'C4-CORE1-RMK', 'accessories', { ru: 1, watts: 0 },
    ['Control4 CORE 1 Rack Kit (1U)', 'CORE 1 Rack-Mount Kit | 1U'], 'https://www.snapav.com/shop/en/snapav/c4-accessories/c4-core1-rmk',
    'Empty kit. Remove the second blank to fit a second CORE 1.'),
  reference('Control4', 'CORE Lite', 'control', { ru: 1, width: 'half', depthIn: 4.96, watts: 18, weightLb: 2.25 },
    ['C4-CORE-LITE', 'CORE Lite Controller', 'CORE Lite Hub & Controller'],
    'https://docs.control4.com/docs/product/core-lite/data-sheet/english/revision/A/core-lite-data-sheet-rev-a.pdf',
    'Controller only. Allow shelf space if located in the rack.'),
];
