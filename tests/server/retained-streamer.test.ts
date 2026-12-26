import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import {
  addClientInstallations,
  contradictsPurchase,
} from '../../server/proposals/consultations/installation-ownership';

const player: DraftLine = {
  key: 'source',
  productId: 'streamer',
  name: 'Apple TV 4K 128 GB (Wi-Fi and Ethernet)',
  sku: 'MN893LL/A',
  manufacturer: 'Apple',
  model: 'TV 4K Wi‑Fi + Ethernet with 128GB storage',
  category: 'Media Players',
  room: 'Studio',
  system: 'Video',
  source: 'pricelist',
  quantity: 1,
  priceCents: 15000,
  costCents: 9000,
  msrpCents: null,
  taxable: true,
  laborHoursPerUnit: 0.5,
  imageUrl: '',
  note: '',
};
const holder = {
  ...player,
  key: 'bracket',
  productId: 'bracket',
  name: 'Apple TV holder',
  sku: 'holder',
  manufacturer: 'Hardware',
  model: 'Mount',
  category: 'Mounts',
  priceCents: 1900,
  costCents: 900,
};
const walk = [
  'This Apple TV is in the Studio.',
  'Owner: We only just purchased it last summer.',
  'The extra storage was worth it.',
  'Apple TV four K, third generation, one hundred and twenty-eight with Ethernet.',
  'Owner: Yes, please put it up.',
  'Who provides the bracket?',
  'Installer: I’ll bring a holder for your Apple TV and give it a spot behind the new display.',
];
const refs = [1, 2, 4, 5, 7];
function run(
  turns: string[],
  { cites = refs, quantity = 1, room = 'Studio', part = player, sales = [holder] as DraftLine[] } = {},
) {
  const plan: DraftPlan = {
    title: 'Test',
    scope: '',
    summary: '',
    assumptions: [],
    rooms: [],
    labor: [],
    openQuestions: [],
    lines: sales.map((l) => ({ ...l })),
    finished: true,
  };
  const evidence = sales.map((l) => ({ lineKey: l.key, quote: walk[6] }));
  addClientInstallations(plan, [{ room, productId: part.productId!, quantity, cites }], [part], turns, evidence);
  return { plan, evidence };
}
function held(result: ReturnType<typeof run>, sales: DraftLine[] = [holder]) {
  expect(result.plan.lines).toEqual(sales);
  expect(result.evidence.map((e) => e.lineKey)).toEqual(sales.map((l) => l.key));
  expect(result.plan.openQuestions.join(' ')).toContain('Confirm client-supplied installation');
  expect(result.plan.finished).toBe(false);
}

it('retains a separately quoted holder and adds only catalog installation time for a verified player', () => {
  expect(contradictsPurchase(holder, [walk[6]], player.room)).toBe(false);
  const { plan, evidence } = run(walk);
  expect(plan.lines).toEqual([
    holder,
    expect.objectContaining({
      productId: player.productId,
      room: player.room,
      system: 'Video',
      quantity: 1,
      priceCents: 0,
      costCents: 0,
      taxable: false,
      clientSupplied: true,
      laborHoursPerUnit: player.laborHoursPerUnit,
    }),
  ]);
  expect(evidence).toEqual([
    { lineKey: holder.key, quote: walk[6] },
    { lineKey: plan.lines[1].key, quote: walk[3] },
  ]);
  expect(plan.openQuestions).toEqual([]);
  expect(player.priceCents).toBe(15000);
});

it('supports spoken and numeric variants, a direct placement and a different destination', () => {
  const turns = [
    'I bought this one in May.',
    'Apple TV 4K, 3rd gen, 128GB with Ethernet.',
    'No, move it behind our TV.',
    "We'll put your Apple TV right behind the screen in the loft.",
  ];
  const { plan } = run(turns, { cites: [1, 2, 3, 4], room: 'Loft', sales: [] });
  expect(plan.lines).toMatchObject([{ room: 'Loft', clientSupplied: true, priceCents: 0 }]);
  expect(plan.openQuestions).toEqual([]);
});

it.each([
  [0, 'The studio has a new desk.'],
  [0, "We'll name this Apple TV Studio."],
  [0, 'Should we name this Apple TV Studio?'],
  [1, 'We only saw it online.'],
  [1, 'We just bought the bracket.'],
  [1, 'We ordered one for next year.'],
  [2, 'It was a new receiver.'],
  [3, 'Apple TV 4K with Ethernet.'],
  [3, 'Apple TV 4K with 128GB.'],
  [3, 'Apple TV 4K with 64GB and Ethernet.'],
  [3, 'Apple TV 4K 128 GB without Ethernet.'],
  [3, 'Apple TV 4K 128 GB Ethernet, second generation.'],
  [3, 'Apple TV 4K 128 GB Ethernet, gen 4.'],
  [3, 'A bracket for an Apple TV 4K 128 GB with Ethernet.'],
  [3, 'Two Apple TV 4K units with Ethernet and 128 GB.'],
  [4, 'Can you put it up?'],
  [4, 'No, keep it down.'],
  [4, 'Perhaps put it up if it fits.'],
  [4, 'Test it before you go.'],
  [4, 'Please mount the holder.'],
  [5, 'Actually, forget that.'],
  [6, "I'll bring a holder for your Apple TV."],
  [6, "I'll bring a holder for your Apple TV and put the holder behind the TV."],
  [6, "I'll put your Apple TV behind the screen if the lead reaches."],
  [6, "We'll put your Apple TV behind the screen provided the bracket fits."],
  [6, "I'll put your Apple TV behind the screen in the bedroom."],
  [6, "I'll put your Apple TV behind the screen in the workshop."],
  [6, "I'll mount your Apple TV behind the screen in the workshop."],
  [6, "I'll install your Apple TV bracket behind the screen."],
  [6, "I'll put your Apple TV behind the screen myself."],
  [6, "I'll put your Apple TV behind the screen, password required."],
] as const)('keeps disputed evidence for review at turn %i — %s', (index, text) => {
  const turns = [...walk];
  turns[index] = text;
  held(run(turns));
});

it.each([
  'Cancel moving the Apple TV.',
  'Actually leave it in the cupboard.',
  "I'll do it myself.",
  'My brother will install it.',
  'Keep the Apple TV where it is.',
  'We will move it to the kitchen.',
  'Actually, that Apple TV was the 64 GB version.',
  'The Apple TV is a second-generation model.',
  'Supply a new Apple TV instead.',
])('honors an omitted reversal — %s', (correction) => held(run([...walk, correction])));

it('rejects an uncited variant correction and a later named withdrawal after an unrelated discussion', () => {
  const changed = [...walk];
  changed.splice(4, 0, 'Correction, this is the 64 GB version.');
  held(run(changed, { cites: [1, 2, 4, 6, 8] }));
  held(
    run([...walk, 'About the remotes.', 'Where do they go?', 'On the desk.', 'Good.', 'Keep my Apple TV as it is.']),
  );
});

it('requires every independent source, chronological agreement, one unit, and one location', () => {
  for (const ref of refs) held(run(walk, { cites: refs.filter((n) => n !== ref) }));
  held(run(walk, { quantity: 2 }));
  held(run(walk, { room: 'Office' }));
  held(run([walk[0], walk[1], walk[2], walk[3], walk[6], walk[5], walk[4]]));
  held(run(walk, { part: { ...player, name: player.name + ' mount' } }));
  held(run(walk, { part: { ...player, sku: 'different-unit' } }));
  held(run(walk, { sales: [holder, player] }), [holder, player]);
  const elsewhere: DraftLine = { ...player, room: 'Bedroom', clientSupplied: true, priceCents: 0, costCents: 0 };
  held(run(walk, { sales: [elsewhere] }), [elsewhere]);
});

it('checks the physical location even when the installer gives the player a room name', () => {
  const turns = [...walk];
  turns[0] = 'We will call this Apple TV Studio.';
  turns[6] = 'We will mount your Apple TV behind the screen.';
  turns.push('We can also show you the Apple TV controls.', 'That covers the installation in the Studio.');
  const opts = { cites: [...refs, 9] };
  expect(run(turns, opts).plan.lines).toHaveLength(2);
  turns[8] = 'That covers the installation in the Office.';
  held(run(turns, opts));
});
