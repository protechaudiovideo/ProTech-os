import { expect, it } from 'vitest';
import { verifySpecialtyMatches, type EstimateOptions, type EstimatePass } from '../../server/proposals/consultations/estimate-ai';

const stock = (name: string, model: string, unit = 'Each') => ({
  id: model, manufacturer: name.split(' ')[0], name, model, sku: model, category: 'Equipment', unit,
});
const player = stock('Harbor Streamer', 'HS8');
const mount = stock('Aspen Arc Ceiling Mount', 'ACM5');

async function read(product: typeof player, speech: string[], cites: number[], quantity = 2, rooms = ['Workshop']) {
  const { unit, ...p } = product;
  const rows = [{ ...p, unit, supplier: 'Test', priceCents: 15000, costCents: 7000, labor: 0.5, image: '',
    coreImage: null, active: true, discontinued: false, pricingStatus: 'verified', taxable: true }];
  const db = { execute: async () => ({ rows }), select: () => ({ from: async () => [] }) };
  const opts = { db, transcript: speech.join('\n'), standards: {}, apiKey: '', rulesText: '',
    signal: new AbortController().signal, onUsage: async () => { throw new Error('Offline only'); } } as unknown as EstimateOptions;
  const prior: EstimatePass = { plan: { title: 'Sample', summary: 'Sample', scope: 'Sample', assumptions: [],
    lines: [], rooms: [], openQuestions: [], labor: [], finished: false }, evidence: [], searches: [] };
  const items = rooms.map(room => ({ productId: p.id, quantity, room, citations: cites.map(n => '[' + n + ']'),
    basis: 'requested' as const, system: 'Media', reason: '' }));
  const r = await verifySpecialtyMatches(opts, prior, [{ ...p, preferredFor: [] }], items);
  return r.plan.lines.map(l => [l.name, l.quantity, l.room, r.evidence.find(e => e.lineKey === l.key)?.quote]);
}

const supply = 'Please provide both of them, one new Harbor Streamer for each listening zone.';
const destination = 'Both will go in the Workshop.';
it('counts a shared order once at the equipment location, preserving the instruction', async () => {
  const lines = ['The Harbor Streamer already serves the office.', 'Keep that one.', supply, destination];
  expect(await read(player, lines, [4, 3])).toEqual([[player.name, 2, 'Workshop', supply]]);
  const order = 'I want you to order both, one Aspen Arc Ceiling Mount per screen.';
  expect(await read(mount, [order, 'Both will be installed on the Workshop ceiling.'], [1, 2]))
    .toEqual([[mount.name, 2, 'Workshop', order]]);
});

it('does not distribute a shared total twice, invoice partial units, or infer packaging', async () => {
  const lines = [supply, destination];
  for (const n of [1, 3]) expect(await read(player, lines, [1, 2], n)).toEqual([]);
  expect(await read(player, lines, [1, 2], 2, ['Workshop', 'Library'])).toEqual([]);
  expect(await read({ ...player, unit: 'Pair' }, lines, [1, 2])).toEqual([]);
  expect(await read(player, lines, [1])).toEqual([]);
});

it.each([
  supply.replace('provide', 'connect'), supply.replace('Please provide', 'I will buy'),
  supply.replace('Streamer', 'Streamer Plus'), supply.replace('Streamer', 'Streamer bracket'),
  supply.replace('new', 'existing'), supply.replace('Please', 'Maybe'), supply.replace('zone.', 'zone if needed.'),
  supply.replace('Please provide', 'Consultant: I need you to provide'),
  'Use one Harbor Streamer to serve both listening zones.',
  'Provide both cables, one for each Harbor Streamer.',
])('does not infer sales from context or another product — %s', async text => {
  expect(await read(player, [text, destination], [1, 2])).toEqual([]);
});

it('requires a matching destination and checks uncited changes', async () => {
  for (const change of ['The contractor will supply all the streamers.', 'Cancel the streamers for the Workshop.'])
    expect(await read(player,[supply, destination, 'Finish this room first.', change],[1,2])).toEqual([]);
  for (const where of ['Both will go in the North Workshop.', 'Both might go in the Workshop.', 'We own both in the Workshop.'])
    expect(await read(player, [supply, where], [1, 2])).toEqual([]);
  for (const change of ['Cancel that.', 'We already have both.', 'Only if those fit.', 'Make it one instead.', 'One is mine.', 'I will supply one.']) {
    expect(await read(player, [supply, destination, change], [1, 2])).toEqual([]);
    expect(await read(player, [supply, change, destination], [1, 3])).toEqual([]);
  }
});

const shortage = 'We opened the package and there is no ceiling mount in it.';
const order = 'Installer: I supply one projector for the Workshop and two Arc ceiling mounts for that room.';
const yes = 'Customer: Yes.';
it('distinguishes package contents from a separately confirmed purchase', async () => {
  expect(await read(mount, [shortage, order, yes], [2, 3, 1])).toEqual([[mount.name, 2, 'Workshop', order]]);
  const buy = 'Order two Aspen Arc ceiling mounts in the Workshop.';
  expect(await read(mount, ['There are no ceiling mounts in the box.', buy], [1, 2]))
    .toEqual([[mount.name, 2, 'Workshop', buy]]);
});

it('never authorizes a sale from a shortage or borrows the count of another component', async () => {
  expect(await read(mount, [shortage], [1], 1)).toEqual([]);
  for (const change of [
    order.replace('Installer', 'Owner'), order.replace('Workshop', 'Office'), order.replace('supply', 'might supply'),
    order.replace('Arc', 'Basic'), order.replace('two Arc', 'one Arc').replace('one projector', 'two projectors'),
  ]) expect(await read(mount, [shortage, change, yes], [1, 2, 3])).toEqual([]);
  for (const change of ['Skip the ceiling mounts.', 'No ceiling mount in the quote.', 'The owner will supply the mounts.'])
    expect(await read(mount, [shortage, order, yes, change], [1, 2, 3, 4]), change).toEqual([]);
});

it('uses only the adjacent acceptance of an installer supply offer, even when the same reply recurs', async () => {
  const lead = [yes, shortage, order, 'You supply the other projector.'];
  expect(await read(mount, [...lead, yes], [3, 5, 2])).toEqual([[mount.name, 2, 'Workshop', order]]);
  expect(await read(mount, lead, [3, 1, 2])).toEqual([]);
  expect(await read(mount, [shortage, order, 'If the budget permits.', yes], [1, 2, 4])).toEqual([]);
  expect(await read(mount, [shortage, order, 'Installer: Yes.'], [1, 2, 3])).toEqual([]);
});

it('does not turn a different decision or competing assignment into approval of an accessory', async () => {
  for (const other of ['You supply the other mount.', 'We could get a different one.', 'Do you want to move the projector?'])
    expect(await read(mount, [shortage, order, other, yes], [1, 2, 4])).toEqual([]);
  expect(await read(mount, [shortage, order, yes], [1, 2, 3], 2, ['Workshop', 'Hall'])).toEqual([]);
});

it('does not ignore a cited ownership or cancellation when a separate count can be verified', async () => {
  for (const prior of ['I own both Harbor Streamers.', 'Do not buy the streamers.'])
    expect(await read(player, [prior, supply, destination], [1, 2, 3])).toEqual([]);
  expect(await read(mount, [shortage, 'I already own the ceiling mounts.', order, yes], [1, 2, 3, 4])).toEqual([]);
});

it('binds the selected product, amount and destination instead of borrowing a different count', async () => {
  for (const quote of [
    'Please order two speakers and one Harbor Streamer for the Workshop.',
    'Please order a Harbor Streamer for the Workshop and six speakers for the Office.',
    'Add a Harbor Streamer for the Workshop, plus four mounts and three amplifiers.',
  ]) {
    expect(await read(player, [quote],[1],1),quote).toHaveLength(1);
    for (const n of [2,3,4,6]) expect(await read(player,[quote],[1],n), quote).toEqual([]);
  }
  const both = 'Please supply two Harbor Streamers for the Library and one Harbor Streamer for the Workshop.';
  expect(await read(player,[both],[1],2)).toEqual([]);
  expect(await read(player,[both],[1],2,['Library'])).toHaveLength(1);
  expect(await read(player,[both],[1],1)).toHaveLength(1);
  expect(await read(player,['Supply two Harbor Streamers for the Library.'],[1])).toEqual([]);
  expect(await read(player,['Supply two Harbor Streamer mounting brackets for the Workshop.'],[1])).toEqual([]);
  expect(await read(player,['Please install two HS8 units and one amplifier in the Workshop.'],[1],1)).toEqual([]);
});

it('does not charge for related products, inventory, future work or equipment withdrawn after the citation',async()=>{
  const sale = 'Please supply two Harbor Streamers in the Workshop.';
  for (const quote of [
    'Please order two Harbor Amplifiers in the Workshop.',
    'Please order two cables for a Harbor Streamer in the Workshop.',
    'There are two Harbor Streamers in the Workshop.',
    'We have two Harbor Streamers in the Workshop.',
    'The contractor will supply two Harbor Streamers in the Workshop.',
    'Next year, order two Harbor Streamers in the Workshop.',
    'Order two Harbor Streamer Max units for the Workshop.',
  ]) expect(await read(player,[quote],[1]),quote).toEqual([]);
  for (const change of [
    'Only one please.', 'The customer will supply one.', 'At $199, cancel both streamers.', 'Cancel them.',
    'We love the room. We will supply all the streamers.',
  ]) expect(await read(player,[sale,change],[1]),change).toEqual([]);
  expect(await read(player,[sale,'The electrician will supply the speakers.'],[1])).toHaveLength(1);
});

it('checks each part of a multi-room request against its own requested count, in either order',async()=>{
  const rooms=['one Harbor Streamer in the Workshop','two Harbor Streamers in the Studio'];
  for(const clauses of [rooms,[...rooms].reverse()]){
    const text='Order '+clauses.join(' and ')+'.';
    for (const [room,n] of [['Workshop',1],['Studio',2]] as const) {
      expect(await read(player,[text],[1],n,[room])).toHaveLength(1);
      expect(await read(player,[text],[1],3-n,[room])).toEqual([]);
    }
  }
});
