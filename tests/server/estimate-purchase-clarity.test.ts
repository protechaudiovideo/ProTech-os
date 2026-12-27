import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { addClientInstallations, changedDisplay, contradictsPurchase, withdrawnPurchase } from '../../server/proposals/consultations/installation-ownership';

const screen: DraftLine = {
  key: 'screen', productId: 'screen', name: 'Vista 55" X200 TV', manufacturer: 'Vista', sku: 'VT55X200', model: 'VT55X200',
  quantity: 1, source: 'pricelist', category: 'Video', note: '', room: 'Studio', system: 'Video', imageUrl: '',
  laborHoursPerUnit: 1, priceCents: 120000, costCents: 85000, taxable: true, msrpCents: null,
};
const old = { ...screen, productId:'large', sku:'VT70X200', model:'VT70X200', name:'Vista 70" X200 TV' };
const choose = 'Yes, go with the fifty-five inch Vista X200 for the Studio instead of the seventy.';
const keep = 'Okay, keep the Lounge intact and quote one 55 inch Vista X200 TV for the Studio.';
it.each([choose,keep])('honors a complete order without selling the discarded choice or changing rooms (%s)', s => {
  expect(contradictsPurchase(screen,[s],'Studio')).toBe(false);
  expect(contradictsPurchase(old,[s],'Studio')).toBe(true);
  expect(contradictsPurchase(screen,[s],'Lounge')).toBe(true);
  expect(withdrawnPurchase(screen,[s],'Studio',[s,'Actually drop the TV in the Studio.'])).toBe(true);
});
it('a new size explicitly replacing the last order also corrects an earlier citation', () => {
  const first = 'Order one 70 inch Vista X200 TV for the Studio.';
  expect(changedDisplay(old,[screen,old],[first],'Studio',[first,choose])).toEqual({match:screen, cite:2});
  expect(changedDisplay(old,[old],[first],'Studio',[first,choose])).toEqual({match:undefined, cite:2});
  expect(changedDisplay(old,[screen,old],[first],'Studio',[first,choose.replace('Studio','Sun Studio')])).toBeUndefined();
});
it.each([
  'If it fits, go with one Vista 55 inch X200 TV for the Studio instead of the 70.',
  'Do we want to go with one Vista 55 inch X200 TV for the Studio instead of the 70?',
  'Keep the Studio intact and order one Vista 55 inch X200 TV for the Studio.',
  'Keep the old display and maybe order a Vista 55 inch X200 TV for the Studio.',
  'Keep the Lounge intact and order my Vista 55 inch X200 TV for the Studio.',
  'Keep the Lounge intact and order a mount for the 55 inch Vista X200 TV in the Studio.',
  'Use my Vista 55 inch X200 TV for the Studio instead of the 70.',
])('keeps qualified, retained, ambiguous and accessory-only choices blocked (%s)', s => {
  expect(contradictsPurchase(screen,[s],'Studio')).toBe(true);
});

function owned(words: string[], equipment = screen, room = 'Studio') {
  const plan: DraftPlan = {title:'',rooms:[],summary:'',scope:'',assumptions:[],lines:[],labor:[],openQuestions:[],finished:true};
  addClientInstallations(plan,[{productId:equipment.productId!,room,cites:[1],quantity:1}],[equipment],words,[]);
  return plan.lines;
}
it('counts requested work on a boxed display without any equipment charge', () => {
  const s = 'In the Studio, hang and hook up our boxed Vista 55 inch X200.';
  expect(owned([s])).toMatchObject([{clientSupplied:true, priceCents:0, costCents:0, laborHoursPerUnit:1}]);
  expect(contradictsPurchase(screen,[s],'Studio')).toBe(true);
  expect(owned([s,'Cancel the Studio TV setup.'])).toEqual([]);
  expect(owned([s],old)).toEqual([]);
  expect(owned([s.replace('boxed','boxed mount for the')])).toEqual([]);
});
const question = 'I bought the 55-inch Vista X200, will you install mine in the Studio?';
it('uses a directly adjacent answer for an identified customer installation', () => {
  expect(owned([question, 'Installer: Yes, I tested the existing cables.'])).toMatchObject([{clientSupplied:true,priceCents:0}]);
  expect(owned([question, 'Yes.', 'Wait, leave the Studio TV alone.'])).toEqual([]);
});
it.each(['No.', 'Yes, but only if the bracket fits.', 'Yes, the speakers will fit.', 'Maybe.', 'Yes?', 'Yes, next year.', 'Yes, the client will do that.'])(
  'a different or conditional reply does not authorize work (%s)', reply => {
    expect(owned([question, reply])).toEqual([]);
  },
);

it('recognizes the complete named series when size comes first', () => {
  const named = {...screen, name:'Vista 55" The Garden Partial Shade TV', model:'Garden', sku:'VT55GS'};
  const words = 'Keep the attic untouched and order a 55 inch Vista Garden Partial Shade TV for the Studio.';
  expect(contradictsPurchase(named,[words],'Studio')).toBe(false);
  expect(contradictsPurchase(named,[words.replace('Partial Shade','Full Sun')],'Studio')).toBe(true);
});

it('keeps a clear installation separate from an unrelated room exclusion', () => {
  const order = 'Please hook up my Vista 55 inch X200 in the Studio.';
  expect(owned([order,'Quote those two spaces and leave the breakfast room untouched.'])).toHaveLength(1);
  expect(owned([order,'We can leave the old cables and skip it.'])).toEqual([]);
  expect(owned([order,'Please leave the Studio TV alone.'])).toEqual([]);
});

it('keeps ownership, work and the destination together on an accepted installation', () => {
  const player = {...screen, manufacturer:'Apple', name:'Apple TV 4K 128 GB (Wi-Fi and Ethernet)',
    sku:'A9-STREAM', model:'Stream 4K Wi-Fi + Ethernet with 128GB storage'};
  const owner = 'I have the Ethernet Apple TV 4K with 128 GB, can you connect mine in the Studio?';
  expect(owned([owner, 'Yes, we can.'],player)).toMatchObject([{clientSupplied:true,priceCents:0}]);
  for (const other of [owner.replace('Ethernet ',''), owner.replace('128','64'),
    owner.replace('the Studio','the North Studio'), owner.replace('mine','the holder'),
    owner.replace('I have','I want')])
    expect(owned([other, 'Yes.'], player), other).toEqual([]);
  expect(owned([owner,'How many cables?', 'Yes.'], player)).toEqual([]);
});
