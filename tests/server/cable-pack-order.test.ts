import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import type { Requirement } from '../../server/proposals/consultations/design';
import {
  addInstallationMaterials,
  hasCablePackRequest,
  materialSkus,
  ownerSuppliedDataCable,
} from '../../server/proposals/consultations/installation-materials';

const defaultCable = 'NST-CAT6-1000-BLU';
const product = (sku = defaultCable, key = ''): DraftLine => ({
  sku,
  key,
  productId: 'test-' + sku,
  source: 'pricelist',
  model: sku,
  name: sku,
  manufacturer: 'Test',
  room: 'Office',
  system: 'Wiring',
  category: 'Cable',
  imageUrl: '',
  note: '',
  taxable: true,
  quantity: 1,
  priceCents: 12033,
  costCents: 6748,
  msrpCents: null,
  laborHoursPerUnit: 7,
});
const stock = materialSkus.map((s) => product(s));
const question = 'Could you supply six boxes of blue Cat 6, the thousand foot size, including what gets used here?';
const agreed =
  '[00:01:32] Customer: ' +
  question +
  ' I want to keep any remaining wire.\n[00:01:50] Installer: Sure. We can leave it here.';
const route = (status: PrewireRoute['status'] = 'new', count = 3): PrewireRoute => ({
  room: 'Office',
  endpoint: 'data',
  status,
  locations: 1,
  cablesPerLocation: count,
  path: 'rack-office',
  access: 'open',
  transition: false,
  cuts: false,
  evidence: 'Pull ' + count + ' new Cat6 cables to the office.',
});
function apply(
  words: string,
  routes: PrewireRoute[] = [],
  lines: DraftLine[] = [],
  requirements: Requirement[] = [],
  catalog = stock,
) {
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    assumptions: [],
    finished: true,
    openQuestions: [],
    labor: [],
    rooms: ['Office'],
    prewire: structuredClone(routes),
    lines: structuredClone(lines),
  };
  const proof = lines.map(({ key }) => ({ lineKey: key, quote: 'Initial product' }));
  const text = [...routes.map((r) => r.evidence), words].join('\n');
  const update = () => addInstallationMaterials(plan, catalog, text, proof, requirements);
  update();
  return { plan, proof, update };
}

describe('a confirmed wire stock purchase is independent of the pull', () => {
  it.each([
    "If that box gives us Ethernet, we can put our router right here.",
    "We can put the router beside their fiber box and use Ethernet for the uplink.",
    "Put the Cat six runs in the box behind the television.",
    "Bring the TV box in while we test Ethernet.",
    "Please put the box next to the Ethernet outlet.",
    "Add a box behind the TV for the Cat6 drops.",
  ])('keeps a provisional takeoff when the box is equipment or a wall opening (%#)', (text) => {
    expect(hasCablePackRequest(text)).toBe(false);
    expect(apply(text).plan.lines).toHaveLength(0);
    const initial = [product(defaultCable, 'D1')];
    const { plan } = apply(text, [route()], initial);
    expect(plan.lines).toEqual(initial);
    expect(plan.openQuestions.join(' ')).not.toContain('Confirm the data cable order');
    expect(plan.openQuestions.join(' ')).toContain('provisional minimum');
    expect(apply(text + '\n' + agreed, [route()], initial).plan.lines).toMatchObject([
      { sku: defaultCable, quantity: 6, laborHoursPerUnit: 0 },
    ]);
  });

  it.each([
    'Order two boxes of nails for the Cat6 run.',
    'Order two boxes of the nails for the Cat6 run.',
    'Bring four boxes of screws and pull Cat6 in the office.',
    'Provide three boxes for Cat6 drops.',
    'Include six boxes for the speaker wire in the wall.',
  ])('does not charge for a full pull box based on a different product (%#)', (text) => {
    expect(apply(text).plan.lines).toHaveLength(0);
  });

  it.each([
    ['We need four boxes of screws for those Cat6 runs.', 1],
    ['We need more than one box of fasteners for Cat6.', 1],
    ['We need more than one box of blue Cat6.', 2],
    ['We need four boxes of blue riser Cat6.', 4],
  ] as const)('ties the stock minimum to the contents of the package (%#)', (text, quantity) => {
    expect(apply(text, [route()]).plan.lines).toMatchObject([{ sku: defaultCable, quantity }]);
  });

  it.each(['new', 'others'] as const)('keeps the exact agreed stock when the pull status is %s', (status) => {
    const words = agreed.replace('six boxes of blue', 'four boxes of the blue');
    const pulls = [route(status, 4)];
    const { plan, proof } = apply(words, pulls);
    expect(plan.lines).toMatchObject([{ sku: defaultCable, quantity: 4, laborHoursPerUnit: 0 }]);
    expect(proof[0]?.quote).toBe(question.replace('six boxes of blue', 'four boxes of the blue'));
    expect(plan.prewire).toEqual(pulls);
    expect(plan.labor).toEqual([]);
  });

  it('keeps the stock order when a single station changes the number of runs', () => {
    const pulls = [4, 3, 2, 1].map((count, index) => ({ ...route('new', count), room: 'Station ' + index }));
    const order = 'Quote two full thousand-foot boxes of blue Cat six for the floor.';
    const { plan } = apply(order + ' One line at the last station. That will not change our order for wire.', pulls);
    expect(plan.lines).toMatchObject([{ sku: defaultCable, quantity: 2, laborHoursPerUnit: 0 }]);
    expect(plan.prewire).toEqual(pulls);
    expect(plan.labor).toEqual([]);
  });

  it('retires only confirmed catalog and stock reminders after a successful purchase', () => {
    const catalogCheck = 'Design review · Verify application of ' + defaultCable + ' before adding it.';
    const rating = 'Design review · Measure 3 data runs and service loops.';
    const takeoff = rating + ' Verify cable rating and stock quantity before quoting.';
    const other = 'Design review · Verify application of the wall panel before adding it.';
    for (const inventory of [[], stock]) {
      const { plan, update } = apply(agreed, [route()], [], [], inventory);
      plan.openQuestions.push(catalogCheck, takeoff, other);
      update();
      expect(plan.openQuestions).toContain(other);
      if (inventory.length) {
        expect(plan.openQuestions).not.toContain(catalogCheck);
        expect(plan.openQuestions).not.toContain(takeoff);
        expect(plan.openQuestions.join(' ')).toContain('rating and usable length of the ordered cable');
      } else {
        expect(plan.openQuestions).toContain(catalogCheck);
        expect(plan.openQuestions).toContain(takeoff);
      }
    }
  });

  it.each([1, 3, 6, 11])(
    'quotes exactly the ordered quantity for %i pulls and one consolidated stock line',
    (count) => {
      const rows = [route('new', count)];
      const prior = [product(defaultCable, 'D1'), { ...product(defaultCable, 'L2'), quantity: count }];
      const result = apply(agreed, rows, prior);
      const before = structuredClone(result.plan);
      expect(result.plan.lines).toEqual([
        expect.objectContaining({
          sku: defaultCable,
          quantity: 6,
          laborHoursPerUnit: 0,
          priceCents: 12033,
          costCents: 6748,
        }),
      ]);
      expect(result.proof).toEqual([{ lineKey: result.plan.lines[0].key, quote: question }]);
      expect(result.plan.prewire).toEqual(rows);
      expect(result.plan.labor).toEqual([]);
      result.update();
      expect(result.plan).toEqual(before);
      expect(result.proof).toHaveLength(1);
      expect(stock.find((l) => l.sku === defaultCable)?.laborHoursPerUnit).toBe(7);
    },
  );

  it.each(['others', 'unknown'] as const)(
    'continues to quote ordered stock for %s without inventing a pull',
    (status) => {
      const rows = [{ ...route(status), evidence: 'The electrician will pull the three Cat6 cables.' }];
      const req: Requirement = {
        role: 'dataWire',
        state: 'others',
        room: 'Office',
        quantity: 3,
        anchor: rows[0].evidence,
        cites: [1],
        model: '',
      };
      const { plan } = apply('We have the Cat 6 jacks.\n' + agreed, rows, [], [req]);
      expect(plan.lines.map((l) => [l.sku, l.quantity, l.laborHoursPerUnit])).toEqual([[defaultCable, 6, 0]]);
      expect(plan.prewire).toEqual(rows);
      expect(plan.labor).toEqual([]);
    },
  );

  it('distinguishes an approved quantity from installed footage, no-install jobs and pack capacity', () => {
    const desk = { ...route(), evidence: 'Pull three Cat6 lines together, fifty feet each including slack.' };
    const measured = apply(agreed.replace('six boxes', 'four boxes'), [desk]);
    expect(measured.plan.lines[0]?.quantity).toBe(4);
    const aggregate = apply('Cat6 total 180 feet including slack. Include five boxes of Cat6.', [route()]);
    expect(aggregate.plan.lines[0]?.quantity).toBe(5);
    const requirement = 'Supply only. Please include two 1000-ft boxes of Cat6.';
    expect(hasCablePackRequest(requirement)).toBe(true);
    const { plan } = apply(requirement);
    expect(plan.lines[0]).toMatchObject({ quantity: 2, laborHoursPerUnit: 0 });
    expect(plan.prewire).toEqual([]);
    expect(plan.labor).toEqual([]);
  });

  it('respects recognized cable specifications, quantities and catalog pack sizes', () => {
    const { plan } = apply('Please quote 8 boxes of blue Cat6A. Supply two 500-foot reels of white 14/2 speaker wire.');
    expect(plan.lines.map((l) => [l.sku, l.quantity])).toEqual([
      ['SP-CAT6A-1000-BLU', 8],
      ['SP-142-500-WHT', 2],
    ]);
    expect(apply('Provide two rolls of 22/2 alarm wire.').plan.lines[0]?.sku).toBe('SB-222PL-SLD-500-WH');
    const delegated = apply('Include 2 boxes of Cat6, the electrician will pull each line.');
    expect(delegated.plan.lines[0]).toMatchObject({ quantity: 2, sku: defaultCable });
  });

  it.each([
    question,
    question + ' No.',
    question + ' Sure, but only if there is enough stock.',
    question + ' Sure?',
    question + ' The budget is $500. Yes.',
    question + ' Should we do this later? Yes.',
    question + ' Yes, for $820.',
    question + ' Private: Yes.',
    'Speaker 1: ' + question + '\nSpeaker 1: Sure.',
    'Installer: ' + question + '\nCustomer: Yes.',
    'Owner: ' + question + '\nInstaller: Yes, four.',
    'Include two boxes of Cat6 for $600.',
    'Put two boxes of Cat6 into storage.',
    'Supply 6 boxes of Cat6. Scratch that.',
    'Order four boxes of Cat6. Make that six boxes.',
    'Provide 4 boxes of Cat6. Include 4 boxes of plenum Cat6.',
    'I will supply 6 boxes of Cat 6.',
    'Could I bring six boxes of Cat 6? Sure.',
    'Please order 4 or 5 boxes of Cat6.',
    'Include three boxes of green Cat6.',
    'Include three boxes of the green Cat6.',
    'Include 4 boxes of Cat5e.',
    'Include 2 boxes of Cat6, 500 ft each.',
    'Include 2 boxes of Cat6. Use 2500 ft of Cat6 total.',
    'Include 2 boxes of Cat6. Order three boxes of Cat6.',
    'Include 2 boxes of Cat6. Bill by the foot.',
    'Bring six boxes of Cat6. Our electrician will provide the cable.',
    'Labor only. Include 4 boxes of Cat 6.',
    agreed + ' Actually cancel the order.',
    agreed + ' The owner has the cable.',
    agreed + ' Forget the boxes.',
    agreed + ' Skip those boxes for $400.',
    agreed + ' I will supply the wire.',
    agreed + ' Owner supplied Cat6.',
  ])('holds unconfirmed, withdrawn, conflicting or supplied cable (%#)', (text) => {
    const result = apply(text, [route()], [product(defaultCable, 'D1'), product(defaultCable, 'L2')]);
    expect(result.plan.lines).toEqual([]);
    expect(result.proof).toEqual([]);
  });

  it('requires a verifiable catalog product and leaves hand-entered equipment alone', () => {
    const ours = product(defaultCable, 'manual');
    expect(apply(agreed, [], [ours]).plan.lines).toEqual([ours]);
    for (const catalog of [[], [...stock, product()], [{ ...product(), priceCents: 0 }]]) {
      const result = apply(agreed, [], [], [], catalog);
      expect(result.plan.lines).toEqual([]);
      expect(result.plan.finished).toBe(false);
    }
    expect(apply('Include a box of Cat 6 jacks.').plan.lines.some((l) => l.sku === defaultCable)).toBe(false);
    expect(hasCablePackRequest('Quote two boxes of Cat6 jacks.')).toBe(false);
  });
});

describe('customer cable for our installation', () => {
  const offer = '[00:02:12] Client: I put four boxes of Cat6 in the closet. Can you use it?';
  const yes = "[00:02:25] Installer: That's enough. We'll use yours.";
  const agreedSupply = offer + '\n' + yes;
  it.each([
    agreedSupply,
    "Owner: We have three rolls of Cat 6 from the supply house. Use those.\nTechnician: Your wire's fine.",
    "Morgan: We bought four boxes of blue Cat six.\nBen: We'll use your cable.",
  ])('keeps the pulls and removes the generated sale after clear agreement (%#)', (text) => {
    expect(ownerSuppliedDataCable(text)).toBe(true);
    const pulls = [route('new', 4)];
    const { plan, update, proof } = apply(text, pulls, [product(defaultCable, 'D1'), product(defaultCable, 'L2')]);
    update();
    expect(plan.prewire).toEqual(pulls);
    expect(plan.lines).toEqual([]);
    expect(proof).toEqual([]);
    expect(plan.openQuestions.join(' ')).not.toMatch(/cable order|responsibility for data cable|stock quantity/);
  });

  it('only retires the existing stock reminder, keeping other cable and equipment checks', () => {
    const req: Requirement = {
      role: 'dataWire',
      state: 'existing',
      room: 'Closet',
      quantity: null,
      anchor: 'boxes of Cat6',
      model: '',
      cites: [2],
    };
    const { plan, update } = apply(agreedSupply, [route()], [], [req]);
    const stockCheck = 'Verify existing or separately supplied dataWire in Closet and any contracted installation labor.';
    const outletCheck = stockCheck.replace('Closet', 'Home Office');
    const deviceCheck = stockCheck.replace('dataWire', 'switch');
    const measure = 'Design review · Measure 3 data runs and service loops.';
    plan.openQuestions.push(
      stockCheck,
      outletCheck,
      deviceCheck,
      measure + ' Verify cable rating and stock quantity before quoting.',
    );
    update();
    expect(plan.openQuestions).toEqual([
      outletCheck,
      deviceCheck,
      measure + ' Check the rating and usable length of the customer’s cable.',
    ]);
  });

  it('preserves a separately approved purchase for a different kind of wire', () => {
    const text = agreedSupply + '\nInclude two full 500-foot rolls of white 14/2 speaker wire.';
    expect(ownerSuppliedDataCable(text)).toBe(true);
    const { plan } = apply(text, [route()]);
    expect(plan.lines).toMatchObject([{ sku: 'SP-142-500-WHT', quantity: 2, laborHoursPerUnit: 0 }]);
  });

  it.each([
    offer,
    offer + '\nClient: Yes.',
    offer + '\nInstaller: We might use yours.',
    offer + "\nInstaller: We'll use yours if the rating is right.",
    offer + "\nInstaller: We'll use yours for the office only.",
    offer + "\nInstaller: We'll use yours. We might need more.",
    offer.replace('four', 'zero') + '\n' + yes,
    offer + '\nOwner: Another question.\n' + yes,
    agreedSupply + '\nClient: Order two more boxes.',
    agreedSupply + '\nClient: Supply a box of Cat6 instead.',
    agreedSupply + '\nInstaller: Actually we can’t use yours.',
    agreedSupply + '\nClient: Scratch that.',
    agreedSupply + '\nClient: The cable is damaged.',
    agreedSupply + '\nPrivate: Bring two more boxes for $380.',
  ])('keeps a hold when the agreement is absent, conditional or changed (%#)', (text) => {
    expect(ownerSuppliedDataCable(text)).toBe(false);
    const { plan } = apply(text, [route()], [product(defaultCable, 'D1')]);
    expect(plan.lines).toEqual([]);
    expect(plan.openQuestions.join(' ')).toContain('data cable order');
  });

  it('protects hand-entered stock, and does not infer bulk cable from owner jacks or patch cords', () => {
    const manual = product(defaultCable, 'manual');
    const { plan } = apply(agreedSupply, [route()], [manual]);
    expect(plan.lines).toEqual([manual]);
    expect(plan.openQuestions.join(' ')).toContain('data cable order');
    for (const part of ['jacks', 'patch cords']) {
      const text = agreedSupply.replace('Cat6', 'Cat6 ' + part) + '\n' + agreed;
      expect(ownerSuppliedDataCable(text)).toBe(false);
      expect(apply(text, [route()]).plan.lines).toMatchObject([{ sku: defaultCable, quantity: 6 }]);
    }
  });
});
