import { reference } from './rack-models';

const ui = 'https://techspecs.ui.com/unifi/';
const switching = ui + 'switching/';
const security = ui + 'physical-security/';

// Desktop, DIN rail and wall dimensions don't imply an occupied rack height.
// Use the actual kit or shelf. A PoE-powered switch's budget depends on its feed.
export const unifiModels = [
  reference('UniFi', 'UNVR-G2', 'source', { ru: 1, depthIn: 12.8, weightLb: 13.2, watts: 100, networkPorts: 1 },
    ['NVR G2 (UNVR-G2)', 'Network Video Recorder G2', 'Network Video Recorder G2 UNVR-G2'], security + 'unvr-g2',
    'Four drive bays. Rear 2.5 GbE, 10G SFP+, HDMI Viewport, redundant DC and AC. Add installed drive weight.'),
  reference('UniFi', 'UNVR-Pro', 'source', { ru: 2, depthIn: 12.8, weightLb: 20.8, watts: 160, networkPorts: 1 },
    ['Network Video Recorder Pro', 'Network Video Recorder Pro UNVR-Pro'], security + 'unvr-pro',
    'Seven bays. Front GbE and 10G SFP+. Rear AC and redundant DC. Weight includes brackets. Add installed drive weight.'),
  reference('UniFi', 'UNVR-Instant', 'source',
    { ru: null, width: 'half', depthIn: 8.66, weightLb: 2.3, networkPorts: 7, poeBudgetW: 40 },
    ['Network Video Recorder Instant', 'Network Video Recorder Instant UNVR-Instant'], security + 'unvr-instant',
    'Desktop, 220 × 47 mm face. One HDD, six rear camera ports, one uplink, HDMI Viewport and AC. Allow 9 W plus up to 11 W for a drive and 40 W for PoE.'),
  reference('UniFi', 'USW-Ultra', 'networking', { ru: null, width: 'half', depthIn: 3, weightLb: 0.71, networkPorts: 8 },
    ['Switch Ultra', 'Switch Ultra USW-Ultra', 'Ultra 7-Port Switch'], switching + 'usw-ultra',
    'Seven front PoE+ outputs. Port 8 is the rear uplink and PoE input. Switch uses up to 9 W before outputs. Confirm the feed for a 16–202 W PoE budget.'),
  ...([60, 210] as const).map(w => reference('UniFi', 'USW-Ultra-' + w + 'W', 'networking',
    { ru: null, width: 'half', depthIn: 3, weightLb: 0.71, networkPorts: 8, watts: w, poeBudgetW: w - 8 },
    ['Switch Ultra ' + w + 'W', 'Ultra ' + w + 'W'], switching + 'usw-ultra-' + w + 'w',
    'Seven front PoE+ outputs, one rear uplink. Ratings assume the supplied ' + w + ' W AC adapter. Verify budget if powered through port 8 instead.')),
  reference('UniFi', 'Rack Mount for USW-Ultra', 'accessories', { ru: 1, watts: 0 }, [],
    'https://www.etsy.com/listing/4413736080/19-unifi-switch-ultra-usw-ultra-rack',
    '3DRackMounts modular PETG frame. Illustration shows the single left module with a blank right half. Confirm the chosen module and finish.'),
  reference('UniFi', 'USW-Flex', 'networking', { ru: null, width: 'half', depthIn: 4.22, weightLb: 0.51, networkPorts: 5 },
    ['Flex', 'Switch Flex', 'USW-Flex (46W)', 'Flex USW-Flex (46W)'], switching + 'usw-flex',
    'Port 1 accepts PoE. Ports 2–5 supply PoE+. Allow 5 W for the switch, up to 51 W including output. Confirm 8, 20 or 46 W budget from the source.'),
  reference('UniFi', 'USW-Flex-2.5G-8-PoE', 'networking', { ru: null, width: 'half', depthIn: 3.91, weightLb: 1.25, networkPorts: 9 },
    ['Flex 2.5G PoE', 'Switch Flex 2.5G PoE', 'Flex 2.5G PoE USW-Flex-2.5G-8-PoE'], switching + 'usw-flex-2-5g-8-poe',
    'Eight 2.5 GbE PoE++ outputs. Port 9 is a shared 10G copper or SFP+ uplink. Allow 14 W on PoE or 17 W on DC before outputs. Verify the 16–196 W PoE budget against the feed.'),
  reference('UniFi', 'Mobile Router', 'networking', { ru: null, width: 'half', depthIn: 1.13, weightLb: 0.57, watts: 9, networkPorts: 2 },
    ['UMR-US', 'Mobile Router UMR-US'], ui + 'integrations/umr-us',
    'Standard enclosure, shown upright with antennas. Verify regional SKU and antenna clearance. Bottom edge has USB-C, GbE PoE in, GbE PoE out and 4-pin DC.'),
];
