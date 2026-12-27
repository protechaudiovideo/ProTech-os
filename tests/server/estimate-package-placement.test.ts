import { expect, it } from 'vitest';
import { cleanTranscript } from '../../server/proposals/consultations/design';
import { packagedQuantity } from '../../server/proposals/consultations/order-units';

const pair = { name:'Vale Echo 42 Speakers (Black, Pair)', manufacturer:'Vale Audio',
  model:'Echo 42-3 (Pair - Black)', sku:'VE42-3-B', unit:'Each' };
const stock = { name:'Aspen RT8 Brackets (4-Pack)', manufacturer:'Aspen',
  model:'RT8', sku:'ASP-RT8', unit:'Each' };
const choose = "Installer: I'd use six of the Vale Echo forty-twos in black, the dash three version.";
const locate = 'Three along each side of the Gallery.';
const size = 'These ship two per box.';
const approve = 'Customer: Sounds good.';
const sale = [choose,locate,size,approve];

function read(product = pair, quantity = 3, text = sale, room = 'Gallery', cited = text, shared = [choose,size]) {
  const raw = text.join('\n');
  const transcript = cleanTranscript(raw);
  const quotes = transcript.filter(q => cited.includes(q)).reverse();
  return packagedQuantity(product,quantity,quotes,{room,raw,transcript,
    byQuote:new Map(quotes.map(q=>[q,new Set(shared.includes(q) ? ['Gallery','Hall'] : [room])]))});
}

it('confirms a named physical count from placement, packing and a separate customer response',()=>{
  for(const count of [3,6]) expect(read(pair,count)).toMatchObject({sales:3,physical:6,quote:choose});
  for(const count of [1,2,4,5]) expect(read(pair,count)).toBeNull();
});

it('works for a four-pack, another room, and units sold as a pair without a title suffix',()=>{
  const offer = 'Integrator: I would get eight Aspen RT8 brackets.';
  const where = 'Four at each end of the East Wing.';
  const pack = 'They come four to a carton.';
  for(const count of [2,8]) expect(read(stock,count,[offer,pack,where,'Owner: Yes.'],'East Wing'))
    .toMatchObject({sales:2,physical:8,quote:offer});
  expect(read({...stock,unit:'Pair',name:'Aspen RT8 Brackets'},4,
    [offer,where,'They ship two per pack.','Owner: Good.'],'East Wing'))
    .toMatchObject({sales:4,physical:8,quote:offer});
});

it('requires an independently confirmed destination and never doubles a shared order',()=>{
  expect(read(pair,3,sale,'Hall')).toBeNull();
  expect(read(pair,3,sale,'Gallery',sale,sale)).toBeNull();
  expect(read(pair,3,sale,'Gallery',sale.slice(0,-1))).toBeNull();
  expect(read(pair,3,sale,'Gallery',sale.slice(1))).toBeNull();
});

it.each([
  [choose.replace('six','four'),locate,size,approve],
  [choose.replace('three','six'),locate,size,approve],
  [choose.replace('black','white'),locate,size,approve],
  [choose.replace('Vale','Ridge'),locate,size,approve],
  [choose.replace('forty-twos','forty-fours'),locate,size,approve],
  [choose,locate.replace('Gallery','Gallery Annex'),size,approve],
  [choose,locate.replace('Three','Two'),size,approve],
  [choose,locate.replace('side','wall'),size,approve],
  [choose,locate,size.replace('two','three'),approve],
  [choose,locate,size,approve.replace('Customer','Installer')],
  [choose,locate,size,'Client: Maybe.'],
  [choose,locate,size,'Client: Yes, if the wiring works.'],
  [choose,locate,size,'Client: I will buy those.'],
  [choose,locate,size,approve,'Actually, I will supply those.'],
  [choose,locate,size,approve,'Cancel all Gallery speakers.'],
  [choose,locate,size,"I already have those at a better price.",approve],
  [choose,locate,size,'That price buys us four boxes.',approve],
])('holds conflicting counts, destination, model, approval or ownership (%j)',(...text)=>{
  expect(read(pair,3,text)).toBeNull();
});

it('ignores unrelated work while rejecting an uncited change of subject',()=>{
  expect(read(pair,3,[...sale,'Skip the projector.'],'Gallery',sale)).toMatchObject({sales:3,physical:6});
  expect(read(pair,3,[choose,locate,size,'The stage will get a new screen.',approve],'Gallery',sale)).toBeNull();
});

it('leaves single units alone',()=>{
  expect(read({...stock,name:'Aspen RT8 Brackets'})).toBeUndefined();
});

it('uses catalog packaging for varied room sizes, including one complete box',()=>{
  for(const units of [2,4,6,10,25]) {
    const product = {...stock,name:'Aspen RT8 Brackets ('+units+'-Pack)'};
    for(const boxes of [1,2,3,6]) {
      const n = units * boxes;
      if(n % 2) continue;
      const rows = ['Consultant: We can get '+n+' Aspen RT8 brackets.',
        n/2+' brackets on either end of the Hall.', 'They ship '+units+' in each carton.', 'Customer: Go ahead.'];
      for(const quantity of [n,boxes]) expect(read(product,quantity,rows,'Hall')).toMatchObject({physical:n,sales:boxes});
      expect(read(product,boxes,rows,'Hall Annex')).toBeNull();
      expect(read(product,boxes,rows.map(s=>s.replace(units+' in each',(units+1)+' in each')),'Hall')).toBeNull();
      expect(read(product,boxes,rows.map(s=>s.replace('brackets on either','cameras on either')),'Hall')).toBeNull();
    }
  }
});

it('never removes a model revision letter from an alphanumeric identifier',()=>{
  const text = ['Installer: We can use eight Aspen RT8S brackets.', 'Four at each end of the East Wing.',
    'They ship four to a box.', 'Owner: Yes.'];
  expect(read(stock,2,text,'East Wing')).toBeNull();
  expect(read({...stock, model:'RT8S',name:'Aspen RT8S Brackets (4-Pack)'},2,text,'East Wing'))
    .toMatchObject({sales:2,physical:8});
});

it('allows a matching pack recap to be absent but vetoes an uncited, conflicting recap',()=>{
  const selection = sale.slice(0,3);
  const yes = 'Good.';
  const cited = [...selection,yes];
  // The answer carries the preceding speaker label on the same turn.
  const spoken = [...selection,'Speaker 2: That makes three boxes here. '+yes];
  expect(read(pair,3,[...selection,'Speaker 2: That makes three boxes here.',yes],'Gallery',cited)).toBeNull();
  expect(read(pair,3,spoken,'Gallery',cited)).toMatchObject({sales:3,physical:6});
  expect(read(pair,3,spoken.map(q=>q.replace('three boxes','two boxes')),'Gallery',cited)).toBeNull();
  expect(read(pair,3,spoken.map(q=>q.replace('here','in the Hall')),'Gallery',cited)).toBeNull();
  expect(read(pair,3,[...selection,'Client: What about my old system?',yes],'Gallery',cited)).toBeNull();
});

const canopy = { ...pair, name:'Vale 5.5" Outdoor Speakers (Pair)', model:'OS55', sku:'OS55' };
const clips = { ...stock, name:'Aspen ¾" Mounting Clips (12-Pack)', model:'3/4 in. Clips' };
function ordered(product: typeof pair, quantity: number, quote: string, room = 'Hall') {
  return read(product, quantity, [quote], room);
}

it.each(['five and a half inch','five-and-a-half-inch','5 and one half inches','5½"','5-1/2"','5.5 inch'])(
  'keeps the number of pairs independent of a %s dimension', size => {
    const quote = 'Order three pairs of Vale '+size+' outdoor speakers in the Hall.';
    for(const qty of [3,6]) expect(ordered(canopy,qty,quote)).toMatchObject({sales:3,physical:6,quote});
    expect(ordered(canopy,5,quote)).toBeNull();
    expect(ordered(canopy,3,quote,'East Hall')).toBeNull();
  },
);

it.each(['three quarter inch','three-quarter-inch','three quarters of an inch','3/4"','¾ inch'])(
  'preserves the complete stock pack while checking a %s dimension', size => {
    const quote = 'Supply two 12-packs of Aspen '+size+' mounting clips for Hall.';
    for(const qty of [2,24]) expect(ordered(clips,qty,quote)).toMatchObject({sales:2,physical:24,quote});
    expect(ordered(clips,12,quote)).toBeNull();
    expect(ordered(clips,2,quote.replace('12-packs','10-packs'))).toBeNull();
    expect(ordered(clips,2,quote,'Hall Annex')).toBeNull();
  },
);

it('keeps the dimension as a product check, including when it differs by a fraction',()=>{
  for(const size of ['six and a half inch','5-inch','5¼"','5-3/4 inch'])
    expect(ordered(canopy,3,'Order three pairs of Vale '+size+' outdoor speakers for Hall.')).toBeNull();
  for(const size of ['half-inch','one quarter inch','five eighth inch','⅞"'])
    expect(ordered(clips,2,'Order two 12-packs of Aspen '+size+' mounting clips for Hall.')).toBeNull();
});

it('does not turn a measurement into a sale or merge two different room orders',()=>{
  expect(ordered(canopy,5,'Talk about the Vale five and a half inch outdoor speakers for Hall.')).toBeNull();
  const order = 'Order two pairs of Vale five and a half inch outdoor speakers in the Hall and one pair in the Loft.';
  expect(ordered(canopy,2,order)).toBeNull();
  expect(ordered(canopy,2,'Order two pairs of Vale five and a half inch outdoor speakers if the owner approves.')).toBeNull();
});

it('leaves ambiguous price-like speech to the existing privacy screening',()=>{
  const text = 'Supply two 12-packs of Aspen clips at $0.75 each for Hall.';
  expect(cleanTranscript(text)).toEqual([]);
  expect(ordered(clips,2,text)).toBeNull();
});

it('uses the physical count before a fractional dimension and retains a model-only size check',()=>{
  const small = {...canopy,name:'Vale Outdoor Speakers (Pair)',model:'OS05 1/2"'};
  const quote = 'Supply four half-inch Vale outdoor speakers for Hall.';
  expect(ordered(small,4,quote)).toMatchObject({physical:4,sales:2,quote});
  expect(ordered(small,4,quote.replace('half','quarter'))).toBeNull();
  expect(ordered(clips,1,'Order one 12-pack of Aspen quarter inch mounting clips in the Hall.')).toBeNull();
});
