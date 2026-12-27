import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { rackRequest } from '../../server/proposals/consultations/room-evidence';
import { reconcileRadioFloors } from '../../server/proposals/consultations/design-access-points';

const indoor = 'AN-530-AP-I', patio = 'AN-520-AP-O', motion = 'QC-PROSIXPIRV', contact = 'QC-PROSIXCTV';
const glass = 'QC-PROSIXGB', turret = 'UVC-G6-Turret-W', bullet = 'UVC-G6-Bullet-B';
const small = 'WB-800-IPVM-6', large = 'WB-800-IPVM-12';
const names: Record<string, string> = {
  'SR-WM-10U': 'Strong 10U Wall Mount Rack',
  'UDM-Pro': 'UniFi Dream Machine Pro',
  'UDM-Pro-Max': 'UniFi Dream Machine Pro Max',
  'UDM-SE (180W)': 'UniFi Dream Machine Special Edition',
  'UACC-HDD-E-8TB': 'UniFi 8TB Hard Drive',
  [indoor]: 'Araknis 530 Series Indoor Access Point',
  [patio]: 'Araknis 520 Series Outdoor Access Point',
  'AN-520-AP-I': 'Araknis 520 Series Indoor Access Point',
  [motion]: 'Resideo ProSeries Motion Sensor',
  [contact]: 'Resideo ProSeries Contact Sensor',
  [glass]: 'Resideo ProSeries Glass Break Sensor',
  [turret]: 'UniFi G6 Turret (White)',
  [bullet]: 'UniFi G6 Bullet (Black)',
  'UACC-Camera-JB-W': 'UniFi White Camera Junction Box',
  [small]: 'WattBox 800 Series Six-Outlet Surge Protector',
  [large]: 'WattBox 800 Series 12-Outlet Power Conditioner',
};
const part = (sku: string, quantity = 1, room = 'Library'): DraftLine => ({
  sku, room, quantity, key: sku + room, source: 'pricelist', productId: 'id-' + sku, name: names[sku],
  manufacturer: names[sku].split(' ')[0], model: sku, priceCents: 12345, costCents: 4210, msrpCents: null,
  category: 'Equipment', system: '', note: '', taxable: true, laborHoursPerUnit: 0.5, imageUrl: '',
});
const stock = Object.keys(names).map(sku => part(sku));
const request = (role: Requirement['role'], model: string, quantity = 1, cites = [1], room = 'Library'): Requirement =>
  ({ role, model, quantity, cites, room, state: 'include' });
function build(sentences: string[], requests: Requirement[], initial: [DraftLine, number][] = [], catalog = stock) {
  const plan: DraftPlan = {
    title: '', scope: '', summary: '', rooms: [], lines: initial.map(([l]) => l), assumptions: [], openQuestions: [],
    labor: [], finished: false, prewire: [],
  };
  const evidence = initial.map(([l, n]) => ({ lineKey: l.key, quote: sentences[n-1] }));
  compileDesign(plan, requests, catalog, sentences.join('\n'), evidence, []);
  return plan.lines;
}

it('orders a counted recommendation and a separate room in the same reply, without billing the duplicate item', () => {
  const text = [
    'Installer: I recommend three Araknis 530 indoor access points in the library.',
    'Client: Order those three and put one more Araknis 530 indoor access point in the annex.',
    'Client: Add an Araknis 520 outdoor access point on the patio.',
  ];
  const orders = [
    request('ap', 'Araknis 530 indoor', 3, [1, 2]),
    request('ap', indoor, 1, [2], 'Annex'),
    request('outdoorAP', 'Araknis 520 outdoor', 1, [3], 'Patio'),
  ];
  const result = build(text, orders, [[part(indoor, 3), 1], [part(patio, 1, 'Patio'), 3]]);
  expect(result.map(p => [p.sku, p.quantity, p.room])).toEqual([
    [indoor, 3, 'Library'], [indoor, 1, 'Annex'], [patio, 1, 'Patio'],
  ]);
  expect(result.every(p => p.productId === 'id-' + p.sku && p.priceCents === 12345)).toBe(true);
  expect(build(text, [{ ...orders[1], quantity: 3 }])).toEqual([]);
});

it.each([
  'Order those two.', 'Order those three shelves.', 'Maybe order those three.', 'Supply those three if needed.',
  'Those three belong to us.', 'Order those three?', 'Keep those three.',
])('a survey recommendation needs an unambiguous matching purchase · %s', reply => {
  const speech = ['Installer: We propose three Araknis 530 indoor access points in the library.', 'Owner: ' + reply];
  for (const suggestion of [speech[0], speech[0].replace('We propose', 'I recommend')])
    expect(build([suggestion, speech[1]], [request('ap', 'Araknis 530 indoor', 3, [1, 2])])).toEqual([]);
});

it('does not reinterpret a model mismatch or post-order cancellation as an access point sale', () => {
  const quote = 'Install an Araknis 530 indoor access point in the library.';
  for (const hint of ['Araknis 520 indoor', 'Araknis 530 outdoor', 'AN-520-AP-I', 'Araknis 530 Enterprise'])
    expect(build([quote], [request('ap', hint)])).toEqual([]);
  expect(build([quote, 'Cancel that.'], [request('ap', indoor)])).toEqual([]);
});

it('prices each wireless alarm function only once and uses the revised count, without selling a second panel', () => {
  const text = [
    'The ProSeries alarm panel in the library is staying.',
    'Keep the original contact on the side door.',
    'Order four Resideo ProSeries contact sensors in the library instead of six.',
    'Add a Resideo ProSeries motion sensor for the hallway.',
    'Provide one Resideo ProSeries glass break sensor in the library.',
  ];
  const orders: Requirement[] = [
    { ...request('alarm', 'ProSeries'), state: 'existing' },
    request('contact', 'Resideo ProSeries', 4, [2, 3]),
    request('motion', motion, 1, [4], 'Hallway'),
    request('glass', 'Resideo Pro Series', 1, [5]),
  ];
  const result = build(text, orders, [[part(contact, 4), 3], [part(motion, 1, 'Hallway'), 4]]);
  expect(result.map(l => [l.sku, l.quantity, l.room])).toEqual([
    [contact, 4, 'Library'], [motion, 1, 'Hallway'], [glass, 1, 'Library'],
  ]);
  expect(build(text, [{ ...orders[1], quantity: 6 }])).toEqual([]);
  expect(build([...text, 'Cancel the glass break sensor in the library.'], [orders[3]])).toEqual([]);
  expect(build([text[3]], [request('motion', 'Resideo ProSeries')])).toEqual([]);
});

it('recognizes a named standard item on its own and holds invalid prices or duplicate catalog identities', () => {
  const speech = ['Provide two Resideo ProSeries motion sensors in the library.', 'Keep the existing keypad.'];
  const held = { ...request('keypad', '', 1, [2]), state: 'existing' as const };
  const item = part(motion, 2);
  expect(build(speech, [held], [[item, 1]])).toMatchObject([{ sku: motion, quantity: 2, priceCents: 12345 }]);
  for (const catalog of [[{ ...item, priceCents: 0 }], [item, { ...item, productId: 'ambiguous' }], []])
    expect(build(speech, [request('motion', 'Resideo ProSeries', 2)], [[item, 1]], catalog)).toEqual([]);
});

it('replaces only the defective camera and retains the named mounting hardware separately from the new devices', () => {
  const text = [
    'Keep the working pair and replace the broken unit in the library with one white UniFi G6 Turret camera.',
    'Provide three black UniFi G6 Bullet cameras in the yard.',
    'Reuse the library camera cable and existing box.',
    'Reuse the tested yard camera drops.',
  ];
  const rows = [request('camera', 'UniFi G6 Turret white'), request('camera', 'UniFi G6 Bullet black', 3, [2], 'Yard')];
  expect(build(text, rows, [[part(bullet, 3, 'Yard'), 2]]).map(l => [l.sku, l.quantity])).toEqual([[turret, 1], [bullet, 3]]);
  expect(build(text.slice(0, 1), [rows[0]])).toContainEqual(expect.objectContaining({ sku: 'UACC-Camera-JB-W' }));
  expect(build([...text, 'Keep the existing cameras in the yard.'], [rows[1]])).toEqual([]);
  expect(build(text, [{ ...rows[1], model: 'UniFi G6 Bullet white' }])).toEqual([]);
  expect(build(text, [{ ...rows[0], quantity: 2 }])).toEqual([]);
});

it.each([
  ['one WattBox 800 Series six outlet', 'WattBox 800 Series 6-outlet', small],
  ['one WattBox 800 series twelve-outlet', large, large],
])('separates the number of strips from the rated outlets · %s', (label, hint, sku) => {
  const speech = ['Installer: We can supply ' + label + ' power conditioner in the library.', 'Client: Yes to the WattBox.'];
  const row = request('power', hint, 1, [1, 2]);
  expect(build(speech, [row], [[part(sku), 1]]).map(l => l.sku)).toEqual([sku]);
  for (const response of ['Yes to the shelf.', 'Maybe the WattBox.', 'No, skip the WattBox.', 'Keep the old controller.'])
    expect(build([speech[0], response], [row], [[part(sku), 1]])).toEqual([]);
  expect(build([...speech, 'Cancel the WattBox.'], [row])).toEqual([]);
  expect(build(speech, [{ ...row, model: sku === small ? large : small }])).toEqual([]);
});

it('recognizes spoken gateway spellings and a separate surveillance drive only on an actual order', () => {
  const disk = 'Add an eight terabyte hard drive for surveillance.';
  const rows = [request('router', ''), request('drive', '', 1, [2])];
  for (const brand of ['Unify', 'Unified', 'Uni-Fi', 'Ubiquiti']) {
    const words = 'Please purchase a ' + brand + ' Dream Machine for the library.';
    expect(build([words, disk], rows).map(l => l.sku)).toEqual(['UDM-Pro', 'UACC-HDD-E-8TB']);
    expect(build(['We already have a ' + brand + ' Dream Machine.', disk], rows)).toEqual([]);
    expect(build([words, disk, 'Cancel the router.'], rows)).toEqual([]);
  }
});

it('distinguishes a named gateway replacement from the installed gateway in the same room', () => {
  const order = 'Include a new Unifi Dream Machine Pro Max in the library.';
  const inventory = 'The cameras are connected to the UDM SE.';
  const old = { ...request('router', '', 1, [2]), state: 'existing' as const };
  const rows = [request('router', 'UDM-Pro-Max'), old];
  expect(build([order, inventory], rows).map(l => l.sku)).toEqual(['UDM-Pro-Max']);
  for (const existing of ['The cameras are connected to the UDM Pro Max.', 'We have a router.',
    'Are the cameras connected to the UDM SE?', 'Keep the existing UDM SE.']) {
    expect(build([order, existing], rows)).toEqual([]);
  }
  expect(build([order, inventory, 'Cancel the new gateway.'], rows)).toEqual([]);
  expect(build([order, inventory], [rows[0], { ...old, state: 'optional' }])).toEqual([]);
  expect(build(['Maybe include a new Dream Machine Pro Max.', inventory], rows)).toEqual([]);
});

it('counts the approved units when a separate contingency shares a floor, and never sells the spare', () => {
  const speech = ['Supply a new network.', 'Install the access points.', 'One on the first floor.',
    'Two on the second floor.', 'Bring an extra one on the second floor if needed.', 'Two on the third floor.', 'Approved.'];
  const spare = { ...request('ap', '', 1, [5], 'Second Floor'), state: 'optional' as const };
  const base = [request('network', ''), request('ap', '', 1, [3], 'First Floor'), request('ap', '', 2, [4], 'Second Floor'),
    request('ap', '', 2, [6], 'Third Floor')];
  const rows = [...base, spare];
  expect(build(speech, rows).filter(l => l.sku.endsWith('AP-I')).map(l => [l.room, l.quantity])).toEqual([
    ['First Floor', 1], ['Second Floor', 2], ['Third Floor', 2],
  ]);
  for (const hold of [{ ...spare, cites: [4, 5] }, { ...spare, state: 'exclude' as const }]) {
    const input = [...base, hold];
    expect(reconcileRadioFloors(input, speech, speech.join('\n'))).toBe(input);
  }
});

it('keeps conditional remarks about cabling separate from an approved rack and preserves actual rack conditions', () => {
  const speech = 'Install a 10U wall mount rack in the library, and we might run speaker cables.';
  expect(build([speech], [request('rack', '')]).map(l => l.sku)).toContain('SR-WM-10U');
  for (const unresolved of [
    'We could install a rack on the wall and we might run speaker cables.',
    'Install the rack and we might use a larger rack instead.',
    'Install the rack, and we could add cables if needed for it.',
    'Maybe install the rack.',
  ]) expect(rackRequest(unresolved, '')).toBeNull();
});


it('binds repeated orders in a single sentence to each device and room independently', () => {
  const words = [
    'Include two Araknis 530 indoor access points in the library and one Araknis 530 indoor access point in the kitchen.',
    'Add three Resideo ProSeries contacts in the library and two Resideo ProSeries contacts in the kitchen.',
  ];
  const rows = [request('ap', indoor, 2), request('ap', indoor, 1, [1], 'Kitchen'),
    request('contact', contact, 3, [2]), request('contact', contact, 2, [2], 'Kitchen')];
  expect(build(words, rows).map(l => [l.sku, l.quantity, l.room])).toEqual([
    [indoor, 2, 'Library'], [indoor, 1, 'Kitchen'], [contact, 3, 'Library'], [contact, 2, 'Kitchen'],
  ]);
  for (const row of [rows[1], rows[3]]) expect(build(words, [{ ...row, quantity: row.quantity! + 1 }])).toEqual([]);
});
