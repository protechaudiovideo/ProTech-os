import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { retentionSkus } from '../../server/proposals/consultations/retention';

const stock: DraftLine[] = ['UNVR', 'UVC-G6-Turret-W', 'UACC-Camera-JB-W', ...retentionSkus].map(sku => ({
  key: sku, sku, name: sku, productId: sku, model: sku, manufacturer: 'UniFi', category: '', room: '', system: '',
  source: 'pricelist', quantity: 1, priceCents: 100, costCents: 50, msrpCents: null, taxable: true,
  imageUrl: '', note: '', laborHoursPerUnit: 1,
}));
const host = 'Supply one new four-bay UNVR.';
const order = 'Order two 16 TB hard drives for that recorder.';
function assemble(options: {
  host?: string; order?: string; later?: string; disk?: Partial<Requirement>; extra?: Requirement[];
  stock?: DraftLine[]; cameras?: number; installed?: DraftLine[]; initial?: DraftLine[];
} = {}) {
  const plan: DraftPlan = { title: '', summary: '', scope: '', lines: options.initial ?? [], rooms: [], labor: [],
    openQuestions: [], assumptions: [], finished: false };
  const cameras = options.cameras ?? 3;
  const text = ['This is the utility closet.', options.host ?? host, options.order ?? order, options.later,
    cameras && 'Install ' + cameras + ' cameras at the gate.'].filter(Boolean).join(' ');
  const disk: Requirement = { role: 'drive', room: 'Utility Closet', quantity: 2, model: '', state: 'include', cites: [1,3] };
  const reqs: Requirement[] = [
    { ...disk, role: 'recorder', quantity: 1, model: 'UNVR', cites: [1,2] },
    { ...disk, ...options.disk }, ...options.extra ?? [],
  ];
  if (cameras) reqs.push({ ...disk, role: 'camera', quantity: cameras, room: 'Gate', cites: [text.split('. ').length] });
  const evidence: {lineKey: string; quote: string}[] = [];
  compileDesign(plan, reqs, options.stock ?? stock, text, evidence, [], undefined, options.installed);
  const items = plan.lines.filter(l => !l.clientSupplied && retentionSkus.includes(l.sku));
  return { items, proof: evidence.find(e => e.lineKey === items[0]?.key)?.quote, result: plan.assumptions };
}

it('prices a separate quantity of identical drives without assuming usable array size, RAID or extra labor', () => {
  for (const [phrase, quantity, size] of [
    [order, 2, 16],
    ['Order two 8 TB drives for the UNVR in the utility closet.', 2, 8],
    ['Provide two WD Purple Pro 10 TB drives.', 2, 10],
    ['Please add two hard drives at 8 TB each.', 2, 8],
    ['Speaker 2: Add three 16 TB drives.', 3, 16],
    ['Start with three of Ubiquiti’s eight terabyte Enterprise hard drives.', 3, 8],
    ['Include four 24TB disks.', 4, 24],
  ] as const) {
    const { items, proof, result } = assemble({ order: phrase, disk: { quantity } });
    const sku = size === 10 ? '10TB WD Purple Pro Surveillance Internal Hard Drive HDD' : 'UACC-HDD-E-' + size + 'TB';
    expect(items, phrase).toMatchObject([{ sku, quantity, room: 'Utility Closet', laborHoursPerUnit: 0 }]);
    expect(proof).toBe(phrase.replace(/^Speaker 2: /, ''));
    expect(JSON.stringify(result)).not.toMatch(/no redundancy|provisional storage|RAID/i);
  }
});

it('requires agreement on count, individual size, order, equipment room and new original host', () => {
  for (const o of [
    ...[1,3,null].map(quantity => ({ disk: { quantity } })),
    { disk: { room: 'Gate' } }, { disk: { model: 'UACC-HDD-E-8TB' } },
    { disk: { cites: [3] } }, { disk: { quantity: 5 }, order: 'Add five 16 TB disks.' },
    ...['Supply a two bay UNVR.', 'Order a four-bay UNVR with one slot available.', 'Supply two four bay UNVR units.', 'Supply a four-bay UNVR Pro.', 'Supply a four-bay UNVR with two bays occupied.', 'Supply a four-bay UNVR with only one empty bay.',
      'Use my four-bay UNVR.', 'Supply a UNVR.'].map(host => ({host})),
    ...['Order two disks totaling 16 TB.', 'Add two 16 TB drives combined.', 'Add two 16 TB drives for the NAS.', 'Add two 16 TB drives in the garage.',
      'Supply two 16 TB drives if the budget permits.', 'Order two 16 TB hard drives or four 8 TB disks.',
      'Consider two 16 TB drives.', 'Order two 16 TB drives in case we need them.', 'Include two UniFi 10 TB drives.', 'Add two 12 TB drives.'].map(order => ({order})),
  ]) expect(assemble(o).items, JSON.stringify(o)).toEqual([]);
});

it('refuses revised, withdrawn, included, occupied, conditional and customer purchases even outside the citations', () => {
  for (const later of [
    'Never mind.', 'Only one please.', 'The owner will supply one.', 'Scratch them.', 'Skip the drives for $900.', 'I will provide them.', 'We already own both drives.',
    'They come with it.', 'They go in the closet. Actually, make that three.', 'That is the total capacity.', 'They go in the closet. Cancel those drives.', 'They are included.', 'This is the closet. We already bought them.', 'They go in the NAS.', 'Only if the price works.', 'Actually make that three.',
    'Use 24 TB instead.', 'Set them up in RAID5.', 'Only one bay is free.', 'Those are for a different recorder.',
    'We have two more drives in the office.', 'Set up a mirror.', 'I changed my mind.',
  ]) expect(assemble({ later }).items, later).toEqual([]);
});

it('preserves inventory, host, ownership and conservative camera checks', () => {
  const part = stock.find(l => l.sku === 'UACC-HDD-E-16TB')!;
  const placed = { ...part, room: 'Utility Closet' };
  for (const o of [
    { cameras: 0 }, { cameras: 19 }, { later: 'Record video continuously.' },
    { stock: [{ ...stock[0], name: 'UNVR Pro, 7 drive bays' }, ...stock.slice(1)] },
    { stock: stock.filter(l => l !== part) }, { stock: [...stock, part] },
    { stock: [{ ...stock[0], name: 'UNVR with 16 TB HDD included' }, ...stock.slice(1)] },
    { installed: [placed] },
    { initial: [{ ...placed, clientSupplied: true as const, priceCents: 0 }] },
  ]) expect(assemble(o).items, JSON.stringify(o)).toEqual([]);
  expect(assemble({ initial: [placed] }).items).toEqual([expect.objectContaining({quantity: 2})]);
});
