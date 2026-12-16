/** Exact aliases only. Removing punctuation indiscriminately conflates U-PoE and U-PoE++. */
export const normalizePart = (s = '') => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
export function catalogBrand(value = '') {
  return /^(ubiquiti(?: networks)?|ubiquity|unifi|ubnt)$/.test(normalizePart(value)) ? 'UniFi' : value.trim();
}

export function partKey(brand: string | undefined, sku: string) {
  return normalizePart(catalogBrand(brand)) + '\u0001' + normalizePart(sku);
}

// Original ProTech order references remain searchable even when their listing is gone.
const aliases = [
  ['UniFi', 'Door Hub', 'UniFi', 'UA-Hub-Door'],
  ['UniFi', 'U7PROWALLUS', 'UniFi', 'U7-PRO-WALL'],
  ['UniFi', 'U7-Pro-Wall-US', 'UniFi', 'U7-PRO-WALL'],
  ['UniFi', 'G6 Instant', 'UniFi', 'UVC-G6-INS-W'],
  ['UniFi', 'G6-180', 'UniFi', '208358'],
  ['UniFi', 'UVC-G6-180-B', 'UniFi', '208358'],
  ['HEOS', 'DEN-HEOS-LINK', 'Denon', 'DEN-HEOS-LINK'],
  ['Epson Home', 'LS12000', 'Epson Home', 'V11HA47020MB'],
] as const;

export function catalogIdentity(manufacturer: string | undefined, sku: string) {
  const key = partKey(manufacturer, sku);
  const alias = aliases.find(([m, s]) => partKey(m, s) === key);
  return alias
    ? { manufacturer: alias[2], sku: alias[3], retired: true }
    : { manufacturer: catalogBrand(manufacturer), sku, retired: false };
}

export function catalogAliases(manufacturer: string, sku: string) {
  const key = partKey(manufacturer, sku);
  return aliases.filter(([, , m, s]) => partKey(m, s) === key).flatMap(([m, s]) => [m, s]);
}
