import { reference } from './rack-models';

// X32 specifications: https://mediadl.musictribe.com/media/sys_master/hac/h6e/8849557880862.pdf#page=9
// XR18 specifications: https://mediadl.musictribe.com/media/PLM/data/docs/X-AIR/M_BE_0605-AAA_X-AIR_FR.pdf#page=33
// CSMA drawings and dimensions: https://jblpro.com/en/product_documents/mnl_jbl_csma_090413_printpdf#page=10
export const mixerModels = [
  reference('Behringer', 'X32 RACK', 'control', { ru: 3, depthIn: 11.3, weightLb: 14.4, watts: 60, networkPorts: 1 },
    ['0604-AAA', 'X32 RACK Digital Mixer'], 'https://behringer.com/en/products/0604-AAA',
    'X-USB expansion card shown. Remote is Ethernet. AES50 and Ultranet use separate audio connections.'),
  reference('Behringer', 'XR18', 'control', { ru: 3, depthIn: 5.5, weightLb: 7.1, watts: 30, networkPorts: 1 },
    ['0605-AAD', 'X AIR XR18'], 'https://behringer.com/en/products/0605-AAD',
    'With rack ears installed. Allow side access to AC power and front clearance for cables and antenna.'),
  reference('JBL', 'CSMA 2120', 'amplification', { ru: 1, depthIn: 11.9, weightLb: 12.1, networkPorts: 0 },
    ['CSMA2120', 'JF-CSMA2120', 'Professional CSMA 2120 8-Input, 2-Output Commercial Mixer-Amplifier 120Wx1 at 70V'],
    'https://jblpro.com/en-US/products/csma-240-280-2120',
    'The two CSR-V modular sockets are for remote volume controls. Keep them off the Ethernet switch.'),
];
