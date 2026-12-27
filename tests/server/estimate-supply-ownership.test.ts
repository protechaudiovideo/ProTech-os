import { expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';
import { contradictsPurchase, orderReply, separateRoomSupply, withdrawnPurchase } from '../../server/proposals/consultations/installation-ownership';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const product = {
  id: 'selector', name: 'Arcadia LT-530 Signal Selector', sku: 'LT-530', model: 'LT-530',
  manufacturer: 'Arcadia', category: 'Video', priceCents: 27500, costCents: 18000, taxable: true,
  unit: 'ea', labor: 0.5, image: '', supplier: '', description: '', pricingStatus: 'verified',
  active: true, discontinued: false,
};
const item = product.name + ' for the library';
const sale = 'Please include one ' + item + '.';

// Freeze a bad suggestion to test the actual validation path, including
// overlooked replies and corrections that mention a different room.
async function price(speech: string, citations = ['[1]']) {
  const { plan } = await estimateAI({
    db: { execute: async () => ({ rows: [product] }) } as unknown as Db,
    apiKey: '', rulesText: '', blind: true, transcript: speech, signal: AbortSignal.timeout(10000),
    standards: { text: '', skus: [], topics: [], hold: false },
    onUsage: async () => { throw new Error('No external calls'); },
    rehearsal: () => ({
      title: 'Video', summary: 'Video', scope: 'Connect the system.', assumptions: [], questions: [],
      requirements: [], clientInstallations: [], options: [], prewire: [], searches: [],
      items: [{ productId: product.id, quantity: 1, room: 'Library', system: 'Video', basis: 'requested', citations, reason: '' }],
    }),
  });
  return plan.lines.map(l => l.sku);
}

it.each([
  'The homeowner already has the ' + item + '.',
  'The ' + item + ' is mine.',
  'The ' + item + ' is owner-furnished.',
  'The ' + item + ' will be supplied by others.',
  'I’ve got my own ' + item + '.',
  'That ' + item + ' belongs to us.',
  'I am bringing my ' + item + ' from home.',
  'We brought the ' + item + '.',
  'I have the ' + item + '.',
  'I’ll get my electrician to bring the ' + item + '.',
  'The customer is going to bring the ' + item + '.',
  'Owner: We’ll furnish the ' + item + '.',
  'Our general contractor is furnishing the ' + item + '.',
  'We’ll have the electrician provide the ' + item + '.',
  'The ' + item + ' will be furnished by the builder.',
  'I am sourcing the ' + item + ' independently.',
  'We will buy the ' + item + ' elsewhere.',
  'The homeowner ordered the ' + item + ' online.',
  'Client: We will purchase the ' + item + ' ourselves.',
  'Please quote installation only for the ' + item + '.',
  'Only charge labor for the ' + item + '.',
  'Just install my ' + item + '.',
  'Quote the ' + item + ' as an upgrade only.',
  'I decided against the ' + item + '.',
])('does not bill for equipment the customer is not ordering (%s)', async text => {
  expect(await price(text)).toEqual([]);
});

it.each([
  'That one is ours.', 'It is already mine.', 'I have it.', 'I have it already.', 'I’ll bring one.', 'I’ve already got it.', 'I brought it with me.',
  'My contractor will furnish that.', 'We will have our electrician supply it.',
  'It’s being supplied by the builder.', 'We’ll buy it separately.', 'We’ll source that ourselves.',
  'Just the installation.', 'Only charge us for installation.', 'Labor only, please.',
  'Just install it.', 'No thanks.', 'We’ll pass on that.', 'I don’t want that one.',
  'Not that one.', 'Keep it as an option.', 'Change it to installation only.', 'Keep it as an alternative.', 'Only as an upgrade.',
])('checks the immediate response to the quoted order (%s)', async reply => {
  expect(await price(sale + ' ' + reply)).toEqual([]);
  expect(typeof orderReply(reply)).toBe('string');
  expect(withdrawnPurchase(product, [sale], 'Library', [sale, 'How about the patio lighting?', reply])).toBe(false);
});

it.each([
  'Installer: I will furnish one ' + item + '.',
  'Consultant: We can supply one ' + item + '.',
  'Please install one ' + item + '.',
  'We will buy one ' + item + ' through your company.',
  'Order only one ' + item + '.',
  'Add one ' + item + ' with the cable furnished by our electrician.',
  sale + ' We have the power cable.',
  sale + ' I’ll buy the wall plate separately.',
  sale + ' No thanks on the upgrade.',
  sale + ' I do not want the other option.',
  sale + ' Only charge us for installation of the television.',
  sale + ' The builder will furnish the ' + product.name + ' for the patio.',
])('keeps a separate, explicitly ordered purchase (%s)', async text => {
  expect(await price(text)).toEqual([product.sku]);
});

it('keeps the speaker through a single turn, including after punctuation', async () => {
  const promise = 'We will furnish one ' + item + '.';
  expect(await price('Customer: Sounds good. ' + promise, ['[2]'])).toEqual([]);
  expect(await price('Installer: Sounds good. ' + promise, ['[2]'])).toEqual([product.sku]);
  expect(orderReply('I will provide it.', 'Installer: Fine. I will provide it.')).toBeUndefined();
});

it('keeps a trade supply statement scoped to its own subject', () => {
  const mixed = 'Our contractor is bringing cable but please supply one ' + item + '.';
  expect(contradictsPurchase(product, [mixed], 'Library')).toBe(false);
});

it('separates identical equipment the builder supplies in another room only with exact evidence', async () => {
  const other = 'The ' + product.name + ' for the patio will be furnished by our electrician.';
  const same = other.replace('patio', 'library');
  expect(separateRoomSupply(product, [other, sale], 'Library', '')).toEqual([sale]);
  expect(separateRoomSupply(product, [same, sale], 'Library', '')).toEqual([same, sale]);
  expect(separateRoomSupply(product, [other], 'Library', '')).toEqual([other]);
  expect(await price(sale + ' ' + other, ['[1]', '[2]'])).toEqual([product.sku]);
  expect(await price(sale + ' ' + same)).toEqual([]);
});

it('applies a named later refusal to the exact room only', async () => {
  const decision = 'We decided against the ' + item + '.';
  expect(await price(sale + ' ' + decision)).toEqual([]);
  expect(await price(sale + ' ' + decision.replace('library','porch'))).toEqual([product.sku]);
});

it.each([
  'For the library, our contractor will furnish one ' + product.name + '.',
  'The ' + item + ' belongs to the homeowner.',
])('uses later ownership in the named room even if the suggestion missed it (%s)', async same => {
  const other = same.replace('library', 'porch');
  for (const cites of [['[1]'], ['[1]', '[2]']]) {
    expect(await price(sale + ' ' + same, cites)).toEqual([]);
    expect(await price(sale + ' ' + other, cites)).toEqual([product.sku]);
  }
});
