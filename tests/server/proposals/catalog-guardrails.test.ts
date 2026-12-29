import { describe, expect, it } from 'vitest';
import { catalogIdentity } from '@shared/proposals/catalogIdentity';
import { prepareSheet } from '@shared/proposals/priceSheet';
import { planImportRow } from '../../../server/proposals/services/catalogImport';
import type { ProductRow } from '../../../server/proposals/services/repo';

const wall: ProductRow = {
  id: 'pr_wall', is_active: true, manufacturer: 'UniFi', sku: 'U7-PRO-WALL', name: 'UniFi U7 Pro Wall', model: 'U7-Pro-Wall-US',
  price_cents: 30660, cost_cents: 21900, pricing_status: 'verified', labor_hours: 0.5, taxable: 1,
  category: 'Networking', description: 'A wall-mounted access point.', image_url: '/api/assets/as_wall',
  source_url: '', supplier: '', supplier_sku: '', unit: 'Each', updated_at: 'v1', created_at: 'v1',
};
const old = {
  name: 'OLD', sku: 'U7-PRO-WALL', manufacturer: 'Ubiquiti Networks', priceCents: 19900, costCents: 19900,
  imageUrl: 'https://example.com/old.jpg', description: 'OLD', laborHours: 4,
};

describe('catalog import protections', () => {
  it('normalizes verified aliases and keeps meaningful variants separate', () => {
    expect(catalogIdentity('Ubiquiti Networks', 'G6-180')).toMatchObject({ manufacturer: 'UniFi', sku: '208358', retired: true });
    expect(catalogIdentity('UniFi', 'UVC-G6-180-W').retired).toBe(false);
    expect(catalogIdentity('Other', 'Door Hub').retired).toBe(false);
    expect(catalogIdentity('HEOS', 'DEN-HEOS-LINK').manufacturer).toBe('Denon');
    expect(catalogIdentity('Epson Home', 'LS12000').sku).toBe('V11HA47020MB');
  });
  it('prefers the retained SKU in either sheet order and protects all fields on repeated import', () => {
    const rows = [['Old', 'U7PROWALLUS', 'Ubiquiti'], ['Current', wall.sku, 'UniFi']];
    for (const sheet of [rows, [...rows].reverse()]) {
      const prepared = prepareSheet(sheet, [2, 3], { name: 0, sku: 1, manufacturer: 2 });
      expect(prepared.rows.map(r => r.fields.sku)).toEqual([wall.sku]);
      expect(planImportRow(old, [wall], false, true).skip).toMatch(/protected/);
      expect(planImportRow({ ...old, sku: 'U7PROWALLUS' }, [], true, true).skip).toMatch(/Merged/);
      expect(planImportRow({ manufacturer: 'Zooz', sku: 'ZEN74' }, [], true, true).skip).toMatch(/Removed/);
    }
  });
  it('requires review and previews only price fields using the current UniFi markup', () => {
    expect(planImportRow(old, [wall], true, false).skip).toMatch(/protected/);
    expect(planImportRow(old, [wall], true, true)).toEqual({
      rowNumber: 0, match: { id: wall.id, updatedAt: 'v1', name: wall.name, costCents: 21900, priceCents: 30660, pricingStatus: 'verified' },
      costCents: 19900, priceCents: 27860, pricingStatus: 'verified',
    });
    expect(() => planImportRow({ ...old, expectedUpdatedAt: 'stale' }, [wall], true, true)).toThrow(/changed/);
    for (const mode of [{ supplier: 'Client supplied' }, { unit: 'Per quote' }]) {
      expect(planImportRow(old, [{ ...wall, ...mode }], true, true).skip).toMatch(/Special/);
    }
  });
});
