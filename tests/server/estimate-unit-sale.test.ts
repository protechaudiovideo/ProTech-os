import { expect, it } from 'vitest';
import { packagedQuantity } from '../../server/proposals/consultations/order-units';

const clips = { name: 'Beacon Security Clips (8-Pack)', manufacturer: 'Beacon', unit: 'Pack', model: 'C75', sku: 'BC75' };
const speakers = { name: 'Pine Shelf Speakers (Pair)', manufacturer: 'Pine', unit: 'Each', model: 'P12', sku: 'PS12' };
const job = 'Installer: Six cabinets need Beacon Security Clips.';
const rate = 'Allow four clips per cabinet.';
const carton = 'They ship eight per carton.';
const buy = 'Owner: Please order three cartons.';
const cited = [job, rate, carton, buy];

function read(quotes = cited, quantity = 3, stock = clips, transcript = quotes, rooms = ['Library']) {
  return packagedQuantity(stock, quantity, [...quotes].reverse(), {
    room: rooms[0], transcript, raw: transcript.join('\n'),
    byQuote: new Map(quotes.map(q => [q, new Set(rooms)])),
  });
}

it('reconciles a usage rate and a separate order for whole cartons, preserving the purchase citation', () => {
  for (const n of [3, 24]) expect(read(cited, n)).toMatchObject({ sales: 3, physical: 24, quote: buy });
  const boxes = [job, rate, 'Eight to a box.', 'Buy those three boxes, we can start on Thursday.'];
  expect(read(boxes, 3, { ...clips, unit: 'Each' }, [...boxes.slice(0, 3), 'Finish all cabinets.', boxes[3]]))
    .toMatchObject({ sales: 3, physical: 24, quote: boxes[3] });
  expect(read(cited, 8)).toBeNull();
  expect(read(cited, 3, { ...clips, name: 'Beacon Security Clips' })).toBeNull();
  expect(read(cited, 3, clips, cited, ['Library', 'Store'])).toBeNull();
});

it.each([
  [job, rate, carton],
  [job, rate, buy],
  [rate, carton, buy],
  [job.replace('Six', 'Five'), rate, carton, buy],
  [job.replace('Beacon', 'Concord'), rate, carton, buy],
  [job, rate.replace('four', 'six'), carton, buy],
  [job, rate.replace('cabinet', 'door'), carton, buy],
  [job, rate, carton.replace('eight', 'four'), buy],
  [job, rate, carton.replace('carton', 'pack'), buy],
  [job, rate, carton, 'Maybe order three cartons.'],
  [job, rate, carton, 'Order three cartons, if approved.'],
  [job, rate, carton, 'Order three cartons, I will supply them.'],
  [job, rate, carton, 'Order three cartons, cancel the order.'],
  [job, rate, carton, 'Order three cartons, for the annex.'],
  [job, rate, carton, 'We need four cartons.', buy],
  [job, rate, carton, buy.replace('Owner', 'Installer')],
])('holds incomplete and conflicting evidence in %j', (...lines) => {
  expect(read(lines)).toBeNull();
});

it('does not get its quantities from uncited words or ignore corrections between citations', () => {
  for (const change of ['Use only three cabinets.', 'Use both cabinets.', 'Get the bolts as well.', 'Skip the clips.', 'If the rate is right.'])
    expect(read(cited, 3, clips, [job, rate, carton, change, buy])).toBeNull();
  expect(read([job, rate, buy], 3, clips, cited)).toBeNull();
  for (const after of ['Cancel the clips.', 'Only if approved.', 'I will get them.', 'Order four cartons.', 'That makes four cartons.'])
    expect(read(cited, 3, clips, [...cited, after]), after).toBeNull();
});

it('distinguishes a mounting surface from a different room and keeps the same physical count', () => {
  const select = 'Use one pair of Pine shelf speakers on that shelf.';
  const order = 'Order two speakers in the library.';
  expect(read([select, order], 1, speakers)).toMatchObject({ sales: 1, physical: 2 });
  expect(read([select.replace('that shelf', 'this wall'), order], 2, speakers)).toMatchObject({ sales: 1, physical: 2 });
  expect(read([select.replace('that shelf', 'that office wall'), order], 1, speakers)).toBeNull();
  expect(read([select, order.replace('two', 'four')], 1, speakers)).toBeNull();
  expect(read(['Do not order two speakers on this shelf.'], 1, speakers)).toBeNull();
  expect(read(['Order two speakers on that wall, if approved.'], 1, speakers)).toBeNull();
  expect(read([select, 'Order two speakers in the library if they fit.'], 1, speakers)).toBeNull();
});
