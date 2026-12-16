import type { Product } from '@shared/proposals/schemas';
import type { DB } from '../db';
import { invalid } from '../http/errors';
import { findExisting, normalizeKey, upsertProduct } from './catalog';

/**
 * Curated manufacturer library. Identity, model numbers, descriptions, product pages and
 * photo URLs were taken from the manufacturers' official product pages on 2026-11-18;
 * every imageUrl below was verified to return HTTP 200 with an image content type.
 *
 * No prices are included: library additions enter the catalog as `needs_price` and
 * must receive an approved selling price before an agent can propose them.
 */
export interface LibraryEntry {
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  sku: string;
  category: string;
  description: string;
  imageUrl: string;
  sourceUrl: string;
  unit: string;
  verifiedAt: string;
}

const VERIFIED = '2026-11-18';

export const MANUFACTURER_LIBRARY: readonly LibraryEntry[] = [
  {
    id: 'sonos-amp',
    name: 'Sonos Amp',
    manufacturer: 'Sonos',
    model: 'Amp',
    sku: 'AMPG1US1BLK',
    category: 'Audio',
    description: 'Wireless streaming amplifier delivering 125 watts per channel to passive speakers, with WiFi connectivity and Apple AirPlay 2.',
    imageUrl: 'https://media.sonos.com/images/znqtjj88/production/b61e87d3437732710e0f32418414225ef3a6c176-2000x2000.png',
    sourceUrl: 'https://www.sonos.com/en-us/shop/amp',
    unit: 'ea',
    verifiedAt: VERIFIED,
  },
  {
    id: 'sonos-era-100',
    name: 'Sonos Era 100',
    manufacturer: 'Sonos',
    model: 'Era 100',
    sku: 'E10G1US1BLK',
    category: 'Audio',
    description: 'Compact stereo smart speaker with next-generation Sonos acoustics for music in any room.',
    imageUrl: 'https://media.sonos.com/images/znqtjj88/production/c730c924a2d9fe4d3a3b9b9cb7432b7afd0ab392-2000x2000.png',
    sourceUrl: 'https://www.sonos.com/en-us/shop/era-100',
    unit: 'ea',
    verifiedAt: VERIFIED,
  },
  {
    id: 'sonos-in-ceiling-6-pair',
    name: 'Sonos In-Ceiling Speaker Pair (6-inch, by Sonance)',
    manufacturer: 'Sonos',
    model: 'In-Ceiling 6"',
    sku: 'INCLGWW1',
    category: 'Audio',
    description: 'Pair of custom-installed 6-inch in-ceiling speakers designed with Sonance, powered by Sonos Amp and tuned to the room with Trueplay.',
    imageUrl: 'https://media.sonos.com/images/znqtjj88/production/5d47ea9eb6ff198ded0fdffc151dcfe676564ca5-1685x1685.png',
    sourceUrl: 'https://www.sonos.com/en-us/shop/ceiling-speaker-pair',
    unit: 'pair',
    verifiedAt: VERIFIED,
  },
  {
    id: 'ubiquiti-u7-pro',
    name: 'Ubiquiti U7 Pro Access Point',
    manufacturer: 'Ubiquiti',
    model: 'U7 Pro',
    sku: 'U7-Pro-US',
    category: 'Networking',
    description: 'Ceiling-mounted WiFi 7 access point with 6 spatial streams and 6 GHz support.',
    imageUrl: 'https://cdn.ecomm.ui.com/products/fa8dd4e4-36c8-4c79-a928-22c7bff2ce29/ab5bc8a4-6135-402e-a695-e3ea5e16d3e6.png',
    sourceUrl: 'https://store.ui.com/us/en/products/u7-pro',
    unit: 'ea',
    verifiedAt: VERIFIED,
  },
  {
    id: 'ubiquiti-g5-turret-ultra',
    name: 'Ubiquiti G5 Turret Ultra Camera',
    manufacturer: 'Ubiquiti',
    model: 'G5 Turret Ultra',
    sku: 'UVC-G5-Turret-Ultra',
    category: 'Surveillance',
    description: 'Ultra-compact, tamper-resistant, weatherproof 2K HD PoE camera with long-range night vision.',
    imageUrl: 'https://cdn.ecomm.ui.com/products/54f9bb29-40b8-4dac-9b1c-7ccf0e303aa5/4291a8f4-7390-4bb6-9190-8953739a0a92.png',
    sourceUrl: 'https://store.ui.com/us/en/products/uvc-g5-turret-ultra',
    unit: 'ea',
    verifiedAt: VERIFIED,
  },
  {
    id: 'ubiquiti-pro-max-24-poe',
    name: 'Ubiquiti Switch Pro Max 24 PoE',
    manufacturer: 'Ubiquiti',
    model: 'Pro Max 24 PoE',
    sku: 'USW-Pro-Max-24-PoE',
    category: 'Networking',
    description: '24-port Layer 3 Etherlighting switch with high-power PoE++ output.',
    imageUrl: 'https://cdn.ecomm.ui.com/products/58922518-88f6-4c75-89c1-f57ba3d8253a/797246c6-70eb-4606-be9a-77515ac74451.png',
    sourceUrl: 'https://store.ui.com/us/en/products/usw-pro-max-24-poe',
    unit: 'ea',
    verifiedAt: VERIFIED,
  },
  {
    id: 'lutron-diva-smart-dimmer',
    name: 'Lutron Caséta Diva Smart Dimmer Switch',
    manufacturer: 'Lutron',
    model: 'Diva Smart Dimmer',
    sku: 'DVRF-6L-WH',
    category: 'Lighting control',
    description: 'Classic-style Caséta smart dimmer with LED+ technology; no neutral wire required.',
    imageUrl: 'https://www.casetawireless.com/sites/caseta/files/images/Meta%20Images/diva-smart-dimmer-switch.jpg',
    sourceUrl: 'https://www.casetawireless.com/us/en/products/dimmers-switches/diva-smart-dimmer-switch',
    unit: 'ea',
    verifiedAt: VERIFIED,
  },
  {
    id: 'lutron-pico-paddle',
    name: 'Lutron Caséta Pico Paddle Remote',
    manufacturer: 'Lutron',
    model: 'Pico Paddle Remote',
    sku: 'PJ2-P2B-GWH',
    category: 'Lighting control',
    description: 'Wireless paddle remote for Caséta dimmers and switches using Lutron Clear Connect RF; no WiFi required.',
    imageUrl: 'https://www.casetawireless.com/sites/caseta/files/images/Meta%20Images/Round%202/pj2-p2b-gwh.jpg',
    sourceUrl: 'https://www.casetawireless.com/us/en/products/pico-remotes/pico-paddle-remote-for-dimmers-and-switches',
    unit: 'ea',
    verifiedAt: VERIFIED,
  },
  {
    id: 'samsung-frame-65-ls03f',
    name: 'Samsung 65" Class The Frame QLED 4K TV (LS03F)',
    manufacturer: 'Samsung',
    model: 'The Frame LS03F 65"',
    sku: 'QN65LS03FAFXZA',
    category: 'Video',
    description: '65-inch Art TV with QLED 4K picture, Art Mode, slim wall-hugging design and a glare-free screen.',
    imageUrl: 'https://images.samsung.com/is/image/samsung/p6pim/us/qn65ls03fafxza/gallery/us-the-frame-ls03f-qn65ls03fafxza-546242585',
    sourceUrl: 'https://www.samsung.com/us/lifestyle-tvs/the-frame/65-inch-the-frame-qled-4k-tv-ls03fa-sku-qn65ls03fafxza/',
    unit: 'ea',
    verifiedAt: VERIFIED,
  },
];

export interface LibraryListing extends LibraryEntry {
  inCatalog: boolean;
  productId: string | null;
}

async function existingFor(db: DB, tenantId: string, e: LibraryEntry): Promise<{ id: string } | undefined> {
  const match = await findExisting(db, tenantId, { manufacturer: e.manufacturer, sku: e.sku });
  if (match && match !== 'ambiguous') return match;
  return await db
    .prepare('SELECT id FROM products WHERE tenant_id = ? AND manufacturer_norm = ? AND (sku_norm = ? OR lower(model) = ?) LIMIT 1')
    .get(tenantId, normalizeKey(e.manufacturer), normalizeKey(e.sku), e.model.toLowerCase()) as { id: string } | undefined;
}

export async function listLibrary(db: DB, tenantId: string): Promise<LibraryListing[]> {
  return Promise.all(MANUFACTURER_LIBRARY.map(async (e) => {
    const row = await existingFor(db, tenantId, e);
    return { ...e, inCatalog: !!row, productId: row?.id ?? null };
  }));
}

export interface SamplePrice {
  priceCents: number;
  costCents: number;
  laborHours: number;
}

/**
 * Adds library entries to a tenant's catalog, skipping ones already present
 * (manufacturer + SKU/model). Without samplePrices, products are `needs_price`.
 * With samplePrices (seed/demo only), they are clearly labeled pricingStatus 'sample'.
 */
export async function addLibraryProducts(
  db: DB,
  tenantId: string,
  ids: string[],
  now: string,
  opts: { samplePrices?: Record<string, SamplePrice> } = {},
): Promise<{ added: Product[]; skipped: { id: string; productId: string }[] }> {
  const unknown = ids.filter((id) => !MANUFACTURER_LIBRARY.some((e) => e.id === id));
  if (unknown.length) throw invalid(`Unknown library item: ${unknown[0]}`);
  const added: Product[] = [];
  const skipped: { id: string; productId: string }[] = [];
  for (const id of new Set(ids)) {
    const e = MANUFACTURER_LIBRARY.find((x) => x.id === id)!;
    const row = await existingFor(db, tenantId, e);
    if (row) {
      skipped.push({ id, productId: row.id });
      continue;
    }
    const sample = opts.samplePrices?.[id];
    const raw = {
      name: e.name,
      sku: e.sku,
      manufacturer: e.manufacturer,
      model: e.model,
      category: e.category,
      description: e.description,
      imageUrl: e.imageUrl,
      sourceUrl: e.sourceUrl,
      unit: e.unit,
      taxable: true,
      ...(sample
        ? { priceCents: sample.priceCents, costCents: sample.costCents, laborHours: sample.laborHours, pricingStatus: 'sample' as const }
        : { priceCents: 0, costCents: 0, laborHours: 0, pricingStatus: 'needs_price' as const }),
    };
    const { product } = await upsertProduct(db, tenantId, raw, new Set(Object.keys(raw)), now);
    added.push(product);
  }
  return { added, skipped };
}
