import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';

const stock = [
  'UVC-G6-Dome-B', 'UVC-G6-DOME-W', 'UVC-G6-Pro-Dome-B', 'UVC-G6-Bullet-W', 'UVC-G6-Mini-Dome-W',
  'UVC-G6-Turret-W', 'UACC-Camera-JB-W', 'U7-Outdoor', 'U7-Pro-Outdoor-US', 'U7-Pro-Wall', 'U7-Pro-Max',
  'UNVR', 'UACC-HDD-E-8TB', 'UACC-HDD-E-24TB',
].map((sku): DraftLine => ({
  key: sku, productId: sku, sku, name: sku.replace(/-B$/, ' Black').replace(/-W$/, ' White'), model: sku,
  manufacturer: 'UniFi', source: 'pricelist', category: sku.startsWith('U7') ? 'Access Points' : 'Surveillance',
  room: '', system: '', note: '', imageUrl: '', taxable: true, laborHoursPerUnit: 1,
  priceCents: 10000, costCents: 6000, msrpCents: null, quantity: 1,
}));
const row = (role: Requirement['role'], quantity: number, cites: number[], room = 'Workshop'): Requirement =>
  ({ role, room, quantity, cites, state: 'include', model: '' });

function estimate(speech: string[], rows: Requirement[], catalog = stock) {
  const draft: DraftPlan = {
    title: '', summary: '', scope: '', lines: [], rooms: [], labor: [], openQuestions: [], assumptions: [], finished: false,
  };
  const proof: { lineKey: string; quote: string }[] = [];
  compileDesign(draft, rows, catalog, speech.join(' '), proof, []);
  return draft.lines.map(l => [l.sku, l.quantity, l.room, proof.find(p => p.lineKey === l.key)?.quote]);
}

it('binds a counted model and finish to the current site and keeps a different site withdrawal separate', () => {
  const start = 'We are in the workshop.';
  const order = 'Please give us three of the standard black UniFi G6 Domes, one above each bench here.';
  const camera = row('camera', 3, [1, 2]);
  const exclusion = { ...row('camera', 1, [3, 4], 'Patio'), state: 'exclude' as const };
  const speech = [start, order, 'We are on the patio.', 'No camera out there.'];
  for (const model of ['', 'UniFi G6 Dome Black', 'UVC-G6-Dome-B']) {
    expect(estimate(speech, [{ ...camera, model }, exclusion])).toEqual([['UVC-G6-Dome-B', 3, 'Workshop', order]]);
  }
  for (const change of ['We are buying those.', 'Skip the cameras.', 'Make it two.', 'Cancel all cameras for $900.'])
    expect(estimate([start, order, change], [camera]), change).toEqual([]);
  for (const different of [{ room: 'Hall' }, { quantity: 1 }, { quantity: 2 }, { model: 'UVC-G6-Pro-Dome-B' }])
    expect(estimate(speech, [{ ...camera, ...different }])).toEqual([]);
  for (const other of ['Please give us three black G6 Dome mounts here.', 'Please give us three of our black G6 Domes.',
    'Give us three black G6 Domes in the garden.', 'Give us three black G6 Domes here if the cable works.'])
    expect(estimate([start, other], [camera]), other).toEqual([]);
});

it('recognizes a placed item continuing a purchase list but never an isolated inventory statement', () => {
  const order = 'A single white G6 Bullet above the windows.';
  const camera = row('camera', 1, [1, 3]);
  const lines = ['This is the workshop.', 'I want a new monitor in the workshop.', order];
  expect(estimate(lines, [camera])).toEqual([['UVC-G6-Bullet-W', 1, 'Workshop', order]]);
  for (const prior of ['We own a monitor in the workshop.', 'I want a monitor in the garage.', 'Should we add a monitor in the workshop?',
    'I want a monitor in the workshop. The budget is private.', 'I want a monitor in the workshop. Installer:'])
    expect(estimate([lines[0], prior, order], [camera]), prior).toEqual([]);
  for (const tail of ['We supplied it.', 'Scratch that.', 'We already bought the bullet camera.', 'Change that to black.'])
    expect(estimate([...lines, tail], [camera]), tail).toEqual([]);
  expect(estimate([order], [row('camera', 1, [1])])).toEqual([]);
});

it('matches each named access point to its own counted placement, preserving a rejected sibling variant', () => {
  const item = 'Use the U7 Pro Wall access point, not the Pro Max.';
  const count = 'Two of those in the workshop.';
  const radio = row('ap', 2, [1, 2]);
  for (const selection of [item, 'Use the U7 Pro Wall access point.', 'Order the U7 Pro Wall.'])
    expect(estimate([selection, count], [radio])).toEqual([['U7-Pro-Wall', 2, 'Workshop', selection]]);
  for (const independent of ['We own the access points in the den.', 'We already have a U7 Pro Max in the gym.'])
    expect(estimate([item, count, independent], [radio])).toEqual([['U7-Pro-Wall', 2, 'Workshop', item]]);
  const local = 'Install the U7 Pro Wall access point in the workshop.';
  expect(estimate([local], [row('ap', 1, [1])])).toEqual([['U7-Pro-Wall', 1, 'Workshop', local]]);
  const many = 'Install two U7 Pro Wall access points in the workshop.';
  expect(estimate([many], [row('ap', 2, [1])])).toEqual([['U7-Pro-Wall', 2, 'Workshop', many]]);
  const compound = 'We are finishing the pool and need Wi-Fi, but add one UniFi U7 Outdoor for coverage there.';
  expect(estimate([compound], [row('outdoorAP', 1, [1], 'Pool')])).toEqual([['U7-Outdoor', 1, 'Pool', compound]]);
  const outdoor = 'Use that for the standard U7 Outdoor access point, not the Pro Outdoor.';
  const here = 'One on the terrace.';
  expect(estimate([outdoor, here], [row('outdoorAP', 1, [1, 2], 'Terrace')]))
    .toEqual([['U7-Outdoor', 1, 'Terrace', outdoor]]);
  for (const variant of ['Pro Wall', 'Pro Max if possible', 'access point', 'new one'])
    expect(estimate([item.replace('Pro Max', variant), count], [radio]), variant).toEqual([]);
  for (const change of ['Cancel those.', 'Cancel the access points for now.', 'The owner will supply them.', 'We are buying the access points.', 'Change that to three.'])
    expect(estimate([item, count, change], [radio]), change).toEqual([]);
  for (const wrong of ['Two brackets in the workshop.', 'One of those in the workshop.', 'Two of those in the garage.'])
    expect(estimate([item, wrong], [radio]), wrong).toEqual([]);
  for (const different of [{ model: 'U7-Pro-Max' }, { cites: [1] }, { role: 'outdoorAP' as const }])
    expect(estimate([item, count], [{ ...radio, ...different }])).toEqual([]);
  expect(estimate([item, 'Only if under $500.', count], [radio])).toEqual([]);
});

it('keeps ordered cameras and accessories while suppressing inferred boxes covered by general supplies', () => {
  const buy = 'Install a white G6 Turret in the workshop.';
  const camera = row('camera', 1, [1]);
  const boxes = 'Order a white camera junction box in the workshop.';
  const separate = row('junction', 1, [2]);
  const supplied = 'We will provide all remaining installation hardware.';
  const onlyCamera = [['UVC-G6-Turret-W', 1, 'Workshop', buy]];
  for (const scope of [supplied, "We've got cables and everything else your installers need."])
    expect(estimate([buy, scope], [camera]), scope).toEqual(onlyCamera);
  expect(estimate([buy, boxes, supplied], [camera, separate]).map(l => l[0])).toEqual(['UVC-G6-Turret-W', 'UACC-Camera-JB-W']);
  for (const other of ['We have the rack hardware.', 'We supply the cables.', 'We own everything else in the kitchen.',
    'We supply all mounting hardware in the garage.', 'We have all mounting hardware except the camera boxes.',
    'Installer: We will provide all installation hardware.'])
    expect(estimate([buy, other], [camera]), other).toHaveLength(2);
});

it('binds separately ordered disks to a cited new recorder and reconciles unused bays without counting them', () => {
  const host = 'In the workshop order one new UniFi video recorder.';
  const model = 'The original four-bay UNVR is good.';
  const disk = 'Put three new UniFi Enterprise eight-terabyte drives into the recorder.';
  const rows = [row('recorder', 1, [1, 2]), row('drive', 3, [1, 3, 4]), row('camera', 1, [5], 'Loft')];
  const build = (changes: Partial<Record<number, string>> = {}, extra = '') => {
    const speech = [host, model, disk, 'Leave one bay empty.', 'Install a camera in the loft.', 'Mount the panel below the recorder.', extra];
    return estimate(Object.assign(speech, changes), rows).filter(x => x[0]?.toString().includes('HDD'));
  };
  expect(build()).toEqual([['UACC-HDD-E-8TB', 3, 'Workshop', disk]]);
  for (const change of ['We are buying them.', 'Use a mirror.', 'The drives come included.', 'Skip all drives for $1000.'])
    expect(build({}, change), change).toEqual([]);
  for (const changes of [
    { 0: 'We own a recorder in the workshop.' }, { 1: 'The four-bay UNVR Pro is fine.' },
    { 1: 'The original UNVR might be fine.' }, { 2: disk.replace('the recorder', 'the NAS') },
    { 2: disk.replace('three', 'two') }, { 2: disk.replace('Enterprise', 'WD Purple Pro') },
    { 3: 'Leave two bays empty.' }, { 3: 'One bay is unused.' }, { 3: 'We already bought them.' },
  ]) expect(build(changes), JSON.stringify(changes)).toEqual([]);
});
