import { catalogBrand } from '../proposals/catalogIdentity';

// The original filename stays stable when the Projects library title is edited.
// A multi-model guide gets one entry, e.g. "Brand - A123, B456 - Installation.pdf".
type Manual = { id: string; name: string; matchName?: string | null; fileName: string; fileStatus?: 'missing' | 'link' | 'stored' };
type Identity = { manufacturer: string; model: string; sku: string };

const words = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
function brand(s: string) {
  const value = words(catalogBrand(s));
  if (value === 'ambisonic systems') return 'ambisonic';
  if (value === 'epson home') return 'epson';
  // D-Tools uses our filename delimiter in this manufacturer name.
  if (value === 'yale locks - residential') return 'yale';
  return value;
}
// Hyphens and spaces vary across D-Tools models. Preserve +, decimals, colors, capacities and regional suffixes.
const part = (s: string) => words(s).replace(/[\s_-]+/g, '');

export function manualCoverage(fileName: string) {
  if (!/\.pdf$/i.test(fileName)) return null;
  const [maker, models, ...label] = fileName.slice(0, -4).split(/\s+-\s+/);
  if (!maker || !models || !label.join('').trim()) return null;
  const codes = models.split(',').map(part);
  if (codes.some((s) => !s)) return null;
  return { manufacturer: brand(maker), codes };
}

export function scopedGuide(manual: Manual) {
  return manualCoverage(manual.fileName === '__link__' ? (manual.matchName ?? manual.name) + '.pdf' : manual.fileName);
}

export function matchesManual(product: Identity, manual: Manual): boolean {
  const maker = brand(product.manufacturer);
  if (!maker || manual.fileStatus === 'missing') return false;
  const ids = [product.model, product.sku].filter((s) => part(s));
  const coverage = scopedGuide(manual);
  if (coverage) return maker === coverage.manufacturer && ids.some((s) => coverage.codes.includes(part(s)));
  // Earlier uploads can match on a complete manufacturer and code, never on a substring or generic title.
  const names = [manual.matchName ?? manual.name, manual.fileName].map((s) =>
    words(s.replace(/\.pdf$/i, '').replace(/_/g, ' ')).replace(/(?:\s+-)?\s+(?:(?:user|installation|owner'?s|quick start)\s+)?(?:manual|guide)$/i, ''));
  return ids.some((id) => /\d/.test(id) && names.some((s) =>
    s.endsWith(' ' + words(id)) && brand(s.slice(0, -words(id).length)) === maker));
}

// Resolve using the owned product identity. Never join two products just because their friendly titles are equal.
export function catalogManualIndex<T extends Manual>(products: (Identity & { id: string })[], manuals: T[]) {
  const links = new Map<string, T[]>();
  for (const product of products) {
    const matches = manuals.filter((manual) => matchesManual(product, manual));
    if (matches.length) links.set(product.id, matches);
  }
  return links;
}
