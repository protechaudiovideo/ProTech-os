import { describe, expect, it } from 'vitest';
import { packagedQuantity } from '../../server/proposals/consultations/order-units';

const pair = { sku: 'FB44', model: 'FB44 (Pair)', name: 'Fable Weatherproof Speakers (Oak, Pair)', manufacturer: 'Fable', unit: 'Each' };
const stock = { ...pair, sku: 'WS77', model: 'WS77', name: 'Fable Wiring Couplers (5-Pack)' };
const room = 'West Hall';
function count(p: typeof pair, n: number, ...quotes: string[]) {
  return packagedQuantity(p, n, quotes, { room, byQuote: new Map(quotes.map(q => [q, new Set([room])])) })?.sales;
}

describe('spoken pack counts and confirmed totals', () => {
  it('checks the replacement count separated from its model by a room', () => {
    const order = "Replace all eight in the West Hall with the oak Fable FB44 speakers, that's four pairs.";
    expect(count(pair, 4, order)).toBe(4);
    expect(count(pair, 8, order)).toBe(4);
    expect(count(pair, 4, order.replace('four pairs', 'five pairs'))).toBeUndefined();
    expect(count(pair, 4, order.replace('West Hall', 'Dining Room'))).toBeUndefined();
    expect(count(pair, 4, order.replace('eight', 'seven'))).toBeUndefined();
    expect(count(pair, 4, order.replace('eight', 'eight or ten'))).toBeUndefined();
    expect(count(pair, 4, order.replace('Replace', 'Maybe replace'))).toBeUndefined();
    const swap = 'Swap out ten in the West Hall for Fable WS77 couplers, which makes two packs.';
    expect(count(stock, 2, swap)).toBe(2);
    expect(count(stock, 2, swap.replace('two packs', 'two pairs'))).toBeUndefined();
  });

  const first = "Quote a pair of Fable FB44 speakers for the West Hall using the wiring that's already there.";
  const extra = 'Add a second pair of those Fable FB44 speakers in the West Hall, four speakers total.';
  it('requires a final count matching the original order and the new pack', () => {
    expect(count(pair, 2, first, extra)).toBe(2);
    expect(count(pair, 4, first, extra)).toBe(2);
    expect(count(pair, 2, first, extra.replace('a second', 'another'))).toBe(2);
    expect(count(pair, 4, first, extra.replace('four speakers', 'six speakers'))).toBeUndefined();
    expect(count(pair, 1, first, extra.replace('four speakers', 'two speakers'))).toBeUndefined();
    expect(count(pair, 2, first, extra.replace('West Hall', 'East Hall'))).toBeUndefined();
    expect(count(pair, 2, first, extra.replace('West Hall', 'West Hall Annex'))).toBeUndefined();
    expect(count(pair, 2, first, extra.replace('a second', 'a possible second'))).toBeUndefined();
    expect(count(pair, 2, first, extra.replace('a second', 'a third'))).toBeUndefined();
    expect(count(pair, 2, first, extra.replace('Add', 'If I add'))).toBeUndefined();
    expect(count(pair, 2, first, extra.replace('Add', 'Do not add'))).toBeUndefined();
    expect(count(pair, 2, first, extra.replace('Add', 'Cancel'))).toBeUndefined();
    expect(count(pair, 2, first, extra.split(',')[0])).toBeUndefined();
    expect(count(pair, 2, first, extra.replace('pair of those Fable FB44 speakers', 'pair of ceiling mounts'))).toBeUndefined();
    expect(count(pair, 2, first, extra.replace('speakers total', 'receivers total'))).toBeUndefined();
    expect(count(pair, 2, first.replace('wiring', 'speakers'), extra)).toBeUndefined();
  });

  it('uses the same test for other pack sizes and independent purchase phrases', () => {
    const a = 'Order one pack of Fable WS77 couplers for the West Hall.';
    const b = 'Order another pack of Fable WS77 couplers for the West Hall, ten couplers total.';
    expect(count(stock, 2, a, b)).toBe(2);
    expect(count(stock, 2, a, b.replace('ten couplers', 'nine couplers'))).toBeUndefined();
    expect(count(stock, 2, a, b.replace('another pack', 'another pair'))).toBeUndefined();
  });
});
