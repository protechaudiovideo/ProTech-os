// Shared by server readers. Keep the evidence out of the browser bundle and
// never write a derived value back as an operator's override.
import { rackArtModel, type ArtworkInput } from './rack-art';
import { audio } from './power-data/audio';
import { amps } from './power-data/amps';
import { home } from './power-data/home';
import { network } from './power-data/network';
import { pro } from './power-data/pro';
import { power } from './power-data/power';
import { sources } from './power-data/sources';
import type { PowerEvidence, PowerInfo } from './power-data/types';

export const evidence: Record<string, PowerEvidence> = {
  ...audio, ...amps, ...home, ...network, ...pro, ...power, ...sources,
  'CORE 3': {
    basis: 'maximum', watts: 18,
    url: 'https://docs.control4.com/docs/product/core-3/dealer-installation-guide/english/latest/core-3-installation-guide-rev-b.pdf#page=1',
    note: 'Maximum controller consumption. Control4 lists 61 BTU/h.',
  },
  'AN-210-SW-R-16-POE': {
    basis: 'maximum', watts: 173.9, url: 'https://www.snapav.com/shop/en/snapav/an-210-sw-r-16-poe',
    note: 'Maximum including PoE. The switch alone draws 18.12 W.',
  },
};

type Input = ArtworkInput & { manufacturerSpecs?: import('./catalog-specs').ManufacturerSpecs | null; watts?: number | null; poeDrawW?: number | null };
type Result = { watts: number | null; power: PowerInfo };

// The reseller identifier is specific to the 2024 player with the second
// edition remote. Older Ultra generations cannot share this measurement.
// https://www.snapav.com/shop/en/snapav/roku-ultra-3
function rokuPlayer(input: Input): PowerEvidence | undefined {
  if (!/^roku$/i.test((input.manufacturer || input.brand || '').trim())) return;
  const ids = [input.sku, input.model].map(v => v?.trim().toUpperCase()).filter(Boolean);
  if (!ids.some(id => id === '4850R' || id === 'ROKU-ULTRA-3') ||
      ids.some(id => id !== '4850R' && id !== 'ROKU-ULTRA-3' && id !== 'ULTRA') ||
      /remote only|replacement|adapter|mount|bracket|software|driver/i.test([input.name, input.category].join(' '))) return;
  return { basis: 'typical', watts: 4.5, url: 'https://www.roku.com/products/roku-ultra',
    note: 'Ultra 4850R streaming 4K video. Actual draw varies.' };
}

export function powerFields(input: Input): Result {
  const model = rackArtModel(input);
  const ref = model ? evidence[model.model] : rokuPlayer(input);
  const stored = input.watts;
  if (stored != null && (stored !== model?.watts || !ref || ref.watts !== stored)) {
    const same = model?.watts === stored;
    return { watts: stored, power: {
      basis: same && stored === 0 ? 'passive' : 'stored', watts: stored, derived: false, needsReview: false,
      url: same ? model?.productUrl ?? null : null,
      note: same && stored === 0 ? 'Passive equipment.' : 'Saved equipment input power.',
    } };
  }
  // Do not let a web page override saved input, PoE wiring, passive
  // equipment or a reviewed model rating. Improve previously unknown draw.
  const measured = input.manufacturerSpecs?.power;
  if (stored == null && model?.watts == null && !input.poeDrawW && measured &&
      (!ref || ref.basis === 'unknown' || (['standby', 'supply'].includes(ref.basis) && !measured.needsReview))) {
    return { watts: ['maximum', 'rated', 'typical', 'base'].includes(measured.basis) ? measured.watts : null, power: measured };
  }
  if (ref) {
    const operating = ['maximum', 'rated', 'typical', 'base'].includes(ref.basis);
    return { watts: operating ? ref.watts ?? null : null, power: { ...ref, url: ref.url || null, watts: ref.watts ?? null,
      derived: stored == null, needsReview: !operating && ref.basis !== 'poe' } };
  }
  if (input.poeDrawW) {
    return { watts: null, power: { basis: 'poe', watts: input.poeDrawW, derived: true,
      needsReview: false, url: null, note: 'Saved switch port load.' } };
  }
  const watts = model?.watts ?? null;
  return { watts, power: {
    basis: watts === null ? 'unknown' : watts === 0 ? 'passive' : 'reference',
    watts, derived: true, needsReview: watts == null, url: model?.productUrl ?? null,
    note: watts === null ? 'Check the exact model and its operating input power.'
      : watts === 0 ? 'Passive equipment.' : 'Rack library input power.',
  } };
}

/** Keep unrelated stock and services out of the power review queue. */
export function itemPower(item: Input, status: string) {
  if (!item.manufacturerSpecs && status === 'not_required' && item.watts == null && !item.poeDrawW && !rackArtModel(item) && !rokuPlayer(item)) return null;
  return powerFields(item).power;
}
