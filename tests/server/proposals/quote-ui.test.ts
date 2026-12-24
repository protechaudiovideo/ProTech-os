import { describe, expect, it } from 'vitest';
import { calculateQuote } from '@shared/proposals/calc';
import {
  baseLine,
  batchMove,
  batchRemove,
  bpsToPercentInput,
  buildAgentHandoff,
  canAddProduct,
  checkStateOf,
  distinctValues,
  editLineCost,
  editLineMarkup,
  editLinePrice,
  filterLines,
  groupLines,
  laborLine,
  lineFromProduct,
  lineMarkupBps,
  lineMatches,
  milestoneIdFromLabel,
  moveLine,
  parseDecimal,
  parsePercentToBps,
  productLinePrice,
  pruneSelection,
  reorderLines,
  selectionSummary,
  stableStringify,
  toggleInSet,
  toggleMany,
} from '../../../client/src/pages/proposals/lib/quoteView';
import type { Product } from '@shared/proposals/schemas';

const L = (id: string, o: Partial<ReturnType<typeof baseLine>> = {}) => ({ ...baseLine({ name: `Item ${id}`, ...o }), id });

const lines = [
  L('a', { location: 'Living room', system: 'Audio', priceCents: 10_000, quantity: 2, sku: 'AMP-1', manufacturer: 'Sonos' }),
  L('b', { location: 'Kitchen', system: 'Audio', priceCents: 5_000 }),
  L('c', { location: 'Living room', system: 'Video', priceCents: 20_000, optional: true, selected: false }),
  L('d', { location: '', system: 'Network', priceCents: 1_000, laborHours: 1.5 }),
];

describe('grouping', () => {
  it('groups in first-appearance order with counts and included subtotals', () => {
    const totals = calculateQuote({ lines, discountBps: 0, taxBps: 0, laborTaxBps: 0, laborRateCents: 12_500, laborCostCents: 6_500, adjustments: [] });
    const groups = groupLines(lines, 'location', totals);
    expect(groups.map((g) => g.label)).toEqual(['Living room', 'Kitchen', 'Unassigned']);
    expect(groups[0].count).toBe(2);
    // optional unselected line 'c' does not count toward the subtotal
    expect(groups[0].subtotalCents).toBe(20_000);
    expect(groups[2].hundredths).toBe(150);
  });
  it('supports system/category/none', () => {
    expect(groupLines(lines, 'system').map((g) => g.key)).toEqual(['Audio', 'Video', 'Network']);
    expect(groupLines(lines, 'none')).toHaveLength(1);
    expect(groupLines(lines, 'category')[0].label).toBe('Unassigned');
  });
  it('lists distinct values', () => {
    expect(distinctValues(lines, 'location')).toEqual(['Living room', 'Kitchen']);
  });
});

describe('filtering', () => {
  it('matches all tokens across name/sku/manufacturer/location/system', () => {
    expect(lineMatches(lines[0], 'sonos living')).toBe(true);
    expect(lineMatches(lines[0], 'amp-1')).toBe(true);
    expect(lineMatches(lines[1], 'sonos')).toBe(false);
  });
  it('filters by group key and query together', () => {
    expect(filterLines(lines, { query: '', groupBy: 'location', groupKey: 'Living room' }).map((l) => l.id)).toEqual(['a', 'c']);
    expect(filterLines(lines, { query: 'video', groupBy: 'location', groupKey: 'Living room' }).map((l) => l.id)).toEqual(['c']);
    expect(filterLines(lines, { query: '', groupBy: 'location', groupKey: '' }).map((l) => l.id)).toEqual(['d']);
    expect(filterLines(lines, { query: '', groupBy: 'none', groupKey: 'x' })).toHaveLength(4);
  });
});

describe('ordering', () => {
  it('reorders with arrayMove semantics', () => {
    expect(reorderLines(lines, 'a', 'c').map((l) => l.id)).toEqual(['b', 'c', 'a', 'd']);
    expect(reorderLines(lines, 'd', 'a').map((l) => l.id)).toEqual(['d', 'a', 'b', 'c']);
    expect(reorderLines(lines, 'a', 'zz')).toBe(lines);
  });
  it('moves within a visible sequence (group) only', () => {
    // a and c are in "Living room"; moving c up within that group swaps it before a
    expect(moveLine(lines, 'c', -1, ['a', 'c']).map((l) => l.id)).toEqual(['c', 'a', 'b', 'd']);
    expect(moveLine(lines, 'a', -1, ['a', 'c'])).toBe(lines);
    expect(moveLine(lines, 'b', 1).map((l) => l.id)).toEqual(['a', 'c', 'b', 'd']);
  });
});

describe('selection', () => {
  it('toggles, toggles many and reports check state', () => {
    let s = toggleInSet(new Set(), 'a');
    expect([...s]).toEqual(['a']);
    expect(checkStateOf(s, ['a', 'c'])).toBe('some');
    s = toggleMany(s, ['a', 'c']);
    expect(checkStateOf(s, ['a', 'c'])).toBe('all');
    s = toggleMany(s, ['a', 'c']);
    expect(s.size).toBe(0);
  });
  it('prunes removed ids and reports hidden selections', () => {
    const s = new Set(['a', 'b', 'gone']);
    expect([...pruneSelection(s, lines)].sort()).toEqual(['a', 'b']);
    expect(selectionSummary(new Set(['a', 'b']), ['a', 'c'])).toEqual({ selected: 2, visibleSelected: 1, hiddenSelected: 1 });
  });
  it('batch moves and removes', () => {
    const moved = batchMove(lines, new Set(['b', 'd']), 'Theater');
    expect(moved.filter((l) => l.location === 'Theater').map((l) => l.id)).toEqual(['b', 'd']);
    expect(batchRemove(lines, new Set(['a'])).map((l) => l.id)).toEqual(['b', 'c', 'd']);
  });
});

describe('line construction', () => {
  const product: Product = {
    id: 'pr_1',
    name: 'Amp',
    sku: 'S1',
    category: 'Audio',
    costCents: 100,
    priceCents: 200,
    laborHours: 0.5,
    taxable: false,
    manufacturer: 'M',
    model: 'X',
    description: 'd',
    imageUrl: 'https://example.com/a.png',
    sourceUrl: '',
    supplier: '',
    supplierSku: '',
    unit: 'ea',
    pricingStatus: 'verified',
    createdAt: '',
    updatedAt: '',
  };
  it('copies catalog attributes into an independent line', () => {
    const l = lineFromProduct(product, 'Office');
    expect(l).toMatchObject({ productId: 'pr_1', priceCents: 200, costCents: 100, laborHours: 0.5, taxable: false, category: 'Audio', location: 'Office', imageUrl: 'https://example.com/a.png' });
    expect(l.id).toMatch(/^ln_[a-z0-9]+$/);
  });
  it('builds standalone labor at quote rates', () => {
    expect(laborLine({ laborRateCents: 12_500, laborCostCents: 6_500 })).toMatchObject({ kind: 'labor', priceCents: 12_500, costCents: 6_500, quantity: 1 });
  });
  it('blocks needs_price products from automatic inclusion', () => {
    expect(canAddProduct({ ...product, pricingStatus: 'needs_price' })).toBe(false);
    expect(canAddProduct({ ...product, pricingStatus: 'sample' })).toBe(true);
  });
  it.each(['UniFi', 'Ubiquiti Networks'])('prices %s from cost once in the picker and on insertion', (manufacturer) => {
    const p = { ...product, manufacturer, costCents: 21_900, priceCents: 32_000 };
    expect(productLinePrice(p)).toBe(30_660);
    const line = lineFromProduct(p, 'Office');
    expect(line.priceCents).toBe(30_660);
    expect(lineMarkupBps(line)).toBe(4000);
    expect(editLineCost(line, 20_000)).toMatchObject({ priceCents: 28_000 });
    expect(p.priceCents).toBe(32_000);
    expect(canAddProduct({ ...p, costCents: 0 })).toBe(false);
    expect(productLinePrice({ ...p, costCents: 0 })).toBeNull();
  });
  it('allows ordinary catalog products without a cost and never marks up the selling price', () => {
    const p = { ...product, costCents: 0 };
    expect(canAddProduct(p)).toBe(true);
    const line = lineFromProduct(p, 'Office');
    expect(lineMarkupBps(line)).toBeNull();
    expect(editLineMarkup(line, 4000)).toEqual({});
    expect(line.priceCents).toBe(200);
  });
});

describe('editing equipment markup', () => {
  const line = L('ap', { manufacturer: 'UniFi', costCents: 21_900, priceCents: 30_660 });
  it('shows markup on cost and keeps zero as an explicit at-cost price', () => {
    expect(bpsToPercentInput(lineMarkupBps(line)!)).toBe('40');
    const atCost = { ...line, ...editLineMarkup(line, 0) };
    expect(atCost).toMatchObject({ priceCents: 21_900, markupBps: 0 });
    expect(editLineCost(atCost, 20_000)).toMatchObject({ priceCents: 20_000, markupBps: 0 });
  });
  it('keeps exact manual prices until a markup is entered, including below cost', () => {
    const manual = { ...line, ...editLinePrice(line, 30_661) };
    expect(manual).toMatchObject({ priceCents: 30_661, priceOverride: true });
    expect({ ...manual, ...editLineCost(manual, 20_000) }).toMatchObject({ priceCents: 30_661 });
    expect(bpsToPercentInput(lineMarkupBps({ ...manual, ...editLinePrice(manual, 20_000) })!)).toBe('-8.68');
    const changed = { ...manual, ...editLineMarkup(manual, 1250) };
    expect(changed).toMatchObject({ priceCents: 24_638, markupBps: 1250 });
    expect(changed.priceOverride).toBeUndefined();
    expect(editLinePrice(changed, 25_000).markupBps).toBeUndefined();
  });
  it('guards against invalid amounts and excludes labor', () => {
    expect(editLineMarkup(line, -1)).toEqual({});
    expect(editLineMarkup(line, 1_000_001)).toEqual({});
    expect(editLineMarkup({ ...line, costCents: 100_000_000 }, 4000)).toEqual({});
    expect(editLineMarkup({ ...line, kind: 'labor' }, 4000)).toEqual({});
    expect(editLineCost(line, 0).priceCents).toBeUndefined();
  });
});

describe('number parsing', () => {
  it('parses percentages to basis points', () => {
    expect(parsePercentToBps('50')).toBe(5000);
    expect(parsePercentToBps('33.33')).toBe(3333);
    expect(parsePercentToBps('12.5%')).toBe(1250);
    expect(parsePercentToBps('8.255')).toBeNull();
    expect(parsePercentToBps('-1')).toBeNull();
    expect(parsePercentToBps('101')).toBeNull();
    expect(parsePercentToBps('30', 3000)).toBe(3000);
    expect(parsePercentToBps('30.01', 3000)).toBeNull();
    expect(bpsToPercentInput(3333)).toBe('33.33');
    expect(bpsToPercentInput(1250)).toBe('12.5');
    expect(bpsToPercentInput(5000)).toBe('50');
  });
  it('parses bounded decimals', () => {
    expect(parseDecimal('1.25', 4)).toBe(1.25);
    expect(parseDecimal('.5', 2)).toBe(0.5);
    expect(parseDecimal('1.12345', 4)).toBeNull();
    expect(parseDecimal('abc', 2)).toBeNull();
  });
  it('derives unique milestone ids, never demo and install→installation', () => {
    expect(milestoneIdFromLabel('Rough-in complete', [])).toBe('rough_in_complete');
    expect(milestoneIdFromLabel('Deposit', [{ id: 'deposit' }])).toBe('deposit_2');
    expect(milestoneIdFromLabel('Demo', [])).toBe('milestone');
    expect(milestoneIdFromLabel('Install', [{ id: 'installation' }])).toBe('installation_2');
  });
});

describe('misc', () => {
  it('stable stringify ignores key order', () => {
    expect(stableStringify({ b: 1, a: [1, { d: 2, c: 3 }] })).toBe(stableStringify({ a: [1, { c: 3, d: 2 }], b: 1 }));
  });
  it('agent handoff includes ids and draft-only boundaries', () => {
    const t = buildAgentHandoff({ quoteId: 'qt_1', number: 'Q-1001', version: 2, sourceTranscriptId: 'tr_9', request: 'Add a second amp in the den' });
    expect(t).toContain('qt_1');
    expect(t).toContain('tr_9');
    expect(t).toContain('Add a second amp in the den');
    expect(t).toMatch(/Save a draft only/);
    expect(t).toMatch(/re-read the CURRENT revision/);
  });
});

import { allowedColumns, cellValue, defaults, orderRows } from '../../../client/src/pages/proposals/components/quote/quoteDisplay';

describe('quote display controls', () => {
  const labor = L('labor', { kind:'labor', quantity:2, priceCents:12000, costCents:5000 });
  const totals = calculateQuote({ lines:[...lines,labor], discountBps:0, taxBps:0, laborTaxBps:0, laborRateCents:12500, laborCostCents:6500, adjustments:[] });
  const both = { ...defaults, priceWithLabor:true, costWithLabor:true };
  it('does not double count standalone labor or recompute project totals', () => {
    expect(cellValue('total', labor, totals.lines.labor, 6500, both)).toBe('$240.00');
    expect(cellValue('totalCost', labor, totals.lines.labor,6500,both)).toBe('$100.00');
    expect(cellValue('total', lines[3],totals.lines.d,6500,both)).toBe('$197.50');
    expect(cellValue('labor', lines[3],totals.lines.d,6500,both)).toBe('1 h 30 m');
    expect(cellValue('total', lines[3],totals.lines.d,6500,defaults)).toBe('$10.00');
    expect(allowedColumns(false)).toEqual(['length','labor','price','total','taxable','available','unit']);
  });
  it('sorts by numeric value with stable ties and restores the saved order', () => {
    expect(orderRows(lines,'laborDesc',totals).map(l=>l.id)).toEqual(['d','a','b','c']);
    expect(orderRows(lines,'price',totals).map(l=>l.id)).toEqual(['d','b','a','c']);
    expect(orderRows(lines,'manual',totals).map(l=>l.id)).toEqual(['a','b','c','d']);
  });
});
