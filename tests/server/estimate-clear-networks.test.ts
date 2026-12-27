import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { plannedRoutes } from '../../server/proposals/consultations/prewire';
import { switchRequest } from '../../server/proposals/consultations/room-evidence';

const router = 'AN-220-RT', sw = 'AN-220-SW-R-16-POE', ap = 'AN-520-AP-I';
const wifi = 'UVC-G6-INS-W', turret = 'UVC-G6-Turret-W';
const part = (sku:string, room = ''): DraftLine => ({
  name: sku === wifi ? 'UniFi G6 Instant (White)' : sku, sku, room, key:sku+room,
  model:sku, productId:'test-'+sku, manufacturer:sku.startsWith('AN-')?'Araknis':'UniFi',
  quantity:1, source:'pricelist', category:'', note:'', system:'', priceCents:32000,
  costCents:17000, imageUrl:'', msrpCents:null, laborHoursPerUnit:0.5, taxable:true,
});
const request = (role:Requirement['role'], model:string, room:string, n=1): Requirement => ({
  role, room, model, cites:[n], state:'include', quantity:1,
});
function design(text:string, rows:Requirement[]) {
  const plan: DraftPlan = { scope:'', summary:'', title:'', lines:[], rooms:[], labor:[],
    assumptions:[], openQuestions:[], prewire:[], finished:false };
  compileDesign(plan, rows, [router,sw,ap,wifi,turret,'AN-520-AP-O'].map(s=>part(s)), text, [], []);
  return plan.lines.map(l=>[l.sku,l.room,l.quantity]);
}

it('honors named router and switch series and direct room assignments without counting the discarded port count', () => {
  const text = [
    'Please supply an Araknis 220 series VPN router for the Loft.',
    'Order the Araknis 220 16-port PoE switch in the Loft rather than the 24-port one.',
    'Give the Gym and the Workshop an indoor Araknis 520 access point each.',
    'Fit one Araknis 520 indoor AP in the Lounge and leave the Library alone.',
    'The existing network drops are in place.',
  ];
  const rows = [request('router',router,'Loft'),request('switch',sw,'Loft',2),request('ap',ap,'Gym',3),
    request('ap',ap,'Workshop',3),request('ap',ap,'Lounge',4)];
  const lines = design(text.join('\n'),rows);
  expect(lines).toEqual(expect.arrayContaining(rows.map(r=>[r.model,r.room,1])));
  expect(lines).toHaveLength(5);
});

it.each([
  'Order the Araknis 220 router in the Study.',
  'Install a new Araknis 310 router for the Loft.',
  'Install a router for the Loft.',
  'Can we order the Araknis 220 router in the Loft?',
  'Install the Araknis 220 router in the Loft if it fits.',
  'Install the Araknis 220 router in the Loft. Keep the old router instead.',
  'Order a new Araknis 220 router in the Loft. Please cancel the router.',
  'Order a new Araknis 220 router in the Loft. Wait, scratch that.',
])('does not force an unsupported gateway order for "%s"', text => {
  expect(design(text, [request('router',router,'Loft')])).toEqual([]);
});

it.each([
  'Fit one indoor Araknis 520 AP on the Deck.',
  'Fit one Araknis 520 AP in the Lab and leave the Deck alone.',
  'Give the Deck and the Shop one Araknis 520 outdoor AP.',
  'Fit one Araknis 520 outdoor AP on the Deck if that works.',
  'Fit two Araknis 520 outdoor APs on the Deck.',
])('does not accept a mismatched or unconfirmed order for "%s"', text => {
  expect(design(text,[request('outdoorAP','AN-520-AP-O','Deck')])).toEqual([]);
});

it.each([
  'Would you order a 24 port Araknis 220 PoE switch instead of a 16 port?',
  'Maybe order a 24 port Araknis 220 PoE switch instead of a 16 port.',
  'Use a 24 port Araknis 220 PoE switch or a 16 port.',
  'Order one 16 port and a 24 port Araknis 220 PoE switch rather than the 8 port.',
])('keeps ambiguous port counts unresolved for "%s"',text => expect(switchRequest(text,'')).toBeNull());

it('distinguishes local power and Wi-Fi from ownership and preserves a viewing restriction', () => {
  const order = 'Install one white UniFi G6 Instant in the Study where we have power and Wi-Fi.';
  const rows = [request('camera',wifi,'Study')];
  const privacy = 'I do not want anyone else viewing the Study video.';
  expect(design(order+' '+privacy, rows)).toContainEqual([wifi,'Study',1]);
  for (const change of ['Do not install the Study camera.', 'Cancel the Study camera.', 'Scratch that.'])
    expect(design(order+' '+change, rows)).toEqual([]);
  expect(design(order.replace('power and Wi-Fi','our own camera'), rows)).toEqual([]);
});

it('limits an exact test count to the named network devices and preserves conflicts and explicit new work', () => {
  const devices=[part(turret,'Patio'),part(turret,'Porch')];
  const routes=(text:string, lines=devices) => plannedRoutes({
    scope:'', summary:'', title:'', lines, rooms:[], labor:[], assumptions:[], openQuestions:[],
    prewire:[], finished:false,
  },text,lines,()=>{}).map(r=>r.room);
  const verified = 'I checked PoE availability and both outdoor cables passed their tests.';
  expect(routes(verified)).toEqual([]);
  expect(routes('Two camera drops have passed the test.',[...devices,part(ap,'Lab')])).toEqual(['Lab']);
  expect(routes(verified,[part(turret,'Loft'),part(turret,'Porch')])).toHaveLength(2);
  for (const uncertain of [
    'Both outdoor cables passed their tests.',
    'Maybe both network cables passed their tests.',
    'At the other site both camera cables passed their tests.',
    'I think both camera cables passed their tests.',
    'We heard that two data cables passed their tests.',
    'Three camera cables passed their tests.',
    'Both HDMI cables passed their tests.',
    verified + ' The jack failed.',
    verified + ' Pull two new network cables.',
  ]) expect(routes(uncertain)).toHaveLength(2);
});
