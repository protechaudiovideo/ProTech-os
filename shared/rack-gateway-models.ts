import { reference } from './rack-models';

const base = 'https://techspecs.ui.com/unifi/cloud-gateways/';

// Count copper jacks, including the WAN. The additional optical cages are separate.
// Weights are the manufacturer's chassis figures. Account for installed drives separately.
export const gatewayModels = [
  reference('UniFi', 'UDM-Beast', 'networking', { ru: 1, networkPorts: 10, watts: 100, depthIn: 12.8, weightLb: 12.13 },
    ['Dream Machine Beast', 'Dream Machine Beast UDM-Beast', 'UniFi Dream Machine Beast'], base + 'udm-beast',
    'Two drive bays. Front has two GbE, eight 10 GbE, two SFP+ and two SFP28. Rear AC, redundant DC and console.'),
  reference('UniFi', 'UDM-PRO-MAX', 'networking', { ru: 1, networkPorts: 9, watts: 60, depthIn: 11.2, weightLb: 10.4 },
    ['Dream Machine Pro Max', 'Dream Machine Pro Max UDM-PRO-MAX', 'UniFi Dream Machine Pro Max'], base + 'udm-pro-max',
    'Two drive bays. Front has eight GbE, 2.5 GbE WAN and two SFP+. Rear AC and redundant DC.'),
  reference('UniFi', 'UDM-SE', 'networking', { ru: 1, networkPorts: 9, watts: 230, poeBudgetW: 180, depthIn: 11.2, weightLb: 10.9 },
    ['UDM-SE (180W)', 'Dream Machine Special Edition', 'Dream Machine Special Edition UDM-SE (180W)', 'UniFi Dream Machine Special Edition'],
    base + 'udm-se', 'One drive bay. Front has eight GbE PoE, 2.5 GbE WAN and two SFP+. Rear AC and redundant DC. Allow 50 W plus up to 180 W PoE.'),
];
