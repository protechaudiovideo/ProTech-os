import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';

const bullet = 'UVC-G6-Bullet-B', dome = 'UVC-G6-DOME-W', turret = 'UVC-G6-Turret-W';
const black = 'UACC-Camera-JB-B', white = 'UACC-Camera-JB-W';
const parts: DraftLine[] = [
  [bullet, 'G6 Bullet (Black)'], [dome, 'G6 Dome (White)'], [turret, 'G6 Turret (White)'],
  [black, 'Camera Junction Box (Black)'], [white, 'Camera Junction Box (White)'],
].map(([sku, name]) => ({
  key: sku, productId: sku, source: 'pricelist', sku, name, manufacturer: 'UniFi', model: name,
  priceCents: 13000, costCents: 7000, msrpCents: null, taxable: true, laborHoursPerUnit: 1,
  room: '', quantity: 1, system: '', note: '', category: 'Surveillance', imageUrl: '',
}));
const camera = (room: string, quantity: number, cites: number[], override: Partial<Requirement> = {}): Requirement =>
  ({ role: 'camera', room, state: 'include', quantity, cites, model: '', ...override });
function build(lines: string[], rows: Requirement[], inventory = parts) {
  const plan: DraftPlan = {
    title: '', scope: '', summary: '', rooms: [], lines: [], labor: [], assumptions: [], openQuestions: [], finished: false,
  };
  const proof: {lineKey: string; quote: string}[] = [];
  compileDesign(plan, rows, inventory, lines.join('\n'), proof, []);
  return { items: plan.lines.map(l => [l.sku, l.room, l.quantity]), proof, questions: plan.openQuestions };
}
const question = 'Installer: Do you still want cameras outside?';
const answer = 'Owner: Three black UniFi G6 Bullets at the side entrance, the standard bullets.';
const order = camera('Side entrance', 3, [1, 2]);
const supplied = 'Our electrician has the mounting boxes already.';
const inside = 'Install a white G6 Turret in the library.';

it('requires a counted model and location in the reply to a camera purchase question', () => {
  for (const model of ['', bullet, 'UniFi G6 Bullet black']) {
    const result = build([question, answer], [{ ...order, model }]);
    expect(result.items).toEqual([[bullet, order.room, 3]]);
    expect(result.proof[0].quote).toBe(answer);
  }
  const spoken = ['Speaker 1: Do you want cameras in the lounge?', 'Speaker 2: One white G6 Dome in the lounge.'];
  expect(build(spoken, [camera('Lounge', 1, [1, 2])]).items).toEqual([[dome, 'Lounge', 1]]);
  const points = spoken.map((turn,i)=>'[00:02:0' + i + '.425] ' + turn);
  expect(build(points, [camera('Lounge', 1, [1, 2])]).items).toEqual([[dome, 'Lounge', 1]]);
  for (const invalid of [{ cites: [2] }, { quantity: 1 }, { room: 'Garden' }, { model: dome }])
    expect(build([question, answer], [{ ...order, ...invalid }]).items).toEqual([]);
  for (const stock of [parts.slice(1), [...parts, parts[0]], [{ ...parts[0], priceCents: 0 }, ...parts.slice(1)]])
    expect(build([question, answer], [order], stock).items).toEqual([]);
});

it('does not convert existing equipment, a conditional reply or a self-answered question into a sale', () => {
  for (const lines of [
    ['Installer: What cameras are there now?', answer],
    ['Installer: Do you want cameras repaired?', answer],
    ['Installer: Do you want cameras in the yard connected to the recorder?', answer],
    [question, answer.replace('Owner', 'Installer')],
    [question, answer.replace('Owner', 'Consultant')],
    [question.split(': ')[1], answer.split(': ')[1]],
    [question.replace('Installer', 'Speaker 1'), answer.replace('Owner', 'Speaker 1')],
    [question, 'The customer has a private budget.', answer],
    [question, answer.replace('Three', 'We own three')],
    [question, answer.replace('Three', 'Maybe three')],
    [question, answer.replace('standard bullets', 'standard domes')],
    [question, answer.replace('standard bullets', 'standard bullets if approved')],
  ]) expect(build(lines, [order]).items, lines.join(' ')).toEqual([]);
});

it('holds later owner supply, exclusions and revisions even when filtered from the reading', () => {
  for (const change of [
    'Cancel those.', 'Make it three units.', 'Make it four.', 'Make it one at the doorway.', 'We will buy them ourselves.', 'We already own those cameras.',
    'Change those to white.', 'I changed my mind.', 'I already bought the cameras.', 'We are skipping cameras at the side entrance.',
    'Skip the cameras at the side entrance.', 'We bought the G6 Bullets for $850.', 'Only if the price is right.',
    'The electrician is supplying the cameras at the side entrance.',
  ]) expect(build([question, answer, change], [order]).items, change).toEqual([]);
  for (const state of ['exclude', 'others', 'existing'] as const)
    expect(build([question, answer], [order, { ...order, state }]).items).toEqual([]);
});

it('keeps purchased cameras while leaving unscoped trade-supplied boxes out of automatic pricing', () => {
  const lines = [question, answer, supplied, inside, 'Skip the cameras in the atrium.', 'Where can we view the cameras?'];
  const owned = { ...order, role: 'junction' as const, state: 'others' as const, cites: [2, 3] };
  const rows = [order, camera('Library', 1, [4]), camera('Atrium', 1, [5], { state: 'exclude' })];
  for (const input of [rows, [...rows, owned]]) {
    const result = build(lines, input);
    expect(result.items).toEqual([[bullet, order.room, 3], [turret, 'Library', 1]]);
    expect(result.questions.join(' ')).toMatch(/box.*library/i);
  }
});

it('preserves an explicit independent box purchase and confines named exclusions to the affected location', () => {
  const orderBox = 'Include a white camera junction box in the library.';
  const local = camera('Library', 1, [4]);
  const requested = { ...local, role: 'junction' as const, cites: [5] };
  const owned = { ...order, role: 'junction' as const, state: 'others' as const, cites: [2, 3] };
  const result = [[bullet, order.room, 3], [turret, 'Library', 1], [white, 'Library', 1]];
  expect(build([question, answer, supplied, inside, orderBox], [order, owned, local, requested]).items).toEqual(result);
  expect(build([question, answer, 'The electrician has the mounting boxes for the side entrance.', inside],
    [order, owned, local]).items).toEqual(result);
  expect(build([inside], [{ ...local, cites: [1] }]).items).toEqual(result.slice(1));
  expect(build([inside, 'The builder will supply all camera boxes.'], [{ ...local, cites: [1] }]).items)
    .toEqual([[turret, 'Library', 1]]);
});

it('does not attach a box by default after the only order is declined or supplied by others', () => {
  const row = camera('Library', 1, [1]);
  for (const line of ['No camera boxes.', 'Our contractor is providing the mounting boxes.', 'The owner already has the camera boxes.',
    'The electrician already has the mounting boxes in the truck.', 'The contractor supplies all mounting boxes in the building.'])
    expect(build([inside, line], [row]).items, line).toEqual([[turret, 'Library', 1]]);
  expect(build([inside, 'The electrician is supplying the television mounting boxes.'], [row]).items)
    .toEqual([[turret, 'Library', 1], [white, 'Library', 1]]);
  expect(build([inside, 'Include a white camera junction box in the library.', 'The electrician has the mounting boxes.'],
    [row, { ...row, role: 'junction', cites: [2] }]).items).toEqual([[turret, 'Library', 1]]);
});
