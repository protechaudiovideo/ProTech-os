import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { cameraInstruction, junctionSku, matchesDesignation, standardOrder } from '../../server/proposals/consultations/design-standard-orders';
import { switchRequest, tiltApplication } from '../../server/proposals/consultations/room-evidence';
import { rackCapacity } from '../../server/proposals/consultations/design-capacity';

const part = (sku: string, name: string, model: string, manufacturer = 'Resideo'): DraftLine => ({
  sku, name, manufacturer, model, room: '', quantity: 1, key: sku, productId: sku, source: 'pricelist',
  category: '', system: '', priceCents: 10000, costCents: 4000, msrpCents: null, taxable: true,
  note: '', imageUrl: '', laborHoursPerUnit: 0.5,
});
const panel = part('QC-PROA7PLUS-FA', 'Resideo ProSeries 7" Wi-Fi and Z-Wave Panel', 'ProSeries 7" All-in-One Panel');
const keypad = part('QC-PROWLTOUCH', 'Resideo ProSeries 7" Wireless Panel', 'Pro Series 7" Wireless Color Touchscreen Panel');
const lte = part('QC-PROLTE-A2', 'Resideo ProSeries AT&T LTE Module', 'PROLTE-A2 Pro Series AT&T LTE Cellular Communicator');
const contact = part('QC-PROSIXCTV', 'Resideo ProSeries Contact Sensor', 'PROSIXCTV Wireless Door Contact');
const detector = part('QC-PROSIXGB', 'Resideo ProSeries Glass Break Sensor', 'PROSIXGB Pro Series Wireless Glassbreak Sensor');
const cam = part('UVC-G6-Turret-W', 'UniFi G6 Turret (White)', 'G6 Turret', 'UniFi');
const box = part('UACC-Camera-JB-B', 'UniFi Camera Junction Box (Black)', 'Camera Junction Box | Black', 'UniFi');
function read(role: Requirement['role'], model: string, item: DraftLine, quote: string, quantity = 1, extra: string[] = []) {
  const row: Requirement = { role, model, quantity, state: 'include', room: 'Archive', cites: [1] };
  return standardOrder(row, item, [quote], [quote, ...extra]);
}

it('cross-checks spoken panel and communicator names against catalog and speech independently', () => {
  const main = 'Quote a Resideo Pro A7 Plus alarm panel in the archive.';
  expect(read('alarm', 'Resideo PROA7PLUS', panel, main)).toEqual({ quote: main, quantity: 1 });
  expect(read('alarm', 'Resideo PROA7', panel, main)).toBeUndefined();
  expect(read('alarm', 'Resideo PROA7PLUS', panel, main.replace(' Plus', ''))).toBeUndefined();
  const radio = 'Provide a cellular module for AT&T in the archive.';
  expect(read('cellular', 'AT&T', lte, radio)?.quantity).toBe(1);
  expect(read('cellular', 'Verizon', lte, radio.replace('AT&T', 'Verizon'))).toBeUndefined();
  expect(read('cellular', 'AT&T LTE', lte, radio)).toBeUndefined();
  const second = 'Get a wireless Pro Series touch keypad by the archive.';
  expect(read('keypad', 'ProSeries wireless touchscreen', keypad, second)?.quantity).toBe(1);
  expect(read('keypad', 'ProSeries wireless touchscreen', keypad, second.replace('wireless', 'wired'))).toBeUndefined();
});

it('keeps explicit revisions attached to the right type and room, with their actual evidence', () => {
  const first = 'Order five ProSeries contacts in the archive.';
  const last = 'Actually make that four ProSeries contacts in the archive.';
  const row: Requirement = { role: 'contact', model: 'ProSeries', quantity: 5, state: 'include', room: 'Archive', cites: [1, 2] };
  const revise = (change: string) => standardOrder(row, contact, [change, first], [first, change]);
  expect(revise(last)).toEqual({ quote: last, quantity: 4 });
  expect(revise(last.replace('archive', 'foyer'))).toEqual({ quote: first, quantity: 5 });
  expect(revise(last.replace('contacts', 'motions'))).toEqual({ quote: first, quantity: 5 });
  expect(revise(last.replace('Actually make that', 'Order'))).toBeUndefined();
  expect(read('contact', 'ProSeries', contact, first, 4)).toBeUndefined();
  expect(read('contact', 'ProSeries', contact, first, 5, [last])).toEqual({ quote: last, quantity: 4 });
  for (const later of ['Order three contacts in the archive.', 'Actually, make that two ProSeries contacts in the archive.', 'Keep the archive contacts.'])
    expect(read('contact', 'ProSeries', contact, first, 5, [last, later])).toBeUndefined();
  for (const changed of ['Maybe make that four ProSeries contacts in the archive.',
    'Make that four ProSeries contacts in the archive and three in storage.',
    'Make that four ProSeries contacts in the archive if needed.',
    'Make that four glass breaks in the archive near a ProSeries contact.'])
    expect(read('contact', 'ProSeries', contact, first, 5, [changed])).toBeUndefined();
  expect(read('contact', 'ProSeries', contact, last, 5, ['Skip the contacts in the archive.'])).toBeUndefined();
});

it('keeps a device count separate from dimensions, generations and viewing directions', () => {
  const purchase = 'Install a white G6 turret above each of the three doors in the archive.';
  expect(read('camera', 'G6 Turret white', cam, purchase, 3)).toEqual({ quote: purchase, quantity: 3 });
  expect(read('camera', 'G6 Turret white', cam, purchase, 1)).toBeUndefined();
  expect(read('camera', 'G6 Turret white', cam, purchase.replace('each of', 'all of'), 3)).toBeUndefined();
  expect(read('camera', 'G6 Turret white', cam, purchase.replace('white', 'black'), 3)).toBeUndefined();
  expect(read('camera', 'G6 Turret white', cam, purchase.replace('G6', 'G6 Pro'), 3)).toBeUndefined();
  expect(read('camera', 'G6 Turret white', cam, purchase.replace('three doors', 'three foot shelf'), 3)).toBeUndefined();
  expect(read('camera', 'G6 Turret white', cam, purchase, 3, ['We will supply the cameras for the archive.'])).toBeUndefined();
});

it('requires the right type of box and its own finish, independently of the host camera', () => {
  const speech = 'Include a full-size black UniFi junction box at both archive cameras.';
  expect(junctionSku(speech)).toBe(box.sku);
  expect(read('junction', 'UniFi black full size', box, speech, 2)?.quantity).toBe(2);
  expect(read('junction', 'UniFi black full size', box, speech, 1)).toBeUndefined();
  expect(read('junction', 'UniFi white', box, speech, 2)).toBeUndefined();
  expect(junctionSku(speech.replace('black', 'white'))).toBe('UACC-Camera-JB-W');
  for (const issue of ['mini', 'compact', 'reader', 'white or black'])
    expect(junctionSku(speech.replace('full-size', issue))).toBeNull();
  expect(junctionSku('Buy a camera junction box on the black wall.')).toBeNull();
  expect(junctionSku('Reuse that black junction box.')).toBeNull();
});

it.each(['We own', 'We already have', 'I will supply', 'Do not buy', 'Could we add', 'Maybe order', 'Keep', 'We bought'])(
  'never interprets an existing, canceled or uncertain item as a new order · %s', prefix => {
    expect(read('glass', 'ProSeries', detector, prefix + ' a ProSeries glass break in the archive.')).toBeUndefined();
  });

it('preserves conflicting and unspoken variants and honors an explicit sensor instruction', () => {
  const order = 'Use a single ProSeries glass break detector by the archive.';
  expect(read('glass', 'ProSeries', detector, order)?.quantity).toBe(1);
  expect(read('glass', 'ProSeries', detector, order.replace('single', 'wired'))).toBeUndefined();
  expect(matchesDesignation('Resideo ProSeries', detector, order)).toBe(false);
  expect(read('glass', 'ProSeries', detector, order.replace('archive', 'foyer'))).toBeUndefined();
});

it('keeps monitoring goals separate from conditional purchases and camera quantities', () => {
  const order = 'Install one white G6 turret camera in the archive.';
  const event = 'If a visitor comes through without calling we need to record it, so ' + order.toLowerCase();
  expect(read('camera', 'G6 Turret white', cam, event)).toEqual({ quote: event, quantity: 1 });
  for (const condition of ['If they grant permission', 'If the budget allows', 'If it fits', 'If the wiring works'])
    expect(read('camera', 'G6 Turret white', cam, condition + ', ' + order.toLowerCase())).toBeUndefined();
  const shared = 'Install one white G6 turret in the archive to cover each of the three windows.';
  expect(read('camera', 'G6 Turret white', cam, shared, 3)).toBeUndefined();
});

it('accepts an imperative request for managed power, never the socket count as the device count', () => {
  const strip = part('WB-800-IPVM-12', 'WattBox 800 Series 12-Outlet Power Conditioner', '800 Series IP Power Conditioner', 'WattBox');
  const proposed = 'Use the twelve outlet WattBox 800 on the archive rack.';
  const label = 'WattBox 800 12 outlet';
  expect(read('power', label, strip, proposed)?.quantity).toBe(1);
  expect(read('power', label, strip, proposed, 12)).toBeUndefined();
  expect(read('power', label, strip, 'We use the twelve outlet WattBox 800 on the archive rack.')).toBeUndefined();
  expect(read('power', strip.sku, strip, proposed.replace('twelve', 'six'))).toBeUndefined();
});

it('honors a full catalog code with or without a spoken finish and rejects conflicting variants', () => {
  const request = 'Order a camera junction box UACC-Camera-JB-B at the archive.';
  expect(junctionSku(request)).toBe(box.sku);
  expect(read('junction', box.sku, box, request)?.quantity).toBe(1);
  expect(junctionSku(request.replace('camera junction box','white camera junction box'))).toBeNull();
  expect(junctionSku(request + ' Also UACC-Camera-JB-W.')).toBeNull();
  expect(junctionSku(request.replace('Order','Omit'))).toBeNull();
  expect(junctionSku(request.replace('Order','Reuse'))).toBeNull();
  expect(junctionSku(request.replace('JB-B','JB-BL'))).toBeNull();
});

it('retains the exact statement in the quoted proposal and checks counting through the assembly', () => {
  const order = 'install a white G6 turret over each of the four openings by the archive.';
  const reason = 'If someone slips in at night I want to see the visitor, so ';
  const goal = reason + order;
  const row: Requirement = { role: 'camera', room: 'Archive', model: 'G6 Turret white', cites: [1], state: 'include', quantity: 4 };
  const plan: DraftPlan = { title: '', summary: '', scope: '', rooms: [], lines: [], labor: [], assumptions: [], openQuestions: [], finished: false };
  const proof: { lineKey: string; quote: string }[] = [];
  compileDesign(plan, [row], [cam], goal, proof, []);
  expect(plan.lines.map(l => [l.sku, l.quantity])).toEqual([[cam.sku, 4]]);
  expect(proof.map(p => p.quote)).toEqual([goal]);
  expect(cameraInstruction(reason.replace('in at night','in without a badge') + order)).toBe(order);
  for (const premise of ['If we have permission', 'If the estimate is approved', 'If this works', 'If the budget allows']) {
    const request = premise + ' I need to see it so ' + order;
    expect(cameraInstruction(request)).toBe(request);
    expect(read('camera', row.model, cam, request, 4)).toBeUndefined();
  }
});

it('does not mistake the stated benefit of an authorized order for an unaccepted offer', () => {
  const order = 'Please install a wireless ProSeries touch keypad in the archive so that we can open and lock up there.';
  expect(read('keypad', 'ProSeries wireless touchscreen', keypad, order)).toEqual({quote:order, quantity:1});
  expect(read('keypad', 'ProSeries wireless touchscreen', keypad, order.replace('Please install', 'We can install'))).toBeUndefined();
  expect(read('keypad', 'ProSeries wireless touchscreen', keypad, order.replace('install a', 'install our'))).toBeUndefined();
});


it('keeps switch capacity and product series distinct regardless of which comes first', () => {
  for (const order of ['Order a 16 port Araknis 220 PoE switch.', 'Order an Araknis 220 16-port PoE switch.'])
    expect(switchRequest(order,'')).toBe('AN-220-SW-R-16-POE');
  for (const unclear of ['Araknis 220 PoE switch.', 'A 16 port Araknis 220 or 24 port switch.', 'A 16 port Araknis 220 non-PoE switch.'])
    expect(switchRequest(unclear,'')).toBeNull();
});

it.each([
  ['router', 'AN-220-RT','Araknis 220 Series Router', 'Use one Araknis 220 router in the archive.','Araknis 220'],
  ['switch', 'AN-220-SW-R-16-POE','Araknis 220 16-Port PoE Switch','Order a 16 port Araknis 220 PoE switch in the archive.','Araknis 220'],
  ['outdoorAP', 'AN-520-AP-O','Araknis 520 Outdoor Access Point','The terrace is open to the weather, so install one outdoor Araknis 520 access point in the archive.','Araknis 520'],
] as const)('requires both spoken and catalog evidence when the reader describes the %s in plain words', (role,sku,name,order,model) => {
  const product = part(sku,name,name,'Araknis');
  function read(speech:string, description:string) {
    const plan: DraftPlan = {title:'',summary:'',scope:'',rooms:[],lines:[],labor:[],assumptions:[],openQuestions:[],finished:false};
    compileDesign(plan,[{role,room:'Archive',model:description,cites:[1],state:'include',quantity:1}],[product],speech,[],[]);
    return plan.lines.filter(l => l.sku === sku).map(l=>l.quantity);
  }
  expect(read(order,model)).toEqual([1]);
  expect(read(order,'Araknis 999')).toEqual([]);
  expect(read('If the budget allows, ' + order,model)).toEqual([]);
  expect(read(order.replace(/(?:220|520)/,'999'),model)).toEqual([]);
});

it('keeps motorized and pull-down mounts out of the standard tilt assembly', () => {
  for(const kind of ['motorized','motorised','pull-down','MantelMount','drop down','full motion'])
    expect(tiltApplication('Install a ' + kind + ' TV mount.',[])).toBe(false);
  expect(tiltApplication('Install a 55 inch TV on a tilt mount.',[])).toBe(true);
});

it('reserves space for ordered vent panels without duplicating the order or qualifying an undersized rack', () => {
  const vent = part('SR-VENT-1U','1U vent panel','SR-VENT-1U','Strong');
  const sw = part('AN-220-SW-R-16-POE','16-port switch','220','Araknis');
  const fit = rackCapacity([sw,{...vent,quantity:4}],{requested:'SR-WMS-12U'});
  expect(fit.occupied).toBeGreaterThanOrEqual(5);
  expect(fit.sku).toBe('SR-WMS-12U');
  expect(fit.vents + fit.vents2).toBe(0);
  expect(fit.issues.join(' ')).toContain('vent panels');
  expect(rackCapacity([sw,{...vent,quantity:12}],{requested:'SR-WMS-12U'}).sku).toBeNull();
});

it('accepts a spoken full speaker model with its catalog maker and rejects changed designations', () => {
  const item = part('D87', 'In-ceiling Speaker', 'D87', 'Origin Acoustics');
  for (const spoken of ['Quote two D87s for the study.', 'Install a D87 in the library.']) {
    expect(matchesDesignation('Origin Acoustics D87', item, spoken)).toBe(true);
    expect(matchesDesignation('Another D87', item, spoken)).toBe(false);
    expect(matchesDesignation('D87S', item, spoken)).toBe(false);
  }
  for (const other of ['D870', 'D87X', 'D89', '87', 'a speaker']) {
    expect(matchesDesignation('Origin Acoustics D87', item, 'Install ' + other + '.')).toBe(false);
  }
});
