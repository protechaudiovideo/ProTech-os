import type { PowerEvidence } from './types';

const snap = 'https://www.snapav.com/shop/en/snapav/';
const araknis = 'https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Networking/SupportDocuments/';
const series620 = araknis + '100_S1_Araknis%20620-Series%20L3-Managed-Multi-Gigabit%20PoE_Switch-Data%20Sheets_092223.pdf#page=2';
const unifi = 'https://techspecs.ui.com/unifi/';

export const network: Record<string, PowerEvidence> = {
  'AN-220-RT': {
    basis: 'maximum', watts: 10.82,
    url: araknis + '100_S1_Araknis-220-Series-X20-Multi-Gig-Routers-Data-Sheets_083123.pdf#page=2',
    note: 'Router maximum. Idle load is 1.62 W.',
  },
  'AN-110-SW-R-8': {
    basis: 'rated', watts: 3.7, url: snap + 'an-110-sw-r-8',
    note: 'Published consumption for the eight-port model without PoE.',
  },
  'AN-210-SW-C-8-POE': {
    basis: 'maximum', watts: 71.48, url: snap + 'an-210-sw-c-8-poe',
    note: 'Includes the full 65 W PoE load. The switch alone uses 6.48 W.',
  },
  'AN-620-SW-R-8-POE': {
    basis: 'base', watts: 42.1, url: series620,
    note: 'Maximum without PoE. Typical chassis load is 33.68 W.',
  },
  'AN-620-SW-R-24-POE': {
    basis: 'base', watts: 88.47, url: series620,
    note: 'Maximum without PoE. Typical chassis load is 70.77 W.',
  },
  'TL-SG105': {
    basis: 'maximum', watts: 2.3, url: 'https://www.tp-link.com/us/home-networking/5-port-switch/tl-sg105/v6/',
    note: 'Hardware V6 tested at 220 V, 50 Hz. Confirm the hardware revision.',
  },
  'AMS-1816P': {
    basis: 'unknown',
    url: 'https://www.legrandav.com/-/media/files/luxul/brochures/220148-luxul_april_2022_residential_av_product_guide.pdf?sc_lang=en#page=17',
    note: 'Luxul lists a 185 W PoE output budget. Total AC input is unspecified.',
  },
  'UNVR-Instant': {
    basis: 'base', watts: 9, url: unifi + 'physical-security/unvr-instant',
    note: 'Recorder alone. Budget separately for the drive (up to 11 W) and cameras (up to 40 W PoE).',
  },
  'USW-Ultra': {
    basis: 'base', watts: 9, url: unifi + 'switching/usw-ultra',
    note: 'PoE-fed chassis maximum. With an adapter, allow 8 W before PoE output. Check the installed feed.',
  },
  'USW-Flex': {
    basis: 'poe', watts: 51, url: unifi + 'switching/usw-flex',
    note: 'PoE input maximum including downstream devices. Switch alone uses up to 5 W.',
  },
  'USW-Flex-2.5G-8-PoE': {
    basis: 'base', watts: 17, url: unifi + 'switching/usw-flex-2-5g-8-poe',
    note: 'Adapter-fed chassis maximum. On PoE input allow 14 W before downstream loads.',
  },
  'PoE Gateway': {
    basis: 'supply', watts: 140, url: 'https://eero.com/shop/eero-poe-gateway',
    note: 'Supplied USB-C adapter rating. The gateway shares up to 100 W across PoE outputs.',
  },
  'S33': {
    basis: 'supply', watts: 18,
    url: 'https://arris.my.salesforce-sites.com/consumers/articles/knowledge/Input-Voltage-Amperage-and-Connection-Type-for-Broadband-Products',
    note: 'Adapter output rating from ARRIS Consumer Care, 12 V DC at 1.5 A.',
  },
  'OVRC-300-PRO': {
    basis: 'maximum', watts: 6, url: snap + 'ovrc-300-pro',
    note: 'Gigabit hub maximum. The included supply is rated 5 V DC at 2 A.',
  },
};
