import type { InventoryCatalogProduct } from './inventory-catalog';
import { isProjectsLocation } from './inventory/reserved-items';

/** Display order only. Stock records, folder groups and adjustment targets stay intact. */
export const INVENTORY_GROUPS = [
  'Audio', 'Video', 'Networking', 'Lighting', 'Control', 'Security & access',
  'Mounts & racks', 'Cables', 'Bulk wire', 'Connectors', 'Plates & boxes',
  'Power', 'Install supplies', 'Needs review',
] as const;

type Group = typeof INVENTORY_GROUPS[number];
export type InventoryArea = 'stock' | 'selling' | 'incoming' | 'returns' | 'projects';

interface StockLocation {
  isReserved?: boolean;
  locationName?: string | null;
  locationSlug?: string | null;
  folderName?: string | null;
  folderSlug?: string | null;
}

interface StockItem {
  name: string;
  category?: string | null;
  groupName?: string | null;
  variantLabel?: string | null;
  catalog?: {
    status: string;
    product: Pick<InventoryCatalogProduct, 'name' | 'model' | 'category'> | null;
  } | null;
}

const words = (label: string) => label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Never classify an item as incoming, for sale or reserved from its product name. */
export function inventoryArea(item: StockLocation): InventoryArea {
  const location = words(item.locationName?.trim() || item.locationSlug || '');
  const folder = words(item.folderName?.trim() || item.folderSlug || '');
  if (item.isReserved || isProjectsLocation(location) || folder === 'projects') return 'projects';
  for (const label of [folder, location]) {
    if (label === 'selling') return 'selling';
    if (label === 'incoming' || label === 'incoming from locker') return 'incoming';
    if (label === 'returns') return 'returns';
  }
  return 'stock';
}

// Evaluate the part itself before the device it fits. A speaker bracket is
// hardware, a keystone wall plate is a plate, and a rack screw is a supply.
const productRules: readonly [Group, RegExp][] = [
  ['Install supplies', /\b(?:screws?|anchors?|toggles?|toggle bolts?|zip ties?|cable ties?|staples?|clamps?|conduit|bushings?|grommets?|j hooks?)\b/],
  ['Install supplies', /\b(?:wiremold|labels?|bags?|3m strips?|scotch tape|electrical tape)\b/],
  ['Plates & boxes', /\b(?:plates?|faceplates?|decora inserts?|lv[1-4]|(?:junction|media|circle|gang) box(?:es)?|versabox)\b/],
  ['Networking', /\b(?:patch pann?els?|sfp dac)\b/],
  ['Connectors', /\b(?:connectors?|keystones?|couplers?|wire nuts?|speaker snaps?|sfp to cat ?6 adapters?|rg6 (?:female to female|to rca))\b/],
  ['Mounts & racks', /\b(?:mounts?|mounting|brackets?|racks?|shel(?:f|ves)|pole extensions?|lacing bars?|\d+u panels?|sound stakes?|spikes?)\b/],
  ['Bulk wire', /\b(?:romex|speaker wire|bulk (?:wire|cable)|direct burial)\b/],
  ['Cables', /\b(?:cables?|patch cords?)\b/],
  ['Cables', /\b(?:hdmi|xlr|rca) \d+(?: \d+)? ?(?:m|ft|feet|meters?)\b|\b\d+ ?(?:m|ft|feet|meters?) (?:hdmi|xlr|rca)\b/],
  ['Security & access', /\b(?:cameras?|cam|nvr|dvr|turret|door ?station|doorbells?|chimes?|sensors?|alarm|locks?|access button|keypad adapter)\b/],
  ['Security & access', /\b(?:luma bridge|honeywell desk panel|yale (?:\w+ ){0,3}(?:module|keypad)|ring (?:battery pack|solar panel|range extender|plug in adapter))\b/],
  ['Power', /\b(?:batter(?:y|ies)|cr\d{3,4}a?|power strips?|surge protectors?|extension cords?|outlets?|pdu|ups)\b/],
  ['Lighting', /\b(?:lighting|dimmers?|led strips?|caseta|radiora|lutron (?:pico|maestro)|zooz (?:zen\d+|remote paddle)|light switch(?:es)?)\b/],
  ['Control', /\b(?:touch ?screens?|remotes?|keyboards?|thermostats?|ir repeaters?|garage control|bond bridge|control ?4 (?:core|ea|zigbee|halo))\b/],
  ['Networking', /\b(?:networking|routers?|access points?|gateways?|poe|switch(?:es)?|ovrc pro hub|unifi (?:ucg|ugc|usw|u[67])|eero pro)\b/],
  ['Audio', /\b(?:audio|speakers?|amplifiers?|subwoofers?|soundbars?|avr|volume (?:control|knob)|dante to analog|digital to analog|unbal to bal)\b/],
  ['Audio', /\b(?:sonos (?:amp|connect|port|era|arc|beam|sub|move)|origin (?:acoustics (?:d?\d+|dsp)|ciw\d+|pc\d+sw))\b/],
  ['Video', /\b(?:video|televisions?|tv|projectors?|hdmi|hdbaset|roku|fire (?:tv|stick))\b/],
];

function classify(text: string): Group | undefined {
  return productRules.find(([, pattern]) => pattern.test(text))?.[0];
}

const groupsByName = new Map<string, Group>(INVENTORY_GROUPS.map(group => [words(group), group]));
for (const [alias, group] of Object.entries({
  'cat 6': 'Bulk wire', cat6: 'Bulk wire', 'wire shelf': 'Bulk wire', 'speaker wire': 'Bulk wire',
  'patch cables': 'Cables', 'tape material': 'Install supplies', 'mount supplies': 'Install supplies',
  screws: 'Install supplies', 'power batteries': 'Power', security: 'Security & access',
} as const)) groupsByName.set(alias, group);
const generic = /^(?:devices?|equipment|sund(?:a)?ries|all items|(?:top|middle|bottom|\d+) shel(?:f|ves)|shelf \d+)$/;

/** Derive a browse label without treating the classification as a catalog match. */
export function inventoryGroup(item: StockItem): string {
  const title = item.groupName?.trim() ?? '';
  const key = words(title);
  const existing = groupsByName.get(key);
  // Preserve custom labels. Legacy groups include storage positions and mixed
  // contents (for example, batteries filed under Networking in a packout).
  if (title && !existing && !generic.test(key)) return title;

  const product = item.catalog?.status === 'linked' ? item.catalog.product : null;
  const name = words([product?.name || item.name, product?.model, item.variantLabel].join(' '));
  if (/\b(?:unidentified|unknown)\b/.test(name)) return 'Needs review';
  if (item.category === 'wire') return 'Bulk wire';

  return classify(name)
    ?? (product?.category ? classify(words(product.category)) : undefined)
    ?? existing
    ?? (item.category === 'consumable' ? 'Install supplies' : 'Needs review');
}
