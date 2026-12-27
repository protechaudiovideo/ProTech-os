import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';

const regular = 'UVC-G6-DOME-W', compact = 'UVC-G6-Mini-Dome-W', pro = 'UVC-G6-Pro-Dome-W';
const turret = 'UVC-G6-Turret-W', box = 'UACC-Camera-JB-W';
const stock = [regular, compact, pro, turret, box].map((sku): DraftLine => ({
  sku, name: sku, model: sku, manufacturer: 'UniFi', productId: sku, key: sku, source: 'pricelist',
  room: '', category: 'Surveillance', quantity: 1, system: '', priceCents: 21100, costCents: 11200,
  msrpCents: null, taxable: true, laborHoursPerUnit: 1, note: '', imageUrl: '',
}));
const order = (quantity: number, cites: number[], state: Requirement['state'] = 'include'): Requirement =>
  ({ room: 'Atrium', role: 'camera', state, quantity, cites, model: '' });
function build(lines: string[], rows: Requirement[], catalog = stock) {
  const plan: DraftPlan = { title: '', rooms: [], lines: [], labor: [], assumptions: [], openQuestions: [],
    scope: '', summary: '', finished: false };
  const evidence: { lineKey: string; quote: string }[] = [];
  compileDesign(plan, rows, catalog, lines.join('\n'), evidence, []);
  return plan.lines.map(l => [l.sku, l.room, l.quantity, evidence.find(e => e.lineKey === l.key)?.quote]);
}

const offer = 'Installer: What about four fixed white G6 Domes in the atrium?';
const answer = 'Owner: Four please.';
const row = order(4, [1,2]);
it('requires both the offered unit count and a cited independent choice', () => {
  expect(build([offer, answer], [row])).toEqual([[regular, 'Atrium', 4, answer]]);
  for (const invalid of [{ quantity: 3 }, { model: pro }, { room: 'Garden' }, { cites: [1] }])
    expect(build([offer, answer], [{ ...row, ...invalid }])).toEqual([]);
  for (const lines of [
    [offer, 'Owner: Three please.'], [offer, 'Installer: Four please.'], [offer, 'Owner: Maybe four please.'],
    [offer.replace('Domes', 'Dome mounts'), answer], [offer.replace('four', 'our four'), answer],
    [offer, 'Private conversation.', answer], [offer, answer, 'We bought those cameras for $400.'],
    [offer, answer, 'Drop the domes.'], [offer, answer, 'Change them to black.'],
    [offer, answer, 'Only if the contractor agrees.'], [offer.replace('Domes', 'Domes or G6 Pro Domes'), answer],
  ]) expect(build(lines, [order(4, lines[1] === answer ? [1,2] : [1,2,3])]), lines.join(' ')).toEqual([]);
  for (const inventory of [stock.slice(1), [...stock, stock[0]], [{...stock[0], priceCents: 0}, ...stock.slice(1)]])
    expect(build([offer, answer], [row], inventory)).toEqual([]);
});

const positions = 'Customer: In the atrium, one camera over the gate and one by the fountain.';
const choices = 'Installer: White G6 Pro Domes or white G6 Domes?';
const approved = 'Customer: Order one white Pro for the fountain.';
const skipped = 'Leave the gate position alone.';
const shared = [order(1,[1,2,3]), order(1,[1,4], 'exclude')];
it('keeps just the chosen variant at a distinct, previously enumerated position', () => {
  const lines = [positions, choices, approved, skipped];
  expect(build(lines, shared)).toEqual([[pro, 'Atrium', 1, approved]]);
  expect(build([...lines.slice(0,3), 'Skip the gate camera.'], shared)).toEqual([[pro, 'Atrium', 1, approved]]);
  expect(build([positions, choices, 'Order one white Pro for the kitchen.'], [shared[0]])).toEqual([]);
  expect(build([positions, choices.replace('Pro','Mini'), approved.replace('Pro','Mini'), skipped], shared))
    .toEqual([[compact, 'Atrium', 1, approved.replace('Pro','Mini')]]);
  for (const change of ['Skip the fountain camera.', 'Leave both positions alone.', 'Leave the lobby position alone.'])
    expect(build([...lines.slice(0,3), change], shared), change).toEqual([]);
  for (const change of ['Order one white dome for the fountain.', 'Get one white Pro for the gate.',
    'We will buy one white Pro for the fountain.', 'Order one white Pro for the fountain if approved.'])
    expect(build([positions, choices, change, skipped], shared), change).toEqual([]);
  for (const change of ['Do not supply any cameras.', 'Cancel the fountain camera.', 'We already own the Pro.'])
    expect(build([...lines, change], shared), change).toEqual([]);
  for (const state of ['existing','unknown','others','optional'] as const)
    expect(build(lines, [shared[0], { ...shared[1], state }])).toEqual([]);
  expect(build(lines, [shared[0], order(1,[4],'exclude')])).toEqual([]);
});

const split = 'Installer: Four white G6 Turrets in the atrium, leave the fifth position capped.';
const group = 'Client: Please include all four units.';
const included = 'We will mount directly with the included hardware.';
const counts = [order(4,[1,2]), order(1,[1],'exclude')];
it('separates an unused numbered position from the approved count and respects included hardware', () => {
  expect(build([split, group, included], counts)).toEqual([[turret, 'Atrium', 4, split]]);
  expect(build([split, group], counts).map(l => l[0])).toEqual([turret, box]);
  for (const lines of [
    [split.replace('fifth','second'), group], [split, 'Client: Include all three units.'],
    [split, 'Installer: Include all four units.'], [split, group, 'Cancel all the cameras.'],
    [split, group, 'We bought the cameras already.'], [split, group, 'Omit the turrets in the atrium.'],
  ]) expect(build(lines, counts), lines.join(' ')).toEqual([]);
});
