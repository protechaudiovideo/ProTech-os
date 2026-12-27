import { expect, it } from 'vitest';
import { verifySpecialtyMatches, type EstimateOptions, type EstimatePass } from '../../server/proposals/consultations/estimate-ai';

const bridge = { name: 'Horizon Relay X-85', model: 'Relay X-85' };
const beacon = { name: 'Horizon Safety Beacon', model: 'Safety Beacon' };
type Stock = typeof bridge & { unit?: string };
async function read(stock: Stock, speech: string[], quantity: number, ...requests: [string,number[]][]) {
  const { unit = 'Each', ...label } = stock;
  const product = { ...label, id: 'p', manufacturer: 'Horizon', sku: 'HX200', category: 'Equipment' };
  const rows = [{ ...product, unit, supplier: 'Test', priceCents: 10000, costCents: 6000, labor: 0, image: '',
    coreImage: null, active: true, discontinued: false, pricingStatus: 'verified', taxable: true }];
  const db = { execute: async () => ({ rows }), select: () => ({ from: async () => [] }) };
  const opts = { db, transcript: speech.join('\n'), standards: {}, apiKey: '', rulesText: '',
    signal: new AbortController().signal, onUsage: async () => { throw new Error('Offline only'); } } as unknown as EstimateOptions;
  const prior: EstimatePass = { plan: { title: 'Sample', summary: 'Sample', scope: 'Sample', assumptions: [],
    lines: [], rooms: [], openQuestions: [], labor: [], finished: false }, evidence: [], searches: [] };
  const items = requests.map(([room, cites]) => ({ productId: product.id, quantity, room,
    citations: cites.map(n => '[' + n + ']'), basis: 'requested' as const, system: 'Signal', reason: '' }));
  const result = await verifySpecialtyMatches(opts, prior, [{ ...product, unit:stock.unit, preferredFor: [] }], items);
  return result.plan.lines.map(line => [line.room, line.quantity, result.evidence.find(e => e.lineKey === line.key)?.quote]);
}

it('keeps the same model when a shared order abbreviates its code, with one unit per stated room', async () => {
  const order = 'One X-85 above each desk.';
  const speech = ['This is the Library and that is the Workshop.', 'The Library needs a Relay X-85.', 'Please equip both rooms.', order];
  const lines = (s: string[], room = 'Workshop', quantity = 1) => read(bridge, s, quantity, ['Library', [1,2,3,4]], [room,[1,3,4]]);
  expect(await lines(speech)).toContainEqual(['Workshop', 1, order]);
  for (const text of ['One X-850 above each desk.', 'One X-85 Max above each desk.', 'One X-85 bracket above each desk.',
    'Reuse one X-85 above each desk.', 'Maybe one X-85 above each desk.', 'One X-85 to cover both desks.']) {
    expect((await lines([...speech.slice(0,3), text])).some(l => l[0] === 'Workshop'), text).toBe(false);
  }
  expect((await lines([speech[0], 'The Library uses a Relay X-81.', ...speech.slice(2)])).some(l => l[0] === 'Workshop')).toBe(false);
  expect((await lines(speech, 'Pantry')).some(l => l[0] === 'Pantry')).toBe(false);
  expect((await lines(speech, 'Workshop', 2)).some(l => l[0] === 'Workshop')).toBe(false);
  expect((await lines([...speech, 'Cancel both relays.'])).some(l => l[0] === 'Workshop')).toBe(false);
});

it('a negative explanation does not erase the separate order or authorize the failed product', async () => {
  const order = 'put one Horizon Safety Beacon in the Loft.';
  const cause = "The old buzzer won't work once they disconnect it, so ";
  const lines = (text: string, n=1) => read(beacon,[text],n,['Loft',[1]]);
  expect(await lines(cause + order)).toEqual([['Loft',1,order]]);
  expect(await read(beacon, [cause + order, 'Get another one for the Library.'], 1, ['Loft',[2,1]]))
    .toEqual([['Loft',1,order]]);
  for (const text of [cause + 'do not ' + order, cause + order.replace('.', ' if needed.'),
      cause + order.replace('one','our existing'), "The Horizon Safety Beacon won't work, so put a lamp in the Loft."])
    expect(await lines(text), text).toEqual([]);
  expect(await lines(cause + order, 2)).toEqual([]);
  expect(await lines(cause + order.replace('one','two wireless').replace('Beacon','Beacons'), 1)).toEqual([]);
  expect(await lines(cause + order.replace('.', ' unless the quote changes.'))).toEqual([]);
});

it('counts an additional placement approved by the other speaker, with independent ownership and withdrawal checks', async () => {
  const proposal = 'Installer: One Horizon Safety Beacon above the table?';
  const yes = 'Customer: Right, and another beside the window in the Loft.';
  const lines = (speech: string[], n=2) => read(beacon,speech,n,['Loft',[2,1]]);
  expect(await lines([proposal,yes])).toEqual([['Loft',2,proposal]]);
  for(const reply of [yes.replace('Customer','Installer'), yes.replace('another','another light'),
    yes.replace('Loft','Office'), yes.replace('Right','Maybe'), yes.replace('.', ' if it fits.')])
    expect(await lines([proposal,reply]),reply).toEqual([]);
  expect(await lines([proposal,yes,'If you heard anything about a projector, forget that.'])).toHaveLength(1);
  expect(await lines([proposal,yes,'I will supply one ladder.'])).toHaveLength(1);
  expect(await lines([proposal.replace('above the table','in the Office'),yes])).toEqual([]);
  for (const change of ['I will supply one.', "We'll supply one.", 'Use mine instead.', 'We own both.',
    'Cancel both beacons.', 'Actually, only one please.', 'Only if they fit.'])
    expect(await lines([proposal,yes,change]),change).toEqual([]);
  expect(await lines([proposal, yes], 1)).toEqual([]);
  expect(await lines([proposal, yes], 3)).toEqual([]);
  expect(await read({...beacon, unit:'Pair'},[proposal,yes],2,['Loft',[1,2]])).toEqual([]);
  expect(await read(beacon,[proposal,yes],2,['Loft',[1,2]],['Office',[1,2]])).toEqual([]);
});

it('counts both only for the named item when an each placement and a purchase agree', async () => {
  const offer = 'Installer: A Safety Beacon at each entrance.';
  const speech = [offer, 'We can mount those on the ceiling or leave them on stands.', 'Customer: Mount both of them on the ceiling.',
    'Customer: I want the new beacons from you.'];
  const lines = (s: string[],n=2) => read(beacon,s,n,['Loft',[1,3,4]]);
  expect(await lines(speech)).toEqual([['Loft',2,offer]]);
  for(const altered of [speech[3].replace('beacons','stands'), speech[3].replace('Customer','Installer'), 'I already own the beacons.', 'I want the beacons from you later.'])
    expect(await lines([...speech.slice(0,3),altered]),altered).toEqual([]);
  expect(await lines([offer,'We can use two more lights.',...speech.slice(2)])).toEqual([]);
  expect(await lines([offer, speech[1], 'Customer: Mount both stands.', speech[3]])).toEqual([]);
  expect(await lines([...speech, 'Cancel all the beacons.'])).toEqual([]);
  expect(await lines(speech,1)).toEqual([]);
  expect(await read(beacon,[offer, 'Customer: Order both please.'], 2, ['Loft',[1,2]])).toEqual([['Loft',2,offer]]);
  expect(await read(beacon,[offer, 'Customer: Order both stands.'], 2, ['Loft',[1,2]])).toEqual([]);
});

it('keeps the price when the next instruction places it on existing furniture or names a different accessory', async () => {
  const order = 'Please supply one Horizon Safety Beacon in the Loft.';
  for (const after of ['Put it on the existing shelf.', 'Add one shelf for it in the existing rack.',
    'We might get a new display if my team approves it.']) {
    expect(await read(beacon,[order,after],1,['Loft',[1]]), after).toEqual([['Loft',1,order]]);
  }
  for (const after of ["I'll supply it.", 'Use mine instead.', 'We own it.'])
    expect(await read(beacon,[order,after],1,['Loft',[1]]), after).toEqual([]);
});

it('lets a complete room order override one placement only when the whole layout agrees', async () => {
  const order = 'I need six Horizon Safety Beacons for the Loft.';
  const locations = 'Installer: Two over the stairs and two on each side of the railing.';
  const check = (speech:string[]) => read({...beacon,unit:'Each'}, speech, 2, ['Loft',[1,speech.length]]);
  for (const pair of [
    [order,locations], [locations,order],
    ['Two above the window, then four by the table.',order],
  ]) expect(await check(pair),pair.join(' ')).toEqual([['Loft',6,order]]);
  for (const layout of [
    'Two by the door and two above the steps.', 'Two above the door and four on each wall.',
    'Two at the door and four on the wall if needed.', 'Two at the door and four by the old ones?',
    'Two over the door and four by the table already owned.',
  ]) expect(await check([order,layout]),layout).toEqual([]);
  expect(await check([order,'Hold off until Friday.',locations])).toEqual([]);
});

it('a matching quantity limit confirms an explicit order, but never sets a different count', async () => {
  const order = 'Customer: Add two Horizon Safety Beacons for the Loft.';
  const check = (...words:string[]) => read(beacon,[order,...words],2,['Loft',[1,2]]);
  for (const reply of ['Customer: Just two.', 'Only 2, please.'])
    expect(await check(reply)).toEqual([['Loft',2,order]]);
  for (const reply of ['Customer: Just one.', 'Only three.', 'Just one of those.', 'Just two for now.'])
    expect(await check(reply),reply).toEqual([]);
  expect(await check('Just two.', 'No.')).toEqual([]);
  expect(await check('Just two.', 'Change the quantity to four.')).toEqual([]);
  expect(await check('Just two.', 'Cancel all beacons.')).toEqual([]);
});

it('does not split a fractional measurement into a new location and still checks a real destination', async () => {
  const part={name:'Horizon Reference Optical Lead (2.5 m)',model:'Reference Optical Lead'};
  const order=(s:string,room='Music Room',n=1)=>read(part,[s],n,[room,[1]]);
  for(const size of ['two and a half meters','two and one half metres','2.5 meters']) {
    const sentence='Supply one Horizon Reference Optical Lead in the '+size+' size for the player.';
    expect(await order(sentence),size).toHaveLength(1);
    expect(await order(sentence,'Music Room',2)).toHaveLength(0);
  }
  const rooms='Supply one Horizon Reference Optical Lead in the Den and one in the Workshop.';
  expect(await order(rooms,'Patio')).toHaveLength(0);
  expect(await order('Supply one Horizon Reference Optical Lead for the Office.','Gallery')).toHaveLength(0);
});

it('counts the later model with its finish and room without moving a shop example onto the bill', async () => {
  const example='We heard a black Horizon Stream Duo at the showroom.';
  const choice='I want you to order one black Stream Duo for the Den.';
  const sound={name:'Horizon Stream Duo (Black)',model:'Stream Duo - Black'};
  const orders=(s:string,room='Den',n=1,p=sound)=>read(p,[example,s],n,[room,[1,2]]);
  expect(await orders(choice)).toHaveLength(1);
  expect(await orders(choice,'Study')).toHaveLength(0);
  expect(await orders(choice,'Den',2)).toHaveLength(0);
  expect(await orders(choice.replace('black','white'))).toHaveLength(0);
  expect(await orders(choice.replace('Stream Duo','Stream Duo Max'))).toHaveLength(0);
  expect(await orders(choice.replace('order','consider buying'))).toHaveLength(0);
  expect(await orders(choice.replace('order','reuse'))).toHaveLength(0);
  expect(await orders(choice.replace('for the Den','bracket for the Den'))).toHaveLength(0);
  expect(await orders(choice.replace('order one','order two'))).toHaveLength(0);
});
