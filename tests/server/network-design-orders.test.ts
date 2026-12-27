import { expect, it } from 'vitest';
import { networkCoverage } from '@shared/network-coverage';
import { retentionSkus, sizeRetention } from '@shared/network-retention';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { networkWork } from '../../server/proposals/consultations/estimate-labor';
import { switchCapacity } from '../../server/proposals/consultations/design-capacity';

const part = (sku: string, room = 'Studio'): DraftLine => ({
  key: sku, source: 'pricelist', productId: sku, sku, model: sku, manufacturer: 'UniFi',
  name: sku === '208358' ? 'UniFi G6 180 (Black)' : sku, quantity: 1, priceCents: 100,
  costCents: 50, msrpCents: null, category: 'Equipment', system: '', room, note: '',
  taxable: true, laborHoursPerUnit: 0.5, imageUrl: '',
});
const request = (role: Requirement['role'], cites = [1], room = 'Studio', model = '', quantity = 1): Requirement =>
  ({ role, cites, quantity, room, state: 'include', model });

const edge = 'USW-Flex (46W)', core = 'USW-16-PoE', camera = 'UVC-G6-Turret-W';
const instant = 'UVC-G6-INS-W', dual = 'UVC-AI-MS-2-W', pano = '208358', junction = 'UACC-Camera-JB-W';
const inventory = [
  'UDM-Beast', 'UDM-Pro', 'UDM-Pro-Max', 'UDM-SE (180W)', edge, core, camera, instant, dual, pano, junction,
  'UVC-G6-DOME-W', 'UVC-G6-Mini-Dome-W', 'UVC-G6-Pro-Dome-W', 'UVC-G6-Bullet-B', 'UVC-G5-Bullet',
  'UNVR', 'UVC-G6-Entry', ...retentionSkus,
];

function build(text: string, input: Requirement[], stock = inventory, initial: DraftLine[] = []) {
  const plan: DraftPlan = {
    title: '', scope: '', summary: '', rooms: [], lines: initial, assumptions: [], openQuestions: [], labor: [],
    finished: false, prewire: [],
  };
  const proof = initial.map(l => ({ lineKey: l.key, quote: text.split('. ')[0] }));
  compileDesign(plan, input, stock.map(s => part(s)), text, proof, []);
  return {
    skus: plan.lines.map(l => l.sku), lines: plan.lines, questions: plan.openQuestions.join(' '), proof,
    count: (sku: string) => plan.lines.reduce((n, l) => n + (l.sku === sku ? l.quantity : 0), 0),
  };
}

it.each([
  ['Provide one G6 Mini Dome camera for the studio.', 'UVC-G6-Mini-Dome-W'],
  ['Supply the white G six pro dome for the studio.', 'UVC-G6-Pro-Dome-W'],
  ['Install one G6 Dome in the studio.', 'UVC-G6-DOME-W'],
  ['Add a black G6 Bullet camera at the studio.', 'UVC-G6-Bullet-B'],
  ['Quote one G5 Bullet in the studio.', 'UVC-G5-Bullet'],
  ['Install a G6 Instant in the studio.', instant],
  ['Supply one UniFi Wi-Fi camera in the studio.', instant],
  ['Install one 180-degree panoramic camera at the studio.', pano],
  ['Add a black G6 180 in the studio.', pano],
  ['Include an AI Multi Sensor 2 camera in the studio.', dual],
  ['Install one camera with two independently aimed lenses in the studio.', dual],
])('matches a requested camera through the verified catalog without a turret box · %s', (speech, sku) => {
  for (const model of ['', sku]) {
    const result = build(speech, [request('camera', [1], 'Studio', model)]);
    expect(result.skus).toEqual([sku]);
    expect(result.proof.at(-1)?.quote).toBe(speech);
  }
  expect(build(speech, [request('camera')], inventory.filter(s => s !== sku)).skus).toEqual([]);
  expect(build(speech, [request('camera')], [...inventory, sku]).skus).toEqual([]);
  expect(build(speech + ' Skip the camera.', [request('camera')]).skus).toEqual([]);
});

it('keeps a selected specialty item once while requiring the same direct evidence as a functional request', () => {
  const item = part(pano);
  const speech = 'Install one panoramic camera at the studio.';
  expect(build(speech, [], inventory, [item]).skus).toEqual([pano]);
  expect(build(speech, [request('camera')], inventory, [item]).skus).toEqual([pano]);
  expect(build('Maybe add a panoramic camera in the studio.', [], inventory, [item]).skus).toEqual([]);
  expect(build('Install a G6 Instant at the studio.', [], inventory, [item]).skus).toEqual([]);
});

it('requires a confirmed single dual-view choice and charges one physical device with both streams', () => {
  const detail = 'We could use a dual camera with a hundred and eighty degree view.';
  const accepted = 'Yes, the dual one is fine.';
  const result = build(detail + ' ' + accepted, [request('camera', [1, 2])]);
  expect(result.skus).toEqual([pano]);
  expect(result.proof.at(-1)?.quote).toBe(accepted);
  expect(networkWork(result.lines).runs).toBe(1);
  const size = sizeRetention(result.lines, inventory.map(sku => ({ sku })));
  expect(size.note).toContain('20 Mbps');
  expect(switchCapacity(result.lines).poePorts).toBe(1);
  expect(switchCapacity(result.lines).poeWatts).toBe(15);
  expect(build(detail, [request('camera')]).skus).toEqual([]);
  expect(build(detail + ' ' + accepted + " I don't know how that dual camera works.", [request('camera', [1, 2])]).skus).toEqual([pano]);
  expect(build(detail + ' ' + accepted + " We don't want the dual after all.", [request('camera', [1, 2])]).skus).toEqual([]);
  expect(build(detail + ' Maybe the dual one later.', [request('camera', [1, 2])]).skus).toEqual([]);
});

it('keeps a local-power Wi-Fi camera in recording but out of wired drops, PoE and rack sizing', () => {
  const result = build('Install two G6 Instant cameras in the studio. Include a recorder.', [
    request('camera', [1], 'Studio', '', 2), request('recorder', [2], 'Rack'),
  ]);
  expect(result.count(instant)).toBe(2);
  expect(result.skus).toContain('UACC-HDD-E-8TB');
  expect(result.questions).toContain('local USB power');
  const item = { ...part(instant), name: 'UniFi G6 Instant IP camera', category: 'IP cameras' };
  expect(networkCoverage(item)).toBeNull();
  expect(networkWork([item]).runs).toBe(0);
  expect(switchCapacity([item])).toMatchObject({ ports: 1, poePorts: 0, poeWatts: 0 });
  expect(networkCoverage(part('UVC-New-Unknown'))?.missing.length).toBeGreaterThan(0);
});

it.each([
  'We already own the G6 Instant camera in the studio.',
  'Install a G6 instant with a PoE adapter in the studio.',
  'We could install a dual camera at the studio.',
  'Install a dual camera at the studio.',
  'Install one wireless camera in the studio.',
  'Order one 180 degree camera with two independently aimed lenses in the studio.',
  'Install a G6 Dome or G6 bullet camera at the studio.',
  'Install a white G6 Bullet camera at the studio.',
  'Use our existing 180-degree camera for the studio.',
  'Install a 180-degree camera in the studio if needed.',
  'Order a Ring panoramic camera at the studio.',
  'Add a G6 Dome in the studio. Cancel that.',
])('never silently substitutes a standard turret for an unresolved camera · %s', speech => {
  expect(build(speech, [request('camera')]).skus).toEqual([]);
});

it.each([
  ['UDM Beast', 'UDM-Beast'], ['Dream Machine Pro Max', 'UDM-Pro-Max'], ['UDM Special Edition', 'UDM-SE (180W)'],
])('uses the new gateway variant, even if a drive transfer cites the old one · %s', (spoken, sku) => {
  const words = 'Include the ' + spoken + '. The drive is plugged into the UDM Pro.';
  for (const model of ['', sku]) expect(build(words, [request('router', [1, 2], 'Rack', model)]).skus).toEqual([sku]);
  expect(build(words + ' Keep the UDM Pro instead.', [request('router')]).skus).toEqual([]);
  expect(build('We already own the ' + spoken + '.', [request('router')]).skus).toEqual([]);
  expect(build('Quote the ' + spoken + ' or an alternative.', [request('router')]).skus).toEqual([]);
});

it('keeps a named gateway once when a shorter SKU also matches the spoken name', () => {
  const order = 'Add the UDM Pro Max.';
  expect(build(order, [], inventory, [part('UDM-Pro-Max')]).skus).toEqual(['UDM-Pro-Max']);
  expect(build(order, [request('router')], inventory, [part('UDM-Pro')]).skus).toEqual(['UDM-Pro-Max']);
});

it('separates a room switch from the main network order, independent of ordering or item duplication', () => {
  const local = request('switch', [1], 'Studio', edge);
  const main = request('switch', [2], 'Rack');
  const speech = 'Add one five-port PoE switch in the studio. Install a UniFi 16 port PoE switch at the rack.';
  for (const rows of [[local, main], [main, local]]) {
    const result = build(speech, rows, inventory, [part(edge)]);
    expect(result.count(edge)).toBe(1);
    expect(result.count(core)).toBe(1);
    expect(result.questions).toContain('uplink');
  }
});

it('handles a directly ordered room switch with retained equipment without adding rack equipment', () => {
  const order = 'Include a UniFi five port switch in the studio.';
  const keep = { ...request('switch', [2], 'Rack'), state: 'existing' as const };
  const result = build(order + ' The installed rack switch stays.', [request('switch'), keep]);
  expect(result.skus).toEqual([edge]);
  for (const bad of [
    'Install a UniFi five port switch in the library.',
    'Include a five port switch in the studio.',
    'Include a UniFi five port switch in the studio if necessary.',
    'Quote a UniFi Flex Mini five port switch in the studio.',
    'Install a UniFi five port switch in the studio?','The studio already has a five port UniFi switch.',
    'We might include a UniFi five port switch in the studio.', order + ' Skip the switch.',
    order + ' Cancel the five-port switch.', order + ' We supply our own five port switch.',
  ]) expect(build(bad, [request('switch')]).skus).toEqual([]);
});

it('counts explicitly allocated rooms inside a confirmed site total, independently of doorbell quantity', () => {
  const speech = 'Install three security cameras in total. Install one in the studio. Install one in the hall. Add one video doorbell at the front door.';
  const rows = [request('camera', [1], 'Whole Home', '', 3), request('camera', [1, 2], 'Studio'),
    request('camera', [1, 3], 'Hall'), request('doorbell', [4], 'Front Door')];
  const result = build(speech, rows);
  expect(result.count(camera)).toBe(3);
  expect(result.count(junction)).toBe(3);
  expect(result.count('UVC-G6-Entry')).toBe(1);
  expect(result.lines.filter(l => l.sku === camera).map(l => l.room)).toEqual(['Whole Home', 'Studio', 'Hall']);
});

it('does not count the two sensors or two independent directions as two physical units', () => {
  const result = build('Install one camera with two independently aimed lenses.', [request('camera', [1], 'Studio', '', 2)]);
  expect(result.skus).toEqual([]);
});

it('requires both a cited dual-view offer and the approval when the anchor names the proposed hardware', () => {
  const offer = 'We could fit one dual camera with a panoramic 180-degree view in the studio.';
  const agreement = 'Yes, one dual camera is fine.';
  const row = {...request('camera',[1,2,3]), anchor:'dual camera with a panoramic 180-degree view'};
  const check = (first:string,reply:string, middle='We have the wire in place.', tail='') =>
    build([first,middle,reply,tail].filter(Boolean).join(' '),[row]);
  const result = check(offer, agreement);
  expect(result.skus).toEqual([pano]);
  expect(result.proof.at(-1)?.quote).toBe(agreement);
  for(const refusal of ['Maybe one dual camera later.', 'Yes, it is fine.', 'No, skip the dual.', 'Yes, one dual only if it fits.',
    'Can we do one dual camera?','Yes, one dual camera might be fine.'])
    expect(check(offer,refusal).skus,refusal).toEqual([]);
  for(const context of ['Forget the dual camera.', 'We already own that dual camera.', 'Instead use the dual with two independent views.',
    'We may buy our own dual camera first.', 'No cameras now.', 'How about a different dual camera?'])
    expect(check(offer,agreement,context).skus,context).toEqual([]);
  for(const end of ['We will buy that dual camera ourselves.', 'No more cameras, remove the dual.', 'Never mind, skip it.'])
    expect(check(offer,agreement,undefined,end).skus,end).toEqual([]);
  for(const prefix of ['As an example, ', 'If we change the quote, ', 'Later ', 'In our old home ', 'We already have that one. '])
    expect(check(prefix+offer,agreement).skus,prefix).toEqual([]);
  expect(build(offer+' '+agreement,[{...row,cites:[1]}]).skus).toEqual([]);
  expect(build(offer+' '+agreement,[{...row,cites:[1,2],quantity:2}]).skus).toEqual([]);
});
