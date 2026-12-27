import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { estimateAI, type EstimateOptions } from '../../server/proposals/consultations/estimate-ai';
import { reviseEstimate } from '../../server/proposals/consultations/estimate-revision';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));
vi.mock('../../server/proposals/consultations/estimate-engineering', () => ({
  designFeedback: () => [],
  reviewEstimate: async () => ({ status: 'local', findings: [], searches: 0, costCents: 0 }),
}));

const amplifier = (manufacturer: string, sku: string) => ({
  id: manufacturer + sku, manufacturer, sku, model: sku, category: 'Audio', name: manufacturer + ' ' + sku + ' amplifier',
  priceCents: 45000, costCents: 21000, taxable: true, labor: 0.75, image: '', unit: 'ea', supplier: '',
  pricingStatus: 'verified', active: true, discontinued: false, description: '',
});
const requested = amplifier('Studio', 'AM-700');
const den = 'Include one Studio AM-700 amplifier in the den.';
const office = 'Include one Studio AM-700 amplifier in the office.';
const custom = 'Include one made-to-order Studio AM-700 amplifier in the den.';
const lookup = (room: string | null = 'Den', evidence = '[1]', quantity: number | null = 1, query = requested.name) => ({
  query, room, quantity, evidence,
});
const sale = (productId = requested.id, room = 'Den', evidence = '[1]') => ({
  productId, room, system: 'Audio', quantity: 1, basis: 'requested', citations: [evidence], reason: '',
});

// Give both catalog searches the same synthetic stock. A correction may
// propose an offered item but must not turn a partial match into a sale.
async function run(
  transcript: string, searches: ReturnType<typeof lookup>[],
  product = requested, correction?: ReturnType<typeof sale>, items: ReturnType<typeof sale>[] = [],
  stock = [product],
) {
  const requests: {query: string; room: string}[] = [];
  const opts: EstimateOptions = {
    db: { execute: async () => ({ rows: stock }) } as unknown as Db,
    blind: true, rulesText: '', apiKey: '', signal: AbortSignal.timeout(10000), transcript,
    onUsage: async () => { throw new Error('Rehearsals cannot spend credits.'); },
    standards: { text: '', skus: [], topics: [], hold: false },
    rehearsal: body => {
      const input = JSON.parse(JSON.parse(body).input);
      if (input.requests) {
        requests.push(...input.requests);
        return { items: correction ? [{ request: 1, ...correction }] : [] };
      }
      return {
        title: 'Equipment', summary: 'Audio', scope: 'Provide equipment.', assumptions: [], questions: [],
        requirements: [], clientInstallations: [], items, options: [], prewire: [], searches,
      };
    },
  };
  const first = await estimateAI(opts);
  const { plan } = await reviseEstimate(opts, 'local', Date.now() + 80000,
    { ...first, designed: true, specialtyRecovery: true });
  return { plan, requests };
}

it.each([
  amplifier('Studio', 'AM-900'),
  amplifier('Studio', 'AM-700X'),
  amplifier('Vista', 'AM-700'),
])('keeps the original order unpriced when a nearby match is suggested ($manufacturer, $sku)', async product => {
  const { plan } = await run(den, [lookup()], product, sale(product.id));
  expect(plan.lines).toEqual([]);
  expect(plan.pendingProducts).toMatchObject([{query: requested.name, room: 'Den', quantity: 1}]);
});

it('does not infer a location from an unrelated sentence', async () => {
  const { plan } = await run(den + ' The office is blue.', [lookup('Office', '[1]', 1, 'Studio amplifier')],
    requested, sale(requested.id, 'Office'));
  expect(plan.lines).toEqual([]);
  expect(plan.pendingProducts).toHaveLength(1);
});

it.each([
  'Would a Studio AM-700 fit in the den?',
  'Include the Studio AM-700 amplifier in the den only if the client approves.',
  'Hold the Studio AM-700 amplifier for the den until the client approves.',
  'We rejected the Studio AM-700 amplifier for the den.',
  'The current Studio AM-700 amplifier in the den is working.',
  'Compare the Studio AM-700 or AM-900 amplifier in the den.',
])('a lookup stays open without a purchase decision (%s)', async phrase => {
  const { plan, requests } = await run(phrase, [lookup()], requested, sale());
  expect(plan.lines).toEqual([]);
  expect(plan.pendingProducts).toHaveLength(1);
  expect(requests).toEqual([]);
});

it('keeps custom pricing out of a focused correction even when an ordinary product needs another look', async () => {
  const { plan, requests } = await run(custom + ' ' + office, [lookup(), lookup('Office','[2]',1,'Studio amplifier')],
    requested, sale());
  expect(requests).toMatchObject([{room: 'Office', query: 'Studio amplifier'}]);
  expect(plan.lines).toEqual([]);
  expect(plan.pendingProducts).toContainEqual(expect.objectContaining({room: 'Den', status: 'needs_price'}));
});

it('keeps a factory quote open when a stock order shares its name and room', async () => {
  const { plan } = await run(den + ' ' + custom, [lookup(), lookup('Den', '[2]')]);
  expect(plan.lines).toMatchObject([{room: 'Den', sku: requested.sku, quantity: 1, priceCents: 45000}]);
  expect(plan.pendingProducts).toMatchObject([{room: 'Den', status: 'needs_price'}]);
});

it('preserves conflicting quantities without assuming a sum or taking the first one', async () => {
  const { plan } = await run(den + ' Also include two Studio AM-700 amplifiers in the den.',
    [lookup(), lookup(), lookup('Den', '[2]', 2)]);
  expect(plan.lines).toEqual([]);
  expect(plan.pendingProducts?.map(p => p.quantity)).toEqual([1, 2]);
});

it('recovers the same model ordered for another room while deduplicating repeated requests', async () => {
  const { plan, requests } = await run(den + ' ' + office, [lookup('Office','[2]'), lookup('Office','[2]')],
    requested, undefined, [sale()]);
  expect(plan.lines).toMatchObject([
    {room: 'Den', sku: requested.sku, quantity: 1, priceCents: 45000},
    {room: 'Office', sku: requested.sku, quantity: 1, priceCents: 45000},
  ]);
  expect(plan.pendingProducts).toBeUndefined();
  expect(requests).toEqual([]);
});

it('does not transfer a garden order to the den by matching a substring', async () => {
  const { plan } = await run('Include one Studio AM-700 amplifier in the garden.', [lookup()]);
  expect(plan.lines).toEqual([]);
  expect(plan.pendingProducts).toHaveLength(1);
});

it('accepts a matching model with a different distributor stock number', async () => {
  const stock = { ...requested, sku: 'ST-002' };
  // Ask by the manufacturer model, not the complete catalog title. This
  // exercises the focused correction even with exact-title recovery.
  const { plan, requests } = await run(den, [lookup('Den','[1]',1,'Studio AM-700')], stock, sale());
  expect(requests).toHaveLength(1);
  expect(plan.lines).toMatchObject([{ sku: 'ST-002', model: requested.sku, room: 'Den', quantity: 1 }]);
  expect(plan.pendingProducts).toBeUndefined();
});

it('keeps a separately cited room decision with the same ordered product on the focused pass', async () => {
  const reference = 'Supply one Studio AM-700 amplifier.';
  const aside = 'The walls are blue. '.repeat(9);
  const correction = {...sale(),citations:['[1]','[11]']};
  const review = (last:string) => run(reference+' '+aside+last, [lookup('Den','[1]',1,'Studio amplifier')], requested, correction);
  expect((await review(den)).plan.lines).toMatchObject([{room:'Den',sku:'AM-700',quantity:1}]);
  for(const unrelated of ['I like the Den.', 'Supply the Studio AM-700 amplifier in the Garden.',
    'Install a Studio AM-700X amplifier in the Den.', 'The Den already has a Studio AM-700.',
    'We only discussed an AM-700 in the Den.', 'Order one Studio AM-900 amplifier in the Den.']) {
    expect((await review(unrelated)).plan.lines,unrelated).toEqual([]);
  }
});

it('does not mistake Garden for Den or transfer the lookup to an unspoken room', async () => {
  const result=await run('Order one Studio AM-700 amplifier in the Garden.', [lookup('Den','[1]',1,'Studio amplifier')],
    requested,sale());
  expect(result.plan.lines).toEqual([]);
  expect(result.plan.pendingProducts?.[0]?.room).toBeUndefined();
});

it('resolves an ordered catalog title before the same model with a distributor SKU needs a paid correction', async () => {
  const stock = { ...requested, sku: 'ST-002', category: 'Audio > Amplifiers' };
  const { plan, requests } = await run(den, [lookup()], stock);
  expect(requests).toEqual([]);
  expect(plan.lines).toMatchObject([{ sku:'ST-002', model:'AM-700', room:'Den', system:'Audio', quantity:1 }]);
  expect(plan.pendingProducts).toBeUndefined();
});

it('accepts a room-first exact order and keeps a separate room open when the count in it is uncertain', async () => {
  const phrase = 'For the Den, please order one Studio AM-700 amplifier.';
  const second = 'We might use another Studio AM-700 amplifier in the Office.';
  const { plan, requests } = await run(phrase + ' ' + second, [lookup(), lookup('Office','[2]')]);
  expect(plan.lines).toMatchObject([{room:'Den', quantity:1, sku:'AM-700'}]);
  expect(requests).toEqual([]);
});

it('a lookup and a direct row for the same order cannot suppress the purchase or bill it twice', async () => {
  const { plan, requests } = await run(den, [lookup()], requested, undefined,
    [{ ...sale(), reason:'New purchase', system:'Theater' }]);
  expect(plan.lines).toMatchObject([{room:'Den', sku:'AM-700', quantity:1}]);
  expect(requests).toEqual([]);
  expect(plan.pendingProducts).toBeUndefined();
});

it.each([
  'Include one Studio AM-700 amplifier+ in the Den.',
  'Include one Studio AM-700 amplifier XL in the Den.',
  'Include one Studio AM-700 amplifier in the Den if the rack fits.',
  'I will supply one Studio AM-700 amplifier in the Den.',
  den + ' Cancel the Studio AM-700 amplifier in the den.',
  den + ' Actually, I will provide it.',
])('never prices a held or different order just because a search matches the title (%s)', async phrase => {
  expect((await run(phrase, [lookup()])).plan.lines).toEqual([]);
});

it('resolves "here" only during an uninterrupted order with an already verified room', async () => {
  const other = amplifier('Vista','TC-490');
  const phrase = 'Include one Vista TC-490 amplifier here.';
  const full = (next: string) => run(den + next, [lookup('Den','[2]',1,'Vista amplifier')], requested,
    sale(other.id,'Den','[2]'), [sale()], [requested,other]);
  const yes = await full(' ' + phrase);
  expect(yes.plan.lines.map(l => l.sku)).toEqual(['AM-700','TC-490']);
  expect(yes.plan.pendingProducts).toBeUndefined();
  for (const next of ['\nInstaller: ' + phrase, ' ' + phrase.replace('here','here in the office'),
    ' ' + phrase.replace('here','elsewhere'), ' ' + phrase.replace('here','over here')]) {
    const no = await full(next);
    expect(no.plan.lines.map(l => l.sku), next).toEqual(['AM-700']);
    expect(no.plan.pendingProducts, next).toHaveLength(1);
  }
});

it.each([
  "On second thought, I'll buy it myself.",
  'We will provide that one ourselves.',
  'Actually, leave it out.',
  'Never mind, take it off the order.',
  "I'm ordering it on my own.",
  "Let's use mine instead.",
])('applies the same final decision to a named search and a direct selection (%s)', async reply => {
  const speech = den+' '+reply;
  for (const result of [await run(speech,[lookup()]),await run(speech,[],requested,undefined,[sale()])]) {
    expect(result.plan.lines).toEqual([]);
    expect(result.plan.pendingProducts).toBeUndefined();
    expect(result.requests).toHaveLength(0);
  }
});

it('binds only an unambiguous revised count to a confirmed single purchase', async () => {
  for (const change of ['Make that three.', 'Set the quantity to 3 please.', 'Change it to three, please.']) {
    const { plan } = await run(den + ' ' + change,[lookup()]);
    expect(plan.lines,change).toMatchObject([{room:'Den',quantity:3,sku:'AM-700'}]);
    expect(plan.pendingProducts).toBeUndefined();
  }
  for (const after of ['Please change it to three. Cancel those.', 'Change it to 0.', 'Make that 101.']) {
    expect((await run(den + ' ' + after,[lookup()])).plan.lines).toEqual([]);
  }
  for (const after of ["I'll buy the cable myself.", 'Order two rack shelves.', "Use mine in the Office.", "Installer: I'll order it."]) {
    expect((await run(den + ' ' + after,[lookup()])).plan.lines,after).toMatchObject([{room:'Den',quantity:1}]);
  }
});

it.each(['Order two Studio AM-700 amplifier for the Den.', 'For the Den, include two Studio AM-700 amplifier.'])(
  'uses the complete order for an omitted count even when a spec contains digits (%s)', async text => {
    const unlisted = amplifier('Harbor','AM-810');
    const open = await run(text,[lookup('Den','[1]',null)],unlisted);
    expect(open.plan.pendingProducts).toMatchObject([{room:'Den', quantity:2}]);
    const { plan } = await run(text, [lookup('Den','[1]',null)]);
    expect(plan.lines).toMatchObject([{room:'Den',quantity:2,sku:'AM-700'}]);
    expect(plan.pendingProducts).toBeUndefined();
  },
);
it('a bad count or room cannot retire the order against a different purchase', async () => {
  const first = 'Supply two Studio AM-700 amplifier for the Den.';
  const second = 'Supply two Studio AM-700 amplifier for the Office.';
  const {plan} = await run(first+' '+second, [lookup('Office','[1]',2)], requested, undefined,
    [{...sale(requested.id,'Office','[2]'),quantity:2}]);
  expect(plan.lines).toMatchObject([{room:'Office',quantity:2}]);
  expect(plan.pendingProducts).toHaveLength(1);
  expect(plan.pendingProducts![0].room).not.toBe('Office');
  const absent = amplifier('Other','HD-999');
  const wrong = await run(first, [lookup('Den','[1]',1)],absent);
  expect(wrong.plan.pendingProducts).toMatchObject([{room:'Den',quantity:2}]);
});
it.each(['Cancel those.', 'Never mind.', 'We will buy those ourselves.'])(
  'retires a withdrawn search even without the model count (%s)', async reply => {
    const {plan, requests} = await run('Supply two Studio AM-700 amplifier for the Den. '+reply,
      [lookup('Den','[1]',null)]);
    expect(plan.lines).toEqual([]);
    expect(plan.pendingProducts).toBeUndefined();
    expect(requests).toEqual([]);
  },
);
it('does not recover a number from a product code, another order, a partial citation or an optional decision',async()=>{
  for (const text of [
    'We have two televisions. Would the Studio AM-700 amplifier fit in the Den?',
    'Supply Studio AM-700 amplifier for the Den.',
    'Supply two Studio AM-700 amplifier in the Den if it fits.',
    'Supply two Studio AM-700 amplifier XL for the Den.',
    'Supply two Studio AM-700 amplifier for the Den and the Office.',
    'Supply zero Studio AM-700 amplifier for the Den.',
    'Supply 1200 Studio AM-700 amplifier for the Den.',
  ]) {
    const {plan} = await run(text,[lookup('Den',text.startsWith('We have')?'[2]':'[1]',null)]);
    expect(plan.lines,text).toEqual([]);
  }
});

it('reads the quantity from a single exact order even if the suggestion defaults to one', async () => {
  const phrase = 'Supply three Studio AM-700 amplifier in the Den.';
  for (const candidates of [[sale()], [{...sale(),quantity:7}]]) {
    const {plan,requests} = await run(phrase,[],requested,undefined,candidates);
    expect(plan.lines).toMatchObject([{sku:'AM-700',room:'Den',quantity:3}]);
    expect(plan.openQuestions).not.toContainEqual(expect.stringMatching(/omitted equipment/));
    expect(requests).toEqual([]);
  }
});
it('refuses to transfer a direct product row to another room or borrow a later room count', async () => {
  const phrase = 'Supply two Studio AM-700 amplifier in the Den. Order three Studio AM-700 amplifier for the Office.';
  const wrong = await run(phrase,[],requested,undefined,[{...sale(requested.id,'Office'),quantity:2}]);
  expect(wrong.plan.lines).toEqual([]);
  const same = await run(phrase,[],requested,undefined,[sale(),sale(requested.id,'Office','[2]')]);
  expect(same.plan.lines).toMatchObject([{room:'Den',quantity:2},{room:'Office',quantity:3}]);
});
it('keeps competing orders for the same product in the same room out of the price', async () => {
  const phrase = 'Supply two Studio AM-700 amplifier in the Den. Order three Studio AM-700 amplifier for the Den.';
  for (const quantity of [1,2,3]) {
    const direct = await run(phrase,[],requested,undefined,[{...sale(),quantity}]);
    expect(direct.plan.lines).toEqual([]);
    const search = await run(phrase,[lookup('Den','[1]',quantity)]);
    expect(search.plan.lines).toEqual([]);
  }
});

it.each(['Clear Antenna and Receiver Bundle','Kite Radio Installation Kit','Trail Speaker (Pair)'])(
  'uses the whole named package count and never borrows a conflicting amount for %s', async name => {
    const bundle = {...requested, name};
    const order = 'Please supply two '+name+' for the Den.';
    const {plan} = await run(order, [], bundle, undefined, [sale()]);
    expect(plan.lines).toMatchObject([{room:'Den',quantity:2}]);
    const later = await run(order+' Order three '+name+' for the Den.',[],bundle,undefined,[sale()]);
    expect(later.plan.lines).toEqual([]);
  },
);

it('preserves a condition even when a model number resembles a quantity or a citation omits it', async () => {
  const device = {...amplifier('Quartz','V2'),name:'Quartz 2 Channel Receiver'};
  for (const condition of ['if the shelves fit', 'unless we move', 'pending approval', 'subject to board approval']) {
    const order = 'Order a pair of Quartz 2 Channel Receiver for the Den';
    for (const cite of ['[1]',order]) {
      const input = [{...sale(device.id,'Den',cite),quantity:2}];
      const {plan} = await run(order+' '+condition+'.',[],device,undefined,input);
      expect(plan.lines, condition).toEqual([]);
    }
  }
});

it('grounds an abbreviated model against a unique earlier order in a different room', async () => {
  const device = {...amplifier('Cedar','BC-420'),name:'Cedar Beacon 420 Receiver'};
  const first = 'Include one white Beacon 420 receiver in the Den.';
  const following = 'One more new white 420 in the Office.';
  const items = [sale(device.id),sale(device.id,'Office','[2]')];
  const order = (extra:string) => run(first+' '+extra,[],device,undefined,items);
  const {plan} = await order(following);
  expect(plan.lines).toMatchObject([{sku:'BC-420',room:'Den'},{sku:'BC-420',room:'Office'}]);
  for (const invalid of [
    following.replace('white','black'), following.replace('420','421'),
    following.replace('Office','Loft'), following.replace('.',' unless it is too big.'),
    following.replace('.',' for comparison.'), following.replace('new','used'),
  ]) {
    const {plan} = await order(invalid);
    expect(plan.lines.map(x=>x.room),invalid).toEqual(['Den']);
  }
  const none = await run(following,[],device,undefined,[sale(device.id,'Office')]);
  expect(none.plan.lines).toEqual([]);
});

it('respects a complete catalog designation and never drops a separate refusal',async()=>{
  const p = {...amplifier('Bay','RV-41'), name:'Bay RV-41 Recorder (No Drive)'};
  const order = 'Supply two '+p.name+' for the Den.';
  for(const [text,count] of [
    [order,2], ['Do not '+order.toLowerCase(),0],
    [order+' We already own those.',0], [order.replace('.',' unless the cabinet moves.'),0],
  ] as const) {
    for(const direct of [true,false]) {
      const {plan} = await run(text,direct?[]:[lookup('Den','[1]',null,p.name)],p,undefined,direct?[sale(p.id)]:[]);
      expect(plan.lines.map(x=>x.quantity),text).toEqual(count?[count]:[]);
    }
  }
});

it('keeps explicitly ordered catalog cable without requiring a distributor number',async()=>{
  const wire = {...amplifier('Bay','WIRE-S6'), name:'Bay Plenum Cat 6 Cable (1000 ft)',category:'Bulk wire',unit:'Box'};
  const exact = 'Supply two '+wire.name+' for the Den.';
  const generic = 'Supply two boxes of Cat 6 cable for the Den.';
  for (const text of [exact, generic, exact+' Actually skip those.']) {
    const {plan} = await run(text,[],wire,undefined,[{...sale(wire.id),quantity:2}]);
    expect(plan.lines.map(x=>x.quantity),text).toEqual(text===exact?[2]:[]);
  }
});

it.each(['Bay Communications Recorder (No Drive)', 'Bay Indoor Cat 6 Cable (1000 ft)'])(
  'respects a change to an approved title order for %s',async name=>{
    const product = {...amplifier('Bay','B-802'),name,unit:'Each'};
    const order = 'Supply one '+name+' in the Den.';
    const {plan} = await run(order+' Change that to three.',[],product,undefined,[sale(product.id)]);
    expect(plan.lines).toMatchObject([{quantity:3}]);
    const stop = await run(order+' Change that to three. Cancel that.',[],product,undefined,[sale(product.id)]);
    expect(stop.plan.lines).toEqual([]);
  },
);

// Supply the wrong catalog decisions deliberately. No product-specific
// default, second reading or fall-back price may repair the quote.
const ceiling = amplifier('Mercury','LX-405');
const outdoor = amplifier('Mercury','LX-405S');
const loud = amplifier('Mercury','LX-850');
const wrongMaker = amplifier('Atlas','LX-405');
const audioStock = [outdoor, loud, wrongMaker, ceiling];
const orderAudio = (text:string, items:ReturnType<typeof sale>[] = [], stock=audioStock) =>
  run(text,[],ceiling,undefined,items,stock);

it.each([outdoor,loud,wrongMaker])('uses the complete instruction instead of the guessed $id',async guess => {
  const text = 'Quote two Mercury LX-405 amplifiers in the Theater.';
  const {plan,requests} = await orderAudio(text,[sale(guess.id,'Theater')]);
  expect(requests).toEqual([]);
  expect(plan.lines).toMatchObject([{productId:ceiling.id,room:'Theater',quantity:2,priceCents:45000}]);
});

it('respects an explicit destination and counts despite a stray room in the reading',async () => {
  const text = 'Please provide one Mercury LX-405 amplifier for the Patio. The Den stays exactly as it is.';
  const {plan} = await orderAudio(text,[sale(ceiling.id,'Den')]);
  expect(plan.lines).toMatchObject([{productId:ceiling.id,room:'Patio',quantity:1}]);
});

it('recovers a missing destination separately without multiplying a repeated order',async () => {
  const text = 'Order one Mercury LX-405 amplifier in the Bar. Add two Mercury LX-405 amplifiers in the Lounge.';
  const {plan,requests} = await orderAudio(text,[sale(ceiling.id,'Bar'),sale(ceiling.id,'Bar')]);
  expect(requests).toEqual([]);
  expect(plan.lines).toMatchObject([{productId:ceiling.id,room:'Bar',quantity:1},{productId:ceiling.id,room:'Lounge',quantity:2}]);
});

it('keeps an unavailable part as an unpriced request without using a lookalike',async () => {
  for(const [article,quantity] of [['an',1],['two',2]] as const) {
    const text = 'Order '+article+' Equinox LX-901 amplifier for the Arcade.';
    const {plan} = await orderAudio(text,[sale(loud.id,'Arcade')]);
    expect(plan.lines).toEqual([]);
    expect(plan.pendingProducts).toMatchObject([{room:'Arcade',quantity,query:'equinox lx-901 amplifier',evidence:text}]);
    const canceled = await orderAudio(text+' Please remove that order.',[sale(loud.id,'Arcade')]);
    expect(canceled.plan.pendingProducts ?? []).toEqual([]);
  }
});

it.each([
  'Please provide one LX-405 amplifier for the Studio.',
  'Include one Mercury LX-405 amplifier in the Studio only if the owner approves it.',
  'We are comparing the Mercury LX-405 amplifier and the Mercury LX-850 amplifier in the Studio.',
  'Quote one Mercury LX-405 amplifier for the Studio as a separate option.',
  'Please supply one Mercury LX-405 amplifier for the Studio. Cancel that.',
  'Keep the Mercury LX-405 amplifier in the Studio.',
  'It would be nice to have a Mercury LX-405 amplifier in the Studio.',
])('does not create a new sale from uncertainty or inventory — %s',async text => {
  expect((await orderAudio(text)).plan.lines).toEqual([]);
});

it('distinguishes both destinations and articles in a single purchase',async () => {
  const text = 'Buy one Mercury LX-405 amplifier in the Den and one Mercury LX-850 amplifier for the Porch.';
  const {plan} = await orderAudio(text,[sale(ceiling.id,'Porch'),sale(loud.id,'Den')]);
  expect(plan.lines).toHaveLength(2);
  expect(plan.lines).toEqual(expect.arrayContaining([
    expect.objectContaining({productId:loud.id,room:'Porch',quantity:1}),
    expect.objectContaining({productId:ceiling.id,room:'Den',quantity:1}),
  ]));
});

it.each([
  'Quote one Mercury LX-850 amplifier in place of the Mercury LX-405 amplifier for the Den.',
  'In the Den, replace the existing Mercury LX-405 amplifier with a new Mercury LX-850 amplifier.',
  'Buy one Mercury LX-405 amplifier in the Den. Switch it to the Mercury LX-850 amplifier instead.',
])('orders just the accepted replacement — %s',async text => {
  const {plan} = await orderAudio(text,[sale(ceiling.id)]);
  expect(plan.lines).toMatchObject([{productId:loud.id,room:'Den',quantity:1}]);
});

it('binds an unambiguous model offer and its immediate approval, keeping the actual evidence',async () => {
  const offer = 'Client: We prefer the Mercury LX-850.\nTechnician: We can provide it in the Workshop.\n';
  const request = 'Client: Yes, add one to the order.';
  const {plan} = await orderAudio(offer+request,[{...sale(outdoor.id,'Workshop'),citations:['[1]','[2]','[3]']}]);
  expect(plan.lines).toMatchObject([{productId:loud.id,room:'Workshop',quantity:1}]);
  for(const other of ['','Client: Would it work outside?', 'Client: It is too big.', 'Installer: Add one to the order.'])
    expect((await orderAudio(offer+other)).plan.lines).toEqual([]);
});

it('keeps the purchase separate from an existing supply in the same sentence', async () => {
  const aside = 'The builder already has two Mercury LX-405 amplifiers in the Pool House, ';
  const add = 'so order only three additional Mercury LX-405 amplifiers for the Pool House.';
  const guess = {...sale(ceiling.id,'Pool House'),quantity:5};
  const {plan} = await orderAudio(aside+add,[guess]);
  expect(plan.lines).toMatchObject([{quantity:3,productId:ceiling.id,room:'Pool House'}]);
  for (const extra of [add.replace('for','if needed for'), add+' Cancel that.', 'so order none.']) {
    expect((await orderAudio(aside+extra)).plan.lines,extra).toEqual([]);
  }
});

it('updates a spoken quantity only when the product and room match',async()=>{
  const first = 'Put two Mercury LX-850 amplifiers on the Balcony proposal.';
  const next = 'Actually make that six amplifiers for the Balcony.';
  const {plan} = await orderAudio(first+'\n'+next);
  expect(plan.lines).toMatchObject([{quantity:6,productId:loud.id,room:'Balcony'}]);
  for (const change of [next.replace('Balcony','Office'),next.replace('amplifiers','speakers'),
    'Installer: '+next, next+' Cancel those.',next.replace('six','six more')]) {
    expect((await orderAudio(first+'\n'+change)).plan.lines.some(x=>x.quantity===6),change).toBe(false);
  }
});

it('associates a direct order with the adjacent exact model and the voice that approved it',async()=>{
  const offer = 'Speaker 5: Will one Mercury LX-850 amplifier work?\n';
  const reply = 'Speaker 2: Add that one to the Cinema proposal.';
  const {plan} = await orderAudio(offer+reply,[{...sale(outdoor.id,'Cinema'),citations:['[1]','[2]']}]);
  expect(plan.lines).toMatchObject([{quantity:1,productId:loud.id,room:'Cinema'}]);
  const count = 'Speaker 1: How many Mercury LX-850 amplifiers shall I include for the Cinema?\n';
  const yes = 'Speaker 2: Six, please.';
  const confirmed = await orderAudio(count+yes,[{...sale(loud.id,'Cinema'),citations:['[1]','[2]']}]);
  expect(confirmed.plan.lines).toMatchObject([{quantity:6,productId:loud.id,room:'Cinema'}]);
  for (const text of [
    offer+'Speaker 2: Sure, that should work.', offer+reply.replace('Speaker 2','Speaker 5'),
    offer+'Our budget is private.\n'+reply, offer+reply+' Cancel it.',
    count+yes.replace('Speaker 2','Speaker 1'),count+'Installer: Six, please.',count+yes+' Wait, skip those.',
    count+yes.replace('please','if possible'),
  ]) expect((await orderAudio(text)).plan.lines,text).toEqual([]);
});

it('requires a matching purchase for the two devices and never confuses sales units',async()=>{
  const ask = 'Will you supply a pair of Mercury LX-850 amplifiers in the Ballroom?';
  const order = 'Yes, put both amplifiers on the Ballroom estimate.';
  expect((await orderAudio(ask+' '+order)).plan.lines).toMatchObject([{quantity:2,productId:loud.id,room:'Ballroom'}]);
  for(const reply of [order.replace('Ballroom','Bar'),order.replace('amplifiers','speakers'),'Yes.',order+' Actually cancel that.'])
    expect((await orderAudio(ask+' '+reply)).plan.lines,reply).toEqual([]);
  const byPair = await orderAudio(ask+' '+order,[],[{...loud,unit:'Pair'}]);
  expect(byPair.plan.lines).toEqual([]);
});

it('keeps a separate catalog order when a different product needs a supplier',async()=>{
  const order = 'Please order two Mercury LX-850 amplifiers in the Office.';
  for (const room of ['Office','Garage']) {
    const custom = 'We also need a made-to-order green equipment cabinet in the '+room+'.';
    const {plan} = await run(custom+' '+order,[lookup(room,'[1]',1,'made-to-order green equipment cabinet')],loud,undefined,[],audioStock);
    expect(plan.lines,room).toMatchObject([{quantity:2,productId:loud.id,room:'Office'}]);
    expect(plan.pendingProducts).toMatchObject([{room,query:'made-to-order green equipment cabinet'}]);
    const canceled = await run(custom+' '+order+' Actually forget those.',[lookup(room,'[1]',1,'made-to-order green equipment cabinet')],loud,undefined,[],audioStock);
    expect(canceled.plan.lines).toEqual([]);
  }
});

it('keeps other rooms intact during a same-room count conflict', async()=>{
  const text = 'Buy two Mercury LX-850 amplifiers for the Den. Buy four Mercury LX-850 amplifiers for the Den. Buy one Mercury LX-850 amplifier for the Hall.';
  const {plan}=await orderAudio(text,[sale(loud.id),sale(loud.id,'Hall','[3]')]);
  expect(plan.lines).toMatchObject([{productId:loud.id,quantity:1,room:'Hall'}]);
});

it('does not mix independent partial lookups and unavailable products across purchases', async()=>{
  const a = 'Order one Griffin UV-340 remote for the Office.';
  const b = 'Add one Mercury LX-850 amplifier in the Game Room.';
  const {plan} = await run(a+' '+b,[lookup('Office','[1]',1,'Griffin UV-340 remote')],loud,undefined,[sale(outdoor.id,'Game Room','[2]')],audioStock);
  expect(plan.pendingProducts).toMatchObject([{query:'Griffin UV-340 remote',room:'Office'}]);
  expect(plan.lines).toMatchObject([{room:'Game Room',productId:loud.id}]);
});

it.each(['recommendation','dependency'])('a %s must not duplicate a named purchase with another variant',async basis=>{
  const text = 'Order two Mercury LX-405 amplifiers for the Den.';
  const row = {...sale(outdoor.id),basis,reason:'Provides audio amplification.'};
  const {plan} = await orderAudio(text,[row]);
  expect(plan.lines).toMatchObject([{productId:ceiling.id,quantity:2}]);
  const stand = {...amplifier('Shelf','S-91'),name:'Shelf S-91 equipment tray'};
  const withStand = await orderAudio(text+' The Shelf S-91 tray fits them side by side.',[{...row,productId:stand.id,basis:'dependency',reason:'Tray for both amplifiers.'}],[ceiling,stand]);
  expect(withStand.plan.lines.map(l=>l.productId).sort()).toEqual([ceiling.id,stand.id].sort());
});

const bridge = {...amplifier('Bluebell','Link'),name:'Bluebell Link'};
const dot = {...amplifier('Bluebell','Dot'),name:'Bluebell Dot'};
const slate = {...amplifier('Nova','Tablet-W'),name:'Nova Tablet (White)'};
const black = {...amplifier('Nova','Tablet-B'),name:'Nova Tablet (Black)'};
const mic = {...amplifier('Soundstage','MX88'),name:'Soundstage MX88 microphone with holder'};
const letters = [bridge,dot,slate,black,mic];
const readWords = (text:string,items:ReturnType<typeof sale>[] = [],stock=letters) =>
  run(text,[],bridge,undefined,items,stock);

it.each([
  ['Order two Bluebell Dots in the Den.',dot,2],
  ['For the Den order three Bluebell Links.',bridge,3],
  ['For the Den, please supply one white Nova Tablet.',slate,1],
  ['Supply two Nova Tablets (White) for the Den.',slate,2],
  ['Provide six Soundstage MX88 microphones with holder for the Den.',mic,6],
] as const)('can recover an exact whole product through ordinary speech in %s',async(text,product,quantity)=>{
  const {plan} = await readWords(text);
  expect(plan.lines).toMatchObject([{room:'Den',productId:product.id,quantity}]);
});

it('a name with no digits can repeat in another room while conflicting counts stay on hold',async()=>{
  const text = 'Supply one Bluebell Link for the Den. Buy three Bluebell Links for the Den. Include a Bluebell Link in the Hall.';
  for (const cites of [['[1]'],['[1]','[2]']]) {
    const {plan} = await readWords(text,[{...sale(bridge.id),citations:cites}]);
    expect(plan.lines).toMatchObject([{room:'Hall',productId:bridge.id,quantity:1}]);
  }
});

it('distinguishes an ordered model from a similar device seen elsewhere',async()=>{
  const text = 'I saw a black Nova tablet at the mall. In the Den supply one white Nova Tablet.';
  const {plan} = await readWords(text,[{...sale(black.id),citations:['[1]','[2]']}]);
  expect(plan.lines).toMatchObject([{room:'Den',productId:slate.id,quantity:1}]);
});

it('keeps all of a product description in a count revision and prices the final decision',async()=>{
  const text = 'Supply three Soundstage MX88 microphones with holder for the Den. Make it four, please.';
  const {plan} = await readWords(text,[{...sale(mic.id),quantity:3}]);
  expect(plan.lines).toMatchObject([{room:'Den',productId:mic.id,quantity:4}]);
});

it('does not buy a familiar substitute for an unfamiliar part number',async()=>{
  const {plan} = await readWords('For the Den, order three Greenview MC84 tablets.',[sale(black.id)]);
  expect(plan.lines).toEqual([]);
  expect(plan.pendingProducts).toMatchObject([{room:'Den',quantity:3,query:'greenview mc84 tablets'}]);
});

it('does not convert comparisons, color conflicts, future work or fit questions into purchases',async()=>{
  for(const s of ['Do three Bluebell Links fit in the Den?', 'For the Den compare two Bluebell Links.',
    'Order one white Nova Tablet (Black) for the Den.', 'Order two Bluebell Dots in the Den if the other speakers fit.',
    'Maybe order three Bluebell Dots in the Den.', 'Supply two Bluebell Links as an option in the Den.',
    'Order two Bluebell Dot S for the Den.', 'Order two Bluebell Dot+ for the Den.']) {
    expect((await readWords(s)).plan.lines,s).toEqual([]);
  }
});

it('uses a confirmed count instead of an earlier assumption and preserves the independent rooms',async()=>{
  const text='We originally expected six in the Den. Final choice, supply three Bluebell Dots in the Den. Add a second Bluebell Dot for the Study.';
  const {plan}=await readWords(text,[{...sale(dot.id),quantity:6,citations:['[1]','[2]']}]);
  expect(plan.lines).toHaveLength(2);
  expect(plan.lines).toEqual(expect.arrayContaining([
    expect.objectContaining({productId:dot.id,room:'Study',quantity:1}),
    expect.objectContaining({productId:dot.id,room:'Den',quantity:3}),
  ]));
});

it('recognizes a final move even with other orders between the two decisions',async()=>{
  const text='Buy one Bluebell Link for the Den. Supply two Bluebell Dots in the Hall. To be clear, order one Bluebell Link for the Media Room and none in the Den.';
  const {plan}=await readWords(text,[sale(bridge.id)]);
  expect(plan.lines).toHaveLength(2);
  expect(plan.lines).toEqual(expect.arrayContaining([
    expect.objectContaining({productId:dot.id,room:'Hall',quantity:2}),
    expect.objectContaining({productId:bridge.id,room:'Media Room',quantity:1}),
  ]));
});

it('does not bill a spoken grand total as additional equipment in the last room',async()=>{
  const text='Order one Bluebell Link in the Den. Supply three Bluebell Links in the Hall. That makes four links in total.';
  const {plan}=await readWords(text,[sale(bridge.id),{...sale(bridge.id,'Hall','[2]'),quantity:3},
    {...sale(bridge.id,'Hall','[3]'),quantity:4}]);
  expect(plan.lines.map(l=>l.quantity).sort()).toEqual([1,3]);
});

it('splits a total between independently requested destinations, preserving each approval',async()=>{
  const item={...amplifier('Century','Sound Mini'),name:'Century Sound Mini',category:'Audio > Speakers'};
  const dialogue='Can you supply a Century Sound Mini for the Lounge? Yes, please buy that speaker for the Lounge. '+
    'Add another Century Sound Mini in the Office. That makes two total.';
  const {plan}=await readWords(dialogue,[{...sale(item.id,'Lounge'),quantity:2,citations:['[1]','[2]','[3]','[4]']}],[item]);
  expect(plan.lines.map(l=>[l.room,l.quantity]).sort()).toEqual([['Lounge',1],['Office',1]]);
  for(const x of ['buy that router for the Lounge','order that speaker in the Office','buy that speaker if it fits']) {
    const sentence='Can you supply a Century Sound Mini for the Lounge? Yes, please '+x+'.';
    expect((await readWords(sentence,[],[item])).plan.lines).toHaveLength(0);
  }
});

it('never transfers a quantity between independent, fully specified orders with shared citations',async()=>{
  const text='Supply two Bluebell Links in the Den. Order one Bluebell Dot in the Den.';
  const {plan}=await readWords(text,[{...sale(dot.id),quantity:2,citations:['[1]','[2]']}, {...sale(bridge.id),quantity:2}]);
  expect(plan.lines.map(l=>[l.productId,l.quantity]).sort()).toEqual([[dot.id,1],[bridge.id,2]]);
});

it('a quantity revision for a complete product supersedes the earlier quantity only in the named room',async()=>{
  const text='Supply two Bluebell Links in the Den. Supply two Bluebell Links in the Loft. Revise the order to five Bluebell Links in the Den.';
  const {plan}=await readWords(text,[{...sale(bridge.id),quantity:2,citations:['[1]','[3]']}]);
  expect(plan.lines.map(l=>[l.room,l.quantity]).sort()).toEqual([['Den',5],['Loft',2]]);
});

it('keeps previously discussed parts and indecisive quantities off the bill',async()=>{
  for(const words of ['It may be one or two Bluebell Links in the Den.', 'We discussed the Bluebell Link for the Den.']) {
    const {plan}=await readWords(words+' Order one Bluebell Dot in the Den.',[sale(bridge.id)]);
    expect(plan.lines).toMatchObject([{productId:dot.id,quantity:1}]);
  }
});

it.each([
  ['six meter roll of','6 m'], ['twenty-foot reel of','20 ft'], ['6 metre','6 m'], ['6 m spools of','6 m'],
])('matches a dimensioned article without converting its length into a quantity — %s',async(spoken,size)=>{
  const reels=['6 m','20 ft','60 m'].map(length=>({...amplifier('Arial',length),name:'Arial Flex Cable ('+length+')'}));
  const text='We talked about the long runs last time. Buy two '+spoken+' Arial Flex Cable for the Den.';
  const {plan}=await readWords(text,[{...sale(reels[2].id),citations:['[1]','[2]']}],reels);
  expect(plan.lines).toMatchObject([{productId:'Arial'+size,quantity:2}]);
  for (const bad of ['60 mm','20 m','6 ft','4 to 6 m','about 6 meter','6 meter or 20 foot']) {
    expect((await readWords('Buy two '+bad+' reels of Arial Flex Cable for the Den.',[],reels)).plan.lines).toHaveLength(0);
  }
});

it('moves a purchased item between rooms without duplicating it or moving an existing device onto the bill',async()=>{
  const order='Order a Bluebell Dot for the Front Office. ';
  for (const change of ['Transfer that order to the Boardroom.', 'Move that order to the Boardroom instead.']) {
    const moved=await readWords(order+change,[sale(dot.id,'Front Office')]);
    expect(moved.plan.lines).toMatchObject([{room:'Boardroom',productId:dot.id,quantity:1}]);
    const owned=await readWords('Our existing Bluebell Dot is in the Front Office. '+change);
    expect(owned.plan.lines).toHaveLength(0);
  }
  const interrupted=await readWords(order+'We also want new shades. Move that order to the Boardroom instead.',[sale(dot.id,'Front Office')]);
  expect(interrupted.plan.lines.some(l=>l.room==='Boardroom')).toBe(false);
});

it('applies an intervening quantity correction only when the exact product and room confirm it',async()=>{
  const intro='Buy two Bluebell Dots for the Lounge. The shelf can hold the unit. Please change the quantity to one. ';
  const original={...sale(dot.id,'Lounge'),quantity:2};
  const {plan}=await readWords(intro+'We are buying one Bluebell Dot in the Lounge.',[original]);
  expect(plan.lines).toMatchObject([{productId:dot.id,quantity:1,room:'Lounge'}]);
  for(const veto of ['We are buying one Bluebell Dot in the Lounge ourselves.',
    'We are buying one Bluebell Dot for the Office.', 'We are buying three Bluebell Dots for the Lounge.']) {
    const {plan}=await readWords(intro+veto,[original]);
    expect(plan.lines.some(l=>l.productId===dot.id && l.quantity===1)).toBe(false);
  }
});

it('does not include placement directions in the destination name',async()=>{
  const text='Order a Bluebell Link in the Attic where it reaches the cable.';
  const {plan}=await readWords(text,[sale(bridge.id,'Attic')]);
  expect(plan.lines).toMatchObject([{productId:bridge.id,room:'Attic'}]);
});

describe('local labor scope for exact purchases', () => {
  it.each([
    'The den is labor only.',
    'The owner supplies all equipment in the den.',
    'The owner supplies all materials in the workshop.',
    'On our last project, you did labor only.',
    'This is not labor only.',
    'Labor only in the playhouse. Rehang the old display in the playhouse.',
  ])('keeps the independent order after "%s" even when the reader missed the order', async scope => {
    const {plan, requests} = await run(scope + ' ' + office, []);
    expect(requests).toEqual([]);
    expect(plan.lines.map(l => [l.sku, l.room.toLowerCase(), l.quantity])).toEqual([['AM-700', 'office', 1]]);
  });

  it.each([
    'Labor only in the office.',
    'The owner supplies all equipment in the office.',
    'This is labor only like on our last project.',
    'Like we did on our last project, labor only.',
    'Labor only in the office. Add one more speaker in the den.',
    'In our previous home we did labor only here too.',
    'The last project was labor only. This one is labor only too.',
    'Labor only in the whole building.',
    'Is this labor only?',
    'Labor only in the proposal.',
    'The owner supplies all equipment.',
    'Labor only in the area.',
  ])('protects a withheld order after "%s"', async scope => {
    for (const proposed of [false,true]) {
      const order = scope + ' ' + office;
      const {plan} = await run(order, [], requested, undefined,
        proposed ? [sale(requested.id,'Office',scope.split(/[.?!]/).length === 3 ? '[3]' : '[2]')] : []);
      expect(plan.lines).toHaveLength(0);
    }
  });
});


describe('orders with a separate statement about the job', () => {
  const hub = { ...amplifier('Linden','D12'), name:'Linden D12 media hub' };
  const keypad = { ...amplifier('Harbor','H6'), name:'Harbor bedside keypad' };
  const contact = { ...amplifier('West','CW-X'), name:'West Exterior Contact' };
  async function purchase(stock: typeof hub, text: string, quantity: number, refs: number[]) {
    const suggestion = { ...sale(stock.id), quantity, citations: refs.map(r => '[' + r + ']') };
    const {plan} = await run(text, [], stock, undefined, [suggestion]);
    return plan.lines.filter(l => l.priceCents > 0).map(l => [l.sku,l.quantity]);
  }
  it.each([
    'Then order both bedside keypads.',
    'Get them both a bedside keypad.',
    'Please supply both bedside keypads.',
  ])('grounds a directly counted order in the item itself, %s', async text => {
    const order = 'Installer: The Harbor bedside keypad fits the den. Customer: ' + text;
    expect(await purchase(keypad,order,2,[2,1])).toEqual([[keypad.sku,2]]);
  });
  it.each([
    'Order both bedside keypads if the price drops.',
    'Order both bedside keypads later.',
    'Order both bedside keypads to be confirmed.',
    'Order both bedside keypads by the electrician.',
    'Order both bedside keypads. I meant just one.',
    'Order both bedside keypads. We are using our own.',
    'Order both bedside keypads. Actually one.',
    'Order both bedside keypads. Not for this job.',
    'Order both bedside keypads. For the other house.',
    'Order both bedside keypads. But only as an option.',
    'Order both bedside keypads. Do not order.',
    'Order both bedside keypads. For the kitchen instead.',
    'Order both bedside keypads? No.',
    'Order both bedside keypads. Cancel that.',
    'Order both bedside keypads. Make it one.',
    'Get both rooms ready for a bedside keypad.',
    'Order a bedside keypad for both rooms to share.',
    'We own both bedside keypads.',
    'Buy both bedside keypad brackets.',
    'Buy both bedside keypads for the studio.',
  ])('does not infer a sale of two from %s', async text => {
    const order = 'Installer: The Harbor bedside keypad fits the den. Customer: ' + text;
    expect(await purchase(keypad,order,2,[2,1])).toEqual([]);
  });
  it('does not accept a second installer as the approving buyer',async()=>{
    const order = 'Installer: The Harbor bedside keypad fits the den. Contractor: Order both bedside keypads.';
    expect(await purchase(keypad,order,2,[2,1])).toEqual([]);
  });
  const offer = "Installer: The Linden D12 will fit in the den, so you won't need a separate shelf.";
  it('keeps the accepted model and omits the unneeded accessory', async()=>{
    expect(await purchase(hub,offer+' Customer: Order that.',1,[1,2])).toEqual([[hub.sku,1]]);
  });
  it.each([
    'Installer: Order that.',
    'Customer: Order that if it fits.',
    'Customer: Skip that.',
    'Customer: No. Order that.',
    'Customer: Order that. Actually cancel that.',
  ])('does not promote a comparison with no firm acceptance, %s',async reply=>{
    expect(await purchase(hub,offer+' '+reply,1,[1,2])).toEqual([]);
  });
  it.each([
    'a separate shelf if you get it yourself',
    'a separate shelf or the hub',
    'a separate shelf and you supply the hub',
    'another hub',
  ])('keeps a qualified or conflicting offer on hold, %s', async text=>{
    const order = offer.replace('a separate shelf',text) + ' Customer: Order that.';
    expect(await purchase(hub,order,1,[1,2])).toEqual([]);
  });
  const condition = "Client: There's an existing contact at both doors. ";
  const suggestion = "Technician: I'd get a West Exterior Contact and a recessed contact.";
  it('keeps a confirmed purchase separate from a generic description of an old item', async()=>{
    expect(await purchase(contact,condition+suggestion+' Client: Buy both contacts.',1,[1,2,3])).toEqual([[contact.sku,1]]);
    const aside = ' Is the patio door in the other estimate?';
    const neutral = ' Is the front door locked?';
    expect(await purchase(contact,condition+suggestion+neutral+' Client: Buy both contacts.',1,[1,2,4])).toEqual([[contact.sku,1]]);
    expect(await purchase(contact,condition+suggestion+aside+' Client: Buy both contacts.',1,[1,2,4])).toEqual([]);
  });
  it.each([
    'Technician: Buy both contacts.',
    'Technician: That is for a different project. Client: Buy both contacts.',
    'Client: I will supply them. Client: Buy both contacts.',
    'Client: I own both contacts.',
    'Client: Buy both if you cannot reuse them.',
    'Client: Buy both contacts. Cancel that.',
    'Client: Buy both brackets.',
  ])('keeps inventory off the price without an independent purchase, %s',async reply=>{
    expect(await purchase(contact,condition+suggestion+' '+reply,1,[1,2,3])).toEqual([]);
  });
});
