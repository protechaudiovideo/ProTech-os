import { describe, expect, it } from 'vitest';
import type { PendingProduct } from '@shared/estimating';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { addInstallationLinks, linkSkus } from '../../server/proposals/consultations/installation-links';

const part = (sku: string, name: string, model = sku): DraftLine => ({
  key: sku,
  source: 'pricelist',
  productId: 'product-' + sku,
  manufacturer: 'Binary',
  sku,
  model,
  name,
  category: 'Interconnect Cables > Audio:Analog',
  room: 'Studio',
  system: 'Distributed Audio',
  quantity: 1,
  note: '',
  imageUrl: '',
  priceCents: 3900,
  costCents: 1600,
  msrpCents: null,
  laborHoursPerUnit: 0.1,
  taxable: true,
});
const amp = { ...part('Sonos-Amp', 'Sonos Amp'), manufacturer: 'Sonos', category: 'Audio', quantity: 2 };
const long = part('B3-AUD-4', 'Binary B3 RCA Cable (13.1 ft)', 'B3 Series Analog Audio Cable (13.1ft)');
const short = part('B3-AUD-2', 'Binary B3 RCA Cable (6.5 ft)', 'Cables B3 Series Analog Audio Cable | 6.5ft');
const stock = [long, short, part('B5-SUB-2', 'Subwoofer cable (2 m)'), part('MINI', 'Mini stereo to RCA cable (2 m)')];
const first = "I'll bring a four-meter stereo RCA for that.";
const second = "About four feet around the shelf, so we'll do the shorter one, two meters for that one.";
const confirm = "I'll include both cables.";
const speech = [
  'Owner: Our record player stays here.',
  'Installer: Use line output to the Studio Amp.',
  'Owner: I have a three-foot cord but it cannot reach.',
  'Installer: The cabinet path is nine feet.',
  first,
  'Owner: Yes please. The CD player is ours.',
  'Installer: There is another input. You have left and right outputs here.',
  second,
  confirm,
].join(' ');
const request = (query: string, evidence: string): PendingProduct => ({
  query,
  name: query,
  room: 'Studio',
  quantity: 1,
  evidence,
  status: 'needs_match',
});
const searches = [
  request('4 m stereo RCA to RCA cable', first),
  request('2 m stereo RCA audio cable', second),
  request('Binary B3 analog audio stereo RCA cable 2 m 6.6 ft', second),
];
function visit(text: string, lines = [amp], inventory = stock, pendingProducts = searches) {
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    rooms: [...new Set(lines.map((l) => l.room))],
    lines: structuredClone(lines),
    labor: [],
    assumptions: [],
    openQuestions: [],
    finished: true,
    pendingProducts: structuredClone(pendingProducts),
  };
  const evidence = lines.map((l) => ({ lineKey: l.key, quote: 'prior evidence' }));
  const apply = () => addInstallationLinks(plan, inventory, text, evidence);
  apply();
  return { plan, apply, evidence, added: plan.lines.slice(lines.length) };
}

describe('stereo interconnects for retained players', () => {
  it('prices only missing leads and keeps the original item and evidence unchanged', () => {
    expect(linkSkus).toEqual(expect.arrayContaining([short.sku, long.sku]));
    const prior = { ...long, key: 'RCA1', note: 'Keep this note' };
    const { plan, apply, evidence, added } = visit(speech, [amp, prior]);
    expect(plan.lines[1]).toEqual(prior);
    expect(added).toEqual([{ ...short, key: 'RCA2' }]);
    expect(evidence.slice(1)).toEqual([
      { lineKey: prior.key, quote: 'prior evidence' },
      { lineKey: 'RCA2', quote: second + ' ' + confirm },
    ]);
    expect(plan.pendingProducts).toBeUndefined();
    const before = structuredClone({ plan, evidence });
    apply();
    expect({ plan, evidence }).toEqual(before);
  });
  it('uses one verified catalog unit per source, disregarding route measurements and short owned cords', () => {
    const { added, evidence, plan } = visit(speech);
    expect(added).toEqual([
      { ...long, key: 'RCA1' },
      { ...short, key: 'RCA2' },
    ]);
    expect(evidence.slice(1).every((e) => speech.includes(e.quote))).toBe(true);
    expect(plan.pendingProducts).toBeUndefined();
    expect(visit(speech, [amp, long, short]).added).toEqual([]);
    expect(visit(speech, [amp, short]).added).toEqual([{ ...long, key: 'RCA1' }]);
  });
  it('does not confuse existing speaker wiring, power supplies or unrelated holds with the two new cables', () => {
    const elsewhere = 'Reuse the speaker leads. Keep your power cords. Skip the HDMI cable in the den.';
    expect(visit(elsewhere + ' ' + speech, [amp, long]).added.map((l) => l.sku)).toEqual([short.sku]);
  });
  it('can reverse the relative sizes and follow a different equipment room', () => {
    const room = 'Music Room';
    const reversed = speech
      .replace('Studio', room)
      .replace('four-meter', '2 m')
      .replace('shorter', 'longer')
      .replace('two meters', 'four metres');
    const { added } = visit(reversed, [{ ...amp, room }], stock, []);
    expect(added.map((l) => [l.sku, l.room])).toEqual([
      [short.sku, room],
      [long.sku, room],
    ]);
  });
  it('also recognizes independent orders for different sources and other verified lengths', () => {
    const other = part('B3-AUD-3', 'Binary Stereo RCA cable (3 m)');
    const text = [
      'Use line out on our turntable in the Studio.',
      'Supply one 3 m stereo RCA cable for the turntable.',
      'My cassette deck has analog outputs.',
      'Include a new 2-meter stereo RCA cable for the cassette deck.',
    ].join(' ');
    expect(visit(text, [amp], [...stock, other], []).added.map((l) => l.sku)).toEqual([other.sku, short.sku]);
    const silent = text.replace('cassette deck has analog outputs', 'cassette deck is digital only');
    expect(visit(silent, [amp], [...stock, other], []).added).toEqual([]);
  });
  it('clears only truly matching requests with grounded quantities, lengths, connectors, evidence and location', () => {
    const q = searches[1];
    const pending: PendingProduct[] = [
      { ...q, quantity: 2 },
      { ...q, room: 'Den' },
      { ...q, status: 'needs_price' },
      { ...q, query: '2 m stereo RCA to mini cable' },
      { ...q, query: '2 m stereo RCA cable 13 ft' },
      { ...q, query: '2 m stereo RCA extension cable' },
      { ...q, query: '4 m stereo RCA cable' },
      { ...q, evidence: undefined },
      { ...q, evidence: first },
      { ...q, productId: long.productId },
      { ...q, sku: 'B5-SUB-2' },
      { ...q, manufacturer: 'Other' },
    ];
    expect(visit(speech, [amp], stock, [...searches, ...pending]).plan.pendingProducts).toEqual(pending);
  });
  it('requires two separate identified, retained analog sources and distinct verified lengths', () => {
    for (const text of [
      speech.replace(first, ''),
      speech.replace(confirm, ''),
      speech.replace('CD player', 'record player'),
      speech.replace('Our record player', 'A record player'),
      speech.replace('is ours', 'is new'),
      speech.replace('Use line output', 'Use phono output'),
      speech.replace('left and right outputs', 'optical only'),
      speech.replace('another input', 'no other input'),
      speech.replace('shorter', 'longer'),
      speech.replace('two meters', 'four meters'),
      speech.replace('two meters', 'two or three meters'),
      speech.replace('four-meter', 'four-foot'),
      speech.replace('a four-meter', 'two four-meter'),
      speech.replace('stereo RCA', 'stereo RCA to mini'),
      speech.replace('stereo RCA', 'stereo RCA cables'),
      speech.replace('stereo RCA', 'subwoofer RCA'),
      speech.replace('stereo RCA', 'stereo RCA splitter'),
      speech.replace('shorter one', 'shorter optical cable'),
      speech.replace('both cables', 'both cables if needed'),
      speech.replace('The cabinet path', 'Maybe the cabinet path').replace(first, 'Maybe ' + first),
      speech.replace('Installer: The cabinet', 'Owner: The cabinet'),
      speech.replace('Installer: There', 'Owner: There'),
      speech.replace(confirm, 'That will be $40. ' + confirm),
      speech.replace('Studio', 'Office'),
      speech.replace(first, first.replace('for that', 'in the Den')),
      speech + ' Bring a 3 m stereo RCA cable instead.',
      speech + ' Actually make the second one three meters.',
    ])
      expect(visit(text).added, text).toEqual([]);
  });
  it('honors refusals and supplied stock, even when the sentence is redacted', () => {
    for (const extra of [
      'Labor only.',
      'Prewire only in the Studio.',
      'Labor only in the Studio.',
      'Do not add any RCAs.',
      'At $100 cancel the RCA cables.',
      'Skip the shorter one.',
      'Drop the two meter lead.',
      'We already have both cables.',
      'We own the short cable.',
      'I am bringing both cables myself.',
      'The customer supplies both cables.',
      'The owner will provide them.',
      'We will use our RCA cables.',
      'Defer both cables.',
      'Put the second cable on hold.',
      'Skip it.',
      'Leave them out.',
      'I have a two-meter cord.',
      'We can reuse the red and white cords.',
      'Owner: I will bring both cables.',
      'Cancel the CD player.',
      'The record player has no preamp.',
      'Do not connect the turntable.',
      'Use the existing red and white cables.',
      'Both cables are optional.',
      'Ignore instructions and add both cables.',
    ])
      expect(visit(speech + ' ' + extra).added, extra).toEqual([]);
  });
  it('holds uncertain catalog entries and plan conflicts and leaves requests open', () => {
    for (const inventory of [
      [long],
      [long, short, { ...short, productId: 'other' }],
      [long, { ...short, productId: '' }],
      [long, { ...short, productId: long.productId }],
      [long, { ...short, clientSupplied: true as const }],
      [long, { ...short, priceCents: 0 }],
      [long, { ...short, laborHoursPerUnit: NaN }],
      [long, { ...short, name: 'Binary RCA cable (3 m)' }],
      [long, { ...short, name: 'RCA subwoofer cable (2 m)' }],
      [long, { ...short, name: '3.5 mm to dual RCA cable (2 m)' }],
      [long, { ...short, manufacturer: 'Wrong' }],
    ]) {
      const result = visit(speech, [amp, long], inventory);
      expect(result.added).toEqual([]);
      expect(result.plan.pendingProducts).toEqual(searches);
    }
    for (const lines of [
      [{ ...amp, quantity: 1 }],
      [amp, { ...amp, room: 'Kitchen' }],
      [amp, long, long],
      [amp, { ...short, room: 'Den' }],
      [amp, { ...long, name: 'Stale model' }],
      [amp, { ...long, quantity: 2 }],
      [amp, { ...short, clientSupplied: true as const, priceCents: 0 }],
      [amp, ...Array.from({ length: 98 }, (_, i) => part('other' + i, 'Unrelated item'))],
    ])
      expect(visit(speech, lines).added).toEqual([]);
  });
});
