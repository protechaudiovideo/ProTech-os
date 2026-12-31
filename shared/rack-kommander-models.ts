import { reference } from './rack-models';

// Kommander specifies consumption under 1/8-rated pink noise, not the
// maximum AC input. Keep the test point in notes, never as a circuit rating.
const sheet = 'https://public-files.k-array.com/downloads/datasheet/ka/';
const pair = 'K-RACK24';
const paired = 'Allow 2U for a shelf. Check K-RACK24 for paired mounting.';
export const kommanderModels = [
  reference('K-Array', 'KA02 I', 'amplification',
    { ru: 2, width: 'half', depthIn: 6.7, weightLb: 1.5, networkPorts: 1, requiredRackKit: pair },
    ['Kommander-KA02 I'], sheet + 'KA02I_DS_3.0.pdf',
    paired + ' External 24 V DC supply. 20 W at 1/8 power.'),
  // Published 1.2 kg and 1.5 lb weights conflict. Confirm before load calculations.
  reference('K-Array', 'KA04', 'amplification',
    { ru: 2, width: 'half', depthIn: 12.6, networkPorts: 1, requiredRackKit: pair },
    ['Kommander-KA04'], sheet + 'Kommander_KA04_DS.pdf',
    paired + ' powerCON TRUE inlet. 150 W at 1/8 power. Confirm weight.'),
  // KA14 and KA14 I have different chassis, controls and connections.
  reference('K-Array', 'Kommander-KA14', 'amplification',
    { ru: 2, depthIn: 12, weightLb: 8.37, networkPorts: 0 },
    ['KA14'], sheet + 'KA14_datasheet_3.0.pdf',
    'Original touchscreen version. USB or RS485 control. 400 W at 1/8 power. Confirm the exact revision.'),
  ...([
    ['KA18', 'KA18_DS.pdf', 15.4, 300],
    ['KA28', 'KA28_DS.pdf', 16.3, 800],
    ['KA34', 'KA34_DS_0.2.pdf', 15.4, 600],
    ['KA68', 'KA68_DS.pdf', 18.3, 1200],
  ] as const).map(([code, pdf, weightLb, draw]) => {
    const long = 'Kommander-' + code;
    const model = code === 'KA28' || code === 'KA34' ? long : code;
    return reference('K-Array', model, 'amplification', { ru: 2, depthIn: 17, weightLb, networkPorts: 1 },
      [model === code ? long : code], sheet + pdf, 'powerCON TRUE inlet and link. ' + draw + ' W at 1/8 power.');
  }),
  reference('Crown', 'XLS 1502', 'amplification', { ru: 2, depthIn: 7.7, weightLb: 8.6, networkPorts: 0 },
    ['NXLS1502-0-US'], 'https://www.crownaudio.com/en-US/products/xls-1502',
    'XLS DriveCore 2. Stereo with balanced and unbalanced inputs.'),
];
