import { expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';
import { contradictsPurchase, withdrawnPurchase } from '../../server/proposals/consultations/installation-ownership';
import { immediateVeto } from '../../server/proposals/consultations/order-veto';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const product = {
  id: 'radio', manufacturer: 'Mosaic', name: 'Mosaic Ember 440 Studio Receiver', sku: 'EM-440', model: 'Ember 440',
  category: 'Audio', unit: 'ea', priceCents: 34000, costCents: 16000, taxable: true, labor: 0.5,
  image: '', supplier: '', description: '', pricingStatus: 'verified', active: true, discontinued: false,
};
const device = product.name;
const item = device + ' in the lounge';
const order = 'Supply one ' + item + '.';

// Simulate a model that always reports a requested purchase, even when
// it cites an option or overlooks the very next reply.
async function lines(transcript: string, citations = ['[1]']) {
  const { plan } = await estimateAI({
    db: { execute: async () => ({ rows: [product] }) } as unknown as Db,
    blind: true, apiKey: '', rulesText: '', transcript, signal: AbortSignal.timeout(10000),
    standards: { text: '', skus: [], topics: [], hold: false },
    onUsage: async () => { throw new Error('Offline only'); },
    rehearsal: () => ({
      title: 'Music', summary: 'Audio', scope: 'Audio equipment.', assumptions: [], questions: [],
      requirements: [], clientInstallations: [], searches: [], prewire: [], options: [],
      items: [{ productId: product.id, quantity: 1, room: 'Lounge', system: 'Audio', basis: 'requested', citations, reason: '' }],
    }),
  });
  return plan.lines.map(l => l.sku);
}

it.each([
  'Compare the ' + device + ' with the Ember 670 in the lounge.',
  'Just for comparison, quote one ' + item + '.',
  'For example, you could provide one ' + item + '.',
  'The ' + item + ' was just an example.',
  'Quote one ' + item + ' only as a separate option.',
  'Put one ' + item + ' on a separate proposal.',
  'Add one ' + item + ' only to option two.',
  'Would the ' + device + ' or the Ember 670 work in the lounge?',
  'In the lounge would the ' + device + ' fit?',
  'Would the ' + item + ' fit.',
  'How much to add one ' + item + '?',
  'Is there room for the ' + item + '?',
  'We are just considering the ' + item + '.',
  'Which is better for the lounge, the ' + device + ' or the Ember 670?',
  'I’m just thinking about ordering one ' + item + '.',
  'Forget the ' + item + '.',
  'I don’t want the ' + item + ' in the base package.',
  'I will supply the ' + item + '.',
  'In the lounge, the contractor will bring the ' + device + '.',
  'Owner: for the lounge, I can provide the ' + device + '.',
  'Builder: We’ll get one ' + item + '.',
  'The ' + item + ' is coming from the builder.',
  'Owner: I will supply the ' + item + '.',
  'Client: We can supply the ' + item + '.',
  'Customer: I’ll provide the ' + item + '.',
  'The builder is supplying the ' + item + '.',
  'The electrician will bring the ' + item + '.',
  'This ' + item + ' belongs to the homeowner.',
])('does not sell equipment based only on "%s"', async text => {
  expect(await lines(text)).toEqual([]);
});

it.each([
  'Cancel that order.', 'Actually, please drop that purchase.', 'Never mind, I changed my mind.',
  'Do not add that.', 'Let’s hold off on that.', 'Just make that optional.',
  'Actually the builder will provide that.', 'The homeowner decided to buy that instead.',
  'I’ll take care of buying that.', 'Actually, I am bringing that from home.',
])('honors a short adjacent reply "%s"', async reply => {
  expect(await lines(order + ' ' + reply)).toEqual([]);
  expect(immediateVeto(reply)).toBe(true);
  expect(withdrawnPurchase(product, [order], 'Lounge', [order, 'How is the weather?', reply])).toBe(false);
});

it.each([
  order, 'Owner: Could you please include one ' + item + ' on our quote?',
  'Installer: We will supply one ' + item + '.', 'Installer: I will provide one ' + item + '.',
  'Designer: I will supply one ' + item + '.', 'I will buy the ' + item + ' from you.',
  'Could you order the ' + device + ' which fits our rack in the lounge?',
  'Owner: Please order one ' + item + '.', order + ' Cancel that order for the kitchen.',
  order + ' The builder will supply the cable.', order + ' Cancel the ladder.',
])('keeps a firm order with its own evidence "%s"', async text => {
  expect(await lines(text)).toEqual([product.sku]);
});

it('does not use a separate decision about another room or model to resolve a comparison', () => {
  const choice = 'Compare the ' + device + ' with the Ember 670 for the lounge.';
  expect(contradictsPurchase(product, [choice, order], 'Lounge')).toBe(false);
  expect(contradictsPurchase(product, [choice, 'Could you order one ' + item + '?'], 'Lounge')).toBe(false);
  expect(contradictsPurchase(product, [choice, order.replace('lounge', 'kitchen')], 'Lounge')).toBe(true);
  expect(contradictsPurchase(product, [choice, order.replace('440', '670')], 'Lounge')).toBe(true);
});

it.each([
  'The builder will bring the cable but please order one ' + item + '.',
  'Order one ' + item + ' with a cable supplied by the electrician.',
  'Forget the projector and include one ' + item + '.',
])('does not apply a supply or cancellation decision about a different item to the order (%s)', text => {
  expect(contradictsPurchase(product, [text], 'Lounge')).toBe(false);
});

it('accepts a later explicit order independently of the earlier discussion', async () => {
  const earlier = 'Would the ' + item + ' fit?';
  expect(await lines(earlier + ' ' + order, ['[1]', '[2]'])).toEqual([product.sku]);
  expect(await lines(order + ' Cancel that order. Please include one ' + item + '.', ['[3]'])).toEqual([product.sku]);
});

it('uses the speaker from the beginning of the same turn and does not carry it across turns',async () => {
  const promise = 'I will supply one ' + item + '.';
  expect(await lines('Technician: Sounds good. '+promise,['[2]'])).toEqual([product.sku]);
  expect(await lines('Client: Sounds good. '+promise,['[2]'])).toEqual([]);
  expect(await lines('Technician: Sounds good.\n'+promise,['[2]'])).toEqual([]);
});
