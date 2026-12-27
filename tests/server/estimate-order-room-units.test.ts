import { expect, it } from 'vitest';
import type { Db } from '../../server/db';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';
import { packagedQuantity } from '../../server/proposals/consultations/order-units';

const pair = { id: 'p1', manufacturer: 'Vale', model: 'V24', sku: 'V24',
  name: 'Vale Ceiling Speakers (Pair)', category: 'Audio', unit: 'Each' };
const outdoor = { ...pair, id: 'p2', model: 'V82', sku: 'V82', name: 'Vale Outdoor Speakers (Pair)' };
const brackets = { ...pair, id: 'p3', model: 'VB3', sku: 'VB3', name: 'Vale Speaker Brackets (Pair)' };

function estimate(transcript: string, orders: [typeof pair, string, number][], standardRooms: string[] = []) {
  const rows = [pair, outdoor, brackets].map(p => ({ ...p, supplier: 'Test', priceCents: 14000, costCents: 7000,
    labor: 0, image: '', coreImage: null, description: '', active: true, discontinued: false, pricingStatus: 'verified', taxable: true }));
  const db = { execute: async () => ({ rows }), select: () => ({ from: async () => [] }) } as unknown as Db;
  return estimateAI({
    db, transcript, blind: true, apiKey: '', rulesText: '', signal: new AbortController().signal,
    standards: { text: '', skus: [], topics: [], hold: false }, origin: { amps: [], speakers: new Map() },
    onUsage: async () => { throw new Error('Unexpected model use'); },
    rehearsal: () => ({
      title: 'Audio', summary: 'Audio', scope: 'Install requested speakers.', assumptions: [], questions: [],
      options: [], clientInstallations: [], prewire: [], searches: [],
      items: orders.map(([product, room, quantity]) => ({
        productId: product.id, room, quantity, basis: 'requested', system: 'Audio', reason: '', citations: ['[1]'],
      })),
      requirements: standardRooms.map(room => ({
        role: 'ceilingSpeaker', room, quantity: 2, state: 'include', cites: [1], anchor: 'two speakers', model: '',
      })),
    }),
  });
}

it('checks the separate counts in one sentence even when each model sees only some rooms', async () => {
  const transcript = 'Order four speakers in the studio, two speakers in the library and two speakers on the terrace.';
  const result = await estimate(transcript, [[pair, 'Studio', 4], [pair, 'Library', 2], [outdoor, 'Terrace', 1]]);
  expect(result.plan.lines.map(l => [l.sku, l.room, l.quantity])).toEqual([
    [pair.sku, 'Studio', 2], [pair.sku, 'Library', 1], [outdoor.sku, 'Terrace', 1],
  ]);
  expect(result.evidence.map(e => e.quote)).toEqual([transcript, transcript, transcript]);
});

it('uses cited standard rooms without applying speaker quantities to mounting hardware', async () => {
  const order = 'Supply two speakers in the library, four speakers on the terrace and four speaker brackets on the terrace.';
  const { plan } = await estimate(order, [[outdoor, 'Terrace', 4], [brackets, 'Terrace', 4]], ['Library']);
  expect(plan.lines.map(l => [l.sku, l.quantity])).toEqual([[outdoor.sku, 2], [brackets.sku, 2]]);
});

it('holds both claims to a single speaker order but preserves the independent room', async () => {
  const order = 'Order two speakers in the studio and four speakers in the lounge.';
  const { plan } = await estimate(order, [[pair, 'Studio', 1], [outdoor, 'studio', 1], [pair, 'Lounge', 4]]);
  expect(plan.lines).toMatchObject([{ sku: pair.sku, room: 'Lounge', quantity: 2 }]);
  expect(plan.openQuestions.join(' ')).toMatch(/omitted equipment/i);
});

it('cannot sell one shared pair as two models even in separate rooms', async () => {
  const order = 'Order a pair of speakers split between the den and the study.';
  const { plan } = await estimate(order, [[pair, 'Den', 1], [outdoor, 'Study', 1]]);
  expect(plan.lines).toEqual([]);
  expect(plan.openQuestions.join(' ')).toMatch(/packs or pairs/i);
});

it('keeps explicitly named purchases separate', async () => {
  const order = 'Order two V24 speakers for the den and four V82 speakers for the courtyard.';
  const { plan } = await estimate(order, [[pair, 'Den', 2], [outdoor, 'Courtyard', 4]]);
  expect(plan.lines.map(l => [l.sku, l.quantity])).toEqual([[pair.sku, 1], [outdoor.sku, 2]]);
  const swapped = await estimate(order, [[pair, 'Courtyard', 2], [outdoor, 'Den', 4]]);
  expect(swapped.plan.lines).toEqual([]);
});

function count(quote: string, room = 'East Hall', quantity = 1, rooms = ['East Hall', 'Lounge']) {
  return packagedQuantity(pair, quantity, [quote], { room, byQuote: new Map([[quote, new Set(rooms)]]) });
}

it('matches the whole room name when one is part of another', () => {
  const order = 'Four speakers in the hall, two speakers in the east hall.';
  const rooms = ['Hall', 'East Hall'];
  expect(count(order, 'Hall', 4, rooms)).toMatchObject({ sales: 2, physical: 4, quote: order });
  expect(count(order, 'East Hall', 2, rooms)).toMatchObject({ sales: 1, physical: 2, quote: order });
  expect(count(order, 'Hall', 1, rooms)).toBeNull();
  expect(count('A pair of speakers for the east hall, two pairs of speakers for the lounge.'))
    .toMatchObject({ sales: 1, physical: 2 });
});

it('does not confuse installation type with a destination when reconciling a total', () => {
  const quote = 'Order six in-ceiling speakers, two for the east hall and four for the lounge.';
  const stock = { ...pair, name: 'Vale In-Ceiling Speakers (Pair)' };
  const byQuote = new Map([[quote, new Set(['East Hall', 'Lounge'])]]);
  expect(packagedQuantity(stock, 4, [quote], { room: 'Lounge', byQuote }))
    .toMatchObject({ sales: 2, physical: 4 });
});

it.each([
  'Order two speakers in the east hall, four speakers in the east hall.',
  'Order two speakers in the east hall annex, four speakers in the lounge.',
  'Order four speakers total, two speakers in the east hall and four speakers in the lounge.',
  'Order two speakers in the east hall, two speakers in the lounge, one pair total.',
  'Order one pair of speakers split between the east hall and lounge, two speakers in the shop.',
  'Order two speakers in the east hall and two speakers in the lounge, if approved.',
  'Order two speakers in the east hall, two speakers in the lounge, two more in the shop.',
  'Order three speakers in the east hall, two speakers in the lounge.',
  'Order two speakers in the east hall, two speakers in the lounge and two more speakers.',
])('holds incomplete, qualified or conflicting allocations in %j', quote => {
  expect(count(quote)).toBeNull();
});

it.each([
  'Provide one pair of speakers for the rear surrounds.',
  'Set up a pair of speakers on the bookshelves.',
  'Place a pair of speakers on top of those cabinets.',
  'Use a pair of speakers in the studio connected to that receiver.',
  'Order one pair of speakers for the studio from our amplifier.',
  'Place one pair of speakers on the studio wall.',
])('keeps position, channel and source details separate from a destination (%s)', quote => {
  expect(count(quote, 'Studio', 1, ['Studio'])).toMatchObject({ sales: 1, physical: 2 });
});

it.each([
  'Supply a pair of speakers for the studio annex.',
  'Add a pair of speakers on the office wall.',
  'Order a pair of speakers on the terrace connected to that amplifier.',
  'Order a pair of speakers on the patio for the fronts.',
  'Supply two speakers on the rear patio.',
  'Install one pair of speakers for the shop from our receiver.',
  'Supply two pairs of speakers for the surrounds if the wiring is good.',
])('keeps a different destination or a conditional order on hold (%s)', quote => {
  expect(count(quote, 'Studio', 1, ['Studio'])).toBeNull();
});

it.each([
  'Order four speaker brackets on the beam in the theater.',
  'Order four speaker brackets for the rear channels at the theater.',
  'Order four speaker brackets in the Theater for those four locations.',
])('separates a group of mounting points from the named room (%s)', s => {
  const byQuote = new Map([[s, new Set(['Theater'])]]);
  expect(packagedQuantity(brackets, 2, [s], {room:'Theater',byQuote})).toMatchObject({sales:2, physical:4});
  const wrong = new Map([[s, new Set(['Media Closet'])]]);
  expect(packagedQuantity(brackets, 2, [s], {room:'Media Closet',byQuote:wrong})).toBeNull();
});

it('does not attribute speakers to the location of the equipment feeding them', () => {
  for (const feed of ['connected to a receiver', 'from that amp', 'powered by the amplifier']) {
    const quote = 'Supply two speakers in the Sun Room ' + feed + ' in the Main Closet.';
    expect(count(quote,'Sun Room',1,['Sun Room'])).toMatchObject({sales:1,physical:2});
    expect(count(quote,'Main Closet',1,['Main Closet'])).toBeNull();
  }
  expect(count('Supply two speakers in the Sun Room downstairs in the Loft.', 'Loft', 1, ['Loft'])).toBeNull();
});
