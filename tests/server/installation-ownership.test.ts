import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import {
  addClientInstallations,
  contradictsPurchase,
} from '../../server/proposals/consultations/installation-ownership';
import { fulfillsRequest, reconcileRequests } from '../../server/proposals/consultations/estimate-requests';
import type { EstimatePass } from '../../server/proposals/consultations/estimate-ai';
import type { PendingProduct } from '@shared/estimating';

const tv: DraftLine = {
  name: 'LG 65" C6 Series TV',
  sku: 'OLED65C6PUA',
  model: 'OLED65C6PUA',
  manufacturer: 'LG',
  key: 'tv',
  productId: 'screen',
  quantity: 1,
  room: 'Den',
  system: 'Video',
  source: 'pricelist',
  note: '',
  priceCents: 159900,
  costCents: 90000,
  msrpCents: null,
  taxable: true,
  laborHoursPerUnit: 1,
  imageUrl: '',
  category: 'TVs',
};
function start(lines: DraftLine[] = []): DraftPlan {
  return {
    title: 'Test',
    scope: '',
    summary: '',
    assumptions: [],
    rooms: [],
    labor: [],
    lines,
    openQuestions: [],
    finished: false,
  };
}
function run(phrases: string[], unit = tv, quantity = 1, cited = phrases.length, lines: DraftLine[] = [], sale = '') {
  const plan = start(lines);
  const evidence = sale ? [{ lineKey: tv.key, quote: sale }] : [];
  addClientInstallations(
    plan,
    [{ room: unit.room, productId: unit.productId!, quantity, cites: phrases.slice(0, cited).map((_, i) => i + 1) }],
    [unit],
    phrases,
    evidence,
  );
  return plan;
}
it('requires an identified owned unit and requested installation to carry time without equipment revenue', () => {
  const result = run(['Den.', 'They already have a sixty-five inch LG C6 in the box, we are doing the install.']);
  expect(result.lines).toMatchObject([
    { quantity: 1, clientSupplied: true, priceCents: 0, costCents: 0, taxable: false, laborHoursPerUnit: 1 },
  ]);
  expect(result.openQuestions).toEqual([]);
  expect(tv.priceCents).toBe(159900);
});
it('grounds capacity and connection type in separate turns before choosing a streaming player', () => {
  const box = {
    ...tv,
    manufacturer: 'Apple',
    name: 'Apple TV 4K 128 GB (Wi-Fi and Ethernet)',
    sku: 'MN893LL/A',
    model: 'TV 4K Wi‑Fi + Ethernet with 128GB storage',
  };
  const words = [
    'The four K with the network plug.',
    'The one twenty eight.',
    'Keep our Apple TV 4K in the Den and put it behind the new one.',
  ];
  expect(run(words, box).lines).toMatchObject([{ clientSupplied: true, priceCents: 0 }]);
  expect(run([words[0], words[2]], box).lines).toEqual([]);
  expect(run([words[1], words[2]], box).lines).toEqual([]);
});
it.each([
  ['We have a cat.', 'Sell and install the new LG OLED65C6PUA in the Den.'],
  ['I have an LG OLED65C6PUA mount in the Den.'],
  ['Installer: We supply one LG OLED65C6PUA and mount it in the Den.'],
  ['We own an LG OLED65C6PUA-MINI.', 'Mount it in the Den.'],
  ['We own a fifty-five inch LG C6. Install it in the Den.'],
  ['We own a sixty-five inch LG C6. Install it in the Bedroom.'],
  ['We have an LG OLED65C6PUA in the Den.'],
  ['We own the LG OLED65C6PUA in the Den.', 'Maybe install it.'],
  ['We own an LG OLED65C6PUA in the Den.', 'Could you install it?'],
])('withholds ungrounded installation work for %s', (...speech) => {
  const plan = run(speech);
  expect(plan.lines).toEqual([]);
  expect(plan.openQuestions.join(' ')).toContain('Confirm client-supplied installation');
});
it('examines an uncited withdrawal and does not multiply a single device', () => {
  const words = ['We own an LG OLED65C6PUA in the Den.', 'Please install it.'];
  expect(run([...words, 'Actually leave the TV in the Den alone.'], tv, 1, 2).lines).toEqual([]);
  expect(run(words, tv, 2).lines).toEqual([]);
  expect(run(words).lines).toHaveLength(1);
});
it('distinguishes sold and installed equipment, withholding a conflicting sale', () => {
  const use = ['We own an LG OLED65C6PUA in the Den.', 'Please install it.'];
  expect(run(use, tv, 1, 2, [tv], 'Buy an additional new OLED65C6PUA in the Den.').lines).toMatchObject([
    { priceCents: 159900 },
    { priceCents: 0, clientSupplied: true },
  ]);
  expect(run(use, tv, 1, 2, [tv], use[0]).lines).toEqual([]);
});
it('grounds a split model, finish and immediately adjacent ownership without charging for the existing half of a pair', () => {
  const speaker = {
    ...tv,
    name: 'Sonos Era 100 (Black)',
    category: 'Portable Speakers',
    manufacturer: 'Sonos',
    model: 'Era 100 | Black',
    sku: 'ERA100-BL',
  };
  const words = [
    'Here in the den.',
    'This black one is an Era 100.',
    'I bought it last year.',
    'Same Sonos Era 100.',
    'I want you to set that up with its mate.',
  ];
  expect(
    run(words, speaker, 1, words.length, [speaker], 'We’ll bring you one for the other channel.').lines,
  ).toMatchObject([{ priceCents: 159900 }, { priceCents: 0, system: 'Audio', clientSupplied: true }]);
  expect(run([...words.slice(0, 2), 'That is a keyboard.', ...words.slice(2)], speaker).lines).toHaveLength(0);
  expect(
    run(
      words.map((s) => s.replace('black', 'white')),
      speaker,
    ).lines,
  ).toHaveLength(0);
  expect(
    run(
      words.map((s) => s.replace('Era 100', 'Era 1000')),
      speaker,
    ).lines,
  ).toHaveLength(0);
});
it('rejects conflicting brands, sizes, rooms, phases and ownership on positive-looking fragments', () => {
  for (const sentence of [
    'Please put a Sony television in the Den.',
    'No television in the Den.',
    'I own an LG OLED65C6PUA television.',
    'The existing LG TV should stay in the Den.',
    'If we finish the Den we might get a television.',
    'Install the fifty-five inch LG C6 television in the Den.',
    'Put a 65 inch LG television in the Office.',
    'We will put a television here in the future.',
  ])
    expect(contradictsPurchase(tv, [sentence], 'Den'), sentence).toBe(true);
  expect(contradictsPurchase(tv, ['Buy one 65 inch LG C6 for the Den.'], 'Den')).toBe(false);
});
it('retains distinct outstanding items if a later correction supplies one model or forgets a room', () => {
  const bought: PendingProduct = {
    query: 'LG 65 inch C6',
    name: 'Screen',
    room: 'Den',
    quantity: 1,
    evidence: 'Buy one 65 inch LG C6 for the Den.',
    status: 'needs_match',
  };
  const a = { ...bought, quantity: 2 },
    b = { ...bought, room: 'Guest Room' };
  const next: EstimatePass = { plan: start([tv]), evidence: [], searches: [] };
  reconcileRequests([bought, a, b, a], next);
  expect(next.plan.pendingProducts).toEqual([a, b]);
  expect(fulfillsRequest(bought, { ...tv, clientSupplied: true })).toBe(false);
  expect(fulfillsRequest({ ...bought, query: 'LG OLED TV' }, { ...tv, name: 'LG 55" OLED G5 TV' })).toBe(false);
});
