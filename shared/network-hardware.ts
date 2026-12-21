import type { NetworkHardware as Hardware, PowerMode } from './network-types';

// Verified profiles, independent of product descriptions, price and orderability.
// Ports are one-based physical labels. Dedicated WAN and management ports aren't LAN capacity.
const verified = '2026-12-20';
const ui = (sku: string, section = 'switching') =>
  'https://techspecs.ui.com/unifi/' + section + '/' + sku.toLowerCase().replace(/\./g, '-');
const snap = (sku: string) => 'https://www.snapav.com/shop/en/snapav/' + sku.toLowerCase();
const series220 =
  'https://www.snapav.com/dx/api/dam/v1/collections/8f4e6cee-8bea-4c66-8333-cbd19114b123/items/15e0d816-c8af-49b8-b518-b168f58884b0/renditions/180b1421-9481-484b-ac7b-f5b5a67e3b9e?binary=true';
const series620 =
  'https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Networking/SupportDocuments/100_S1_Araknis%20620-Series%20L3-Managed-Multi-Gigabit%20PoE_Switch-Data%20Sheets_092223.pdf';
const gig = [1000, 100, 10],
  multi = [2500, ...gig],
  ten = [10000, 5000, ...multi];
const sfp = [1000],
  sfpPlus = [10000, 1000],
  sfp28 = [25000, ...sfpPlus];
type Ports = NonNullable<Hardware['ports']>;
function bank(
  first: number,
  last: number,
  rates: number[],
  watts = 0,
  media: Ports[number]['media'] = 'copper',
  input = false,
): Ports {
  const poe = watts >= 90 ? 'PoE+++' : watts >= 60 ? 'PoE++' : watts > 15.4 ? 'PoE+' : watts ? 'PoE' : 'none';
  return Array.from({ length: last - first + 1 }, (_, i) => ({
    number: first + i,
    rates,
    media,
    poe,
    watts,
    ...(input ? { input } : {}),
  }));
}

export const NETWORK_HARDWARE: Hardware[] = [];
function fixed(sku: string, name: string, budget: number, ports: Ports, aliases: string[] = [], source?: string) {
  const gateway = sku.startsWith('UDM-') || sku === 'AN-220-RT';
  NETWORK_HARDWARE.push({
    sku,
    name,
    aliases,
    kind: gateway ? 'gateway' : 'switch',
    brand: sku.startsWith('AN-') ? 'Araknis' : 'UniFi',
    ports,
    feed: 'AC',
    budgets: { AC: budget },
    source: source ?? ui(sku, gateway ? 'cloud-gateways' : 'switching'),
    verified,
  });
}

// One LAN jack. The dedicated WAN is never counted as a client port.
fixed(
  'AN-220-RT',
  '220 Multi-Gig VPN Router',
  0,
  bank(1, 1, multi),
  [],
  'https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Networking/SupportDocuments/100_S1_Araknis-220-Series-X20-Multi-Gig-Routers-Data-Sheets_083123.pdf#page=2',
);

for (const [count, budget] of [
  [8, 64],
  [16, 130],
  [24, 190],
]) {
  for (const face of ['R', 'F']) {
    fixed(
      'AN-220-SW-' + face + '-' + count + '-POE',
      '220 ' + count + ' PoE+ · ' + (face === 'R' ? 'rear' : 'front'),
      budget,
      [...bank(1, count, gig, 30), ...bank(count + 1, count + 2, sfp, 0, 'fiber')],
      count === 8 && face === 'R' ? ['220 Series L2 Managed Gigabit Switch with Partial PoE+ | 8 + 2 Rear Ports'] : [],
      series220,
    );
  }
  const sku = 'AN-110-SW-R-' + count;
  fixed(sku, '110 ' + count + ' · rear', 0, bank(1, count, gig), [], snap(sku));
}
for (const count of [8, 24]) {
  fixed(
    'AN-620-SW-R-' + count + '-POE',
    '620 ' + count + ' PoE++',
    count * 30,
    [...bank(1, count, [2500, 1000, 100], 60), ...bank(count + 1, count + 2, sfpPlus, 0, 'fiber')],
    count === 24 ? ['620-Series L3 Managed Multi-Gigabit PoE++ Switch (24-Port)'] : [],
    series620,
  );
}
fixed(
  'USW-16-POE',
  'Standard 16 PoE',
  42,
  [...bank(1, 8, gig, 32), ...bank(9, 16, gig), ...bank(17, 18, sfp, 0, 'fiber')],
  ['USW-16-POE (42W)'],
);
fixed('USW-24', 'Standard 24', 0, [...bank(1, 24, gig), ...bank(25, 26, sfp, 0, 'fiber')], ['Standard 24']);
fixed(
  'USW-48-POE',
  'Standard 48 PoE',
  195,
  [...bank(1, 32, gig, 32), ...bank(33, 48, gig), ...bank(49, 52, sfp, 0, 'fiber')],
  ['USW-48-POE (195W)'],
);
fixed('USW-Pro-24-PoE', 'Pro 24 PoE', 400, [
  ...bank(1, 16, gig, 30),
  ...bank(17, 24, gig, 60),
  ...bank(25, 26, sfpPlus, 0, 'fiber'),
]);
fixed('USW-Pro-48-PoE', 'Pro 48 PoE', 600, [
  ...bank(1, 40, gig, 32),
  ...bank(41, 48, gig, 60),
  ...bank(49, 52, sfpPlus, 0, 'fiber'),
]);
fixed(
  'USW-Pro-Max-24-PoE',
  'Pro Max 24 PoE',
  400,
  [...bank(1, 8, gig, 32), ...bank(9, 16, gig, 60), ...bank(17, 24, multi, 60), ...bank(25, 26, sfpPlus, 0, 'fiber')],
  ['USW-PRO-MAX-24-POE (400W)'],
);
fixed('USW-Pro-Max-48-PoE', 'Pro Max 48 PoE', 720, [
  ...bank(1, 24, gig, 32),
  ...bank(25, 32, gig, 64),
  ...bank(33, 40, multi, 32),
  ...bank(41, 48, multi, 64),
  ...bank(49, 52, sfpPlus, 0, 'fiber'),
]);
fixed(
  'USW-Pro-XG-24',
  'Pro XG 24',
  0,
  [...bank(1, 8, multi), ...bank(9, 24, ten), ...bank(25, 26, sfp28, 0, 'fiber')],
  ['46324290879637'],
);
// Use the US 100–120 V budget, regardless of the 1080 W catalog title.
fixed(
  'USW-Pro-XG-48-PoE',
  'Pro XG 48 PoE · 100–120 V',
  972,
  [...bank(1, 16, multi, 90), ...bank(17, 48, ten, 90), ...bank(49, 52, sfp28, 0, 'fiber')],
  ['USW-Pro-XG-48-PoE (1080W)'],
);
fixed('UDM-Pro', 'Dream Machine Pro', 0, [...bank(1, 8, gig), ...bank(11, 11, sfpPlus, 0, 'fiber')]);
fixed('UDM-Pro-Max', 'Dream Machine Pro Max', 0, [...bank(1, 8, gig), ...bank(11, 11, sfpPlus, 0, 'fiber')]);
fixed(
  'UDM-SE',
  'Dream Machine SE',
  180,
  [...bank(1, 2, gig, 30), ...bank(3, 8, gig, 15.4), ...bank(11, 11, sfpPlus, 0, 'fiber')],
  ['UDM-SE (180W)'],
);
fixed('UDM-Beast', 'Dream Machine Beast', 0, [
  ...bank(1, 2, gig),
  ...bank(
    3,
    9,
    ten.filter((rate) => rate >= 100),
  ),
  ...bank(11, 12, sfpPlus, 0, 'fiber'),
  ...bank(14, 14, sfp28, 0, 'fiber'),
]);
function remote(
  sku: string,
  name: string,
  ports: Ports,
  watts: number,
  budgets: Hardware['budgets'],
  aliases: string[] = [],
) {
  NETWORK_HARDWARE.push({
    sku,
    name,
    ports,
    watts,
    budgets,
    kind: 'switch',
    brand: 'UniFi',
    source: ui(sku),
    verified,
    aliases,
  });
}
remote(
  'USW-Flex',
  'Flex',
  [...bank(1, 1, gig, 60, 'copper', true), ...bank(2, 5, gig, 25)],
  5,
  { PoE: 8, 'PoE+': 20, 'PoE++': 46 },
  ['USW-Flex (46W)'],
);
remote(
  'USW-Flex-2.5G-8-PoE',
  'Flex 2.5G PoE',
  [...bank(1, 8, multi, 64), ...bank(9, 9, [10000, 5000, 2500, 1000, 100], 90, 'combo', true)],
  14,
  { 'PoE+': 16, 'PoE++': 46, 'PoE+++': 76, AC: 196 },
);
remote('USW-Ultra', 'Ultra', [...bank(1, 7, gig, 30), ...bank(8, 8, gig, 60, 'copper', true)], 9, {
  'PoE+': 16,
  'PoE++': 42,
  AC: 202,
});

function device(
  sku: string,
  name: string,
  watts: number | undefined,
  feed: PowerMode | undefined,
  speed: number,
  source: string,
  aliases: string[] = [],
  brand = 'UniFi',
  kind: Hardware['kind'] = 'device',
) {
  NETWORK_HARDWARE.push({ sku, name, watts, feed, speed, kind, brand, source, verified, aliases });
}
for (const [sku, watts, speed] of [
  ['AN-320-AP-I', 15.28, 1000],
  ['AN-520-AP-I', 15.28, 2500],
  ['AN-520-AP-O', 15.28, 2500],
  ['AN-820-AP-I', 25.22, 2500],
  ['AN-530-AP-I', 28.56, 10000],
] as const) {
  device(
    sku,
    sku,
    watts,
    sku === 'AN-530-AP-I' ? 'PoE++' : 'PoE+',
    speed,
    snap((sku === 'AN-520-AP-O' || sku === 'AN-820-AP-I' ? 'access-points/' : '') + sku),
    [],
    'Araknis',
  );
}
for (const [sku, watts, feed, speed, aliases] of [
  ['U6-Pro', 13, 'PoE', 1000],
  ['U6-LR', 18.5, 'PoE+', 1000, ['U6-LR-US']],
  ['U6-Plus', 9, 'PoE', 1000, ['U6+', 'U6-Plus-US']],
  ['UAP-AC-Lite', 6.5, 'PoE', 1000, ['UAP-AC-LITE-US']],
  ['UAP-AC-Pro', 9, 'PoE', 1000, ['UAP-AC-PRO-US']],
  ['U7-Lite', 13, 'PoE', 2500],
  ['U7-IW', 13, 'PoE', 2500, ['U7 In-Wall']],
  ['U7-Pro', 21, 'PoE+', 2500],
  ['U7-Pro-Max', 25, 'PoE+', 2500],
  ['U7-Pro-Wall', 22, 'PoE+', 2500],
  ['U7-Pro-XG', 22, 'PoE+', 10000],
  ['U7-Pro-XGS', 29, 'PoE++', 10000],
  ['U7-Outdoor', 19, 'PoE+', 2500],
  ['U7-Pro-Outdoor-US', 21, 'PoE+', 2500, ['U7-Pro-Outdoor']],
  ['E7', 43, 'PoE++', 10000],
  ['E7-Campus-US', 44, 'PoE++', 10000],
] as const) {
  device(sku, sku, watts, feed, speed, ui(sku, 'wifi'), aliases ? [...aliases] : []);
}
for (const [sku, watts, feed, speed] of [
  ['UVC-G6-Turret', 12.5, 'PoE', 100],
  ['UVC-G6-Bullet', 9.9, 'PoE', 100],
  ['UVC-G6-Dome', 9.25, 'PoE', 100],
  ['UVC-G6-Mini-Dome', 9, 'PoE', 100],
  ['UVC-G5-Bullet', 4, 'PoE', 100],
  ['UVC-G6-Pro-Bullet', 15, 'PoE+', 1000],
  ['UVC-G6-Pro-Dome', 15, 'PoE+', 1000],
  ['UVC-G6-Pro-Turret', 15, 'PoE+', 1000],
  ['UVC-G6-Entry', 16, 'PoE+', 1000],
  ['UVC-G6-Pro-Entry', 18, 'PoE+', 1000],
  ['UP-AI-Speaker', 33, 'PoE++', 1000],
  ['UP-Siren-PoE', 5, 'PoE', 100],
  ['UCK-G2-SSD', 9.6, 'PoE', 1000],
  ['UA-G3-Intercom', 13, 'PoE', 1000],
  ['UA-G3-Pro', 6, 'PoE', 1000],
  ['UA-G3-Flex', 5, 'PoE', 100],
] as const) {
  device(
    sku,
    sku.replace(/^UVC-/, '').replace(/-/g, ' '),
    watts,
    feed,
    speed,
    ui(sku, sku.startsWith('UA-') ? 'door-access' : 'physical-security'),
    sku.startsWith('UVC-G6-') || sku.startsWith('UA-G3-') ? [sku + '-B', sku + '-W'] : [],
  );
}
// One PoE+ outlet. The 42/68 W combined budget also feeds non-Ethernet terminals.
NETWORK_HARDWARE.push({
  sku: 'UP-AlarmHub-Kit',
  name: 'Alarm Hub Kit',
  brand: 'UniFi',
  kind: 'device',
  ports: [...bank(1, 1, [100, 10], 90, 'copper', true), ...bank(2, 2, [100, 10], 30)],
  watts: 90,
  feed: 'PoE++',
  speed: 100,
  includesOutputs: true,
  budgets: { 'PoE++': 42, 'PoE+++': 68 },
  source: ui('up-alarmhub-kit', 'physical-security'),
  verified: '2026-12-21',
});
// Access hubs remain endpoint loads for automatic switch selection. In the detailed
// map, assign readers to a hub to validate that branch against the published limits.
// Reserve its full rated input once, including all outputs. Port 1 is the hub uplink.
for (const [sku, outputs, budget, rated] of [
  ['UA-Hub-Gate', 4, 55, 60],
  ['UA-Hub-Door', 4, 45, 50],
  ['UA-Hub-Door-Mini', 2, 45, 50],
] as const) {
  NETWORK_HARDWARE.push({
    sku,
    name: sku.replace(/^UA-/, '').replace(/-/g, ' '),
    kind: 'device',
    brand: 'UniFi',
    ports: [...bank(1, 1, gig, 60, 'copper', true), ...bank(2, outputs + 1, gig, 30)],
    budgets: { 'PoE++': budget },
    feed: 'PoE++',
    watts: rated,
    includesOutputs: true,
    speed: 1000,
    source: ui(sku, 'door-access'),
    verified: '2026-12-21',
  });
}
device('UC-Display21', 'Connect Display 21.5″', 27, 'PoE++', 1000, ui('uc-display21', 'door-access'), ['UC-Display']);
// Management connections only. Surge pass-through and PDU auxiliary ports do not add LAN capacity.
device('UPS-2U-US', 'UPS 2U · management', 0, 'AC', 100, ui('ups-2u-us', 'integrations'), ['UPS 2U']);
device('UPS-Tower-US', 'UPS Tower · management', 0, 'AC', 100, ui('ups-tower-us', 'integrations'), ['UPS-Tower']);
device('USP-PDU-Pro', 'Power Distribution Pro · management', 0, 'AC', 100, ui('usp-pdu-pro', 'integrations'), [
  'Power Distribution Pro',
]);
device('UA-Intercom-Viewer', 'Intercom Viewer', 5, 'PoE', 100, ui('ua-intercom-viewer', 'door-access'), [
  'Intercom Viewer',
]);
device('UFP-Viewport', 'Protect Viewport', 9.5, 'PoE', 1000, ui('ufp-viewport', 'physical-security'), ['Viewport']);
device('USL-Gateway', 'SuperLink Gateway', 3.4, 'PoE', 100, ui('usl-gateway', 'physical-security'), ['UP-SuperLink']);
device('U5G-Max-Outdoor', '5G Max Outdoor', 14.5, 'PoE', 2500, ui('u5g-max-outdoor', 'cloud-gateways'), [
  'U5G Max Outdoor',
]);
device('UVC-AI-PTZ', 'AI PTZ Industrial', 51, 'PoE++', 1000, ui('uvc-ai-ptz', 'physical-security'), ['UVC-AI-PTZ-B']);
device('UVC-AI-MS-2', 'AI Multi Sensor 2', 25, 'PoE+', 1000, ui('uvc-ai-ms-2', 'physical-security'), ['UVC-AI-MS-2-W']);
device('UVC-G6-180', 'G6 180', 15, 'PoE+', 100, ui('uvc-g6-180', 'other'), ['UVC-G6-180-B', 'UVC-G6-180-W', '208358']);
device('UNVR-G2', 'Network Video Recorder G2', 0, 'AC', 2500, ui('unvr-g2', 'physical-security'));
device(
  'UNVR-Instant',
  'Network Video Recorder Instant · uplink only',
  0,
  'AC',
  1000,
  ui('unvr-instant', 'physical-security'),
);
for (const size of [8, 10]) {
  const sku = 'C4-T4IW' + size;
  device(
    sku,
    'T4 ' + size + '″ in-wall',
    13,
    'PoE',
    100,
    'https://www.control4.com/docs/product/t4-touchscreen-in-wall/dealer-installation-guide/english/latest/',
    [sku + '-WH', sku + '-BL'],
    'Control4',
  );
}
for (const sku of ['UNVR', 'UNVR-Pro']) device(sku, sku, 0, 'AC', 1000, ui(sku, 'physical-security'));
for (const [sku, watts, feed, page] of [
  ['U-PoE', 15, 'PoE', 'u-poe-af'],
  ['U-PoE+', 30, 'PoE+', 'u-poe-plus'],
  ['U-PoE++', 60, 'PoE++', 'u-poe-plus-plus'],
] as const) {
  device(
    sku,
    feed + ' injector · ' + watts + ' W',
    watts,
    feed,
    1000,
    ui(page, 'accessories'),
    [],
    'UniFi',
    'injector',
  );
}
device(
  'UACC-Adapter-AC-210W',
  '210 W AC adapter',
  210,
  'AC',
  0,
  ui('UACC-Adapter-AC-210W', 'accessories'),
  [],
  'UniFi',
  'adapter',
);
device('LAN', 'Live LAN jack / AC device', 0, 'none', 1000, '', [], 'Generic');
device('UNKNOWN-POE', 'Unknown PoE device', undefined, undefined, 1000, '', [], 'Generic');

const key = (sku: string) => sku.trim().toUpperCase();
const index = new Map(NETWORK_HARDWARE.flatMap((h) => [h.sku, ...(h.aliases ?? [])].map((s) => [key(s), h] as const)));
export function hardwareFor(sku: string): Hardware | undefined {
  return index.get(key(sku));
}
