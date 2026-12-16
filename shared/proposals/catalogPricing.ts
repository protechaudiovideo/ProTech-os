import type { Product } from './schemas';

// Use the same unit and supplier values in the catalog, CSV exports and imports.
// A per-quote product has no approved price for automated drafts.
export const PER_QUOTE = 'Per quote';
export const CLIENT_SUPPLIED = 'Client supplied';

export function isPricePerQuote(p: Pick<Product, 'unit' | 'pricingStatus'>) {
  return p.unit === PER_QUOTE && p.pricingStatus === 'needs_price';
}

export function isClientSupplied(p: Pick<Product, 'supplier' | 'priceCents' | 'costCents' | 'pricingStatus'>) {
  return p.supplier === CLIENT_SUPPLIED && p.priceCents === 0 && p.costCents === 0 && p.pricingStatus === 'verified';
}

// A zero-cost catalog entry often means the dealer cost has not been entered.
export function equipmentRates(sell: number | null, cost: number | null) {
  if (!sell || !cost || sell < 0 || cost < 0 || !Number.isSafeInteger(sell) || !Number.isSafeInteger(cost)) return null;
  const profit = sell - cost;
  return { margin: (profit * 100) / sell, markup: (profit * 100) / cost };
}
