import { expect, it } from 'vitest';
import { packagedQuantity } from '../../server/proposals/consultations/order-units';

const parts = { name: 'Reef Shielded Jacks (12-Pack)', manufacturer: 'Reef', model: 'J12', sku: 'RJ12', unit: 'Each' };
const pair = { name: 'Vale S40 Duo Wall Speakers (Black, Pair)', manufacturer: 'Vale',
  model: 'S40 Duo Outdoor Speaker | Black', sku: 'VS40', unit: 'Each' };
function read(stock: typeof parts, quantity: number, citations: string[], speech = citations, rooms = ['Library']) {
  return packagedQuantity(stock, quantity, [...citations].reverse(), {
    room: rooms[0], transcript: speech, raw: speech.join('\n'),
    byQuote: new Map(citations.map(q => [q, new Set(rooms)])),
  });
}

it('checks complete package arithmetic in both directions without creating a second purchase', () => {
  for (const quote of [
    'Order thirty-six jacks total, three boxes of twelve Reef jacks.',
    'Order three cartons of twelve Reef jacks, thirty-six jacks in total.',
    'We need 36 jacks total, 3 packs of 12 of the Reef shielded jacks.',
  ]) {
    for (const quantity of [3, 36]) expect(read(parts, quantity, [quote]))
      .toMatchObject({ sales: 3, physical: 36, quote });
    expect(read(parts, 12, [quote])).toBeNull();
  }
});

it.each([
  'Order thirty-five jacks total, three cartons of twelve Reef jacks.',
  'Order thirty-six jacks total, four cartons of nine Reef jacks.',
  'Order thirty-six jacks total, two cartons of twelve Reef jacks.',
  'Order thirty-six jacks total, three cartons of twelve Reef jacks if approved.',
  'Order thirty-six jacks total plus three cartons of twelve Reef jacks.',
  'Order thirty-six jacks total, three cartons of twelve Reef jacks for the annex.',
  'Order three cartons of twelve Reef jacks, order three cartons of twelve Reef jacks.',
])('holds conflicting, conditional or independent quantities in %s', quote => {
  expect(read(parts, 3, [quote])).toBeNull();
});

it('keeps the order evidence and checks later carton counts, ownership and cancellations', () => {
  const order = 'Supply thirty-six jacks total, three cartons of twelve Reef jacks.';
  expect(read(parts, 3, [order, 'Use all three cartons.'])).toMatchObject({ sales: 3, physical: 36, quote: order });
  expect(read(parts, 3, [order, 'Use all four cartons.'])).toBeNull();
  expect(read(parts, 3, [order, 'That makes three pairs.'])).toBeNull();
  for (const reversal of ['Cancel those.', 'I will provide them.', 'Only if they fit.'])
    expect(read(parts, 3, [order], [order, reversal])).toBeNull();
});

const named = 'Please supply the black Vale S40 Duos, one at each end of the counter.';
const recap = 'Installer: That makes seven speakers in the room.';
it('uses the named pair and its own physical placement count, independently of a system tally', () => {
  for (const quantity of [1, 2]) {
    expect(read(pair, quantity, [named, recap])).toMatchObject({ sales: 1, physical: 2, quote: named });
    const selection = 'Please include the black Vale S40 Duos.';
    const total = 'One on each wall, so two speakers altogether.';
    expect(read(pair, quantity, [selection, total, recap])).toMatchObject({ sales: 1, physical: 2, quote: total });
  }
});

it('requires independent evidence and keeps revisions, cancellations and room conflicts on hold', () => {
  expect(read(pair, 1, [recap])).toBeNull();
  expect(read(pair, 2, [named.replace('S40', 'S70'), recap])).toBeNull();
  expect(read(pair, 2, [named.replace('black', 'white'), recap])).toBeNull();
  expect(read(pair, 1, [named.replace('supply', 'skip'), recap])).toBeNull();
  expect(read(pair, 1, [named.replace('counter.', 'counter if approved.'), recap])).toBeNull();
  expect(read(pair, 1, [named, recap], [named, recap], ['Library', 'Study'])).toBeNull();
  expect(read(pair, 3, [named, recap])).toBeNull();
  for (const revision of [
    'Order four speakers.', 'That makes four pairs.', 'That makes four Vale S40 speakers.',
    'That makes four speakers total.', 'That makes four speakers.', 'That makes seven speakers for the office.',
    'That makes six speakers so order the other pair.',
  ])
    expect(read(pair, 1, [named, revision])).toBeNull();
  for (const reversal of ['We will supply those ourselves.', 'Skip them.', 'Only if the price is right.'])
    expect(read(pair, 1, [named, recap], [named, reversal, recap])).toBeNull();
});

it('does not borrow another product count or use a hidden change as evidence', () => {
  const model = 'Please provide the black Vale S40 Duos.';
  const count = 'One along each shelf, so two speakers altogether.';
  for (const change of ['Actually change that to the S80.', 'The price means we will provide those.', 'Now for the upstairs stereo.'])
    expect(read(pair, 1, [model, count, recap], [model, change, count, recap])).toBeNull();
  expect(read(pair, 1, [named.replace('supply', 'supply brackets for'), recap])).toBeNull();
  expect(read(pair, 1, [named, 'That makes seven speakers plus two more for the patio.'])).toBeNull();
  expect(read(pair, 1, [named, 'That makes one speaker.'])).toBeNull();
});

it('uses the same package conversion for an explicit model sold by the pair without a title suffix', () => {
  const item = { ...pair, name: 'Vale Shelf Brackets', model: 'W81', sku: 'VW81', unit: 'Pair' };
  const order = 'Get the W81s, one on either side of the panel.';
  expect(read(item, 2, [order])).toMatchObject({ sales: 1, physical: 2, quote: order });
  expect(read(item, 2, [order.replace('W81s', 'W82s')])).toBeNull();
});

it('distinguishes the purpose of buying a pack from keeping the original stock', () => {
  const buy = 'Please order two boxes of twelve Reef jacks to keep the rack tidy.';
  expect(read(parts, 2, [buy])).toMatchObject({ sales: 2, physical: 24 });
  expect(read(parts, 2, [buy.replace('tidy.', 'tidy if that works.')])).toBeNull();
  expect(read(parts, 2, ['Keep the two boxes of twelve Reef jacks.'])).toBeNull();
});
