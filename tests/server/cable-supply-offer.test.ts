import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';
import { addInstallationMaterials } from '../../server/proposals/consultations/installation-materials';

const product = (sku: string): DraftLine => ({
  sku,
  key: '',
  productId: sku,
  source: 'pricelist',
  name: sku,
  manufacturer: 'Cableworks',
  model: sku,
  category: 'Wire',
  quantity: 1,
  room: 'Studio',
  system: 'Wiring',
  note: '',
  imageUrl: '',
  taxable: true,
  laborHoursPerUnit: 8,
  priceCents: 13500,
  costCents: 6900,
  msrpCents: null,
});
const data = 'NST-CAT6-1000-BLU',
  audio = 'NST-162-500-WH',
  alarm = 'SB-222PL-SLD-500-WH';
const stock = [data, audio, alarm].map(product);
const offer =
  "I'll put two five hundred foot reels of white Cableworks sixteen two speaker wire on there and leave you the remainder.";
const turn = 'Installer: ' + offer;
const answer = 'Customer: Sounds good.';
function build(text: string, sku = audio, routes: PrewireRoute[] = []) {
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    rooms: ['Studio'],
    labor: [],
    assumptions: [],
    finished: true,
    prewire: structuredClone(routes),
    lines: [{ ...product(sku), key: 'L1', quantity: 2 }],
    openQuestions: [],
  };
  const proof = [{ lineKey: 'L1', quote: 'Suggested material' }];
  const update = () => addInstallationMaterials(plan, stock, text, proof);
  update();
  return { plan, proof, update };
}

it.each([
  [turn, answer, audio, 2],
  [
    "Technician: We'll include two rolls of 16/2 speaker wire for the studio and leave you the spare wire.",
    'Owner: Yes.',
    audio,
    2,
  ],
  ["[02:18] Tech: Sure. We'll add a box of blue Cat six to the estimate.", '[02:26] Homeowner: Yes, please.', data, 1],
  ['Technician: I will include three 500-ft rolls of 22/2 alarm cable on the quote.', 'Client: Great.', alarm, 3],
  [
    "Integrator: We can do that. I'll put a 500-foot box of 16/2 speaker wire on there and leave the surplus with you. The power is set.",
    'Owner: Agreed.',
    audio,
    1,
  ],
] as const)(
  'records a confirmed stock order with its original evidence and no per-box labor • %s',
  (proposal, acceptance, sku, count) => {
    const { plan, proof, update } = build(proposal + '\n' + acceptance, sku);
    expect(plan.lines).toMatchObject([{ sku, room: 'Studio', quantity: count, laborHoursPerUnit: 0 }]);
    expect(proof).toHaveLength(1);
    expect(proof[0].quote).toContain('of ');
    expect(proposal).toContain(proof[0].quote);
    expect(plan.labor).toEqual([]);
    const before = structuredClone(plan);
    update();
    expect(plan).toEqual(before);
  },
);

it.each([
  turn,
  turn + '\nInstaller: Sure.',
  turn + '\nElectrician: Yes.',
  turn.replace('Installer:', 'Client:') + '\nTechnician: Yes.',
  turn.replace('Installer:', 'Speaker 1:') + '\nSpeaker 2: Yes.',
  turn + '\nHomeowner: Sure, if it fits.',
  turn + '\nClient: Great. Scratch that.',
  turn + '\nClient: Yes. We already have the wire.',
  turn + '\nClient: Yes. Make that four reels.',
  turn + ' Should we move the receiver?\nClient: Sure.',
  turn + '\nClient: Internal. Yes.',
  turn + '\nClient: Not sure.\nOwner: Great.',
  turn + '\nClient: No.\nInstaller: Sure.',
  turn + '\nClient: Yes.\nOwner: Cancel the cable.',
  turn.replace('white', 'black') + '\n' + answer,
  turn.replace('Cableworks', 'OtherCo') + '\n' + answer,
  turn.replace('five hundred', 'seven hundred') + '\n' + answer,
  turn.replace('on there and leave you the remainder', 'behind the counter') + '\n' + answer,
  turn.replace("I'll", 'I might') + '\n' + answer,
  turn.replace('two five', 'two or four five') + '\n' + answer,
  turn + '\n' + answer + '\nCharge by the foot.',
  turn + '\n' + answer + " I'll bring my own speaker wire instead.",
  turn + '\n' + answer + ' I have a spare reel already.',
  turn + '\n' + answer + ' But only add it if the cable is needed.',
  turn + '\n' + answer + ' We will bring those ourselves.',
  turn + '\n' + answer + ' We bought the rolls already.',
  turn + '\n' + answer + " I'd prefer to use our cable.",
  turn + '\n' + answer + ' No new speaker wire this time.',
  turn + '\n' + answer + ' Cancel the reels.',
  turn + '\n' + answer + ' Put this in as an option only.',
  turn + '\n' + answer + ' Make that one box instead.',
  turn + '\n' + answer + '\nOwner: Never mind.',
  turn + '\n' + answer + "\nClient: We'll furnish our own cable.",
  turn.replace('leave you the remainder', 'leave the remainder at our shop') + '\n' + answer,
  turn.replace('leave you the remainder', 'leave the rest in our truck') + '\n' + answer,
  turn + '\n' + answer + ' Only if the builder agrees.',
  turn + '\n' + answer + ' The electrician will supply the wire.',
  turn + '\n' + answer + ' Actually, just one.',
  turn + '\n' + answer + ' Leave them off the quote.',
  turn + '\n' + answer + ' Those are already ours.',
  turn + '\n' + answer + '\nInstaller: Cancel that order.',
  turn + '\n' + answer + '\nSupplier: This is from the owner. The owner has the wire.',
  turn + '\n' + answer + '\nOrder four rolls of 16/2 speaker wire.',
])('keeps an ambiguous, conflicting or unapproved offer off the bill • %#', (text) => {
  const { plan, proof } = build(text);
  expect(plan.lines).toEqual([]);
  expect(proof).toEqual([]);
});

it('bases installation on the same three runs when the customer orders different amounts of stock', () => {
  const route: PrewireRoute = {
    room: 'Studio',
    endpoint: 'data',
    status: 'new',
    access: 'open',
    locations: 1,
    cablesPerLocation: 3,
    cuts: false,
    transition: false,
    path: '',
    evidence: 'Pull three new Cat6 cables to the studio.',
  };
  const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
  const labor = [2, 5].map((boxes) => {
    const text =
      route.evidence + "\nTech: I'll put " + boxes + ' boxes of blue Cat6 on your quote.\nOwner: Sounds good.';
    const { plan } = build(text, data, [route]);
    expect(plan.lines).toMatchObject([{ sku: data, quantity: boxes, laborHoursPerUnit: 0 }]);
    expect(plan.prewire).toEqual([route]);
    const tasks = estimateLabor(plan, history, text);
    expect(tasks.some((t) => t.newRuns === 3)).toBe(true);
    return tasks;
  });
  expect(labor[0]).toEqual(labor[1]);
});
