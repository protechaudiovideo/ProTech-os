import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { addClientInstallations, contradictsPurchase, withdrawnPurchase } from '../../server/proposals/consultations/installation-ownership';

const display: DraftLine = {
  key: 'tv', productId: 'tv', name: 'Vivid 65" D7 OLED TV (2027)', manufacturer: 'Vivid Electronics',
  model: 'D7 Class 65 inch display', sku: 'VV65D7', room: 'Loft', system: 'Video', category: 'TVs',
  quantity: 1, priceCents: 170000, costCents: 120000, laborHoursPerUnit: 1.25, msrpCents: null,
  source: 'pricelist', note: '', imageUrl: '', taxable: true,
};
const camera = { ...display, name: 'Aspect Home Cam (Black, 3rd Gen)', model: 'HOME CAM - BLACK [3RD GEN]',
  key: 'camera', productId:'camera', manufacturer: 'Aspect', sku: 'AS-001', category: 'Surveillance > Cameras' };

function install(p: DraftLine, first: string, extra: string[] = [], room = 'Loft', quantity = 1) {
  const plan: DraftPlan = { title:'',summary:'',scope:'',assumptions:[],lines:[],rooms:[],labor:[],openQuestions:[],finished:true };
  const task = {productId:p.productId!, room, quantity, cites:[1]};
  const evidence: { lineKey: string; quote: string }[] = [];
  addClientInstallations(plan,[task,task],[p],[first,...extra],evidence);
  expect(evidence.map(e => e.quote)).toEqual(plan.lines.length ? [first] : []);
  return plan.lines;
}
const mine = 'Owner: The new Vivid 65 inch D7 OLED in the carton is mine and I need you to hang it in the Loft.';
const passive = 'I also own a Vivid 65 inch D7 that I would like mounted in the Loft.';
const move = 'Please move my own black Aspect Home Cam third generation to the shelf in the Loft and reconnect it.';

it.each([
  [display, mine], [display, passive], [camera, move],
  [camera, 'Relocate our black Aspect Home Cam 3rd Gen to the Loft.'],
])('accepts one named client installation with its original evidence and no sale', (p, text) => {
  expect(install(p,text)).toMatchObject([{clientSupplied:true, quantity:1, priceCents:0, costCents:0,
    taxable:false, msrpCents:null, laborHoursPerUnit:p.laborHoursPerUnit}]);
  expect(contradictsPurchase(p,[text],'Loft')).toBe(true);
  expect(install(p,text,[], 'North Loft')).toEqual([]);
  expect(install(p,text.replace('Loft', 'North Loft'))).toEqual([]);
  expect(install(p,text,[], 'Loft', 2)).toEqual([]);
  for (const undo of ['Never mind.', 'Do not install it.', 'Cancel the installation.', 'We will do it ourselves.'])
    expect(install(p,text,[undo]),undo).toEqual([]);
});

it('requires the correct display, a single owner and an explicit assignment', () => {
  for (const text of [
    mine.replace('65','55'), mine.replace('D7','D7Z'), mine.replace('D7','D7+'),
    mine.replace('OLED', 'mount'), mine.replace('mine','not mine'), mine.replace('you to', 'the builder to'),
    mine.replace('the Loft.', 'the Loft if it fits.'), mine.replace('OLED', 'OLED and the speaker'),
    passive.replace('mounted', 'mounted by our builder'), passive.replace('own','need'), passive.replace('a Vivid','two Vivid'),
    passive.replace('mounted', 'bought'), passive.replace('Loft.', 'Loft?'),
  ]) expect(install(display,text),text).toEqual([]);
});

it('requires a matching public model, finish and generation with no accessories or speculative work', () => {
  for (const text of [
    move.replace('black ',''), move.replace('black','white'), move.replace('Home Cam', 'Home Cam Mini'),
    move.replace('third', 'first'), move.replace('third', '3rd').replace('black','white'),
    move.replace('third', '3rd').replace('Home Cam','Other Cam'), move.replace('third generation ', ''), move.replace('Cam','Cam mount'),
    move.replace('Please move', 'I will move'), move.replace('my own', 'a new'), move.replace('Please', 'Maybe'),
    move.replace('move', 'do not move'), move.replace('Loft', 'Kitchen'),
  ]) expect(install(camera,text),text).toEqual([]);
  expect(install(camera,move,['Skip the camera.'])).toEqual([]);
});

it('does not treat the same new client unit as a separate sale', () => {
  const plan: DraftPlan = { title:'',summary:'',scope:'',assumptions:[],lines:[display],rooms:[],labor:[],openQuestions:[],finished:true };
  const request = {productId:display.productId!,room:'Loft',quantity:1,cites:[1]};
  addClientInstallations(plan,[request],[display],[mine],[{lineKey:display.key,quote:mine}]);
  expect(plan.lines).toEqual([]);
  expect(plan.openQuestions.join(' ')).toContain('purchase and reuse instructions overlap');
});

it('checks the complete product title even when there is no family rule for it', () => {
  const p = { ...camera, name: 'Harbor Link Expander (Graphite)', model:'HE-101', sku:'HX93' };
  expect(contradictsPurchase(p, ['Keep my existing Harbor Link Expander (Graphite) in the Loft.'], 'Loft')).toBe(true);
  expect(contradictsPurchase(p, ['We already own the Harbor Link Expander (Graphite) in the Loft.'], 'Loft')).toBe(true);
  expect(contradictsPurchase(p, ['Order one Harbor Link Expander (Graphite) in the Loft.'], 'Loft')).toBe(false);
  expect(contradictsPurchase(p, ['Keep the Harbor Link Expander (White) in the Loft.'], 'Loft')).toBe(false);
});

it('respects an adjacent cancellation of an unfamiliar product without canceling another room', () => {
  const p = { ...camera, name:'Atoll Interface Rack Unit', model:'IF-57', sku:'AT-IF-57' };
  const s='Include one Atoll Interface Rack Unit in the Loft.';
  expect(withdrawnPurchase(p,[s],'Loft',[s,'Do not include it on this proposal.'])).toBe(true);
  expect(withdrawnPurchase(p,[s],'Loft',[s,'Do not include it in the kitchen.'])).toBe(false);
  expect(withdrawnPurchase(p,[s],'Loft',[s,'Should we include it on this proposal?'])).toBe(false);
});
