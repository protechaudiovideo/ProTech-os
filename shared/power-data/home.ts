import type { PowerEvidence } from './types';

const sonosStandby = 'https://support.sonos.com/en-us/article/sonos-standby-power-consumption';

export const home: Record<string, PowerEvidence> = {
  'Amp Multi': {
    basis: 'typical', watts: 180,
    url: 'https://www.sonos.com/en-us/guides/sonosampmulti',
    note: '180 W with all channels at 1/8 power into 8 Ω. Idle draw is 5.4 W.',
  },
  // Sonos publishes active heat dissipation for Amp, which excludes power sent to speakers.
  'Amp': {
    basis: 'standby', watts: 7.3, url: sonosStandby,
    note: '7.3 W at 120 V with no audio playing. Active draw is unknown.',
  },
  'Connect:Amp': {
    basis: 'standby', watts: 6.2, url: sonosStandby,
    note: '6.2 W at 120 V with no audio playing. Active draw is unknown.',
  },
  'Port': {
    basis: 'supply', watts: 12,
    url: 'https://www.sonos.com/en-us/guides/port',
    note: 'Adapter output is 12 W (12 V DC, 1 A). AC draw is unknown.',
  },
  'A1842': {
    basis: 'typical', watts: 5.77,
    url: 'https://www.apple.com/environment/pdf/products/appletv/Apple_TV_4K_PER_sept2017.pdf#page=2',
    note: '5.77 W streaming 4K HDR over Wi-Fi at 115 V (1st generation).',
  },
  'TV 4K 128 GB (Wi-Fi and Ethernet)': {
    basis: 'typical', watts: 2.31,
    url: 'https://www.apple.com/environment/pdf/products/appletv/Apple_TV_4K_PER_Oct2022.pdf#page=9',
    note: '2.31 W streaming 4K HDR over Wi-Fi at 115 V (3rd generation). Ethernet draw is unspecified.',
  },
  'Caséta Smart Hub': {
    basis: 'typical', watts: 1.3,
    url: 'https://assets.lutron.com/a/documents/369816_Smart_Bridge_Pro_Spec.pdf#page=3',
    note: '1.3 W for both hub versions with Ethernet connected, LED on and 5 V adapter.',
  },
  'IP2IR': {
    basis: 'supply', watts: 1.25,
    url: 'https://www.globalcache.com/products/itach/itach-ip/',
    note: '1.25 W at the specified 5 V DC input of 250 mA. Check older units for a different power rating.',
  },
};
