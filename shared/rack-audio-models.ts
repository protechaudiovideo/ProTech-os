import { reference } from './rack-models';

// Snap One's product galleries show these specific faces, including the variants
// whose catalog SKU is a UPC. Audio output ratings are not electrical loads.
export const audioModels = [
  reference('Episode', 'EA-AMP-HYB-2D-1000', 'amplification', { ru: 1, depthIn: 12, weightLb: 12, networkPorts: 1 },
    ['70V IP-Enabled Amplifier | 500W x 2', 'Episode Dual 500 W Network Amplifier'],
    'https://www.snapav.com/shop/en/snapav/communication-amplifiers/ea-amp-hyb-2d-1000'),
  reference('Episode', 'EA-COM-DSP-8-4', 'control', { ru: 1, depthIn: 14, weightLb: 7, networkPorts: 1 },
    ['Business Music Solution Digital Signal Processor - 8x4']),
  reference('Episode', 'EA-300-LYNK', 'source', { ru: 1, width: 'half', depthIn: 3.375, weightLb: 0.4, networkPorts: 1 },
    ['Lynk Audio Casting Interface', 'Episode Lynk Audio Interface'], undefined, 'Shelf allowance. Allow room for the external power supply.'),
  reference('Episode', 'EA-MINI-5.1D-200', 'amplification', { ru: 1, depthIn: 8.31, weightLb: 5, networkPorts: 1 },
    ['Mini AV Receiver | 5.1 Channel', 'Mini AV Receiver | 5.1 Channel EA-MINI-5.1D-200'],
    'https://www.snapav.com/shop/en/snapav/ea-mini-51d-200', 'Allow a full shelf for the 10.63 inch chassis.'),
  reference('Episode', 'EA-RSP-2D-200', 'amplification', { ru: 1, depthIn: 8.3, weightLb: 7.93, networkPorts: 1, watts: 200 },
    ['Response DSP Amplifier | 200W x 2 Channels', 'Response DSP Amplifier | 200W x 2 Channels EA-RSP-2D-200',
      'Episode Response 2-Channel Amplifier (200 W)']),
  ...[8, 12].map(channels => {
    const sku = channels === 8 ? '842822043274' : '842822045001';
    const label = 'Response DSP Amplifier ' + (channels === 8 ? '|' : '-') + ' 100W x ' + channels + ' Channels';
    return reference('Episode', 'EA-RSP-' + channels + 'D-100', 'amplification',
      { ru: 2, depthIn: 16.7, weightLb: channels === 8 ? 18.7 : 19.8, networkPorts: 1, watts: channels === 8 ? 800 : 1200 },
      [sku, label, label + ' ' + sku, 'Episode Response ' + channels + '-Channel Amplifier (100 W)']);
  }),
  ...[4, 8].map(zones => {
    const model = 'TS-PAMP' + zones + '-125-V2';
    const label = zones + '-Zone Power Amplifier | ' + zones * 2 + '-Channel x 125W';
    return reference('Triad Speakers', model, 'amplification', { ru: 1, depthIn: 11.44 },
      [label, label + ' ' + model, 'Triad ' + (zones === 4 ? 'Four' : 'Eight') + '-Zone Amplifier (' + zones * 2 + ' × 125 W)']);
  }),
  ...[8, 16].map(zones => {
    const model = zones === 8 ? 'TS-AMS8-V2' : 'TS-AMS16';
    const label = zones + '-Zone AMS Audio Matrix Switch';
    return reference('Triad Speakers', model, 'source',
      { ru: zones === 8 ? 1 : 2, depthIn: 10.38, networkPorts: 1, watts: zones === 8 ? 10 : 20 },
      [label, label + ' ' + model, 'Triad ' + (zones === 8 ? 'Eight' : '16') + '-Zone Audio Matrix']);
  }),
  reference('Triad Speakers', 'TS-SA1-200', 'amplification', { ru: 2, width: 'half', requiredRackKit: 'TS-SA1RM-BL' },
    ['Ryff-Enabled 200W x 2 Streaming Amplifier', 'Triad Ryff Streaming Amplifier (2 × 200 W)'],
    undefined, 'The optional SA1 rack mount holds one or two amplifiers.'),
  reference('Sonance', 'DSP 2-750 MKIII', 'amplification', { ru: 2, depthIn: 17.22, networkPorts: 1 },
    ['93540', 'DSP 2-750 MKIII 93540', 'Sonance Sonamp Two-Channel DSP Amplifier'], 'https://sonance.com/products/93540'),
  reference('Autonomic', 'MA4', 'amplification', { ru: 2, weightLb: 14.3, networkPorts: 1 },
    ['AU-MA4', 'MA4 Streaming Amplifier', 'MA4 Streaming Amplifier MA4', 'Autonomic MA4 Four-Zone Streaming Amplifier'],
    'https://www.snapav.com/shop/en/snapav/au-ma4', 'Allow 2U with feet removed. Confirm chassis depth before mounting.'),
  reference('Autonomic', 'AU-M3', 'source', { ru: 1, depthIn: 10, weightLb: 5, networkPorts: 1 },
    ['M3 Music Server', 'M3 Music Server AU-M3']),
  reference('Autonomic', 'AU-AMB-1', 'source', { ru: 1, width: 'half', depthIn: 5, weightLb: 1.25, networkPorts: 1 },
    ['Advanced Music Bridge', 'Advanced Music Bridge AU-AMB-1'], undefined, 'Shelf allowance with feet removed.'),
  reference('Autonomic', 'AU-MMS-1E', 'source', { ru: 1, width: 'half', depthIn: 3.9, weightLb: 1, networkPorts: 1 },
    ['eSeries Music Streamer', 'eSeries Music Streamer AU-MMS-1E'], undefined, 'Allow a shelf or mounting brackets.'),
];
