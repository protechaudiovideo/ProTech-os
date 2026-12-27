import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';

function part(sku: string, room = 'Office'): DraftLine {
  return {
    key: sku, source: 'pricelist', productId: sku, manufacturer: 'Test', name: sku, model: sku, sku,
    category: 'Equipment', quantity: 1, priceCents: 100, costCents: 50, msrpCents: null, system: '',
    room, note: '', taxable: true, laborHoursPerUnit: 0.5, imageUrl: '',
  };
}

function request(role: Requirement['role'], model: string, room = 'Office', quantity = 1): Requirement {
  return { role, model, room, quantity, state: 'include', cites: [1] };
}

function build(text: string, rows: Requirement[], parts: string[], initial: DraftLine[] = []) {
  const plan: DraftPlan = {
    title: '', scope: '', summary: '', rooms: [], lines: initial, assumptions: [], openQuestions: [],
    labor: [], finished: false, prewire: [],
  };
  const proof = initial.map(l => ({ lineKey: l.key, quote: text.split('. ')[0] + '.' }));
  compileDesign(plan, rows, parts.map(p => part(p)), text, proof, []);
  return {
    quantity: (sku: string) => plan.lines.reduce((n, l) => n + (l.sku === sku ? l.quantity : 0), 0),
    checks: plan.openQuestions.join(' '),
    proof,
  };
}

it.each([
  ['ap', 'Install the Araknis 320 indoor access point in the office.', 'AN-320-AP-I', 'AN-520-AP-I'],
  ['router', 'Install the Dream Machine Beast.', 'UDM-Beast', 'UDM-Pro'],
  ['rack', 'Supply a fifteen U rolling rack.', 'SR-FS-SYSTEM-DC-15U', 'SR-FS-SYSTEM-DC-27U'],
  ['switch', 'Add the Araknis 220 sixteen-port PoE switch.', 'AN-220-SW-R-16-POE', 'AN-220-SW-R-24-POE'],
] as const)('accepts a catalog %s verified from speech without requiring the SKU aloud', (role, speech, sku, other) => {
  const stock = [sku, other];
  expect(build(speech, [request(role, '')], stock).quantity(sku)).toBe(1);
  expect(build(speech, [request(role, sku)], stock).quantity(sku)).toBe(1);
  expect(build(speech, [request(role, other)], stock).quantity(other)).toBe(0);
  expect(build('Maybe ' + speech, [request(role, sku)], stock).quantity(sku)).toBe(0);
  expect(build(speech, [request(role, sku)], [other]).quantity(sku)).toBe(0);
});

it('keeps agreed counts when the reader also names the matching radio models', () => {
  const indoor = 'AN-520-AP-I', outdoor = 'AN-520-AP-O';
  const speech = 'Araknis 520 access points. We need three inside and one outside. One on the first floor, two on the second floor.';
  const rows = [
    request('ap', indoor, 'First Floor Front'),
    request('ap', indoor, 'Second Floor East'),
    request('ap', indoor, 'Second Floor West'),
    request('outdoorAP', outdoor, 'Roofline'),
  ];
  const stock = [indoor, outdoor];
  const confirmed = build(speech, rows, stock);
  expect(confirmed.quantity(indoor)).toBe(3);
  expect(confirmed.quantity(outdoor)).toBe(1);
  expect(confirmed.checks).toContain('exact access point positions');
  for (const tail of [' Skip the outdoor AP.', ' The client supplies the APs.', ' Make that one on the second floor instead.'])
    expect(build(speech + tail, rows, stock).quantity(indoor)).toBeLessThan(3);
  expect(build(speech, [rows[0], rows[1], rows[1], rows[3]], stock).quantity(indoor)).toBeLessThan(3);
});

it('separates an existing feed from an existing access point without approving reuse or conditional purchases', () => {
  const sku = 'AN-520-AP-I';
  const price = (text: string) => build(text, [request('ap', '')], [sku]);
  const order = 'Install a new access point on the existing cable in the office.';
  expect(price(order).quantity(sku)).toBe(1);
  expect(price(order).proof[0].quote).toBe(order);
  for (const text of [
    'Use the existing access point on the existing cable in the office.',
    'Maybe install a new access point on the existing cable in the office.',
    'Reuse existing cable at the office access point.',
    'Install my access point on the existing cable in the office.',
    'Install a new access point on the existing cable if needed.',
    'The owner supplies a new access point for the existing feed.',
  ]) expect(price(text).quantity(sku)).toBe(0);
});

it('retains a separately ordered room switch without treating it as the main rack switch', () => {
  const edge = 'USW-Flex (46W)', core = 'USW-16-PoE';
  const sale = part(edge, 'Office');
  const text = 'Add a five port switch in the office.';
  const rows = [{ ...request('switch', '', 'Rack'), cites: [2] }];
  const order = (words: string, lines = [sale], held: Requirement[] = []) =>
    build(words + ' Install a UniFi sixteen port PoE switch at the rack.', [...rows, ...held], [edge, core], lines);
  const both = order(text);
  expect(both.quantity(core)).toBe(1);
  expect(both.quantity(edge)).toBe(1);
  expect(both.checks).toContain('uplink');
  for (const bad of [
    'Add an eight port switch in the office.', 'Maybe add a five port switch in the office.',
    'Use our five port switch in the office.', 'Install a five port switch in the office?',
    'Add a five port switch in the den.', 'Add a five port switch in the office. Omit the five port switch.',
    'Add a five port switch in the office if needed.', 'Add a five port switch in the office. Skip the switch.',
  ]) expect(order(bad).quantity(edge)).toBe(0);
  expect(order(text, [sale, sale]).quantity(edge)).toBe(0);
  expect(order(text, [{ ...sale, room: 'Rack' }]).quantity(edge)).toBe(0);
  expect(order(text, [sale], [{ ...request('switch',''), state: 'others' }]).quantity(edge)).toBe(0);
});
