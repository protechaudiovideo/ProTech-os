import { expect, it } from 'vitest';
import { packagedQuantity } from '../../server/proposals/consultations/order-units';

const pair = {
  name: 'Vale R70 Shelf Speakers (Walnut, Pair)',
  manufacturer: 'Vale', sku: 'VR70', model: 'R70 | Walnut', unit: 'Each',
};
const stock = { ...pair, name: 'Vale Patch Leads (6-Pack)', sku: 'VA6', model: 'A6' };

it('uses a direct first-person request, preserves its words and leaves the next article separate', () => {
  const order = 'Customer: I would like one walnut pair of Vale R70 shelf speakers for the loft and a receiver for the den.';
  expect(packagedQuantity(pair, 1, [order])).toMatchObject({ sales: 1, physical: 2, quote: order });
  expect(packagedQuantity(pair, 2, [order])).toMatchObject({ sales: 1, physical: 2, quote: order });
  expect(packagedQuantity(pair, 3, [order])).toBeNull();
  expect(packagedQuantity(pair, 4, ['We would like four Vale R70 speakers.']))
    .toMatchObject({ sales: 2, physical: 4 });
  expect(packagedQuantity(stock, 2, ['We would like two packs of Vale patch leads.']))
    .toMatchObject({ sales: 2, physical: 12 });
});

it.each([
  'Would you like one pair of Vale speakers?',
  'We would probably want one pair of Vale speakers.',
  'I would like one pair of Vale speakers or a subwoofer.',
  'I would like one pair of Vale speakers, if you can get them.',
  'If the room works, we would like one pair of Vale speakers.',
  'I would like one pair of Vale speakers, but only as an option.',
  'I would like one pair of Vale speakers per room.',
  'We would like one pair of Vale speakers but could use two.',
  'We would like one pair of Vale speakers, cancel that.',
  'I would like one pair of Vale speakers, but please wait.',
  'We would like one pair of Vale speakers and an additional pair of speakers.',
  'I would like one pair of Vale speakers, we will provide them.',
  'We would like one pair of Vale speakers, maybe later.',
  'We would like one pair of Vale speakers, pending approval.',
  'We would like one pair of Vale speakers, is that possible?',
  'I would like one pair of Vale speakers but we already own those.',
  'The client would like one pair of Vale speakers if the test works.',
  'I said I would like one pair of Vale speakers.',
])('holds a qualified or hypothetical order in %j', quote => {
  expect(packagedQuantity(pair, 1, [quote])).toBeNull();
});

it.each([pair,stock])('counts named packages without treating their contents as extra orders', product => {
  const size = product === pair ? 2 : 6;
  const speech = 'Supply one ' + product.name + ' for the library.';
  expect(packagedQuantity(product, 1, [speech])).toMatchObject({sales:1, physical:size, quote:speech});
  expect(packagedQuantity(product, size, [speech])).toMatchObject({sales:1, physical:size});
  expect(packagedQuantity(product, 3, [speech])).toBeNull();
  expect(packagedQuantity(product, 2, ['Supply two ' + product.name + ' for the library.']))
    .toMatchObject({sales:2, physical:2*size});
  expect(packagedQuantity(product, 1, ['Maybe order one ' + product.name + ' for the library.'])).toBeNull();
});
