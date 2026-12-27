import { expect, it } from 'vitest';
import { packagedQuantity } from '../../server/proposals/consultations/order-units';

const speaker = { name:'Vale Globe 42 Speakers (Black, Pair)', manufacturer:'Vale Audio', model:'Globe 42', sku:'G42', unit:'Each' };
const stock = { ...speaker, name:'Cove Track 13 Clips (6-Pack)', manufacturer:'Cove', model:'Track 13', sku:'CT13' };
const room = 'Library';
function read(product:typeof speaker, quantity:number, lines:string[], quotes=lines, place=room) {
  return packagedQuantity(product, quantity, [...quotes].reverse(), {
    room:place, raw:lines.join('\n'), transcript:lines, byQuote:new Map(quotes.map(q=>[q,new Set([place])])),
  });
}

it('treats a plural numbered product as physical units when the maker and full label agree', () => {
  const order = 'Include six black Vale Globe 42s in the Library.';
  for (const n of [3,6]) expect(read(speaker,n,[order])).toMatchObject({sales:3,physical:6,quote:order});
  expect(read(stock,2,['Order twelve Cove Track 13s for the Library.'])).toMatchObject({sales:2,physical:12});
  for (const text of [
    order.replace('six','five'), order.replace('six','sixteen'), order.replace('black','white'),
    order.replace('42s','40s'), order.replace('Vale','Bay'), order.replace('Library','Library Annex'),
    order.replace('Include','I might include'), order.replace('Include','Do not include'),
  ]) expect(read(speaker,3,[text]),text).toBeNull();
  expect(read(speaker,3,[order,'Customer: Cancel those.'],[order])).toBeNull();
});

it('checks the package size on both sides of a sale without multiplying by that size', () => {
  const offer = 'Installer: We can supply a six-pack of Cove Track 13 clips.';
  const accept = 'Owner: Please order the six pack.';
  for (const n of [1,6]) expect(read(stock,n,[offer,accept])).toMatchObject({sales:1,physical:6});
  for (const [proposal,decision] of [
    [offer.replace('six','five'),accept], [offer,accept.replace('six','two')], [offer,accept.replace('Owner','Installer')],
    [offer.replace('Cove','Lake'),accept], [offer.replace('13','14'),accept],
    [offer,accept.replace('Please order','Do not order')], [offer,accept.replace('Please order','I will order')],
  ]) expect(read(stock,1,[proposal,decision]),decision).toBeNull();
  for (const veto of ['Scratch that.', 'Add a second kit.', 'That is a different project.', 'Only if there is room.', 'Just an example.', 'Not for this project.',
    'I only need two.', 'For the other house.', 'We did that for our last project.'])
    expect(read(stock,1,[offer,veto,accept],[offer,accept]),veto).toBeNull();
  expect(read(stock,2,[offer,accept])).toBeNull();
});

it('checks a location question against an independently accepted purchase without counting it twice', () => {
  const question = 'Where do the four speakers go?';
  const offer = 'Designer: Put one pair of Vale Globe 42 speakers on the stands, then add a second pair on the shelves.';
  const reply = 'Customer: Order both pairs.';
  for (const count of [2,4]) expect(read(speaker,count,[question,offer,reply])).toMatchObject({sales:2,physical:4});
  for (const correction of ['The clients are providing them.', 'Our last project.', 'The builder will bring those speakers.']) {
    expect(read(speaker,2,[question,offer,correction,reply],[question,offer,reply])).toBeNull();
  }
  for (const lines of [
    [question], [question,offer], [question.replace('four','two'),offer,reply],
    [question,offer,reply.replace('Customer','Designer')], [question,offer,reply.replace('Order','Skip')],
    [question,offer.replace('second','possible second'),reply], [question,offer.replace('on the shelves','in the garage'),reply],
    [question,offer.replace('Globe 42','Globe 50'),reply], [question,offer,reply,'Cancel both pairs.'],
  ]) expect(read(speaker,2,lines),lines.join(' ')).toBeNull();
});

it('checks pair packaging against two distinct placement points and the matching model', () => {
  const set = { ...speaker, name:'Vale Wall Speakers (Black, Pair)', sku:'VW55B', model:'VW55B' };
  const offer = 'Consultant: The Library can have the black wall pair, VW55s, one speaker on either side.';
  const buy = 'Buyer: Get that pair.';
  for (const code of ['VW55s','VW55B']) expect(read(set,1,[offer.replace('VW55s',code),buy])).toMatchObject({sales:1,physical:2});
  for (const text of [
    offer.replace('black','white'), offer.replace('VW55s','VW65s'), offer.replace('Library','Kitchen'),
    offer.replace('one speaker','three speakers'), offer.replace('pair','second pair'),
  ]) expect(read(set,1,[text,buy]),text).toBeNull();
  expect(read(set,1,[offer])).toBeNull();
  expect(read(set,1,[offer,'Buyer: Hold off on the pair.'])).toBeNull();
});
