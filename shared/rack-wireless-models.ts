import { reference } from './rack-models';

// These are complete microphone kits. Only the receiver goes in the elevation.
// Rack width reserves one kit with its ears, even when the receiver is half width.
// Chassis dimensions exclude antennas. Don't use DC adapter ratings as AC draw.
// https://pubs.shure.com/view/guide/SLXD/en-US.pdf#page=43
// https://pubs.shure.com/view/guide/slxd4plus/en-US.pdf#page=34
// https://pubs.shure.com/view/guide/BLX4R/en-US.pdf#page=21
// https://pubs.shure.com/view/guide/BLX/en-US.pdf#page=21
const digital = { ru: 1, depthIn: 5.98, networkPorts: 1 };
const dual = { ...digital, weightLb: 3.2 };
const full = 'SLXD4D dual-channel receiver with two displays and full-width rack kit. External DC supply.';

export const wirelessModels = [
  reference('Shure', 'BLX14/SM31-H11', 'source', { ru: null, width: 'half', weightLb: 0.53, depthIn: 4.06, networkPorts: 0 },
    ['BLX14/SM31-H11 Fitness Headset Wireless Microphone System',
      'Shure BLX14/SM31-H11 Fitness Headset Wireless Microphone System BLX14/SM31-H11',
      'Shure BLX Wireless Fitness Headset System'],
    'https://www.shure.com/en-US/products/wireless-systems/blx_wireless/blx14-sm31-wireless-fitness-headset-set',
    'BLX4 tabletop receiver with internal antennas. Provide a shelf if installed in a rack. External DC supply.'),
  reference('Shure', 'BLX24R/SM58-H10', 'source', { ru: 1, weightLb: 2.2, depthIn: 6.42, networkPorts: 0 },
    ['BLX24R/SM58-H10 Wireless Handheld System', 'Shure BLX24R/SM58-H10 Wireless Handheld System BLX24R/SM58-H10',
      'Shure BLX Wireless Handheld System with SM58'],
    'https://www.shure.com/en-US/products/wireless-systems/blx_wireless/blx24r-sm58-wireless-rack-mount-set',
    'BLX4R single-channel receiver with half-width chassis and rack kit. External DC supply.'),
  reference('Shure', 'SLXD14D-H55', 'source', dual,
    ['SLXD14D-H55 Dual Wireless Bodypack System', 'Shure SLXD14D-H55 Dual Wireless Bodypack System SLXD14D-H55',
      'Shure SLX-D Dual Bodypack System'],
    'https://www.bhphotovideo.com/c/product/1815386-REG/shure_slxd14d_dual_channel_digital_wireless.html/overview', full),
  reference('Shure', 'SLXD24/B58-H55', 'source', { ...digital, weightLb: 1.8 },
    ['Shure SLXD24/B58-H55'], 'https://www.adiglobaldistribution.us/product/SB-SLXD24B5H',
    'SLXD4 single-channel receiver with half-width chassis and rack kit. External DC supply.'),
  reference('Shure', 'SLXD24D+/B58-G57', 'source', { ...digital, weightLb: 2.05 },
    ['Shure SLXD24D+/B58-G57', 'Shure SLX-D+ Dual Handheld System with Beta 58'],
    'https://www.shure.com/en-US/products/wireless-systems/slxd-plus/slxd24dplus-b58?variant=SLXD24D%252B%252FB58-G57',
    'SLXD4D+ dual-channel receiver with a shared display, half-width chassis and rack kit. External DC supply.'),
  reference('Shure', 'SLXD24D/SM58', 'source', dual,
    ['SLXD24D/SM58 Digital Wireless Dual Handheld System',
      'Shure SLXD24D/SM58 Digital Wireless Dual Handheld System SLXD24D/SM58'],
    'https://www.bhphotovideo.com/c/product/1817003-REG/shure_slxd24d_sm58_dual_channel_digital_wireless.html', full),
];
