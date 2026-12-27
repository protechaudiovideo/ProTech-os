import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { proTurretFor } from '../../server/proposals/consultations/design-camera-family';

const pro = 'UVC-G6-Pro-Turret';
const regular = 'UVC-G6-Turret-W';
const stock = [pro, regular, 'UACC-Camera-JB-W'].map((sku, i): DraftLine => ({
  sku, model: sku, productId: 'test-' + i, key: '', source: 'pricelist', manufacturer: 'UniFi',
  name: ['G6 Pro Turret', 'G6 Turret White', 'Camera Junction Box White'][i], category: 'Surveillance',
  room: '', system: '', note: '', quantity: 1, imageUrl: '', taxable: true,
  priceCents: 18000 + i, costCents: 0, msrpCents: null, laborHoursPerUnit: 1,
}));
const lobby: Requirement = {
  role: 'camera', room: 'Lobby', state: 'include', model: 'G6 Pro Turret', quantity: 2, cites: [1],
};
const pool: Requirement = {
  role: 'camera', room: 'Pool Terrace', state: 'include', model: 'G6 Turret White', quantity: 1, cites: [2],
};
const first = 'Supply two white G6 Pro Turrets for the lobby.';
const second = 'Install one white G6 Turret at the pool terrace.';

it.each([true, false])('keeps separate orders regardless of which model was ordered first (Pro first %s)', proFirst => {
  const plan: DraftPlan = { title:'', summary:'', scope:'', lines:[], labor:[], rooms:[], assumptions:[],
    openQuestions:[], finished:false };
  const rows = proFirst ? [lobby, pool] : [{ ...pool, cites:[1] }, { ...lobby, cites:[2] }];
  const text = proFirst ? [first,second] : [second,first];
  compileDesign(plan, rows, stock, text.join('\n'), [], []);
  expect(plan.lines.filter(l => l.sku === pro || l.sku === regular)).toHaveLength(2);
  expect(plan.lines).toEqual(expect.arrayContaining([
    expect.objectContaining({room:'Lobby', sku:pro, quantity:2, priceCents:18000}),
    expect.objectContaining({room:'Pool Terrace', sku:regular, quantity:1, priceCents:18001}),
  ]));
});

it('keeps an independent purchase from changing the confirmed finish elsewhere', () => {
  const order = 'Supply two black G6 Pro Turrets in the lobby.';
  expect(proTurretFor(lobby, [order,second], [lobby,pool])).toMatchObject({sku:pro, finish:'black', quote:order});
});

it.each([
  'Install a G6 Turret at the lobby and the pool terrace.',
  'Move the cameras to the pool terrace and use a G6 Turret.',
  'Use a G6 Turret for all the cameras including the pool terrace.',
  'Replace the cameras with a G6 Turret at the pool terrace.',
  'Use a G6 Turret at the pool terrace instead.',
  'Cancel the cameras and install a G6 Turret at the pool terrace.',
  'Install a G6 Turret at the pool terrace or use our existing cameras.',
])('does not clear a change or uncertain scope from another location name (%s)', text => {
  expect(proTurretFor(lobby, [first, text], [lobby, pool])).toBeNull();
});

it('requires the other position to be confirmed by the statement and the selected order', () => {
  expect(proTurretFor(lobby, [first, second], [lobby])).toBeNull();
  expect(proTurretFor(lobby, [first, second], [lobby, {...pool, state:'optional'}])).toBeNull();
  expect(proTurretFor(lobby, [first, 'Install a G6 Turret for the site.'], [lobby, {...pool, room:'Site'}])).toBeNull();
  expect(proTurretFor(lobby, [first, second, 'The pool terrace is finished.'], [lobby, {...pool, cites:[3]}])).toBeNull();
  expect(proTurretFor(lobby, [first, second], [lobby, {...pool, room:'Upper Pool Terrace'}])).toBeNull();
  expect(proTurretFor(lobby, [first, second, 'Cancel all the cameras.'], [lobby,pool])).toBeNull();
});
