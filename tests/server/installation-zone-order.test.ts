import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { cleanTranscript, type Requirement } from '../../server/proposals/consultations/design';
import { zoneOrder, zoneScope, verifiedZoneWork } from '../../server/proposals/consultations/installation-zone-order';

const amp: DraftLine = {
  source: 'pricelist',
  key: 'A',
  productId: 'unit',
  name: 'Sonos Amp',
  manufacturer: 'Sonos',
  model: 'Amp',
  sku: 'Sonos-Amp',
  category: 'Audio',
  quantity: 1,
  room: 'Utility Closet',
  system: 'Audio',
  note: '',
  costCents: 29000,
  priceCents: 47500,
  msrpCents: 50000,
  laborHoursPerUnit: 0.5,
  taxable: true,
  imageUrl: '',
};
function speaker(sku: string, priceCents: number): DraftLine {
  return {
    ...amp,
    key: '',
    room: '',
    sku,
    model: 'Director ' + sku,
    productId: sku,
    name: 'Origin Acoustics 8" Director Ceiling Speaker',
    manufacturer: 'Origin Acoustics',
    priceCents,
  };
}
function route(room: string, evidence: string, endpoint: PrewireRoute['endpoint'] = 'speaker'): PrewireRoute {
  return {
    room,
    evidence,
    endpoint,
    status: 'unknown',
    locations: endpoint === 'speaker' ? 2 : 1,
    cablesPerLocation: 1,
    path: '',
    access: 'unknown',
    cuts: false,
    transition: false,
  };
}
function prepare(room: string, prewire: PrewireRoute[]): DraftPlan {
  return {
    lines: [{ ...amp, room }],
    title: 'Audio',
    summary: '',
    scope: '',
    prewire,
    rooms: [room],
    assumptions: [],
    labor: [],
    openQuestions: [],
    finished: false,
  };
}
function scope(plan: DraftPlan, source: string) {
  const notes: string[] = [];
  zoneScope(plan, source, (_, paragraph) => notes.push(paragraph));
  return notes.join(' ');
}
const wire = 'Run speaker wire to the Utility Closet.';
const order = "I'll supply two D87s, two D85s and one additional Sonos Amp.";
const conversation = [
  'Customer: We have a Sonos Amp in the moving crate.',
  'Installer: That is a Sonos Amp in good shape.',
  'Installer: Listen to the Origin Acoustics D85 and the D87.',
  'Installer: We discussed the standard D85s in the library.',
  'Installer: ' + wire,
  'Installer: That is four home runs.',
  "Electrician: We'll supply the cable, run it, label it and test it.",
  'Installer: The electrician is handling the rough wiring.',
  "Installer: Before insulation we'll use the templates and mark four locations.",
  'Installer: After paint we cut in the speakers, connect both ends and set up both amps.',
  'Customer: Use the better pair in the loft.',
  'Customer: I want the standard ones in the library.',
  'Customer: Please include another Sonos Amp.',
  'Installer: ' + order,
];
function pair() {
  const products = [{ ...amp }, speaker('D85', 32100), speaker('D87', 53123)];
  const units = new Map(products.map((p) => [p.productId, { unit: 'Each' }]));
  const plan = prepare(amp.room, [route('Library', wire), route('Loft', wire)]);
  const needs: Requirement[] = [
    {
      model: 'D85',
      room: 'Library',
      role: 'ceilingSpeaker',
      quantity: 2,
      state: 'include',
      cites: [12, 14],
      anchor: 'two D85s',
    },
    {
      model: 'D87',
      room: 'Loft',
      role: 'ceilingSpeaker',
      quantity: 2,
      state: 'include',
      cites: [11, 14],
      anchor: 'two D87s',
    },
  ];
  const owned = [{ room: amp.room, quantity: 1, productId: amp.productId, cites: [1, 2, 5, 10] }];
  const evidence: { lineKey: string; quote: string }[] = [];
  const turns = [...conversation];
  const apply = (block = false) => {
    const finish = zoneOrder(
      plan,
      needs,
      owned,
      products,
      units,
      cleanTranscript(turns.join('\n')),
      evidence,
      (room) => block && room === 'Library',
    );
    finish?.();
    return !!finish;
  };
  return { plan, needs, owned, products, units, turns, evidence, apply };
}

it('prices individual speakers in their selected rooms, keeps the owned Amp at zero, and leaves the rough wiring to the trade', () => {
  const { plan, turns, evidence, apply } = pair();
  expect(apply()).toBe(true);
  const source = turns.join('\n');
  expect(plan.lines.map((l) => [l.sku, l.quantity, l.room, l.priceCents])).toEqual([
    ['Sonos-Amp', 1, amp.room, 47500],
    ['D85', 2, 'Library', 32100],
    ['D87', 2, 'Loft', 53123],
    ['Sonos-Amp', 1, amp.room, 0],
  ]);
  expect(plan.lines[3]).toMatchObject({
    taxable: false,
    costCents: 0,
    msrpCents: null,
    clientSupplied: true,
    laborHoursPerUnit: 0.5,
  });
  expect(new Set(plan.lines.map((l) => l.key)).size).toBe(4);
  expect(evidence.map((s) => s.lineKey)).toEqual(plan.lines.slice(1).map((l) => l.key));
  expect(plan.prewire?.map((l) => [l.status, l.locations, l.cablesPerLocation])).toEqual([
    ['others', 2, 1],
    ['others', 2, 1],
  ]);
  expect(verifiedZoneWork(plan, source)).toBe('zones');
  expect(scope(plan, source)).toContain('both ends');
  expect(scope(plan, source)).not.toMatch(/moving crate|builder|Installer:/i);
  plan.lines.push({ ...amp, sku: 'Parts & Materials', name: 'Installation Parts and Materials' });
  expect(verifiedZoneWork(plan, source)).toBe('zones');
  plan.lines.push({ ...amp, sku: 'Connect', name: 'Connect' });
  expect(verifiedZoneWork(plan, source)).toBeUndefined();
  expect(scope(plan, source)).toBe('');
});

it('can resolve exact model choices without a standard/upgraded comparison and preserve separate network handoff evidence', () => {
  const x = pair();
  x.turns[2] = 'Installer: These are Origin D87s and D85s.';
  x.turns[3] = 'Installer: Here is the cut sheet.';
  x.turns[10] = 'Client: Use D87s in the loft.';
  x.turns[11] = 'Client: Use D85s in the library.';
  const handoff = 'We will have the two data jacks ready and outlets installed.';
  x.turns.splice(14, 0, 'Electrician: ' + handoff);
  x.needs.push({
    model: '',
    role: 'dataWire',
    room: amp.room,
    state: 'others',
    quantity: 2,
    cites: [15],
    anchor: 'two data jacks',
  });
  x.plan.prewire!.push(route(amp.room, handoff, 'data'));
  expect(x.apply()).toBe(true);
  expect(x.plan.prewire?.at(-1)).toMatchObject({
    status: 'others',
    locations: 2,
    cablesPerLocation: 1,
    evidence: handoff,
  });
  expect(verifiedZoneWork(x.plan, x.turns.join('\n'))).toBe('zones');
  expect(scope(x.plan, x.turns.join('\n'))).toContain('wiring contractor');
  x.turns.push('Client: Cancel it.');
  expect(verifiedZoneWork(x.plan, x.turns.join('\n'))).toBeUndefined();
});

const invalid: Record<string, (t: ReturnType<typeof pair>) => void> = {
  'no labor rate': (t) => {
    t.products[1].laborHoursPerUnit = 0;
  },
  'unpriced owned setup': (t) => {
    t.plan.lines[0].laborHoursPerUnit = 0;
  },
  'catalog price changed': (t) => {
    t.products[0].priceCents = 1;
  },
  'unsafe evidence': (t) => {
    t.turns[11] = 'Customer: Use the standard speakers in the library, our password is secret.';
  },
  'price missing': (t) => {
    t.products[1].priceCents = 0;
  },
  'catalog pair': (t) => {
    t.units.set('D87', { unit: 'Pair' });
  },
  'kit name': (t) => {
    t.products[1].name += ' Kit';
  },
  'wrong brand': (t) => {
    t.products[2].manufacturer = 'Other';
  },
  'duplicated SKU': (t) => {
    t.products.push({ ...t.products[1], productId: 'other' });
  },
  'reversed locations': (t) => {
    t.needs[1].room = 'Library';
    t.needs[0].room = 'Loft';
  },
  'withdrawn sale': (t) => t.turns.push('Customer: Cancel that order.'),
  'new quantity': (t) => t.turns.push('Customer: Actually, just buy one speaker.'),
  'owner supplied both': (t) => t.turns.push('Customer: I will buy the second Amp myself.'),
  'different manufacturer': (t) => {
    t.turns[2] = 'Installer: Listen to the Definitive D85 and D87.';
  },
  'missing original': (t) => {
    t.owned[0].productId = 'other';
  },
  'wrong citation': (t) => {
    t.owned[0].cites = [1, 5, 10];
  },
  'unsupported anchor': (t) => {
    t.needs[1].anchor = 'two D83s';
  },
  'missing room confirmation': (t) => {
    t.needs[0].cites = [14];
  },
  'uncertain instruction': (t) => {
    t.turns[10] = 'Customer: We might use D87s in the loft.';
  },
  'old device sold': (t) => {
    t.turns[0] = 'Customer: I sold my Sonos Amp.';
  },
  'rejected layout': (t) => {
    t.turns.push('Customer: Skip the layout visit.');
  },
  'ambiguous quote': (t) => {
    t.turns[13] = 'Installer: ' + order.replace('two D85s', 'two pairs of D85s');
  },
  'wrong speaker routing': (t) => {
    t.plan.prewire![0].room = 'Bedroom';
  },
  'an additional route': (t) => {
    t.plan.prewire!.push(route('Loft', wire));
  },
  'active prewire': (t) => {
    t.plan.prewire![0].status = 'new';
  },
  'wiring offer withdrawn': (t) => {
    t.turns[6] = 'Electrician: We cannot supply, run, label or test anything.';
  },
  'missing network proof': (t) => {
    t.plan.prewire!.push(route(amp.room, wire, 'data'));
  },
  'additional rooms requested': (t) => {
    t.turns.push('Customer: We want another pair.');
  },
  'wrong wiring count': (t) => {
    t.plan.prewire![1].locations = 3;
  },
  'no install': (t) => {
    t.turns.push('Customer: Actually this is delivery only.');
  },
  'owner declined': (t) => {
    t.turns.push('Customer: No.');
  },
  'contradictory mapping': (t) => {
    t.turns[10] = 'Customer: Use the better D85s in the loft.';
  },
  'unusable amp': (t) => {
    t.turns.push('Customer: The old Amp is broken.');
  },
  'missing installer approval': (t) => {
    t.turns[13] = 'Customer: ' + order;
  },
  'unconfirmed amp price': (t) => {
    t.plan.lines[0].priceCents = 0;
  },
};
it.each(Object.keys(invalid))('does not override ordinary review for %s', (key) => {
  const x = pair();
  invalid[key](x);
  const before = structuredClone(x.plan);
  expect(x.apply()).toBe(false);
  expect(x.plan).toEqual(before);
  expect(x.evidence).toEqual([]);
});
it('honors the installation hold and quantity limits', () => {
  const x = pair();
  expect(x.apply(true)).toBe(false);
  x.needs[0].quantity = 4;
  expect(x.apply()).toBe(false);
});

const intact = 'There are two working speakers and both runs tested good.';
const wall = 'We will reuse the existing data jack.';
const replacement = [
  'Client: I want the player in the studio with a single volume.',
  'ProTech: ' + intact,
  'ProTech: Connect a Sonos Amp to that player with its line input.',
  'ProTech: ' + wall,
  'ProTech: We will install a Sonos Amp.',
  'ProTech: Test both speakers before we leave.',
].join('\n');
function reuse(source: string) {
  const plan = prepare('Studio', [route('Studio', intact), route('Studio', wall, 'data')]);
  zoneOrder(plan, [], [], [amp], new Map([['unit', { unit: 'Each' }]]), cleanTranscript(source), [], () => false);
  return plan;
}
it('recognizes a single retained feed without new speakers, pulls or extra promised setup', () => {
  const plan = reuse(replacement);
  expect(verifiedZoneWork(plan, replacement)).toBe('showroom');
  expect(plan.prewire?.map((r) => r.status)).toEqual(['reuse', 'reuse']);
  expect(plan.lines).toHaveLength(1);
  expect(scope(plan, replacement)).toContain('analog line input');
  expect(scope(plan, replacement)).not.toMatch(/receiver|restart|tablet/);
});
it.each(['Cancel it.', 'I only want equipment only.', 'Please add a second zone.', 'We need new speakers instead.'])(
  'does not assume a simple visit after %s',
  (text) => {
    const source = replacement + '\nClient: ' + text;
    expect(verifiedZoneWork(reuse(source), source)).toBeUndefined();
    expect(scope(reuse(replacement), source)).toBe('');
  },
);
it('links tested controls to explicit commitments, and leaves transcript details private', () => {
  const experience = [
    'Customer: Can we set a limit so we do not have a problem?',
    'Customer: Can we control this on a tablet?',
    'ProTech: Yes, we will set the limit.',
    'ProTech: We will also set that up on your phone.',
    'ProTech: We will check automatic playback after a power cycle.',
    replacement,
  ].join('\n');
  const text = scope(reuse(experience), experience);
  expect(text).toContain('volume limit');
  expect(text).toContain('restart');
  expect(text).not.toContain('have a problem');
  const negative = experience.replace('we will set the limit', "we can't set the limit");
  expect(scope(reuse(negative), negative)).not.toContain('volume limit');
});
