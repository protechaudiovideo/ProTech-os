import { reference } from './rack-models';

// Reserve whole units for the chassis, with antennas horizontal. Shelf thickness,
// cable bends and cooling clearance must be checked in the individual rack.
const shelf = 'Use a load-rated shelf. Dimensions include horizontal antennas.';
export const receiverModels = [
  reference('Denon', 'AVR-X3900H', 'amplification', { ru: 4, depthIn: 15.3, weightLb: 27.6, watts: 660 },
    ['Denon AVR-X3900H', 'X3900H'], 'https://www.denon.com/en-us/product/x-series-av-receivers/avr-x3900h/301129-new.html', shelf),
  reference('Denon', 'AVR-X6800H', 'amplification', { ru: 4, depthIn: 15.3, weightLb: 34.4, watts: 750 },
    ['AVRX6800HBKE3', 'Denon AVR-X6800H AVRX6800HBKE3', 'X6800H'],
    'https://www.denon.com/en-us/product/av-receivers/avr-x6800h/300794.html', shelf),
  reference('Marantz', 'STEREO 70s', 'amplification', { ru: 3, depthIn: 15.2, weightLb: 18.5, watts: 210 },
    ['MAR-STEREO-70S', 'Stereo 70S AV Receiver', 'Marantz Stereo 70S AV Receiver MAR-STEREO-70S'],
    'https://www.marantz.com/en-us/product/amplifiers/stereo-70s/300789.html', shelf),
  reference('Marantz', 'CINEMA 50', 'amplification', { ru: 4, depthIn: 15.9, weightLb: 29.8, watts: 680 },
    ['Cinema50', 'Marantz CINEMA 50 Cinema50', 'Marantz Cinema 50 Surround Receiver (Black)'],
    'https://www.marantz.com/en-us/product/av-receivers/cinema-50/300616.html', shelf),
  reference('Marantz', 'AV 20', 'source', { ru: 5, depthIn: 18, weightLb: 33.1, watts: 90 },
    ['AV20', 'Marantz AV20'], 'https://www.marantz.com/en/product/av-processors-pre-amplifiers/av-20/AV20.html', shelf),
  reference('Marantz', 'AV 30', 'source', { ru: 5, depthIn: 16.3, weightLb: 24.5, watts: 80 },
    ['MAR-AV30', 'AV 30 11.4 Channel AV Preamplifier', 'Marantz AV 30 11.4 Channel AV Preamplifier MAR-AV30', 'Marantz AV 30 Theater Processor'],
    'https://www.marantz.com/en-us/product/av-processors-pre-amplifiers/av-30/301018.html', shelf),
  reference('Denon', 'HEOS Link HS2', 'source', { ru: 2, width: 'half', depthIn: 5.91, weightLb: 2.88, watts: 20 },
    ['DEN-HEOS-LINK', 'Denon HEOS Link DEN-HEOS-LINK', 'Denon HEOS Link HS2'],
    'https://assets.denon.com/documentmaster/us/heoslinkhs2_all_en_08052020.pdf', 'Check the HS2 revision before wiring.'),
  reference('ASUS', 'NUC13ANHi5', 'source', { ru: 2, width: 'half', depthIn: 4.41 },
    ['ASUS Intel NUC 13 PRO NUC13ANHi5', 'ASUS NUC 13 Pro Mini PC'],
    'https://dlcdnets.asus.com/pub/ASUS/NUC/TPS/NUC13_Pro-AN-TPS_Re1.3.pdf', 'Tall chassis on a shelf. Reserve space for the external adapter.'),
  reference('GMKtec', 'G5S', 'source', { ru: 2, width: 'half', depthIn: 2.84, weightLb: 0.45 },
    ['G5S Mini PC Intel N5095 8GB LPDDR4 128GB SSD Desktop Computer', 'GMKtec Mini PC (8 GB, 128 GB)'],
    'https://www.gmktec.com/products/gmktec-g5s-mini-pc-intel-celeron-n5095',
    '44.5 mm chassis on a shelf. USB-C power via 12 V, 3 A adapter.'),
];
