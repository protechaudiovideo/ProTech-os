import { sql } from 'drizzle-orm';
import { db, devices } from '../db';

type Starter = typeof devices.$inferInsert;
type Facts = Pick<Starter, 'ru' | 'weightLb' | 'depthIn' | 'watts' | 'width' | 'networkPorts' | 'outletCount' | 'poeBudgetW' | 'powerCapacityW'>;
const snap = (sku: string) => 'https://www.snapav.com/shop/en/snapav/' + sku.toLowerCase();
function reference(manufacturer: string, model: string, category: string, facts: Facts, aliases: string[] = [],
  productUrl: string | null = snap(model), note = ''): Starter {
  return {
    manufacturer, model, category, productUrl, verified: false, aliases,
    rackMountable: facts.ru ? true : null, width: facts.ru ? 'full' : null, ...facts,
    notes: ('Rack planning reference. ' + note + ' Confirm fit, cooling, cable clearance and unspecified ratings before installation.').trim(),
  };
}

// The catalog uses several different labels for the same SKU. Keep model aliases precise
// so variants with different port counts or recording capacities stay distinguishable.
// Watts are equipment input ratings, including PoE where specified. Never use speaker output.
const starters: Starter[] = [
  reference('Araknis', 'AN-220-RT', 'networking', { ru: 1, depthIn: 6.69 },
    ['Araknis 220 Series Multi-Gig Router', '220-Series Single-WAN Multi-Gigabit VPN Router']),
  reference('Araknis', 'AN-210-SW-R-16-POE', 'networking',
    { ru: 1, networkPorts: 16, poeBudgetW: 130, watts: 173.9, depthIn: 10.23 }),
  ...[16, 24].flatMap(n => [
    reference('Araknis', `AN-220-SW-R-${n}-POE`, 'networking',
      { ru: 1, networkPorts: n, poeBudgetW: n === 16 ? 130 : 190, watts: n === 16 ? 173.9 : 235.65, depthIn: 10.23 },
      [`Araknis 220 Series ${n}-Port PoE+ Switch`, `220 Series L2 Managed Gigabit Switch with Partial PoE+ | ${n}+ 2 Rear Ports`]),
    reference('Araknis', `AN-110-SW-R-${n}`, 'networking',
      { ru: 1, networkPorts: n, poeBudgetW: 0, watts: 18.3, depthIn: 9.05 },
      [`Araknis 110 Series ${n}-Port Gigabit Switch`]),
  ]),
  reference('Ubiquiti (UniFi)', 'Dream Machine Pro', 'networking', { ru: 1, watts: 33, weightLb: 8.6, depthIn: 11.2 },
    ['UDM-Pro', 'UniFi Dream Machine Pro'], 'https://techspecs.ui.com/unifi/cloud-gateways/udm-pro'),
  reference('UniFi', 'USW-16-POE', 'networking', { ru: 1, depthIn: 7.9, weightLb: 6.4, networkPorts: 16, watts: 60, poeBudgetW: 42 },
    ['Standard 16-PoE', 'USW-16-POE (42W)', 'UniFi Switch Standard 16 PoE'], 'https://techspecs.ui.com/unifi/switching/usw-16-poe'),
  reference('UniFi', 'USW-Pro-24-POE', 'networking', { ru: 1, depthIn: 11.2, weightLb: 9.7, networkPorts: 24, watts: 450, poeBudgetW: 400 },
    ['Pro 24 PoE', 'UniFi Switch Pro 24 PoE'], 'https://techspecs.ui.com/unifi/switching/usw-pro-24-poe'),
  reference('UniFi', 'USW-Pro-Max-24-POE', 'networking', { ru: 1, depthIn: 12.8, weightLb: 11.5, networkPorts: 24, watts: 450, poeBudgetW: 400 },
    ['Pro Max 24 PoE', 'USW-Pro-Max-24-POE (400W)', 'UniFi Switch Pro Max 24 PoE'], 'https://techspecs.ui.com/unifi/switching/usw-pro-max-24-poe'),

  reference('WattBox', 'WB-800-IPVM-12', 'power', { ru: 2, depthIn: 3.46, outletCount: 12, powerCapacityW: 1440 },
    ['WattBox 800 Series 12-Outlet Power Conditioner', '800 Series IP Power Conditioner | 12 Individually Controlled & Metered Outlets']),
  reference('WattBox', 'WB-800-IPVM-6', 'power', { ru: 1, depthIn: 2.17, outletCount: 6, powerCapacityW: 1440 },
    ['WattBox 800 Series Six-Outlet Surge Protector', '800 Series IP Surge Protector | 6 Individually Controlled & Metered Outlets']),
  reference('WattBox', 'WB-100-RSW-8', 'power', { ru: 1, outletCount: 8 },
    ['WattBox Eight-Outlet Rack Power Strip', 'Rack Mount Power Strip with 8 Individual Switches']),
  reference('WattBox', 'WB-800-FP', 'accessories', { ru: 1, depthIn: 3.2 },
    ['WattBox Rack Display Panel', 'Rack Mountable Faceplate Display']),
  reference('WattBox', 'WB-OVRC-UPS-1100-1', 'power', { ru: 2, depthIn: 16.14, weightLb: 34.3, powerCapacityW: 990 },
    ['WattBox Rack Battery Backup (1,100 VA)', 'UPS Battery Pack for IP Power Conditioners | 1100 VA']),
  reference('WattBox', 'WB-OVRC-UPS-1500-1', 'power', { ru: 2, depthIn: 20.08, weightLb: 48.3, powerCapacityW: 1350 },
    ['WattBox Rack Battery Backup (1,500 VA)', 'UPS Battery Pack for IP Power Conditioners | 1500 VA']),

  ...[1, 3, 5].map(n => reference('Control4', 'CORE ' + n, 'control', {
    ru: 1, width: n === 5 ? 'full' : 'half', depthIn: n === 5 ? 9.92 : n === 3 ? 5.5 : 5.2,
    weightLb: n === 5 ? 5.9 : n === 3 ? 2.1 : 1.5, watts: n === 5 ? 40 : 18,
  }, [`C4-CORE${n}`, `CORE ${n} Controller`, `Control4 CORE ${n} Controller`], snap('c4-core' + n))),
  reference('Apple', 'TV 4K 128 GB (Wi-Fi and Ethernet)', 'source', { ru: 1, width: 'half', depthIn: 3.66, weightLb: 0.47 },
    ['Apple TV 4K 128 GB (Wi-Fi and Ethernet)', 'MN893LL/A', 'TV 4K Wi-Fi + Ethernet with 128GB storage'], 'https://support.apple.com/en-us/111839'),
  ...[0, 4].map(tb => reference('Luma Surveillance', `LUM-221-NVR-8CH-${tb}T`, 'source',
    { ru: 1, depthIn: 11.16, weightLb: tb ? 10.22 : 8.97, networkPorts: 8, poeBudgetW: 120 },
    [`Luma 221 Series Eight-Channel Recorder (${tb ? '4 TB' : 'No Drive'})`, `221 Series 8-Channel NVR - ${tb}TB HDD`],
    'https://www.snapav.com/dx/api/dam/v1/collections/5aaae55a-0d38-4b01-a336-2c6f868283b7/items/061b7c4d-413e-4aca-9385-6dc54373cfbb/renditions/5c007d2a-7a4a-44b3-82be-ee764fe12538?binary=true')),

  ...(['X2800H', 'S970H', 'S980H'] as const).map(model => {
    const page = { X2800H: '300610', S970H: '300612-01-00-101', S980H: '301130' }[model];
    return reference('Denon', 'AVR-' + model, 'amplification', { ru: 4, weightLb: 21, depthIn: 13.4, watts: model === 'S980H' ? 430 : 500 },
      [`DEN-AVR-${model}`, `Denon ${model} 7.2-Channel Receiver`, model],
      `https://www.denon.com/en-us/product/av-receivers/avr-${model.toLowerCase()}/${page}.html`,
      '6.6 inches high with antennas horizontal. Vertical antennas need 9.3 inches. Allow extra ventilation above the chassis.');
  }),
  // Half-rack chassis with the included blank/ears occupy the whole rail.
  reference('QSC', 'Core Nano', 'control', { ru: 1, depthIn: 11.28, watts: 40 },
    ['Q-SYS Core Nano', 'QSC Core Nano', 'Core Nano DSP'], 'https://www.qsys.com/resource-files/productresources/dn/dsp_cores/core_nano/q_core_nano_specsheet.pdf',
    'Half-width processor with blanking plate. 40 W typical.'),
  reference('Origin Acoustics', 'PROA250.1', 'amplification', { ru: 1, depthIn: 8.4, weightLb: 4.4, watts: 75 },
    ['Origin Acoustics PROA250.1 2-Channel 250W Amplifier'], 'https://originacoustics.com/product/proa250-1-amplifier/',
    'Half-width amplifier with single-unit rack ears.'),
  reference('AVPro Edge', 'AC-MX-42', 'source', { ru: 1, depthIn: 3.7, weightLb: 2, watts: 7 },
    ['18Gbps 4x2 Auto Switching HDMI Matrix Switcher'], 'https://www.avproglobal.com/products/ac-mx-42',
    'Allow a shelf for the 9.17 inch wide matrix and its external supply.'),
  reference('Barco', 'ClickShare C-10', 'source', { ru: 1, width: 'half', depthIn: 5.31, watts: 24 },
    ['Barco Commercial ClickShare C-10', 'Barco ClickShare C-10'], 'https://www.barco.com/en/product/clickshare-c-10'),
  reference('Global Caché', 'IP2IR', 'control', { ru: 1, width: 'half', depthIn: 3.25 },
    ['IP2IR iTach TCP/IP to IR Converter', 'Global Caché IP2IR iTach TCP/IP to IR Converter', 'iTach IP2IR'],
    'https://www.globalcache.com/products/itach/itach-ip/'),
  // Planning allowances only. The proposal does not identify the chassis.
  reference('Generic', 'Mini PC', 'source', { ru: 1, width: 'half' }, ['Mini computer'], null,
    'Provisional shelf position. Check the actual chassis before installation.'),
  reference('Xfinity', 'X1 TV Box', 'source', { ru: 1, width: 'half' }, ['Xfinity X1 TV Box'], null,
    'Provisional shelf position. Confirm the box variant, size and location.'),

  reference('Sonos', 'Port', 'source', { ru: 1, width: 'half', depthIn: 5.43, weightLb: 1.04 },
    ['SONOS-PORT'], 'https://www.sonos.com/en-us/shop/port'),
  reference('Sonos', 'Amp', 'amplification', { ru: 2, width: 'half', depthIn: 8.54, weightLb: 4.63 },
    ['Sonos-Amp'], 'https://www.sonos.com/en-us/shop/amp'),
  reference('Episode', 'EA-AMP-8D-70A', 'amplification', { ru: 2, weightLb: 25, watts: 800 }, [],
    'https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Amplifiers/Cutsheets/EA-AMP-8D-70A_CS.pdf'),
  ...[8, 12].map(n => reference('Episode', `EA-DYN-${n}D-100`, 'amplification', { ru: 2, weightLb: 14, depthIn: 12.2 },
    [`Episode Dynamic ${n}-Channel Amplifier` + (n === 8 ? ' (100 W per Channel)' : ''),
      n === 8 ? 'Dynamic Series Class-D Amplifier | 100W x 8 Channels' : 'Dynamic Series Class-D Amplifier | 12 Channel'])),
  reference('Episode', 'EA-RSP-16D-100', 'amplification', { ru: 2, weightLb: 20.9, depthIn: 16.7 },
    ['Episode Response 16-Channel Amplifier (100 W)', 'Response DSP Amplifier | 100W x 16 Channels']),

  ...[1, 2].flatMap(n => [
    reference('Strong', `SR-VENT-${n}U`, 'accessories', { ru: n, watts: 0 },
      [`Strong ${n}U Vented Panel`, `Rack Vented Panel | ${n}U`]),
    reference('Strong', `SR-SHELF-FIXED-${n}U`, 'accessories', { ru: n, depthIn: 14.75, weightLb: n === 1 ? 5.1 : 5.5, watts: 0 },
      [`Fixed Rack Shelf - Standard Depth | ${n}U`, ...(n === 1 ? ['Strong 1U Standard Shelf'] : [])]),
    reference('Strong', `SR-SHELF-FIXED-${n}U-9D`, 'accessories', { ru: n, depthIn: 9, weightLb: 3.3, watts: 0 },
      [`Strong ${n}U Half-Depth Shelf`, `Fixed Rack Shelf - Half Depth | ${n}U`]),
  ]),
  reference('Strong', 'SR-SHELF-2U', 'accessories', { ru: 2, depthIn: 14.76, watts: 0 },
    ['Strong 2U Standard Shelf', 'Rack Shelf - Standard Depth | 2U']),
  reference('ProTech', 'Branded panel', 'accessories', { ru: 1, watts: 0 }, ['ProTech panel', 'ProTech branded panel'], null, '1U allowance.'),
  reference('Lutron', 'Caséta Smart Hub', 'control', { ru: null }, [], 'https://www.casetawireless.com/us/en/products/expansion-kits-and-smart-bridge'),
  reference('Q-SYS', 'Core 110f', 'control', { ru: 1 }, [], 'https://www.qsys.com/products-solutions/q-sys/processing/core-110f/'),
  reference('Crestron', 'CP4', 'control', { ru: null }, [], 'https://www.crestron.com/Products/Control-Hardware-Software/Hardware/Control-Systems/CP4'),
  reference('Middle Atlantic', 'U1', 'accessories', { ru: 1, watts: 0 }, [], 'https://www.legrandav.com/products/racks'),
];

export async function seedStarterDevices() {
  // Update only legacy seed rows that nobody has touched. A user can deliberately
  // clear a spec, archive a product, upload artwork or enter a different alias.
  await db.insert(devices).values(starters).onConflictDoUpdate({
    target: [devices.manufacturer, devices.model],
    setWhere: sql`not ${devices.verified} and not ${devices.archived} and ${devices.updatedAt} = ${devices.createdAt}
      and ${devices.notes} like 'Unverified starter reference;%'`,
    set: {
      ru: sql`coalesce(${devices.ru}, excluded.ru)`,
      width: sql`coalesce(${devices.width}, excluded.width)`,
      weightLb: sql`coalesce(${devices.weightLb}, excluded.weight_lb)`,
      watts: sql`coalesce(${devices.watts}, excluded.watts)`,
      depthIn: sql`coalesce(${devices.depthIn}, excluded.depth_in)`,
      networkPorts: sql`coalesce(${devices.networkPorts}, excluded.network_ports)`,
      poeBudgetW: sql`coalesce(${devices.poeBudgetW}, excluded.poe_budget_w)`,
      outletCount: sql`coalesce(${devices.outletCount}, excluded.outlet_count)`,
      powerCapacityW: sql`coalesce(${devices.powerCapacityW}, excluded.power_capacity_w)`,
      rackMountable: sql`coalesce(${devices.rackMountable}, excluded.rack_mountable)`,
      aliases: sql`case when cardinality(${devices.aliases}) = 0 then excluded.aliases else ${devices.aliases} end`,
      notes: sql`excluded.notes`,
    },
  });
}
