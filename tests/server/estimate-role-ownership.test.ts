import { expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';
import { contradictsPurchase } from '../../server/proposals/consultations/installation-ownership';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const article = (name: string, model: string) => ({
  id: model, name: 'Arcadia ' + name, manufacturer: 'Arcadia', sku: model, model, category: 'Equipment',
  unit: 'ea', priceCents: 12300, costCents: 6100, taxable: true, labor: 0, image: '', supplier: 'Maker',
  active: true, discontinued: false, pricingStatus: 'verified', description: '',
});
const bridge = article('Stream Bridge X-42', 'X-42');
const keyboard = article('K9 Keyboard and Mouse', 'K9');
const cable = article('C7 Optical Video Cable (12 m)', 'C7-12');
const objection = (part: typeof cable, lines: string[], raw = lines.join('\n')) =>
  contradictsPurchase(part, lines, 'Loft', undefined, raw);

async function price(part: typeof cable, speech: string[], cites: number[], quantity = 1) {
  const result = await estimateAI({
    db: { execute: async () => ({ rows: [part] }) } as unknown as Db,
    transcript: speech.join('\n'), blind: true, rulesText: '', apiKey: '', signal: AbortSignal.timeout(5000),
    standards: { text: '', skus: [], topics: [], hold: false },
    onUsage: async () => { throw new Error('Offline rehearsal only'); },
    rehearsal: () => ({
      title: 'Loft', summary: 'Loft', scope: 'Install the equipment.', questions: [], assumptions: [],
      requirements: [], prewire: [], options: [], searches: [], clientInstallations: [],
      items: [{ productId: part.id, room: 'Loft', system: 'Video', basis: 'requested', reason: '',
        quantity, citations: cites.map(n => '[' + n + ']') }],
    }),
  });
  return { sales: result.plan.lines.map(l => [l.sku, l.quantity]), quotes: result.evidence.map(e => e.quote) };
}

it('keeps a coordinated catalog name intact and charges only for the requested peripheral', async () => {
  const order = 'Owner: Include a single Arcadia K9 Keyboard and Mouse combo in the Loft for our existing PC.';
  expect(await price(keyboard, [order], [1])).toEqual({ sales: [[keyboard.sku, 1]], quotes: [order] });
  expect((await price(keyboard, [order, 'Cancel that.'], [1])).sales).toEqual([]);
  expect((await price(keyboard, [order], [1], 2)).sales).toEqual([]);
  expect((await price(keyboard, [order, 'I have the keyboard already.'], [1])).sales).toEqual([]);
  for (const text of [
    order.replace('a single', 'our own'), order.replace('Loft', 'Patio'), order.replace('K9', 'K9 Plus'),
    order.replace('Mouse', 'Mouse and a dock'), order.replace(' combo', ' pack'), order.replace('PC', 'K9'),
    order.replace('PC', 'inventory'), order.replace('PC.', 'PC if it works.'),
    order.replace('Include', 'Maybe include'), order.replace('Include', 'Do not include'), order.replace('Owner', 'Installer'),
  ]) expect(objection(keyboard, [text]), text).toBe(true);
});

it('distinguishes having room to place a device from having the device', async () => {
  const space = 'Installer: You have an open spot on the desk to put the Arcadia Stream Bridge X-42.';
  const sale = 'Customer: Put one Arcadia Stream Bridge X-42 in the Loft.';
  expect(await price(bridge, [space, sale], [2, 1])).toEqual({ sales: [[bridge.sku, 1]], quotes: [sale] });
  expect(objection(bridge, [space])).toBe(true);
  for (const change of ['X-42 Ultra', 'X-42 bracket'])
    expect(objection(bridge, [space, sale.replace('X-42', change)])).toBe(true);
  for (const text of [
    space.replace('an open spot on the desk to put ', ''),
    space.replace('to put the', 'to put your existing'), space.replace('an open spot', 'your own unit'),
  ]) expect(objection(bridge, [text, sale]), text).toBe(true);
  for (const change of [sale.replace('Loft', 'Kitchen'), sale.replace('Customer', 'Installer'),
    sale.replace('Put', 'Maybe put'), sale.replace('.', ' if it fits.')])
    expect(objection(bridge, [space, change]), change).toBe(true);
});

it('a packing instruction about a possible spare needs a separate exact purchase', async () => {
  const spare = 'Owner: Keep it as a spare if it ships with a short cable.';
  const buy = 'Please bring one Arcadia C7 Optical Video Cable at twelve meters for the Loft.';
  expect(await price(cable, [spare + ' ' + buy], [2, 1])).toEqual({ sales: [[cable.sku, 1]], quotes: [buy] });
  expect(objection(cable, [spare])).toBe(true);
  const shipping = 'Client: If it comes with a cable, leave it in the package.';
  expect((await price(cable, [shipping + ' ' + buy], [2, 1])).sales).toEqual([[cable.sku, 1]]);
  for (const change of [
    buy.replace('twelve', 'ten'), buy.replace('Loft', 'Shop'), buy.replace('C7', 'C7 Pro'),
    buy.replace('bring one', 'bring a pack of'), buy.replace('bring', 'consider'), buy.replace('.', ' if required.'),
  ]) expect(objection(cable, [spare, change], spare + ' ' + change), change).toBe(true);
  for (const note of [
    'Owner: Supply it only if it ships without a short cable.',
    'Owner: Keep our cable if it ships with a short cable.',
    'Owner: Skip the order if it ships with a short cable.',
    'Owner: If it comes with a short cable, keep ours instead.',
  ]) expect(objection(cable, [note, buy], note + ' ' + buy), note).toBe(true);
  expect((await price(cable, [spare + ' ' + buy, 'Never mind.'], [1, 2])).sales).toEqual([]);
});

it('requires the buyer to accept the specific measured lead proposed by the installer', async () => {
  const offer = 'Consultant: If we use one Arcadia C7 Optical Video Cable at twelve meters it will reach.';
  const accept = 'Customer: Yes, include that bracket and that twelve-meter optical lead for the Loft.';
  expect(await price(cable, [offer, accept], [2, 1])).toEqual({ sales: [[cable.sku, 1]], quotes: [offer] });
  expect(objection(cable, [offer])).toBe(true);
  for (const change of [
    accept.replace('twelve', 'eleven'), accept.replace('optical', 'copper'), accept.replace('lead', 'lead adapter'),
    accept.replace('Loft', 'Deck'), accept.replace('Customer', 'Installer'), accept.replace('that bracket', 'that other cable'),
    accept.replace('include', 'consider'), accept.replace('include', 'do not include'),
    accept.replace('that twelve', 'two twelve'), accept.replace('.', ' if approved.'), accept.replace('.', ' as an option.'),
  ]) expect(objection(cable, [offer, change]), change).toBe(true);
  for (const change of [
    offer.replace('Consultant', 'Owner'), offer.replace('one', 'a pair of'), offer.replace('C7', 'C7 Pro'),
    offer.replace('twelve', 'ten'), offer.replace('we use', 'we can afford'), offer.replace('reach.', 'reach if we move it.'),
  ]) expect(objection(cable, [change, accept]), change).toBe(true);
  for (const reply of ['Hold off.', 'Cancel it.', 'I will provide that cable.', 'Skip the lead.', 'Make that two.'])
    expect((await price(cable, [offer, accept, reply], [2, 1])).sales, reply).toEqual([]);
  expect(objection(cable, [offer, accept], [offer, 'Only if the builder agrees.', accept].join('\n'))).toBe(true);
});

it('rejects an ambiguous destination, an unaccepted variant or a customer-supplied cable', async () => {
  const offer = 'Installer: If we run an Arcadia C7 Optical Video Cable at twelve metres, that should reach.';
  const reply = 'Owner: Please order the 12 m optical cord.';
  const room = 'Customer: The entire project is in the Loft.';
  const accepted = [room, offer, reply];
  const sale = (lines: string[], count = 1) => price(cable, lines, [2, 3], count);
  expect((await sale(accepted)).sales).toEqual([[cable.sku, 1]]);
  expect((await sale(accepted, 2)).sales).toEqual([]);
  expect((await sale([room.replace('Loft', 'Den'), offer, reply])).sales).toEqual([]);
  expect((await sale(['What would you do?', offer, reply])).sales).toEqual([]);
  for (const change of [
    'I own that cord.', 'Our contractor will bring the cable.', 'I have the lead.',
    'Do not include the cord.', 'Drop the lead.', 'Keep our cable.', 'The cable is mine.',
    'I have a C7-12.', 'We already own it.', 'Make the cable optional.',
  ]) expect((await sale([...accepted, change])).sales, change).toEqual([]);
  for (const other of [
    'I have a 12 m cord already.', 'We already own the Arcadia C7 Optical Video Cable.',
    'We could also use a different twelve meter lead.', 'My contractor will bring the lead.',
  ]) expect(objection(cable, [other, offer, reply], [room, other, offer, reply].join('\n')), other).toBe(true);
});
