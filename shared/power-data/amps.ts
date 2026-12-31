import type { PowerEvidence } from './types';

// Pink noise input measurements are operating examples. The amp's speaker
// output, circuit limit and heat dissipation are separate quantities.
const kommander = (watts: number, file: string): PowerEvidence => ({
  basis: 'typical', watts,
  url: 'https://public-files.k-array.com/downloads/datasheet/ka/' + file + '.pdf#page=2',
  note: 'Pink noise at one-eighth rated output into 4 Ω.',
});
const lea = (watts: number, page: number): PowerEvidence => ({
  basis: 'typical', watts,
  url: 'https://leaprofessional.com/wp-content/uploads/2020/12/Connect-Series-AC-Current-and-Thermal-Info-120-VAC.pdf#page=' + page,
  note: '120 V AC at one-eighth output into 4 Ω per channel.',
});

export const amps: Record<string, PowerEvidence> = {
  'KA02 I': kommander(20, 'KA02I_DS_3.0'),
  KA04: kommander(150, 'Kommander_KA04_DS'),
  'Kommander-KA14': kommander(400, 'KA14_datasheet_3.0'),
  KA18: kommander(300, 'KA18_DS'),
  'Kommander-KA28': kommander(800, 'KA28_DS'),
  'Kommander-KA34': kommander(600, 'KA34_DS_0.2'),
  KA68: kommander(1200, 'KA68_DS'),
  'LEA-CONNECT-354': lea(277, 1),
  CS168: lea(256, 2),
  'LEA-CONNECT-168D': lea(256, 2),
  SUBA150: {
    basis: 'rated', watts: 500,
    url: 'https://docs.originacoustics.com/wp-content/uploads/2022/12/SUBA_150_AMP_MANUAL_12-14-22.pdf#page=9',
    note: 'AC inlet rating in the SUBA-150 manual. Confirm the installed nameplate before sizing the circuit.',
  },
  'CSMA 2120': {
    basis: 'rated', watts: 60,
    url: 'https://adn.harmanpro.com/product_documents/documents/1779_1378481646/MNL_JBL_CSMA_090413_Print_original.pdf#page=10',
    note: 'Figure 1.4 shows the CSMA 2120 AC input rating at 100–240 V, 50/60 Hz.',
  },
  'XLS 1502': {
    basis: 'unknown',
    url: 'https://adn.harmanpro.com/product_documents/documents/2555_1431029583/5055568_XLSDC2_MNL_PRINT_050615_original.pdf#page=12',
    note: 'Crown lists speaker output by model. Confirm AC input on the XLS 1502 nameplate.',
  },
};
