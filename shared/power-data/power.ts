import type { PowerEvidence } from './types';

const snap = 'https://www.snapav.com/shop/en/snapav/';
const guides = 'https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/PowerManagement/ManualsAndGuides/';
const upsGuide = guides + 'WB-OVRC-UPS_Manual_200427tw.pdf#page=14';
const unifi = 'https://techspecs.ui.com/unifi/accessories/';

// Keep the load downstream of a power device separate from its own draw.
// Unknown consumption must not double-count the outlets or imply zero loss.
export const power: Record<string, PowerEvidence> = {
  'WB-250-IPW-2': {
    basis: 'typical', watts: 2, url: snap + 'wb-250-ipw-2',
    note: 'With an active wired LAN connection. Wi-Fi consumption is unspecified.',
  },
  'WB-300-IP-3': {
    basis: 'unknown', url: snap + 'surge-conditioning/wb-300-ip-3',
    note: 'The three controlled outlets share a load rating. Controller consumption is unspecified.',
  },
  'WB-200-CE-4': {
    basis: 'unknown', url: guides + 'WB_200_Manual.pdf#page=8',
    note: 'The four outlets share a current rating. The guide gives no separate draw for the conditioner.',
  },
  'WB-800-IPVM-12': {
    basis: 'unknown', url: guides + 'WB-800-IPVM-12_QSG.pdf#page=4',
    note: 'The 1,440 W rating covers connected loads. The controller draw is unspecified. The separate accessory outlet is unmetered.',
  },
  'WB-800-IPVM-6': {
    basis: 'unknown', url: snap + 'wb-800-ipvm-6',
    note: 'The 1,440 W rating covers connected loads. The six-outlet controller draw is unspecified.',
  },
  'WB-100-RSW-8': {
    basis: 'unknown', url: guides + 'WB-100-RSW-8_Manual.pdf#page=3',
    note: 'The strip lists a shared current rating for eight outlets. No separate draw is specified.',
  },
  'WB-800-FP': {
    basis: 'unknown', url: guides + '200-00731-A_WB-800-FP-QSG_DraftM.pdf#page=4',
    note: 'The display needs its own IEC power cord. Use the dedicated accessory outlet on the WB-800-IPVM-12 or an always-on outlet. Display draw is unspecified.',
  },
  'WB-OVRC-UPS-1100-1': {
    basis: 'unknown', url: upsGuide,
    note: '990 W is output capacity. The guide lists conversion efficiency without a separate idle or charging draw.',
  },
  'WB-OVRC-UPS-1500-1': {
    basis: 'unknown', url: upsGuide,
    note: '1,350 W is output capacity. The guide lists conversion efficiency without a separate idle or charging draw.',
  },
  OR500LCDRM1U: {
    basis: 'unknown', url: 'https://www.cyberpowersystems.com/product/ups/smart-app-lcd/or500lcdrm1u/',
    note: 'CyberPower lists 300 W of output capacity. Idle draw and battery charging consumption are unspecified.',
  },
  'UPS-2U-US': {
    basis: 'unknown', url: unifi + 'ups-2u-us',
    note: '1,000 W is backup output capacity. Idle draw and battery charging consumption are unspecified.',
  },
  'UPS-Tower-US': {
    basis: 'unknown', url: unifi + 'ups-tower-us',
    note: '600 W is backup output capacity. Idle draw and battery charging consumption are unspecified.',
  },
  'USP-PDU-Pro': {
    basis: 'unknown', url: unifi + 'usp-pdu-pro',
    note: '1,875 W is the combined AC outlet limit. The 40 W internal supply rating does not isolate the controller draw.',
  },
};
