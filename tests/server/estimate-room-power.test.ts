import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';

const paired = 'WB-250-IPW-2', four = 'WB-200-CE-4', conditioner = '300 IP Compact Power Conditioner';
const small = 'WB-800-IPVM-6', large = 'WB-800-IPVM-12', faceplate = 'WB-800-FP';
function part(sku: string, label: string, room = ''): DraftLine {
  return {
    sku, room, model: sku, name: 'WattBox ' + label, quantity: 1, manufacturer: 'WattBox',
    source:'pricelist', key: sku+room, productId: sku, category:'Power Protection', priceCents:24750,
    costCents: 13000, msrpCents: null, system: '', note: '', taxable: true, imageUrl: '', laborHoursPerUnit: 0.5,
  };
}
const stock = [
  part(paired, '250 Series Two-Outlet Surge Protector'), part(four, 'Four-Outlet Power Conditioner'),
  part(conditioner, '300 Series Compact Power Conditioner'), part(small, '800 Series Six-Outlet Surge Protector'),
  part(large, '800 Series 12-Outlet Power Conditioner'), part(faceplate,'Rack Display Panel'),
];
const request = (room = 'Loft', n = 1, model = '', state: Requirement['state'] = 'include'): Requirement =>
  ({ role:'power', room, cites:[n], quantity:1, state, model });

function design(text: string, input = [request()], inventory = stock, lines: DraftLine[] = []) {
  const plan: DraftPlan = { title:'', scope:'', summary:'', rooms:[], lines, openQuestions:[],
    assumptions:[], labor:[], finished:false, prewire:[] };
  const proof = lines.map(l=>({lineKey:l.key,quote:text}));
  compileDesign(plan, input, inventory, text, proof, []);
  const orders = plan.lines.filter(l => l.manufacturer === 'WattBox');
  return { parts: orders.map(l => [l.room,l.sku,l.quantity]), review:plan.openQuestions,
    quotes: orders.map(l => proof.find(e => e.lineKey === l.key)?.quote) };
}

const order = "We'll add one of the two-outlet WattBox two fifties in the loft for the display.";
it.each([
  [order,paired], ['For the loft, order one WattBox 250 Series two-outlet surge protector.',paired],
  ['Include a four outlet WattBox two hundred in the loft.',four],
  ['Please supply one WattBox 300 Series compact power conditioner for the loft.',conditioner],
  ['Include one WattBox WB-200-CE-4 at the loft.',four],
])('orders the exact non-rack protector and preserves the source in %s',(speech,sku)=>{
  for (const model of ['',sku]) {
    const run = design(speech,[request('Loft',1,model)]);
    expect(run.parts,JSON.stringify(run.review)).toEqual([['Loft',sku,1]]);
    expect(run.quotes).toEqual([speech]);
    expect(run.review.join(' ')).not.toMatch(/rack loads|power selection/);
  }
});

it('keeps the room orders independent of rack sizing, existing gear and the rack display',()=>{
  const power = 'Add one twelve outlet WattBox in the office.';
  const rack:Requirement = {...request('Office',4,'','existing'),role:'rack'};
  const local = request('Loft'), other = request('Library',2,'','existing'), strip = request('Office',3);
  const speech = [order,'Keep the WattBox in the library.',power,'Reuse the existing rack in the office.'].join(' ');
  for (const input of [[local,other,strip,rack],[rack,strip,local,other]]) {
    const run = design(speech,input);
    expect(run.parts.sort(), JSON.stringify(run.review)).toEqual([['Loft',paired,1],['Office',large,1],['Office',faceplate,1]].sort());
  }
});

it('prices local units at their own destinations, once per explicit order',()=>{
  const speech = order+' Order a two outlet WattBox 250 in the office.';
  const run = design(speech,[request(),request('Office',2)],stock,[{...stock[0],room:'Loft'}]);
  expect(run.parts.sort()).toEqual([['Loft',paired,1],['Office',paired,1]].sort());
});

it.each([
  'Perhaps we can add one WattBox 250 with two outlets in the loft.',
  'Would you add one two outlet WattBox 250 in the loft?',
  'Please quote one two outlet WattBox 250 for the loft as an option.',
  'Add one WattBox 250 in the loft.', 'Add one WattBox 250 with four outlets for the loft.',
  'Use the existing two-outlet WattBox 250 at the loft.', 'Order one two-outlet WattBox 250 in the den.',
  'The client will supply one two outlet WattBox 250 in the loft.',
  'Order one two-outlet WattBox 250 in the loft if the electrician agrees.',
  'Order two WattBox 250 two-outlet surge protectors for the loft.',
  order + ' Cancel that.', order + ' Leave out the WattBox.', order + " We'll buy that ourselves.",
  'Order a two outlet WattBox 250 Plus for the loft.',
])('holds unsupported power requests without pricing a generic rack unit in %s',speech=>{
  expect(design(speech).parts).toEqual([]);
});

it('requires compatible quantities, stock, price and consent',()=>{
  for (const changes of [{model:large},{quantity:2},{state:'optional' as const}])
    expect(design(order,[{...request(),...changes}]).parts).toEqual([]);
  for (const inventory of [stock.slice(1),[...stock,stock[0]],[{...stock[0],priceCents:0},...stock.slice(1)]])
    expect(design(order,[request()],inventory).parts).toEqual([]);
  expect(design(order,[request(),request('Loft',1,'','exclude')]).parts).toEqual([]);
});

it('counts distinct protectors and their outlets separately',()=>{
  const order = 'Order three two outlet WattBox 250 units in the hall.';
  const run = design(order,[{...request('Hall'),quantity:3}]);
  expect(run.parts).toEqual([['Hall',paired,3]]);
  expect(design(order,[request('Hall')]).parts).toEqual([]);
  expect(design('Supply zero two-outlet WattBox 250 units in the hall.',[request('Hall')]).parts).toEqual([]);
});

it('a misread variant on the same evidence cannot result in two charges',()=>{
  for (const suggestion of [{...stock[1],room:'Loft'},{...stock[0],room:'Attic'},{...stock[0],room:'Loft',quantity:2}])
    expect(design(order,[request()],stock,[suggestion]).parts).toEqual([['Loft',paired,1]]);
});

it('an explicitly ordered managed rack and a local protector can share the same room',()=>{
  const text = order + ' Add one twelve outlet WattBox in the loft. Reuse the rack in the loft.';
  const rack: Requirement = {...request('Loft',3,'','existing'),role:'rack'};
  const run = design(text,[request(),request('Loft',2),rack]);
  expect(run.parts.sort()).toEqual([['Loft',paired,1],['Loft',large,1],['Loft',faceplate,1]].sort());
});

it('holds two different proposed protectors for the same location',()=>{
  const text = order + ' Add one four-outlet WattBox 200 in the loft.';
  expect(design(text,[request(),request('Loft',2)]).parts).toEqual([]);
});
