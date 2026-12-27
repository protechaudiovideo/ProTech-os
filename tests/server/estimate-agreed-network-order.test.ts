import { expect, it } from 'vitest';
import { hardwareFor } from '@shared/network-planner';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { retentionSkus } from '../../server/proposals/consultations/retention';

const compact = hardwareFor('AN-220-SW-R-8-POE')!.aliases![0];
const stock = [compact, 'AN-220-SW-R-16-POE', 'U7-PRO-WALL', 'U7-Outdoor', 'AN-520-AP-I', 'AN-520-AP-O',
  'UPS 2U', 'WB-800-IPVM-6', 'UNVR', ...retentionSkus].map((sku): DraftLine => ({
  sku, name: sku + (sku.includes('-AP-') || sku.startsWith('U7') ? ' Access Point' : ''), model: sku, key: sku,
  manufacturer: hardwareFor(sku)?.brand ?? 'UniFi', productId: sku, source: 'pricelist', category: 'Network',
  quantity: 1, room: '', system: '', priceCents: 100, costCents: 50, msrpCents: null, laborHoursPerUnit: 1,
  note: '', imageUrl: '', taxable: true,
}));
const row = (role: Requirement['role'], room: string, cites: number[], quantity = 1): Requirement =>
  ({ role, quantity, room, cites, state: 'include', model: '' });
function estimate(lines: string[], rows: Requirement[], catalog = stock) {
  const plan: DraftPlan = { title: '', summary: '', scope: '', lines: [], rooms: [], labor: [], openQuestions: [],
    assumptions: [], finished: false };
  const proof: { lineKey: string; quote: string }[] = [];
  compileDesign(plan, rows, catalog, lines.join('\n'), proof, []);
  return { plan, skus: plan.lines.map(l => l.sku), proof: proof.map(p => p.quote) };
}

it('keeps a named radio with its surveyed room only after the buyer orders that device', () => {
  const room = 'Client: We are in the gallery.';
  const offer = 'Technician: I would install one U7 Pro Wall on this wall.';
  const answer = 'Client: Please include that access point.';
  const radio = row('ap', 'Gallery', [2, 3]);
  const read = (words: string[], r = radio) => estimate(words, [r]).skus;
  expect(read([room, offer, answer])).toEqual(['U7-PRO-WALL']);
  for (const words of [
    [room, offer, 'Client: Maybe.'], [room, offer, 'Installer: Include that radio.'],
    [room, offer, 'Owner: Include the switch.'], [room, offer, 'Only if under $200.', answer],
    [room, offer.replace('on this wall', 'in the loft'), answer], [room, offer.replace('one', 'two'), answer],
    [room, offer, answer, 'I will provide it.'], [room, offer, answer, 'Cancel the radio for $200.'],
    [room, offer, answer, 'We will buy that radio.'], [room, offer, answer, 'Use my existing access point instead.'],
  ]) expect(read(words), words.join(' ')).toEqual([]);
  expect(read([room, offer, answer], { ...radio, cites:[2] })).toEqual([]);
});

it('checks the family, indoor placement and common acceptance of two separately located radios', () => {
  const source = 'Installer: We will provide one outdoor Araknis 520 access point for the deck.';
  const place = 'The second new unit goes in the Garden Studio.';
  const detail = 'Same 520 series in the indoor version.';
  const okay = 'Owner: Agreed.';
  const first = row('outdoorAP', 'Deck', [1,4]);
  const second = row('ap', 'Garden Studio', [2,3,4]);
  const words = [source, place, detail, okay, 'The Garden Studio is climate controlled.'];
  const build = (changes: Partial<Record<number, string>> = {}, tail = '') =>
    estimate([...Object.assign([...words], changes), tail], [first, second]).skus;
  expect(build()).toEqual(['AN-520-AP-O','AN-520-AP-I']);
  for (const changes of [
    {0: 'Installer: I own an outdoor Araknis 520 access point for the deck.'},
    {1: place.replace('Garden Studio', 'bar')}, {2: detail.replace('520', '320')},
    {2: detail.replace('indoor', 'outdoor')}, {3: 'Owner: I need to think it over.'},
    {3: 'Tech: Fine.'}, {4: 'The Garden Studio is open air.'},
  ]) expect(build(changes), JSON.stringify(changes)).not.toContain('AN-520-AP-I');
  for (const tail of ['Cancel the indoor one.', 'The owner will supply the indoor unit.', 'Skip the Garden Studio access point.'])
    expect(build({}, tail), tail).not.toContain('AN-520-AP-I');
});

it('distinguishes a retained gateway from an accepted, powered switch order', () => {
  const place = 'Installer: Here we are in the library.';
  const offer = 'I would install a new Araknis 220 eight-port PoE switch here via the existing gateway.';
  const answer = 'Owner: Go ahead.';
  const sw = row('switch', 'Library', [1,2,3]);
  const run = (words: string[], r = sw, catalog = stock) => estimate(words, [r], catalog).skus;
  expect(run([place, offer, answer])).toEqual([compact]);
  for (const words of [
    [place, offer], [place, offer, 'Owner: Maybe.'], [place, offer, 'Tech: Go ahead.'],
    [place, offer.replace('a new','my existing'), answer], [place, offer.replace('here','in the gym'), answer],
    [place, offer.replace('PoE','non-PoE'), answer], [place, offer.replace('PoE','PoE++'), answer],
    [place, offer, answer, 'Please cancel that switch.'], [place, offer, answer, 'We will supply the switch for $400.'],
    [place, offer, answer, 'I already have one.'], [place, offer, answer, 'Use the 16-port switch instead.'],
  ]) expect(run(words), words.join(' ')).toEqual([]);
  expect(run([place, offer, answer], {...sw, cites:[1,2]})).toEqual([]);
  expect(run([place, offer, answer], sw, [...stock, stock[0]])).toEqual([]);
});

it('separates ordered rack backup from retained power distribution without promising runtime', () => {
  const rack = 'Owner: We have a rack in the second floor closet.';
  const request = 'Could you add the two-space UniFi rack UPS for this closet?';
  const response = 'Installer: I will provide the rack model.';
  const strip = 'We will use your power strip.';
  const rows = [{ ...row('rack', 'Second Floor Closet', [1]), state: 'existing' as const },
    row('power', 'Second Floor Closet', [2,3]), { ...row('power', 'Second Floor Closet', [4]), state:'existing' as const }];
  const build = (q = request, a = response, later = '') => estimate([rack, q, a, strip, later], rows);
  expect(build().skus).toEqual(['UPS 2U']);
  expect(build().plan.openQuestions.join(' ')).toContain('runtime');
  for (const q of [request.replace('UniFi', 'APC'), request.replace('two-space', 'two'), request.replace('rack', 'tower'),
    request.replace('this closet', 'the hall'), request.replace('the two-space', 'two two-space')])
    expect(build(q).skus, q).toEqual([]);
  for (const reply of ['Installer: Maybe.', 'Owner: We will provide the rack model.', 'Tech: I can check.'])
    expect(build(request, reply).skus, reply).toEqual([]);
  for (const change of ['Remove the UPS.', 'We are supplying our own battery backup.', 'Skip the rack version.'])
    expect(build(request, response, change).skus, change).toEqual([]);
});

it('records the approved per-disk quantity while leaving array and camera retention open', () => {
  const host = 'Manager: In the archive I want the original four-bay UniFi video recorder.';
  const product = 'Tech: The standard UNVR.';
  const pair = 'We will provide the recorder and mirror two Ubiquiti enterprise disks.';
  const choice = 'Eight terabytes each or sixteen terabytes apiece?';
  const answer = 'Manager: Eight apiece.';
  const rows = [row('recorder', 'Archive', [1,2,3]), row('drive', 'Archive', [3,4,5], 2)];
  const build = (changes: Partial<Record<number, string>> = {}, tail = '', catalog = stock) =>
    estimate([...Object.assign([host,product,pair,choice,answer], changes), tail], rows, catalog);
  const result = build();
  expect(result.plan.lines).toContainEqual(expect.objectContaining({sku:'UACC-HDD-E-8TB', quantity:2, laborHoursPerUnit:0}));
  expect(result.plan.openQuestions.join(' ')).toMatch(/retention/);
  expect(result.proof).toContain(pair);
  expect(build({4:'Manager: Sixteen each.'}).skus).toContain('UACC-HDD-E-16TB');
  for (const changes of [
    {0:host.replace('four-bay','two-bay')}, {1:product.replace('UNVR','UNVR Pro')},
    {1:product.replace('Tech:', 'Customer:')}, {2:pair.replace('two','three')},
    {3:choice.replace('each', 'combined')}, {4:'Manager: Eight total.'},
    {4:'Installer: Eight apiece.'}, {4:'Manager: Twenty-four each.'},
  ]) expect(build(changes).skus.join(' '), JSON.stringify(changes)).not.toContain('HDD');
  for (const tail of ['I will buy them.', 'Only one.', 'Skip the drives for $700.', 'They are included.',
    'Use 16 TB instead.', 'We own those disks.', 'The recorder comes with two disks.', 'Change it to three.'])
    expect(build({},tail).skus.join(' '), tail).not.toContain('HDD');
  const sku = 'UACC-HDD-E-8TB';
  expect(build({},'',stock.filter(l => l.sku !== sku)).skus).not.toContain(sku);
  expect(build({},'',[...stock, stock.find(l => l.sku === sku)!]).skus).not.toContain(sku);
});
