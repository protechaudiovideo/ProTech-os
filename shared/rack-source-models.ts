import { reference } from './rack-models';

export const sourceModels = [
  reference('Bluesound Professional', 'B100S', 'source', { ru: 1, width: 'half', networkPorts: 1, weightLb: 2.45 },
    ['B100S Network Music Player', 'Bluesound Professional Single-Zone Music Player'],
    'https://bluesoundprofessional.com/product/b100s-network-music-player/',
    '1U with optional three-player rack kit. Confirm kit and depth before installation. Half-bay shown for planning.'),
  reference('HEOS', 'HEOS AMP HS2', 'amplification',
    { ru: 3, width: 'half', depthIn: 8.43, networkPorts: 1, weightLb: 6.19, watts: 60 },
    ['HEOS Amplifier HS2', 'HEOS Amplifier HS2 HEOS AMP', 'Denon HEOS Amp HS2'],
    'https://manuals.denon.com/HEOSAMPHS2/ALL/EN/pdf/HEOSAMPHS2_ALL_EN.pdf#page=9',
    'Shelf device. Height including feet is 93 mm, just over 2U.'),
  reference('AVPro Edge', 'AC-MV-41', 'source', { ru: 1, networkPorts: 1, weightLb: 7, depthIn: 8.88, watts: 23.04 },
    ['4K Four-Source Multiviewer', '4K 4x1 Multi-viewer'], 'https://www.avproglobal.com/products/ac-mv-41',
    'Four HDMI inputs, four loop outputs and one multiview output. External 12 V DC supply.'),
  reference('Zero-Ohm Systems', 'Renegade 2K-2', 'control',
    { ru: 2, depthIn: 5.87, weightLb: 7.05, watts: 0 }, ['Renegade 2K-2 Multi-speaker Processor', '2K-2'],
    'https://zohms.com/images/manual/EN/manual_2k2.pdf#page=4',
    'Passive processor. Height 65.1 mm. The 2000 W rating is speaker power handling, not AC draw.'),
  // The Dante interface belongs at the wall. A product illustration does not imply a rack allocation.
  { ...reference('Radio Design Labs (RDL)', 'DDS-BTN44', 'source', { ru: null, depthIn: 2.09, networkPorts: 1 },
    ['RDL DDS-BTN44', 'RDL Bluetooth Dante Wall Interface',
      'DDS-BTN44 Wall-Mounted Bi-Directional Line-Level and Bluetooth® Audio Dante Interface'],
    'https://rdlnet.com/product/dds-btn44/', 'Two-gang wall endpoint with PoE. No rack space required.'), rackMountable: false },
  reference('Cresza', 'TVAMP2', 'amplification', { ru: null },
    ['TVAMP 2 Digital Amplifier', 'TVAmp 2 Channel Digital Amplifier'],
    'https://avdepot.net/products/cresza-tvamp-2-channel-digital-amplifier',
    'Compact behind-TV amplifier. Confirm mounting location and dimensions before assigning rack space.'),
];
