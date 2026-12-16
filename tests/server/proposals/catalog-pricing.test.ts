import { describe, expect, it } from 'vitest';
import { isClientSupplied, isPricePerQuote } from '@shared/proposals/catalogPricing';
import { productInputSchema } from '@shared/proposals/schemas';
import { workspaceCommandSchema } from '@shared/proposals/commands';
import { upsertProduct } from '../../../server/proposals/services/catalog';
import type { DB } from '../../../server/proposals/db';

const db = {
  prepare(sql: string) {
    return {
      all: async () => [],
      get: async () => sql.includes('COUNT(') ? { n: 0 } : undefined,
      run: async () => ({ changes: 1 }),
    };
  },
} as unknown as DB;
const create = async (values: Record<string, unknown>) => {
  const p = productInputSchema.parse({ name: 'Test', sku: 'TEST', pricingStatus: 'verified', ...values });
  return (await upsertProduct(db, 'tenant', p, new Set(Object.keys(p)), new Date().toISOString())).product;
};

describe('catalog pricing modes', () => {
  it('keeps custom items off the automatically priced list', async () => {
    const custom = await create({ unit: 'Per quote' });
    expect(isPricePerQuote(custom)).toBe(true);
    expect(custom.pricingStatus).toBe('needs_price');
    expect(isPricePerQuote(await create({ pricingStatus: 'needs_price' }))).toBe(false);
    await expect(create({ unit: 'Per quote', priceCents: 10 })).rejects.toThrow();
  });
  it('keeps the client equipment free and preserves installation hours', async () => {
    const product = await create({ supplier: 'Client supplied', laborHours: 0.583 });
    expect(isClientSupplied(product)).toBe(true);
    expect(product.laborHours).toBe(0.583);
    expect(isClientSupplied(await create({}))).toBe(false);
    await expect(create({ supplier: 'Client supplied', priceCents: 1 })).rejects.toThrow();
  });
  it('requires an item ID and version for removal', () => {
    for (const values of [{}, { id: 'p1' }, { updatedAt: '2026-12-16' }]) {
      expect(workspaceCommandSchema.safeParse({ type: 'product.remove', ...values }).success).toBe(false);
    }
  });
});
