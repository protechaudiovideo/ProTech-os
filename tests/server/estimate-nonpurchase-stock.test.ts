import { expect, it } from 'vitest';
import { contradictsPurchase } from '../../server/proposals/consultations/installation-ownership';

const item = { manufacturer: 'Bluff', name: 'Bluff Power Supply', sku: 'BL-HVL', model: 'Power Supply' };
const conflict = (...sentences: string[]) => contradictsPurchase(item, sentences, 'Lobby', undefined, sentences.join('\n'));
it.each([
  'Customer: Should we order one BL-HVL for the Lobby?',
  'Perhaps install one Bluff Power Supply in the Lobby.',
  'Please order one BL-AUX for the Lobby later.',
  'Supply the power in the Lobby next phase.',
  'Add a BL-AUX for the Lobby next year.',
  'There was one BL-HVL in the Lobby.',
  'There used to be a BL-HVL in the Lobby.',
  'The owner already bought a BL-HVL for the Lobby.',
  'The builder purchased a BL-HVL in the Lobby.',
])('does not turn a historical or undecided mention into an order, %s', s => {
  expect(conflict(s)).toBe(true);
});
it.each([
  'Could you supply one BL-HVL for the Lobby?',
  'Please order one BL-HVL for the Lobby.',
  'Order one BL-HVL now and install it later.',
  'Buy one BL-HVL for use later.',
  'Order one BL-HVL to install later.',
  'There was one old projector there but order one BL-HVL for the Lobby.',
])('preserves an independent request, %s', s => {
  expect(conflict(s)).toBe(false);
});
it('retains a confirmed order after a suggestion', () => {
  expect(conflict('Should we include a BL-HVL?', 'Order one BL-HVL for the Lobby.')).toBe(false);
});
