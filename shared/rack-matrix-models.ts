import { reference } from './rack-models';

// CAT/HDBaseT video links are dedicated receiver runs. The TCP/IP control
// jack is a LAN client. None of these chassis supplies switch capacity.
export const matrixModels = [
  reference('Just Add Power', 'MC-TX1-RACK', 'source', { ru: 1, depthIn: 9.8, weightLb: 5.85 },
    ['402986', 'Just Add Power MC-TX1-RACK 402986'], 'https://www.justaddpower.com/products/mc-tx1-rack/',
    'Three encoders, each on a separate 802.3af PoE connection. No AC inlet. Rear order A, B, C.'),
  reference('OREI', 'UHD48-EX230-K', 'source', { ru: 1, depthIn: 3.94, weightLb: 2.01, watts: 19.68 },
    ['OREI 4K 4x4 HDMI Extender Matrix UHD48-EX230-K'],
    'https://www.orei.com/products/ultrahd-4k-60hz-over-single-cat6-7-cable-with-hdr-switcher',
    '320 mm matrix with 12 V DC power adapter. Check mounting ears against rail spacing. Four CAT receivers install at displays.'),
  reference('OREI', 'UHD44-EXB400R-K', 'source', { ru: 1, depthIn: 7.87, weightLb: 6.83, watts: 60 },
    ['OREI 4K HDBaseT 4x4 HDMI Extender Matrix (Loop) UHD44-EXB400R-K'],
    'https://www.orei.com/products/4x4-hdmi-extender-with-hdbaset-over-cat5e-6-7-upto-400-ft-ir-control-edid-management-uhd44-exb400r-k',
    '440 mm matrix with AC input. Four HDBaseT receivers install at displays.'),
];
