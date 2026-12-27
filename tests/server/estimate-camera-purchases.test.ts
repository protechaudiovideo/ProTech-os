import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';

const dome = 'UVC-G6-DOME-W', bullet = 'UVC-G6-Bullet-B', black = 'UACC-Camera-JB-B';
const inventory: DraftLine[] = [
  [dome, 'UniFi G6 Dome (White)'],
  ['UVC-G6-Mini-Dome-W', 'UniFi G6 Mini Dome (White)'],
  ['UVC-G6-Pro-Dome-W', 'UniFi G6 Pro Dome (White)'],
  [bullet, 'UniFi G6 Bullet (Black)'],
  [black, 'UniFi Camera Junction Box (Black)'],
  ['UACC-Camera-JB-W', 'UniFi Camera Junction Box (White)'],
].map(([sku, name]) => ({
  sku, name, key: sku, productId: sku, model: name, manufacturer: 'UniFi', source: 'pricelist',
  category: 'Surveillance', room: '', system: '', note: '', quantity: 1, laborHoursPerUnit: 1,
  priceCents: 8000, costCents: 4500, msrpCents: null, taxable: true, imageUrl: '',
}));
function build(speech: string[], rows: Requirement[], parts = inventory) {
  const plan: DraftPlan = {
    title: '', scope: '', summary: '', rooms: [], lines: [], assumptions: [], openQuestions: [], labor: [], finished: false,
  };
  const proof: {lineKey: string; quote: string}[] = [];
  compileDesign(plan, rows, parts, speech.join('\n'), proof, []);
  return { lines: plan.lines, proof };
}

const location = 'Customer: One camera on the lobby ceiling facing the desk.';
const choice = 'Get the white UniFi G6 Dome we saw, the regular size.';
const indoor: Requirement = { role: 'camera', room: 'Lobby', state: 'include', quantity: 1, model: '', cites: [1, 2] };

it('supports a direct request for a named camera after a cited placement, without changing size or finish', () => {
  for (const model of ['', dome, 'UniFi G6 Dome White']) {
    const result = build([location, choice], [{ ...indoor, model }]);
    expect(result.lines.map(l => [l.sku, l.room, l.quantity])).toEqual([[dome, 'Lobby', 1]]);
    expect(result.proof[0].quote).toBe(choice);
  }
  expect(build(['Please get a white G6 Dome for the lobby.'], [{ ...indoor, cites: [1] }]).lines[0].sku).toBe(dome);
  for (const row of [{ ...indoor, room: 'Studio' }, { ...indoor, model: 'G6 Pro Dome' }, { ...indoor, quantity: 2 }])
    expect(build([location, choice], [row]).lines).toEqual([]);
  for (const catalog of [inventory.slice(1), [...inventory, inventory[0]]])
    expect(build([location, choice], [indoor], catalog).lines).toEqual([]);
  for (const change of ['Cancel that.', "Actually, I'll supply it.", 'I decided against the camera in the lobby.'])
    expect(build([location, choice, change], [indoor]).lines).toEqual([]);
  expect(build([location, choice, 'I decided against cameras at the register.'], [indoor]).lines[0].sku).toBe(dome);
  expect(build(['We own one camera in the lobby.', choice], [indoor]).lines).toEqual([]);
});

it.each([
  'I can get the white UniFi G6 Dome.', 'Get an estimate for the white G6 Dome.',
  'Get the white G6 Dome manual.', 'Get the white G6 Dome working.',
  'Get the white G6 Dome from our storage.', 'Get the white G6 Dome if it fits.',
  'Get the white G6 Dome?', 'Do not get the white G6 Dome.',
])('holds indirect, tentative and non-purchase requests · %s', sentence => {
  expect(build([location, sentence], [indoor]).lines).toEqual([]);
});

it('holds owner-supplied or withdrawn camera orders, including objections hidden from estimating', () => {
  expect(build(['I am supplying one camera in the lobby.', choice], [indoor]).lines).toEqual([]);
  for (const change of ['We already bought the G6 Dome.', 'I already own that camera.', "I don't want it.",
    'We already bought the G6 Dome for $250.', "I don't want it at that price.", 'The lobby camera is supplied by us.'])
    expect(build([location, choice, change], [indoor]).lines, change).toEqual([]);
  for (const other of ['I already own that camera cable.', 'We already bought the G6 Bullet.',
    'I already own the camera in the garage.', 'I already bought the speaker for $250.',
    "That camera won't be facing next door, right?", "That won't be facing next door, right?"])
    expect(build([location, choice, other], [indoor]).lines.map(l => l.sku), other).toEqual([dome]);
});

const views = 'Installer: Install two black UniFi G6 Bullet cameras in the courtyard.';
const offer = 'We can use matching black UniFi camera junction boxes, one behind each camera, and keep the connections out of the rain.';
const assent = 'Customer: Include the boxes too.';
const exterior: Requirement = { role: 'camera', room: 'Courtyard', state: 'include', quantity: 2, model: '', cites: [1] };
const junction: Requirement = { ...exterior, role: 'junction', cites: [1, 2, 3] };

it('counts approved matching boxes once, retaining the original proof and bundling the labor', () => {
  for (const model of ['', black, 'UniFi Camera Junction Box Black']) {
    const result = build([views, offer, assent], [{ ...exterior, cites: [1, 2] }, { ...junction, model }]);
    expect(result.lines.map(l => [l.sku, l.quantity, l.laborHoursPerUnit])).toEqual([[bullet, 2, 1], [black, 2, 0]]);
    expect(result.proof[1].quote).toBe(offer);
  }
});

it('checks later box ownership and count corrections independently of unrelated items and camera framing', () => {
  for (const model of ['', black]) {
    const rows = [exterior, { ...junction, model }];
    for (const change of ['I already own those boxes.', 'Those boxes are supplied by my contractor.', 'Make it one box.',
      'I already bought the junction boxes for $60.', 'Make it one box to keep the cost down.', 'Make it one box in the quote.'])
      expect(build([views, offer, assent, change], rows).lines.map(l => l.sku), change).toEqual([bullet]);
    for (const other of ["Those won't be facing next door when they're up, right?", 'We already bought the cable boxes.',
      'Make it one monitor.', 'I already own the gate camera.', 'We already own the junction boxes in the garage.'])
      expect(build([views, offer, assent, other], rows).lines.map(l => l.sku), other).toEqual([bullet, black]);
  }
});

it('accepts one separately counted box at its own named destination', () => {
  const local = 'We can supply one black UniFi camera junction box in the courtyard.';
  const rows = [{ ...exterior, quantity: 1 }, { ...junction, model: black, quantity: 1, cites: [2, 3] }];
  const speech = [views.replace('two', 'one').replace('cameras', 'camera'), local, 'Yes to the junction box.'];
  expect(build(speech, rows).lines.map(l => l.sku)).toEqual([bullet, black]);
  expect(build([...speech, 'Do not include that junction box.'], rows).lines.map(l => l.sku)).toEqual([bullet]);
});

it.each([
  '', 'Yes to the cameras.', 'Include the boxes if needed.', 'Installer: Include the boxes too.',
  'Reuse the boxes.', 'Include the boxes too. Cancel those.', 'Include the boxes too. Skip the junction boxes.',
  'Include the boxes too. We will supply the boxes.', 'Include the boxes too. Use direct mounting instead.',
  'The budget is private. Include the boxes too.',
])('requires a specific uninterrupted approval and honors withdrawals · %s', reply => {
  expect(build([views, offer, reply], [exterior, junction]).lines.map(l => l.sku)).toEqual([bullet]);
});

it('preserves room, quantity, color, ownership, citations and priced inventory constraints for accessories', () => {
  for (const row of [{ ...junction, room: 'Garage' }, { ...junction, quantity: 1 }, { ...junction, cites: [1, 2] },
    { ...junction, model: 'UniFi Camera Junction Box White' }])
    expect(build([views, offer, assent], [exterior, row]).lines.map(l => l.sku)).toEqual([bullet]);
  for (const alternative of [offer.replace('black', 'white'), offer.replace('use', 'keep'), offer.replace('one', 'two'),
    offer.replace('matching', 'your matching'),
    offer.replace('each camera', 'each camera in the garden'), offer.replace('matching', 'compact')])
    expect(build([views, alternative, assent], [exterior, junction]).lines.map(l => l.sku)).toEqual([bullet]);
  expect(build([views, offer, assent], [exterior, junction], inventory.filter(p => p.sku !== black))
    .lines.map(l => l.sku)).toEqual([bullet]);
});
