import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { hardwareFor } from '@shared/network-planner';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { checkDependencies } from '../../server/proposals/consultations/estimate-dependencies';
import { switchCapacity } from '../../server/proposals/consultations/design-capacity';

const compact = 'AN-220-SW-R-8-POE';
const alias = hardwareFor(compact)!.aliases![0];
const standard = 'AN-220-SW-R-16-POE';
const stock = ['AN-320-AP-I', 'AN-520-AP-I', 'AN-520-AP-O', 'AN-820-AP-I', standard, alias, 'WB-800-FP'].map(
  (sku): DraftLine => ({
    key: '',
    productId: sku,
    sku,
    source: 'pricelist',
    model: sku,
    name: sku + ' ' + (sku.includes('-AP-') ? 'Access point' : 'Network switch'),
    manufacturer: 'Araknis Networks',
    category: 'Network',
    quantity: 1,
    room: '',
    system: '',
    note: '',
    costCents: 50,
    priceCents: 100,
    msrpCents: null,
    taxable: true,
    laborHoursPerUnit: 0.5,
    imageUrl: '',
  }),
);
function ap(room: string, cites: number[], patch: Partial<Requirement> = {}): Requirement {
  return { role: 'ap', state: 'include', room, cites, model: '', quantity: 1, ...patch };
}
function design(words: string[], rows: Requirement[], prewire: PrewireRoute[] = [], catalog = stock) {
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    rooms: [],
    lines: [],
    labor: [],
    openQuestions: [],
    assumptions: [],
    finished: false,
    prewire,
  };
  const proof: { lineKey: string; quote: string }[] = [];
  compileDesign(plan, rows, catalog, words.join('\n'), proof, []);
  return {
    skus: plan.lines.map((p) => p.sku),
    rooms: plan.lines.map((p) => p.room),
    proof,
    questions: plan.openQuestions.join(' '),
  };
}
const expanded = [
  'Owner: One in the lounge and one by the studio.',
  "Installer: I'll install one Araknis 320 indoor AP in each room.",
  'Owner: We also work in the library.',
  'Installer: The same 320 for the library.',
  'Owner: Include all three indoor APs.',
];
const rooms = [ap('Studio', [1, 2, 5]), ap('Lounge', [1, 2, 5]), ap('Library', [2, 3, 4, 5])];
const swap = [
  'Customer: One in the loft, another one in the foyer and one in the playroom.',
  'Technician: The one in the foyer is a sensor.',
  'The other two are the existing APs.',
  'Both have their own data line.',
  'We will install two Araknis 520 indoor units.',
  'Customer: Go ahead.',
];
const old = [ap('Loft', [1, 2, 3, 4, 5, 6]), ap('Playroom', [1, 2, 3, 4, 5, 6])];

describe('walkthroughs with a jointly approved indoor order', () => {
  it('binds each device to a distinct room and the same confirmed model, excluding the outdoor option', () => {
    const r = design(
      [...expanded, 'Owner: We can discuss the garden next year.'],
      [...rooms, ap('Garden', [6], { state: 'optional', role: 'outdoorAP' })],
    );
    expect(r.skus).toEqual(Array(3).fill('AN-320-AP-I'));
    expect(r.rooms).toEqual(rooms.map((r) => r.room));
    expect(r.proof.map((e) => e.quote)).toEqual(Array(3).fill(expanded[1]));
  });
  it('checks the actual AP inventory after an installer identifies an unrelated device', () => {
    const r = design(swap, old);
    expect(r.skus).toEqual(['AN-520-AP-I', 'AN-520-AP-I']);
    expect(r.rooms).toEqual(['Loft', 'Playroom']);
    expect(design(swap, [old[0], { ...old[1], room: 'Foyer' }]).skus).toEqual([]);
  });
  it('requires an independent placement for a pointed-out device and isolates a declined accessory', () => {
    const words = [...swap, 'Customer: Do we need a rack?', 'Customer: Let’s pass on that.'];
    words[0] = 'Customer: One right here, one in the foyer and another one in the playroom.';
    const room = 'Existing access point near the switch';
    const rows = [{ ...old[0], room }, old[1], ap('Equipment wall', [7, 8], { role: 'rack', state: 'exclude' })];
    expect(design(words, rows).skus).toEqual([]);
    const data = ap(room, [1, 3, 4], { role: 'dataWire', state: 'existing' });
    expect(design(words, [...rows, data]).skus).toEqual(['AN-520-AP-I', 'AN-520-AP-I']);
    expect(design(words, [...rows.slice(0, 2), data]).skus).toEqual([]);
  });
  it.each([
    [0, 'Owner: One in the lounge or one by the studio.'],
    [1, 'Installer: I might install one Araknis 320 indoor AP in each room.'],
    [1, 'Customer: I will install one Araknis 320 indoor AP in each room.'],
    [2, 'Customer: Keep the old AP in the lounge.'],
    [3, 'Installer: Same 520 in the library.'],
    [3, 'Installer: Same 320 in the library if authorized.'],
    [4, 'Owner: Include the two indoor APs.'],
    [4, 'Owner: Include all three indoor APs?'],
    [4, 'Technician: Include all three indoor APs.'],
  ] as [number, string][])('declines unverified evidence at %i (%s)', (i, s) => {
    const updated = expanded.slice();
    updated[i] = s;
    expect(design(updated, rooms).skus).toEqual([]);
  });
  it.each([
    'Owner: Leave the loft alone.',
    'Customer: We have the new units already.',
    'Customer: We will order both ourselves.',
    'Customer: The contractor supplies both.',
    'Customer: That one is staying.',
    'Customer: Keep the existing radios.',
    'Customer: Those are for a future phase.',
    'Customer: Our electrician will provide them.',
    'Customer: Not now.',
    'Customer: Leave that out.',
    'Customer: Let’s pass on that.',
    'Customer: Those are mine.',
    'Owner: Private pricing note, cancel both.',
    'Owner: Make that one instead.',
    'Owner: Could we use 820s?',
    'Owner: Change to Wi-Fi 7.',
    'Owner: Hold off on one.',
  ])('blocks the entire purchase even for an uncited reversal (%s)', (s) => {
    expect(design([...swap, s], old).skus).toEqual([]);
  });
  it('does not fill a missing placement, conflicting model, or retained radio from an installation count', () => {
    for (const patch of [
      { room: 'Studio' },
      { room: 'Courtyard' },
      { cites: [1, 2] },
      { quantity: 2 },
      { model: 'AN-520-AP-I' },
      { state: 'existing' as const },
    ])
      expect(design(expanded, [...rooms.slice(0, 2), { ...rooms[2], ...patch }]).skus).toEqual([]);
    expect(
      design(
        expanded,
        rooms,
        [],
        stock.filter((p) => p.sku !== 'AN-320-AP-I'),
      ).skus,
    ).toEqual([]);
  });
  it('requires the location and acceptance to be grounded even when the exact model is supported', () => {
    for (const edit of [
      [2, 'Those are existing cameras.'],
      [5, 'Customer: I will check.'],
      [5, 'Technician: Yes.'],
    ] as [number, string][]) {
      const words = swap.slice();
      words[edit[0]] = edit[1];
      expect(design(words, old).skus).toEqual([]);
    }
  });
});

describe('powered compact switches', () => {
  const row = ap('Media cabinet', [1], { role: 'switch' });
  it('uses a verified catalog alias for a named powered replacement, retaining normal automatic sizing', () => {
    for (const words of [
      'Install an Araknis eight-port PoE switch.',
      'We will use an 8 port Araknis switch with power for the access points.',
    ])
      expect(design([words], [row]).skus).toEqual([alias]);
    expect(switchCapacity([], { catalog: stock }).sku).toBe(standard);
    expect(switchCapacity([], { requested: '8 ports', catalog: stock }).sku).toBeNull();
  });
  it.each([
    'We have an eight port Araknis PoE switch.',
    'Install an 8 port switch.',
    'Install an 8 port Araknis switch.',
    'Could we install an eight-port Araknis PoE switch?',
    'Use an 8 port Araknis switch or an injector.',
    'I use an Araknis 8 port PoE switch.',
    'Install an 8 port Araknis PoE++ switch.',
    'Install an 8 port Araknis PoE switch. Keep the old switch instead.',
  ])('cannot infer a compact powered order from %s', (words) => {
    expect(design([words], [row]).skus).toEqual([]);
  });
  it('requires catalog identity, headroom, port rating and spare ports, even for an explicit model', () => {
    const load = (quantity: number, sku = 'AN-520-AP-I') => [{ quantity, sku }];
    const opts = { requested: compact, catalog: stock };
    expect(switchCapacity(load(2), opts)).toMatchObject({ sku: alias, ports: 3, issues: [] });
    for (const catalog of [
      undefined,
      [],
      [...stock, { sku: compact, quantity: 1 }],
      [{ sku: 'AN-110-SW-R-8', quantity: 1 }],
    ])
      expect(switchCapacity(load(2), { ...opts, catalog }).sku).toBeNull();
    expect(switchCapacity(load(4), opts).sku).toBeNull();
    expect(switchCapacity(load(1, 'AN-530-AP-I'), opts).sku).toBeNull();
    expect(switchCapacity([], { ...opts, extraDrops: 8 }).sku).toBeNull();
  });
});

describe('route-backed network decisions', () => {
  const evidence = 'Both have network cable.';
  const speech = evidence + ' Use those lines again for the replacement devices.';
  const feed = (room: string, patch: Partial<PrewireRoute> = {}): PrewireRoute => ({
    room,
    endpoint: 'ap',
    status: 'reuse',
    locations: 1,
    cablesPerLocation: 1,
    path: '',
    cuts: false,
    access: 'unknown',
    transition: false,
    evidence,
    ...patch,
  });
  function cabling(routes: PrewireRoute[], words = speech) {
    const lines = ['Loft', 'Studio'].map((room) => ({ ...stock[1], room }));
    return checkDependencies({ summary: '', scope: '', lines, prewire: routes }, words).some(
      (g) => g.key === 'network.cabling',
    );
  }
  it('resolves only a complete set of confirmed existing feeds, keeping a check for any additional work', () => {
    const both = [feed('Loft'), feed('Studio')];
    expect(cabling(both)).toBe(false);
    expect(cabling(both, evidence)).toBe(true);
    expect(cabling(both, speech + ' Pull another Cat6 cable for the copier.')).toBe(true);
    expect(cabling([both[0]])).toBe(true);
    for (const fault of [
      { room: 'Loft' },
      { provisional: true },
      { locations: null },
      { endpoint: 'camera' as const },
      { cablesPerLocation: 2 },
      { evidence: 'The line was tested.' },
      { status: 'unknown' as const },
    ])
      expect(cabling([both[0], feed('Studio', fault)])).toBe(true);
  });
  it('matches a suggested AP pull to the exact later commitment and refuses provisional or unrelated routes', () => {
    const anchor = 'pull one Ethernet cable to the library';
    const words = ['Installer: We could ' + anchor + '.', 'Allow time for the library cable, terminated at both ends.'];
    const match = feed('Library', { status: 'new', evidence: anchor });
    const wire = ap('Library', [1, 2], { role: 'dataWire', anchor });
    const check = (route: PrewireRoute, turns = words) => design(turns, [wire], [route]).questions;
    expect(check(match)).not.toContain('conditional or excluded');
    expect(check(match, [words[0]])).toContain('conditional or excluded');
    for (const patch of [
      { provisional: true },
      { evidence: 'Ethernet cable' },
      { cablesPerLocation: 2 },
      { room: 'Office' },
    ])
      expect(check({ ...match, ...patch })).toContain('conditional or excluded');
  });
  it('keeps one shared data plate out of the rack accessories without discarding an unresolved hardware check', () => {
    const anchor = 'two Cat6 connections in a single plate';
    const row = ap('Studio', [1], { role: 'faceplate', anchor });
    const words = ['Installer: Fit ' + anchor + ' by the desk.'];
    const route = feed('Studio', { status: 'new', endpoint: 'data', evidence: anchor, cablesPerLocation: 2 });
    expect(design(words, [row], [route]).questions).not.toContain('faceplate');
    expect(design(words, [row], [{ ...route, provisional: true }]).questions).toContain('faceplate');
  });
});

describe('switch selection in spoken rack lists', () => {
  const unifi = 'USW-16-POE (42W)';
  const options = [...stock, {
    ...stock[0], manufacturer: 'UniFi', name: 'UniFi Switch Standard 16 PoE', productId: unifi, sku: unifi, model: unifi,
  }];
  const select = (words: string[], cites = [1], edits: Partial<Requirement> = {}) =>
    design(words, [ap('Media cabinet', cites, { role: 'switch', ...edits })], [], options);

  it.each(['UniFi for the cameras', 'Unify for the cameras', 'a unified turret', 'a UniFi Protect camera'])(
    'separates the security platform (%s) from the requested switch, retaining the original proof',
    (camera) => {
      const order = "We'll do an Arachnis sixteen-port PoE switch for the rack.";
      const result = select(['We will use ' + camera + '.', order], [1, 2]);
      expect(result.skus).toEqual([standard]);
      expect(result.proof.map((p) => p.quote)).toEqual([order]);
    },
  );

  it.each(['six port six watt box', '6-port WattBox', 'twelve port power strip'])(
    'counts switch ports separately from a %s',
    (power) => {
      const order = 'Include an Arachnos two hundred and twenty, a sixteen port PoE switch with a ' + power + '.';
      expect(select([order]).skus).toEqual([standard]);
    },
  );

  it.each([
    'Use a UniFi switch and an Arachnis sixteen port PoE switch.',
    'Use an Arachnos sixteen port PoE switch or a 24 port switch.',
    'Supply an Arachnis sixteen port PoE switch with a 6 port switch.',
    'Supply an Arachnis sixteen port PoE switch with a 6 port unit.',
    'Maybe use an Arachnis sixteen port PoE switch with a six port WattBox.',
    'Use an Arachnos sixteen port switch with a six port WattBox?',
    'Do not install an Arachnis sixteen port PoE switch.',
    'Use an Arachnos 16-port non-PoE switch.',
    'Select an Arachnos switch with a six-port WattBox.',
    'Include a sixteen-port PoE switch with a six-port WattBox if approved.',
    'Install an Arachnos 999 sixteen port PoE switch with a six port WattBox.',
  ])('leaves unclear and declined purchase on hold for %s', (text) => {
    expect(select([text]).skus).toEqual([]);
  });

  it('retains the requested switch brand in a commercial space and checks actual endpoint power', () => {
    const order = 'Add an Arachnis sixteen-port PoE switch for the rack.';
    const job = 'This is a commercial project.';
    expect(select([order, job]).skus).toEqual([standard]);
    expect(select(['Use a UniFi 16-port PoE switch.', job]).skus).toEqual([unifi]);
    expect(select(['Use UniFi for the cameras and the switch.', 'Install a 16-port PoE switch.'], [1, 2]).skus)
      .toEqual([unifi]);
    const words = [
      'Install five indoor access points in the main area.',
      'Install one outdoor access point on the deck.',
      'Include an Arachnos two hundred and twenty, a sixteen port PoE switch with a six port six watt box.',
    ];
    const rows = [
      ap('Main area', [1], { quantity: 5 }),
      ap('Deck', [2], { role: 'outdoorAP' }),
      ap('Cabinet', [3], { role: 'switch' }),
    ];
    const r = design(words, rows, [], options);
    expect(r.skus).toEqual(['AN-520-AP-I', 'AN-520-AP-O', standard]);
    const missing = options.filter((p) => p.sku !== standard);
    expect(design(words, rows, [], missing).skus).not.toContain(unifi);
  });

  it('does not let an earlier switch citation override later cancellation', () => {
    const order = 'Include an Arachnos sixteen port PoE switch with a six port WattBox.';
    expect(select([order, 'Skip the switch.']).skus).toEqual([]);
    expect(select([order, 'Keep the old switch instead.']).skus).toEqual([]);
    expect(select([order], [1], { state: 'optional' }).skus).toEqual([]);
    expect(select([order], [1], { state: 'others' }).skus).toEqual([]);
  });
});

describe('retired network platform in a wired replacement', () => {
  const router = 'AN-220-RT';
  const catalog = [...stock, { ...stock[0], name: 'Router', productId: router, sku: router, model: router }];
  const recap = [
    'The discs look like the eeros you were using.',
    "But Eero doesn't work well with.",
    'The coax lines, so we get you a different system.',
    'Hardwire the access points throughout the house.',
    'Supply a new router and a new switch.',
    'Install one access point upstairs.',
    'Install one access point downstairs.',
  ];
  const order = [
    ap('Cabinet', [1, 2, 3, 4], { role: 'network' }),
    ap('Cabinet', [5], { role: 'router' }),
    ap('Cabinet', [5], { role: 'switch' }),
    ap('Upstairs', [4, 6]),
    ap('Downstairs', [4, 7]),
  ];
  const build = (speech: string[], rows = order) => design(speech, rows, [], catalog);
  it('uses only approved hardware from the replacement order, without charging for the retired system', () => {
    const result = build(recap);
    expect(result.skus.sort()).toEqual([router, standard, 'AN-520-AP-I', 'AN-520-AP-I'].sort());
    expect(result.questions).not.toMatch(/requested (?:network|ap|router|switch)/);
    expect(result.proof.every((e) => !/eero/i.test(e.quote))).toBe(true);
  });

  it('also recognizes a direct equipment retirement without a performance complaint', () => {
    const speech = recap.slice();
    speech[1] = "We'll replace the existing Eero with a wired system.";
    speech[2] = 'The coax lines go to the closet.';
    expect(build(speech).skus.sort()).toEqual([router, standard, 'AN-520-AP-I', 'AN-520-AP-I'].sort());
  });

  it.each([
    [1, 'We are keeping Eero.'],
    [2, 'The coax lines, so maybe we could get you a different system.'],
    [2, 'The coax lines, so we get you a different system?'],
    [2, "The coax lines, so we get you a different system if it fails."],
    [2, 'The coax lines, so use a different Eero.'],
    [4, 'Use the existing switch, no new router.'],
    [7, 'Keep the Eero in the guest room.'],
    [7, 'Retain the existing mesh.'],
    [7, 'Change back to the old system.'],
    [7, "Don't replace the network."],
    [7, 'Use Omada for the network.'],
  ] as [number, string][])('holds unresolved platform choice at %i (%s)', (index, replacement) => {
    const speech = recap.slice();
    speech[index] = replacement;
    expect(build(speech).skus).toEqual([]);
  });

  it('cannot create a new network order from an access point add-on or override an existing system', () => {
    const single = ap('Upstairs', [2, 4, 6]);
    expect(build(recap, [single]).skus).toEqual([]);
    expect(build(recap, [{ ...order[0], state: 'existing' }, single]).skus).toEqual([]);
  });
});
