import type { PowerEvidence } from './types';

const luma = 'https://www.snapav.com/dx/api/dam/v1/collections/5aaae55a-0d38-4b01-a336-2c6f868283b7/items/061b7c4d-413e-4aca-9385-6dc54373cfbb/renditions/5c007d2a-7a4a-44b3-82be-ee764fe12538?binary=true';
// The US Set-Top Box Voluntary Agreement reports on-mode and sleep watts by provider.
// Use the Verizon rows in Table 11. Table 10 of the 2019 report gives the same readings.
const fios = 'https://energy-efficiency.us/wp-content/uploads/2024/09/STB2020AnnualReport.pdf#page=28';

export const sources: Record<string, PowerEvidence> = {
  'LUM-221-NVR-8CH-0T': {
    basis: 'base', watts: 20, url: luma,
    note: 'Up to 20 W for the recorder alone. Add any fitted drives and PoE loads separately.',
  },
  'LUM-221-NVR-8CH-4T': {
    basis: 'base', watts: 20, url: luma,
    note: 'Up to 20 W before the installed 4 TB drive and PoE loads.',
  },
  'NVR-EG08POE-1U4K1': {
    basis: 'supply', watts: 96,
    url: 'https://icr-eb-bucket.s3.amazonaws.com/storage/docs/datasheet/Dat_NVR-EG08POE-1U4K1.pdf#page=2',
    note: '48 V DC at 2 A or 53 V at 1.8 A. The higher adapter limit covers the recorder, drive and PoE.',
  },
  'NVR-MX08POE-1U16MP1-10TB': {
    basis: 'unknown',
    url: 'https://icr-eb-bucket.s3.amazonaws.com/storage/docs/datasheet/Dat_NVR-MX08POE-1U16MP1_D1.05.pdf#page=2',
    note: 'IC Realtime labels the drive-free figure as output. AC consumption with the 10 TB drive is unconfirmed.',
  },
  'NUC13ANHi5': {
    basis: 'supply', watts: 120,
    url: 'https://dlcdnets.asus.com/pub/ASUS/NUC/TPS/NUC13_Pro-AN-TPS_v1.5.pdf#page=17',
    note: 'The Core i5 kit includes a 20 V DC, 120 W adapter. Actual draw varies with configuration.',
  },
  'G5S': {
    basis: 'supply', watts: 36,
    url: 'https://www.gmktec.com/products/gmktec-g5s-mini-pc-intel-celeron-n5095',
    note: 'USB-C adapter limit of 12 V DC at 3 A. The 10 W thermal rating applies only to the processor.',
  },
  'B100S': {
    basis: 'standby', watts: 6,
    url: 'https://bluesoundprofessional.com/product/b100s-network-music-player/',
    note: 'Bluesound specifies 6 W at idle. Playback consumption is unknown.',
  },
  // Cresza links this shared manual under TVAMP2 at https://cresza.net/products.
  // The two-channel model corresponds to the ADTV2.1 column.
  'TVAMP2': {
    basis: 'supply', watts: 140,
    url: 'https://cdn.shopify.com/s/files/1/0891/8971/2146/files/ADTV3.1-2.1-manual_20241129.pdf?v=1756147577#page=10',
    note: 'The two-channel TVAMP2 uses the 28 V DC, 5 A supply. The 7.1 A version is for three channels.',
  },
  'Fios TV One': {
    basis: 'typical', watts: 19.68, url: fios,
    note: 'Verizon VMS4100 on-mode consumption. Sleep draw is 15.44 W.',
  },
  'Fios TV One Mini': {
    basis: 'typical', watts: 8.78, url: fios,
    note: 'Verizon IPC4100 on-mode consumption. Sleep draw is 5.99 W.',
  },
  'Mini PC': {
    basis: 'unknown', url: '',
    note: 'Confirm the computer model and its power adapter.',
  },
  'X1 TV Box': {
    basis: 'unknown', url: 'https://www.xfinity.com/support/articles/x1-hub-vs-companion-box',
    note: 'Identify the Xfinity box model from its label. X1 covers several DVR and client variants.',
  },
};
