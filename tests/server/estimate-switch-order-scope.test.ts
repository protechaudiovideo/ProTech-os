import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';

const core = 'USW-16-POE (42W)', branch = 'USW-Flex (46W)';
const stock: DraftLine[] = [core, branch, 'U7-PRO'].map(sku => ({
  sku, name: sku, key: sku, productId: sku, model: sku, quantity: 1, source: 'pricelist',
  manufacturer: 'UniFi', category: 'Networking', room: '', system: '', note: '', imageUrl: '',
  laborHoursPerUnit: .5, priceCents: 10000, costCents: 5000, msrpCents: null, taxable: true,
}));
const order = (room: string, ...cites: number[]): Requirement =>
  ({ room, cites, role:'switch', state:'include', quantity:1, model:'' });
const main = 'Install a UniFi sixteen port PoE switch in the hall.';
const rack = 'Provide one 16-port PoE switch in the cabin.';
const edge = 'Order a UniFi five port switch in the den.';
const rows = [order('Hall', 1), order('Cabin', 2)];

function quote(text: string[], requests: Requirement[]) {
  const plan: DraftPlan = {
    title:'', summary:'', scope:'', lines:[], rooms:[], labor:[], openQuestions:[], assumptions:[], finished:false,
  };
  const evidence: { lineKey:string; quote:string }[] = [];
  compileDesign(plan, requests, stock, text.join('\n'), evidence, []);
  return {
    devices: plan.lines.filter(p => p.sku.startsWith('USW-')).map(p => [p.room, p.sku, p.quantity]),
    proof: evidence.map(p => p.quote), questions: plan.openQuestions.join(' '),
  };
}
const both = [['Hall', core, 1], ['Cabin', core, 1]];
const all = [...both, ['Den', branch, 1]];

it('uses the firm switch order as proof when a suggestion is also cited', () => {
  const first = 'We could install a 16 port PoE switch in the cabin.';
  const second = 'We could use a UniFi 5-port switch in the den.';
  const r = quote([main, first, rack, second, edge], [
    rows[0], { ...order('Cabin',2,3), anchor:first }, { ...order('Den',4,5), anchor:second },
  ]);
  expect(r.devices).toEqual(all);
  expect(r.proof).toContain(rack);
  expect(r.proof).toContain(edge);
  expect(r.proof).not.toContain(first);
  expect(r.proof).not.toContain(second);
  expect(quote([main, first, second], [...rows,order('Den',3)]).devices).toEqual([both[0]]);
});
it('does not double a repeated order or apply retained equipment in another room', () => {
  const text = [main, rack, 'Keep the five port switch in the kitchen.', edge, 'Order one UniFi 5-port switch in the den.'];
  expect(quote(text, [...rows,order('Den',4,5)]).devices).toEqual(all);
  expect(quote(text, [...rows,{ ...order('Den',4,5),quantity:2 }]).devices).toEqual(both);
});
it.each(['I already own it.', 'Cancel that.', 'Only if it fits.', "At that price I'll buy it myself."])(
  'applies an uncited reversal to the immediately preceding order %s', reply => {
    expect(quote([main,rack,reply],rows).devices).toEqual([both[0]]);
    expect(quote([main,rack,edge,reply],[...rows,order('Den',3)]).devices).toEqual(both);
  });
it.each(['Keep the five port switch in the den.', 'I will supply the switch in the den.',
  'Order two five port switches in the den.', 'Install a Flex Mini in the den.',
  'Install a 24-port PoE switch in the den.', 'Maybe use a different switch in the den.'])(
  'retains a hold on conflicting equipment in the same room %s', conflict => {
    expect(quote([main,rack,conflict,edge],[...rows,order('Den',4)]).devices).toEqual(both);
    expect(quote([main,rack,edge,conflict],[...rows,order('Den',3)]).devices).toEqual(both);
  });
it('checks downstream power with one upstream rack as well as several', () => {
  const feed = 'Install one UniFi access point in the den.';
  const r = quote([main,edge,feed],[rows[0], order('Den',2), { ...order('Den',3), role:'ap' }]);
  expect(r.devices).toEqual([both[0]]);
  expect(r.questions).toContain('compatible powered uplink');
  expect(quote([main,edge],[rows[0], order('Den',2)]).devices).toEqual([both[0],all[2]]);
});
it.each(['I will provide one UniFi 16 port PoE switch in the cabin.', 'Install my sixteen port switch in the cabin.',
  'We already bought a 16 port switch in the cabin.', "I'll order one 16 port switch in the cabin.",
  'Provide a 16 port PoE switch in the north cabin.', 'We installed a 16 port switch in the cabin.',
  'The 16 port PoE switch in the cabin is mine.', 'I supplied a new 16 port switch in the cabin.'])(
  'does not promote a supplied device or a different location to a sale %s', text=>{
    expect(quote([text],[order('Cabin',1)]).devices).toEqual([]);
  });
it('keeps a stated PoE feed and downstream PoE need separate from a change of order',()=>{
  const words='Add a UniFi five port switch in the den powered by PoE, supplying PoE to an access point.';
  expect(quote([main,rack,words,'Maybe order a projector in the studio.'],[...rows,order('Den',3)]).devices).toEqual(all);
  expect(quote([main,rack,words,'At that price I will supply the switch in the den.'],[...rows,order('Den',3)]).devices).toEqual(both);
});
it.each(['rack','cabinet','enclosure'])('distinguishes a generic %s from a different room', container => {
  const rows=[order('Equipment Closet',1)];
  for (const [place,qty] of [[container,1],['loading dock '+container,0]] as const) {
    const job=quote(['Add a UniFi 16-port PoE switch for the '+place+'.'],rows);
    expect(job.devices).toHaveLength(qty);
  }
});
