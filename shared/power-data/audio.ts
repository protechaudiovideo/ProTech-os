import type { PowerEvidence } from './types';

const snap = 'https://www.snapav.com/shop/en/snapav/';

// The Dynamic installation guide uses the same eight-zone diagram for three
// amplifiers. Its printed 200 W label cannot establish the 4- or 6-zone draw.
export const audio: Record<string, PowerEvidence> = {
  'EA-DYN-8D-100': {
    basis: 'unknown', url: snap + 'ea-dyn-8d-100',
    note: 'Episode lists speaker output and AC voltage. The shared wiring diagram shows a different channel count.',
  },
  'EA-DYN-12D-100': {
    basis: 'unknown', url: snap + 'ea-dyn-12d-100',
    note: 'Episode lists speaker output and AC voltage. The shared wiring diagram shows a different channel count.',
  },
  'EA-RSP-16D-100': {
    basis: 'rated', watts: 1600, url: snap + 'ea-rsp-16d-100',
    note: 'Published AC consumption for the 16-channel Response amplifier.',
  },
  'EA-AMP-HYB-2D-1000': {
    basis: 'maximum', watts: 1100, url: snap + 'communication-amplifiers/ea-amp-hyb-2d-1000',
    note: 'Maximum AC input. Episode lists 230 W for typical operation.',
  },
  'EA-COM-DSP-8-4': {
    basis: 'standby', watts: 2,
    url: 'https://help.snapone.com/ebms/Content/Resources/PDFs/EBMS%20DSPSpecsUpdatedbr.pdf#page=2',
    note: 'Sleep mode 2 draws less than 2 W. Active consumption is unspecified.',
  },
  'EA-300-LYNK': {
    basis: 'supply', watts: 10, url: snap + 'ea-300-lynk',
    note: 'USB-C input limit at 5 V DC and 2 A. Wall draw depends on the adapter.',
  },
  'EA-MINI-5.1D-200': {
    basis: 'maximum', watts: 300, url: snap + 'ea-mini-51d-200',
    note: 'Maximum AC input. Network standby draws 1.3 W.',
  },
  'TS-PAMP4-125-V2': {
    basis: 'rated', watts: 130, url: snap + 'ts-pamp4-125-v2',
    note: 'Triad lists 130 W under AC main power for the four-zone V2. Peak draw is unspecified.',
  },
  'TS-PAMP8-125-V2': {
    basis: 'rated', watts: 130, url: snap + 'ts-pamp8-125-v2',
    note: 'Triad lists 130 W under AC main power for the eight-zone V2. Peak draw is unspecified.',
  },
  'TS-SA1-200': {
    basis: 'unknown', url: snap + 'ts-sa1-200',
    note: 'The SA1 guide specifies 100–240 V AC. Its wattage figures describe speaker output.',
  },
  'DSP 2-750 MKIII': {
    basis: 'rated', watts: 1850,
    url: 'https://images.salsify.com/images/zjdd5sso76yuwyqfrop2/93540_93541_DSP%202-750%20MKIII_SONANCE_Amplifier_Manual_2023.pdf#page=15',
    note: 'North American model 93540 at 120 V, both channels driven at full power into 4 Ω. At one-eighth power it draws 290 W.',
  },
  'MA4': {
    basis: 'typical', watts: 270, url: 'https://autonomic.biz/ma4-streaming-amplifier/',
    note: 'Autonomic lists 270 W with all channels at one-eighth power into 4 Ω. Its linked spec sheet gives 235 W for the same test.',
  },
  'AU-M3': {
    basis: 'maximum', watts: 30, url: snap + 'au-m3',
    note: 'Maximum consumption at 100–240 V AC, 50–60 Hz.',
  },
  'AU-AMB-1': {
    basis: 'maximum', watts: 36, url: snap + 'au-amb-1',
    note: 'Published maximum consumption with the included 12 V external supply.',
  },
  'AU-MMS-1E': {
    basis: 'rated', watts: 10, url: snap + 'au-mms-1e',
    note: 'Published input consumption at 100–240 V AC with the included 5 V external supply.',
  },
};
