import type { PowerEvidence } from './types';

const qio = 'https://www.qsys.com/resource-files/productresources/dn/qio_series/q_dn_qsys_qioseries_usermanual_en.pdf';
const shure = 'https://pubs.shure.com/view/guide/';
const slxd = shure + 'SLXD/en-US.pdf#page=44';

// The PS24 supplies 12 V DC. Use each receiver's current rating with that supply.
// https://pubs.shure.com/view/guide/PS/en-US.pdf#page=4
// https://www.shure.com/en-US/products/wireless-systems/blx_wireless/blx4r
// PoE values reserve switch power, including cable loss. They are not AC loads.
export const pro: Record<string, PowerEvidence> = {
  'Core Nano': {
    basis: 'typical', watts: 40,
    url: 'https://www.qsys.com/resource-files/productresources/dn/dsp_cores/core_nano/q_core_nano_specsheet.pdf#page=2',
    note: 'Typical processor consumption with the internal AC supply.',
  },
  'Core 110f': {
    basis: 'maximum', watts: 120,
    url: 'https://www.qsys.com/products-solutions/q-sys/processing/core-110f/',
    note: 'Maximum AC input. Q-SYS lists 60 W typical.',
  },
  'CORE 8 FLEX': {
    basis: 'typical', watts: 40,
    url: 'https://www.qsys.com/products-solutions/q-sys/processing/core-8-flex/',
    note: 'Typical processor consumption. Peak load is unspecified.',
  },
  'MP-M80': {
    basis: 'rated', watts: 85,
    url: 'https://www.qsys.com/resource-files/productresources/mix/mp-m_series/q_mix_mp_m40_m80_usermanual.pdf#page=8',
    note: 'The mixer manual lists approximately 85 W at the AC inlet, 100–240 V, 50/60 Hz.',
  },
  'SPA-QF 60X4': {
    basis: 'standby', watts: 23,
    url: 'https://www.qsys.com/resource-files/productresources/amp/spa-q/q_amp_spa-q_ac_current_draw_and_thermal_dissipation.pdf#page=2',
    note: 'Idle at 120 V. Power save uses 9 W. At 1/8 power with pink noise into 8 Ω per channel, Q-SYS reports 0.56 A and 0.87 power factor.',
  },
  'QIO-GP8X8': {
    basis: 'poe', watts: 15.4, url: qio + '#page=18',
    note: 'Reserve one 802.3af Class 3 switch port unless powered by the optional 24 V DC supply.',
  },
  'QIO-ML2X2': {
    basis: 'poe', watts: 15.4, url: qio + '#page=14',
    note: 'Reserve one 802.3af Class 3 switch port unless powered by the optional 24 V DC supply.',
  },
  'BLX14/SM31-H11': {
    basis: 'supply', watts: 2.82, url: shure + 'BLX/en-US.pdf#page=21',
    note: 'BLX4 receiver only, 235 mA at 12 V DC with PS24. The bodypack runs on batteries.',
  },
  'BLX24R/SM58-H10': {
    basis: 'supply', watts: 3.12, url: shure + 'BLX4R/en-US.pdf#page=22',
    note: 'BLX4R receiver only, 260 mA at 12 V DC with PS24. The handheld runs on batteries.',
  },
  'SLXD14D-H55': {
    basis: 'supply', watts: 9, url: slxd,
    note: 'One SLXD4D dual receiver, 15 V DC at 600 mA. Excludes the two battery-powered bodypacks.',
  },
  'SLXD24/B58-H55': {
    basis: 'supply', watts: 9, url: slxd,
    note: 'SLXD4 receiver only, 15 V DC at 600 mA. The handheld runs on batteries.',
  },
  'SLXD24D/SM58': {
    basis: 'supply', watts: 9, url: slxd,
    note: 'One SLXD4D dual receiver, 15 V DC at 600 mA. Excludes both battery-powered handhelds.',
  },
  'SLXD24D+/B58-G57': {
    basis: 'supply', watts: 5.4, url: shure + 'slxd4plus/en-US.pdf#page=34',
    note: 'One SLXD4D+ dual receiver, 15 V DC at 360 mA. Excludes both battery-powered handhelds.',
  },
  'MC-TX1-RACK': {
    basis: 'poe', watts: 46.2,
    url: 'https://www.justaddpower.com/wp-content/uploads/2025/08/MC-TX1_Rack_Spec.pdf#page=2',
    note: 'Three separate 802.3af switch ports for encoders A, B and C. Reserve 15.4 W per port, 46.2 W total.',
  },
  'MC-TX1': {
    basis: 'poe', watts: 15.4,
    url: 'https://www.justaddpower.com/wp-content/uploads/2023/02/jp-mc-tx1-spec.pdf#page=2',
    note: 'One 802.3af port. If an external 5–18 V DC supply is used instead, its rating is 10 W.',
  },
  'MC-RX1': {
    basis: 'poe', watts: 15.4,
    url: 'https://www.justaddpower.com/wp-content/uploads/2023/02/jp-mc-rx1-spec.pdf#page=2',
    note: 'One 802.3af port for the current PoE-only decoder. Check the hardware revision on older units.',
  },
  'DDS-BTN44': {
    basis: 'poe', watts: 15.4, url: 'https://rdlnet.com/product/dds-btn44/',
    note: 'Allow one 802.3af Class 0 switch port for the Dante wall interface. Actual draw is unspecified.',
  },
  'MRX-5': {
    basis: 'supply', watts: 12, url: 'https://www.urc-automation.com/download/54167/#page=10',
    note: 'Controller input rating with external adapter, 12 V DC at 1 A.',
  },
};
