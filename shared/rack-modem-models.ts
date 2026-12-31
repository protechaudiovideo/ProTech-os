import { reference } from './rack-models';

// A desktop footprint alone does not reserve a shelf or a rack unit.
export const modemModels = [
  reference('UniFi', 'UCI', 'networking', { ru: 1, depthIn: 3.15, weightLb: 3.5, watts: 25, networkPorts: 1 },
    ['Cable Internet', 'Cable Internet Modem', 'Cable Internet UCI'], 'https://techspecs.ui.com/unifi/integrations/uci',
    '2.5 GbE on the front. Coax and AC on the rear. Weight includes mounting brackets.'),
  reference('UniFi', 'UCK-G2-SSD', 'control', { ru: null, width: 'half', depthIn: 5.28, weightLb: 1.2, watts: 9.6, networkPorts: 1 },
    ['CloudKey+ UCK-G2-SSD', 'CloudKey+ SSD'], 'https://techspecs.ui.com/unifi/accessories/uck-g2-ssd',
    'CloudKey+ with SSD. Rear GbE PoE input or optional USB-C Quick Charge adapter. Rack accessory sold separately.'),
  reference('eero', 'PoE Gateway', 'networking', { ru: null, width: 'full', depthIn: 5.3, weightLb: 2.6, networkPorts: 10, poeBudgetW: 100 },
    ['10-Port PoE Gateway'], 'https://eero.com/shop/eero-poe-gateway',
    'Ports 1–8 deliver 2.5 GbE PoE+. Ports 9 and 10 are 10 GbE. One 140 W USB-C adapter connects at either end. Separate eero 1U shelf requires removing the feet.'),
  reference('Arris', 'S33', 'networking', { ru: null, width: 'half', networkPorts: 2 },
    ['SURFboard S33'], 'https://www.surfboard.com/products/cable-modems/s33/',
    'Keep upright with ventilation clearance. Rear 2.5 GbE above 1 GbE, coax and DC input. Verify provider support before using the second Ethernet jack.'),
  reference('OvrC', 'OVRC-300-PRO', 'control', { ru: 1, width: 'half', networkPorts: 1 },
    ['Pro Lifetime License + Gigabit Hub', 'Pro Hub with Lifetime License'], 'https://www.snapav.com/shop/en/snapav/ovrc-300-pro',
    'Physical hub with included ears, shown in the 1U side position. One Gigabit Ethernet input and 5V DC. USB and HDMI reserved for future use.'),
];
