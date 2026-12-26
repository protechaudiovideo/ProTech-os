import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import {
  addInstallationMaterials,
  ownerSuppliedDataCable,
} from '../../server/proposals/consultations/installation-materials';

const stock = 'NST-CAT6-1000-BLU';
function line(key: string, sku = stock, name = 'Cat 6 cable (1,000 ft)'): DraftLine {
  return {
    key,
    sku,
    name,
    productId: sku,
    source: 'pricelist',
    manufacturer: 'Test',
    model: sku,
    category: 'Wiring',
    note: '',
    room: 'Closet',
    system: 'Structured Wiring',
    quantity: 1,
    priceCents: 17591,
    costCents: 8100,
    msrpCents: null,
    imageUrl: '',
    taxable: true,
    laborHoursPerUnit: 0,
  };
}
function route(room: string, evidence: string, count = 1): PrewireRoute {
  return {
    room,
    endpoint: 'camera',
    locations: 1,
    cablesPerLocation: count,
    status: 'new',
    path: '',
    evidence,
    access: 'open',
    transition: false,
    cuts: false,
  };
}
const old = { ...route('Desk', 'The tested spare by the desk is working.'), status: 'reuse' as const };
const cut = 'I’ll cut eighty-five feet of Cat6 from our spool for the new run.';
const camera = (quote = cut) => route('Lobby', quote);
function apply(text: string, prewire: PrewireRoute[] = [old, camera()], lines = [line('D1')]) {
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    rooms: ['Closet', 'Desk', 'Lobby'],
    assumptions: [],
    finished: true,
    openQuestions: [],
    labor: [],
    prewire: structuredClone(prewire),
    lines: structuredClone(lines),
  };
  const proof = lines.map((l) => ({ lineKey: l.key, quote: 'Preliminary stock' }));
  const transcript = old.evidence + '\n' + text;
  const update = () => addInstallationMaterials(plan, [line('')], transcript, proof);
  update();
  return { plan, proof, update, notes: () => plan.openQuestions.join(' ') };
}

describe('a single Cat 6 cut is a pricing decision, not an order for the whole roll', () => {
  it.each([
    [cut, 85],
    ['We will cut seventy feet of Cat 6 out of our box.', 70],
    ['We’ll take a 66-foot length of Category Six from our bulk stock.', 66],
    ["I'll pull 48 ft. of Cat-6 from our spool.", 48],
    ["We'll use 39' of Cat6 off our reel.", 39],
    ['I will cut the Cat6 cable to sixty-three feet.', 63],
    ['I will cut a hundred and five feet of Cat6.', 105],
    ['We’ll cut two hundred thirty-two feet of Cat6.', 232],
    ["We'll cut 85ft of blue Cat6 off of our roll.", 85],
  ] as const)('holds the actual measurement without multiplying by the reused cable (%#)', (quote, n) => {
    const routes = [old, camera(quote)];
    const { plan, proof, notes, update } = apply('[00:03:43] Installer: Yes. ' + quote, routes, [
      line('D1'),
      line('L2'),
    ]);
    expect(notes()).toContain(n + ' ft');
    expect(notes()).toContain('billing unit');
    expect(plan.lines).toEqual([]);
    expect(proof).toEqual([]);
    expect(plan.prewire).toEqual(routes);
    expect(plan.labor).toEqual([]);
    expect(plan.finished).toBe(false);
    const before = structuredClone(plan);
    update();
    expect(plan).toEqual(before);
  });

  it('does not invent a price from the bulk product when no cable line exists yet', () => {
    const result = apply('Technician: ' + cut, [camera()], []);
    expect(result.plan.lines).toEqual([]);
    expect(result.notes()).toContain('85 ft');
    result.plan.openQuestions.push(
      'Design review · Measure 1 data runs and service loops. Verify cable rating and stock quantity before quoting.',
      'Check the connector finish.',
    );
    result.update();
    expect(result.notes()).not.toContain('stock quantity');
    expect(result.notes()).toContain('connector finish');
  });

  it.each([
    cut.replace('eighty-five', 'about eighty-five'),
    cut.replace('eighty-five', 'eighty-five or ninety'),
    cut.replace('eighty-five', '85.5'),
    cut.replace('eighty-five', '85-90'),
    cut.replace('eighty-five', 'zero'),
    cut.replace('eighty-five', 'one thousand and eighty-five'),
    cut.replace('our spool', 'your spool'),
    cut.replace('I’ll', 'I could'),
    cut.replace('I’ll', 'If needed, I’ll'),
    cut.replace('for the new run', 'at $0.25 per foot'),
    cut.replace('for the new run', 'per camera'),
  ])('never promotes an uncertain measurement to a charge or a confirmed quantity (%#)', (quote) => {
    const result = apply('Installer: ' + quote, [camera(quote)]);
    expect(result.plan.lines).toEqual([]);
    expect(result.notes()).not.toMatch(/\d+ ft/);
    expect(result.plan.finished).toBe(false);
  });
  it.each([
    'Customer: Scratch that.',
    'Customer: Hold off on that.',
    'Owner: I will provide the cable myself.',
    'Technician: Make it ninety instead.',
    'Installer: We need another 20 feet.',
    'Private: Correction, 92 feet for $60.',
    'Owner: Skip that run.',
    'Owner: Use our cable instead.',
    'Installer: I’ll cut 48 ft of Cat6 for a second run.',
  ])('a retraction or a second length cannot authorize the first cut (%#)', (change) => {
    const result = apply('Installer: ' + cut + '\n' + change);
    expect(result.plan.lines).toEqual([]);
    expect(result.notes()).not.toContain('85 ft');
  });
  it('requires a single verified new route, matching evidence and an installer commitment', () => {
    for (const prewire of [
      [{ ...camera(), provisional: true }],
      [{ ...camera(), cablesPerLocation: 2 }],
      [camera(), route('Office', 'Also run a line for the office.')],
      [camera('The cable comes through here.')],
      [{ ...camera(), status: 'unknown' as const }],
    ]) {
      const result = apply(
        'Installer: ' + cut + ' Also run a line for the office. The cable comes through here.',
        prewire,
      );
      expect(result.plan.lines).toEqual([]);
      expect(result.notes()).not.toContain('85 ft');
    }
    for (const speaker of ['Owner', 'Electrician', 'Private', 'Customer']) {
      const result = apply(speaker + ': ' + cut);
      expect(result.plan.lines).toEqual([]);
      expect(result.notes()).not.toContain('85 ft');
    }
  });
  it('preserves hand-entered and client-owned lines, and unrelated products', () => {
    const original: DraftLine[] = [
      line('manual'),
      { ...line('L2'), clientSupplied: true },
      line('D3', 'UACC-Camera-JB-W', 'Camera junction box'),
    ];
    const result = apply('Installer: ' + cut, [camera()], [...original, line('M4')]);
    expect(result.plan.lines).toEqual(original);
    expect(result.proof.map((e) => e.lineKey)).toEqual(original.map((l) => l.key));
  });
  it('preserves an independent accepted box order and ignores unrelated measurements', () => {
    const evidence = 'Pull one Cat6 line to the lobby.';
    const result = apply(
      evidence + ' Please supply two boxes of blue Cat6. I’ll cut 70 feet of trim.',
      [camera(evidence)],
      [],
    );
    expect(result.plan.lines).toMatchObject([{ sku: stock, quantity: 2 }]);
  });
});

describe('labor only using a complete set of customer outlet parts', () => {
  const offer =
    'Customer: Could you use this roll of cable we purchased? I have two wall plates, four keystone jacks, plugs and short jumpers.';
  const reply =
    'Installer: That’s enough Cat6 and the parts are compatible. We’ll use your materials for all four runs including the jumpers.';
  const close = 'Installer: We can write it up as labor only for those four lines.';
  const agreement = [offer, reply, close].join('\n');
  const routes = [
    { ...route('Den', 'Run two Cat6 lines in the den.', 2), endpoint: 'display' as const },
    { ...route('Desk', 'Pull two more Cat6 lines to the desk.', 2), endpoint: 'data' as const },
  ];
  const work = routes.map((r) => r.evidence).join(' ') + '\n';
  const kit = [
    line('D1'),
    line('L2', '352-V2710/WH/25', 'Cat6 jacks'),
    line('L3', 'UACC-Cable-Patch-EL-0.15M-W-24', 'Patch cords'),
    line('L4', 'plate', '2-port wall plate'),
    line('L5', 'plug', 'RJ45 plugs'),
  ];

  it('keeps the agreed fittings out of the sale, retains the compatibility check and leaves the pulls untouched', () => {
    expect(ownerSuppliedDataCable(agreement)).toBe(true);
    expect(ownerSuppliedDataCable(agreement, 4)).toBe(true);
    expect(ownerSuppliedDataCable(agreement, 5)).toBe(false);
    const { plan, notes, proof, update } = apply(work + agreement, routes, kit);
    expect(plan.lines).toEqual([]);
    expect(proof).toEqual([]);
    expect(plan.prewire).toEqual(routes);
    expect(plan.labor).toEqual([]);
    expect(notes()).toContain('compatibility');
    expect(notes()).not.toContain('before pricing');
    const before = structuredClone(plan);
    update();
    expect(plan).toEqual(before);
  });

  it.each([
    agreement.replace('Customer:', 'Installer:'),
    agreement.replace('Installer:', 'Electrician:'),
    agreement.replace('four keystone', 'three keystone'),
    agreement.replace('four runs', 'five runs'),
    agreement.replace('those four lines', 'those three lines'),
    agreement.replace('are compatible', 'might be compatible'),
    agreement.replace('We’ll use', 'We might use'),
    agreement.replace('including the jumpers', 'except the jumpers'),
    agreement.replace('That’s enough', 'That’s not enough'),
    agreement.replace('labor only', 'possibly labor only'),
    agreement.replace(reply, 'Owner: Another matter.\n' + reply),
    agreement + '\nOwner: I can’t find those jumpers.',
    agreement + '\nOwner: Order two more boxes.',
    agreement + '\nPrivate: Order extra cable for $45.',
    agreement + '\nInstaller: We can’t use the jacks.',
    agreement + '\nCustomer: Hold off.',
    agreement + '\nInstaller: The cable is damaged.',
    agreement + '\nInstaller: We’ll supply the patch cords.',
  ])('does not claim all customer parts are agreed when evidence conflicts (%#)', (text) => {
    expect(ownerSuppliedDataCable(text)).toBe(false);
    const result = apply(work + text, routes, kit);
    expect(result.plan.lines).toEqual([]);
    expect(result.notes()).toContain('Confirm the customer-supplied cable');
  });
  it('does not change a manual row or suppress review for a count mismatch', () => {
    const manual = line('manual');
    const result = apply(work + agreement, [routes[0]], [...kit, manual]);
    expect(result.plan.lines).toEqual([manual]);
    expect(result.notes()).toContain('each run');
  });
});
