import { expect, it } from 'vitest';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';
import { estimateCompleteness } from '../../server/proposals/consultations/estimate-completeness';

const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
function assess(
  input: string[],
  model: Parameters<typeof verifyPrewire>[0] = [],
  requirements?: Parameters<typeof verifyPrewire>[4],
) {
  const questions = new Set<string>();
  const prewire = completeRoutes(verifyPrewire(model, input, /@/, questions, requirements), input, questions);
  const plan: DraftPlan = {
    title: '',
    scope: '',
    summary: '',
    assumptions: [],
    openQuestions: [...questions],
    rooms: [],
    lines: [],
    labor: [],
    prewire,
    finished: false,
  };
  const tasks = estimateLabor(plan, history, input.join(' '));
  const summary = estimateCompleteness(plan, {
    laborTasks: tasks,
    hours: tasks.reduce((n, t) => n + t.hours, 0),
    gaps: [],
    checks: [],
    engineering: { status: 'local', findings: [], costCents: 0, searches: 0 },
  });
  return { plan, prewire, tasks, summary };
}

function delegated() {
  const text = [
    'We need a camera at the gallery.',
    'Put the other one by the lobby.',
    'Our electrician is here this week.',
    'She has agreed to pull the network lines.',
    'She is handling the entire wiring job.',
    'One run to each of those two locations.',
  ];
  const routes: Parameters<typeof verifyPrewire>[0] = ['Gallery', 'Lobby'].map((room, i) => ({
    room,
    endpoint: 'camera',
    status: 'others',
    locations: 1,
    cablesPerLocation: 1,
    access: 'unknown',
    transition: false,
    path: '',
    cuts: false,
    evidence: text[5],
    cites: [i + 1, 3, 4, 5, 6],
  }));
  const wires: Requirement[] = routes.map((r) => ({
    room: r.room,
    role: 'dataWire',
    state: 'others',
    model: '',
    quantity: 1,
    cites: r.cites!,
    anchor: 'network lines',
  }));
  return { text, routes, wires };
}

it.each(['pronoun', 'direct'])('keeps one delegated route per network camera with %s trade assignment', (kind) => {
  const { text, routes, wires } = delegated();
  if (kind === 'direct') text[3] = 'Our electrician will pull the network lines.';
  const { plan, summary } = assess(text, routes, wires);
  expect(summary.wiring).toMatchObject({ runs: 0, unresolved: 0, crewHours: 0, bulkCable: false });
  expect(plan.openQuestions).toEqual([]);
  compileDesign(plan, wires, [], text.join(' '), [], []);
  expect(plan.prewire).toEqual(routes.map(({ cites: _, ...row }) => row));
  expect(plan.lines).toEqual([]);
});

it.each([
  [2, 'Our neighbor is here this week.'],
  [3, 'She might pull the network lines.'],
  [3, 'We will run the network lines.'],
  [3, 'Our builder asked if we will run the network lines.'],
  [3, "I don't know whether the builder will run the network lines."],
  [4, 'She is handling the lighting.'],
  [4, 'We are handling the whole wiring job.'],
  [4, 'He is handling the whole wiring job.'],
  [5, 'One run to each of those three locations.'],
  [6, "The electrician can't pull the network lines."],
  [6, 'We will run the cables instead.'],
  [6, "I'll pull those camera drops myself."],
] as const)('holds an unconfirmed takeover at turn %i, %s', (n, replacement) => {
  const { text, routes, wires } = delegated();
  text[n] = replacement;
  for (const r of routes) r.evidence = text[5];
  const { prewire, summary } = assess(text, routes, wires);
  expect(prewire.filter((r) => r.status === 'unknown')).toHaveLength(2);
  expect(summary.wiring).toMatchObject({ runs: 0, crewHours: 0 });
});

it('keeps uncertainty for a second feed and rejects mismatched or ungrounded evidence', () => {
  const { text, routes, wires } = delegated();
  const extra = 'We might want a second wire for the checkout counter.';
  const unknown = { ...routes[0], endpoint: 'data' as const, status: 'unknown' as const, evidence: extra, cites: [7] };
  const first = assess([...text, extra], [...routes, unknown], wires);
  expect(first.summary.wiring).toMatchObject({ runs: 0, unresolved: 1, crewHours: 0 });
  expect(first.prewire.map((r) => r.status)).toEqual(['others', 'others', 'unknown']);
  for (const mismatch of [{ quantity: 2 }, { cites: [1, 3, 5, 6] }, { room: 'Den' }, { state: 'include' }]) {
    const { summary } = assess(text, routes, [{ ...wires[0], ...mismatch }, wires[1]]);
    expect(summary.wiring).toMatchObject({ runs: 0, unresolved: 2 });
  }
});

const shared = [
  'I need the gallery wired before drywall.',
  'Both at a single wall plate.',
  'Two dedicated Cat6 cables share the same path.',
  'The panel stays.',
  "We'll run both today and return after drywall to terminate both ends and test both runs.",
];
function bundle(text: string[], cites?: number[], count = 2) {
  const row: PrewireRoute = {
    room: 'Gallery',
    endpoint: 'data',
    locations: 1,
    cablesPerLocation: count,
    status: 'new',
    path: 'plate',
    cuts: false,
    transition: false,
    access: 'open',
    evidence: text[2],
  };
  return assess(
    text,
    [cites ? { ...row, cites } : row],
    [{ role: 'dataWire', room: 'Gallery', state: 'include', quantity: count, cites: [1, 2, 3, 5] }],
  );
}

it('checks a shared destination, installation and trim across turns without repeating the finish charge', () => {
  for (const cites of [undefined, [1, 2, 3, 4, 5]]) {
    const { prewire, tasks, summary } = bundle([...shared, 'Leave the den for later.'], cites);
    expect(prewire).toMatchObject([
      { room: 'Gallery', path: 'plate', access: 'open', locations: 1, cablesPerLocation: 2, provisional: true },
    ]);
    expect(summary.wiring).toMatchObject({ runs: 2, crewHours: 1 });
    expect(tasks[0].basis).toContain('0.15 crew h for returning');
    expect(tasks[0].basis).not.toMatch(/measured location records|photos/);
  }
  const today = [...shared.slice(0, 4), "We'll run both today and terminate both ends."];
  expect(bundle(today).summary.wiring.crewHours).toBe(0.85);
  expect(bundle([...today, 'Should we come back after drywall for the jacks?']).summary.wiring.crewHours).toBe(0.85);
});

it.each([
  [0, 'I need the library wired before drywall.'],
  [1, 'One on each side of the room.'],
  [1, 'Both from the same plate in the rack.'],
  [2, 'Two spare Cat6 ports are free on the panel.'],
  [2, 'Two or three Cat6 cables share the same path.'],
  [2, 'Two Cat6 cables on different paths.'],
  [4, 'We could run both if needed.'],
  [4, 'The owner will run both today.'],
  [4, "We'll run both in the kitchen."],
])('requires consistent physical evidence and installation authority, excluding turn %i when it says %s', (i, turn) => {
  const text = [...shared];
  text[i] = turn;
  expect(bundle(text).summary.wiring.runs).toBe(0);
});

it('holds a revoked shared pull, an invalid citation and a disputed cable count', () => {
  expect(bundle([...shared, 'Cancel the drops in the gallery.']).summary.wiring.runs).toBe(0);
  expect(bundle(shared, [1, 2, 3, 99]).summary.wiring.runs).toBe(0);
  expect(bundle(shared, [1, 2, 3, 5], 3).summary.wiring.runs).toBe(0);
});

it('combines adjacent spoken count and destination without counting twice', () => {
  const { summary } = assess(['We will pull two cables.', 'To each of four cameras before drywall.']);
  expect(summary.wiring).toMatchObject({ runs: 8, crewHours: 3.4, unresolved: 0 });
  expect(assess(["We'll run", 'Six new drops before drywall.']).summary.wiring).toMatchObject({
    runs: 6,
    crewHours: 3.6,
  });
});
it('uses one provisional path for an ungrouped cable count, charges all ends and still requires confirmation', () => {
  const text = "We'll run three new cables.";
  const { plan, tasks, summary } = assess([text, text]);
  expect(summary.wiring).toMatchObject({ runs: 3, crewHours: 1.35, unresolved: 1 });
  expect(tasks[0].basis).toContain('provisional minimum');
  expect(tasks[0].basis).toContain('15 minutes');
  expect(plan.assumptions.join(' ')).toContain('Patching');
  expect(plan.assumptions.join(' ')).toContain('Provisional wiring allowance');
  expect(summary.status).toBe('incomplete');
  const before = structuredClone(plan);
  expect(estimateLabor(plan, history, text)).toEqual(tasks);
  expect(plan).toEqual(before);
});

it.each([
  ['We will prewire for three speakers before drywall.', 3, 1.8],
  ['So we just gotta run a Cat six.', 1, 0.85],
  ['Run our cat six lines on the attic.', 1, 0.85],
  ["Now, we're going to have to run an extra wire for communication.", 1, 0.85],
  ["We'll just run a wire across the roof.", 1, 0.85],
])('covers only explicitly confirmed work in %s', (text, runs, crewHours) => {
  const { summary } = assess([text]);
  expect(summary.wiring).toMatchObject({ runs, crewHours, unresolved: 1 });
  expect(summary.blockers.join(' ')).toMatch(/provisional wiring/i);
});

it.each([
  ['Run three cables.', 'Actually, no new wiring.'],
  ['I will have my electrician', 'Run three new drops.'],
  ['We need to', 'Run three new drops?'],
  ['If you want to do it,', "Let's run those wires."],
  ['The electrician will run four new drops.'],
  ['Run two or three drops.'],
  ['Run 300 feet of Cat6.'],
  ['Pull three new cables separately on different paths.'],
  ['Run five cables in the future.'],
  ['Add a cable box.'],
  ['Run three patch cords.'],
  ['Run six drops.', 'Run four drops.'],
  ['Run six drops.', 'Have the builder run those drops instead.'],
  ['Add a speaker.'],
  ['Install two wireless access points.'],
  ['Pull two wires if we cannot reuse the existing cable.'],
  ['We will run two drops.', 'Cancel those drops.'],
])('never prices contested, reused, delegated or unrelated cable work in %s', (...text) => {
  expect(assess(text).summary.wiring.runs).toBe(0);
});
it('reconciles a model route missing counts and credits standalone labor exactly once', () => {
  const evidence = "We'll pull three cables.";
  const model: PrewireRoute = {
    room: 'Den',
    endpoint: 'other',
    locations: null,
    cablesPerLocation: null,
    status: 'new',
    path: '',
    cuts: false,
    transition: false,
    access: 'unknown',
    evidence,
  };
  const { plan, summary } = assess([evidence], [model]);
  expect(summary.wiring).toMatchObject({ runs: 3, crewHours: 1.35, unresolved: 1 });
  plan.labor.push({ key: 'manual', description: 'Prewire', room: '', hours: 1, note: '' });
  expect(estimateLabor(plan, history, evidence)[0]).toMatchObject({ hours: 0.35, credit: 1 });
});

it('holds missing labor on installation equipment, without inflating equipment totals', () => {
  const { plan } = assess([]);
  plan.lines.push({
    key: 'speaker',
    name: 'In-wall speaker',
    sku: 'S1',
    source: 'pricelist',
    productId: 's',
    manufacturer: '',
    model: '',
    room: 'Den',
    system: '',
    note: '',
    category: 'Audio',
    quantity: 2,
    laborHoursPerUnit: 0,
    priceCents: 25000,
    costCents: 12500,
    msrpCents: null,
    taxable: true,
    imageUrl: '',
  });
  expect(estimateLabor(plan, history, 'Install speakers.')).toEqual([]);
  expect(plan.lines[0].priceCents).toBe(25000);
  expect(plan.openQuestions.join(' ')).toContain('Confirm labor coverage');
});

function inspectedPair(type: 'display' | 'speaker') {
  const text =
    type === 'display'
      ? [
          'The installer put them in last week.',
          'Two 15-foot in-wall HDMI cables.',
          'One goes from the TV to the receiver and one from the TV to the player.',
          'We will test them both before we connect everything.',
        ]
      : [
          'I found the ends.',
          'Two separate runs of sixteen gauge.',
          'Those two patio speakers connect here, one on each channel.',
          'We will check these wires end to end.',
          "We're using what's here.",
          "If one is bad, we'll discuss the cost before we replace a wire.",
        ];
  const row: Parameters<typeof verifyPrewire>[0][number] = {
    room: type === 'display' ? 'Den' : 'Covered Patio',
    endpoint: type,
    status: 'reuse',
    locations: type === 'display' ? 1 : 2,
    cablesPerLocation: type === 'display' ? 2 : 1,
    path: '',
    access: 'finished',
    transition: false,
    cuts: false,
    evidence: text[1],
    cites: text.map((_, i) => i + 1),
  };
  return { text, row };
}

it('keeps inspected display and speaker pairs for testing without pricing new wire or terminations', () => {
  const video = inspectedPair('display');
  const audio = inspectedPair('speaker');
  const { plan, prewire, summary } = assess(
    [...video.text, ...audio.text],
    [video.row, { ...audio.row, cites: audio.row.cites!.map((n) => n + video.text.length) }],
  );
  expect(prewire).toMatchObject([
    { status: 'reuse', locations: 1, cablesPerLocation: 2, access: 'unknown' },
    { status: 'reuse', locations: 2, cablesPerLocation: 1, access: 'unknown' },
  ]);
  expect(summary.wiring).toMatchObject({ runs: 0, unresolved: 0, crewHours: 0, bulkCable: false });
  expect(plan.openQuestions).toEqual([]);
  expect(plan.labor).toEqual([]);
});

it.each(['speaker', 'display'] as const)('requires independent evidence for the inspected %s pair', (type) => {
  const { text, row } = inspectedPair(type);
  for (const change of [
    { cites: row.cites!.slice(1) },
    { access: 'blocked' as const },
    { path: 'shared' },
    { cuts: true },
    { cites: [1, 2, 3] },
    { cites: [...row.cites!, 99] },
    { locations: 3 },
    { cablesPerLocation: 3 },
    { status: 'unknown' as const },
  ]) {
    const { summary } = assess(text, [{ ...row, ...change }]);
    expect(summary.wiring).toMatchObject({ runs: 0, unresolved: 1, crewHours: 0 });
  }
});

it('does not transfer a test of another device or a speculative test to inventoried cables', () => {
  const { text, row } = inspectedPair('display');
  for (const change of ['We will test both remotes.', 'We might test them both.', 'Can we test them both?']) {
    expect(assess([...text.slice(0, 3), change], [row]).summary.wiring.unresolved).toBe(1);
  }
});

it.each([
  ['display', 'Actually the HDMI conduit is blocked.'],
  ['display', 'Do not reuse the HDMI cables in the den.'],
  ['speaker', 'Replace both speaker wires on the patio.'],
  ['speaker', 'We are not sure where the speaker cables go.'],
  ['speaker', 'Pull two new speaker wires to the patio.'],
] as const)('keeps a late uncited change to the %s pair on hold when the client says %s', (type, reversal) => {
  const { text, row } = inspectedPair(type);
  const { summary } = assess([...text, ...Array<string>(30).fill('Okay.'), reversal], [row]);
  expect(summary.wiring).toMatchObject({ runs: 0, unresolved: 1, crewHours: 0 });
});

it('keeps a separate explicit pull in another room', () => {
  const { text, row } = inspectedPair('speaker');
  const { prewire, summary } = assess([...text, 'Pull two new speaker wires to the kitchen.'], [row]);
  expect(prewire.map((r) => r.status)).toEqual(['reuse', 'new']);
  expect(summary.wiring.runs).toBe(2);
});

it('keeps a labeled pair when the excerpt spans two turns and checks uncited changes', () => {
  const { text, row } = inspectedPair('speaker');
  text.splice(2, 0, 'One is marked near, one is marked far.');
  const pair = { ...row, evidence: text.slice(1, 3).join(' '), cites: [2, 3, 4, 5, 6] };
  expect(assess(text, [pair]).prewire).toMatchObject([{ status: 'reuse', locations: 2, cablesPerLocation: 1 }]);
  expect(assess(text, [{ ...pair, cites: [3, 4, 5, 6] }]).summary.wiring.unresolved).toBe(1);
  expect(assess([...text, 'Forget it, replace the patio speaker cables.'], [pair]).summary.wiring.unresolved).toBe(
    1,
  );
});

it('discards a named existing conduit only when both ends are confirmed', () => {
  const { text, row } = inspectedPair('display');
  text.unshift('Here is the conduit.', 'The other end comes out here.');
  const display = { ...row, path: 'media-wall', cites: [1, 2, 3, 4, 5, 6] };
  const result = assess(text, [display]);
  expect(result.prewire).toMatchObject([{ status: 'reuse', locations: 1, cablesPerLocation: 2, path: '' }]);
  expect(result.plan.openQuestions).toEqual([]);
  for (const edit of ['The other end might be here.', 'The conduit is blocked.', 'Is the other end here?']) {
    text[1] = edit;
    expect(assess(text, [display]).summary.wiring).toMatchObject({ runs: 0, unresolved: 1 });
  }
});

function inspectedAccessPoint() {
  const text = [
    'The drawing shows a cable above the tile.',
    'There is a green cable with a connector on it, tagged thirty.',
    'Somebody suggested a wire along the desk instead.',
    'I was hoping to avoid that.',
    'The access point gets its power over this wire.',
    'Put that in the library.',
    "We'll test the existing cables end to end before connecting them.",
    "If a cable is damaged, we'll discuss it with you before opening anything.",
  ];
  const row: Parameters<typeof verifyPrewire>[0][number] = {
    room: 'Library',
    endpoint: 'ap',
    status: 'reuse',
    locations: 1,
    cablesPerLocation: 1,
    path: '',
    access: 'finished',
    transition: true,
    cuts: false,
    evidence: text[1],
    cites: [1, 2, 5, 6, 7, 8],
  };
  const device = { room: 'Library', role: 'ap', state: 'include', quantity: 1, cites: [5, 6] };
  return { text, row, device };
}

it.each([
  'There is a green cable with a connector on it, tagged thirty.',
  "The plug's already on.",
  'Outdoor Cat six already has a plug on it.',
])('requires approval and a test of each inspected AP lead, including %s', (evidence) => {
  const { text, row, device } = inspectedAccessPoint();
  text[1] = evidence;
  const result = assess([...text, 'Cancel the garage access point.'], [{ ...row, evidence }], [device]);
  expect(result.prewire).toMatchObject([
    { status: 'reuse', locations: 1, cablesPerLocation: 1, transition: false, access: 'unknown' },
  ]);
  expect(result.plan.openQuestions).toEqual([]);
  expect(result.summary.wiring).toMatchObject({ runs: 0, unresolved: 0, crewHours: 0 });
});

it.each([
  'Remove the library access point.',
  'Cancel the cable in the library.',
  'The library cable failed.',
  'Do not reuse that wire in the library.',
  'Run a Cat6 cable to the library.',
  'Skip all the access points.',
])('holds an inspected drop on an uncited reversal, %s', (reversal) => {
  const { text, row, device } = inspectedAccessPoint();
  const result = assess([...text, ...Array<string>(25).fill('Okay.'), reversal], [row], [device]);
  expect(result.summary.wiring).toMatchObject({ runs: 0, unresolved: 1, crewHours: 0 });
});

it('keeps a rejected wire suggestion, mismatched room, conflicting count or speculative test unresolved', () => {
  const { text, row, device } = inspectedAccessPoint();
  for (const change of [
    { evidence: text[2], cites: [3, 5, 6, 7] },
    { room: 'Library Desk' },
    { locations: 2 },
    { cablesPerLocation: 2 },
    { cuts: true },
    { cites: [2, 5, 6] },
    { cites: [2, 5, 6, 7, 90] },
  ])
    expect(assess(text, [{ ...row, ...change }], [device]).summary.wiring.unresolved).toBe(1);
  for (const change of [{ quantity: 2 }, { state: 'exclude' }, { cites: [1, 5] }]) {
    expect(assess(text, [row], [{ ...device, ...change }]).summary.wiring.unresolved).toBe(1);
  }
  for (const edit of ['Should we test the existing cables?', 'We might test the existing cables.']) {
    text[6] = edit;
    expect(assess(text, [row], [device]).summary.wiring.unresolved).toBe(1);
  }
});

it('keeps a short patch lead separate from the in-wall HDMI, except when both are withdrawn', () => {
  const { text, row } = inspectedPair('display');
  const note = 'Skip the short HDMI for the streamer.';
  expect(assess([...text, note], [row]).prewire[0].status).toBe('reuse');
  const evidence = "I'd do a twenty foot in-wall HDMI to the display.";
  const lead = {
    ...row,
    room: 'Media wall (HDMI)',
    endpoint: 'other' as const,
    evidence,
    status: 'new' as const,
    cites: [1, 2],
    cablesPerLocation: 1,
  };
  const approval = 'Yes, do that.';
  const check = (last: string) => assess([evidence, approval, 'Okay.', last], [lead]).summary.wiring.runs;
  expect(check(note)).toBe(1);
  expect(check('Skip the in-wall HDMI.')).toBe(0);
  expect(check('Skip the short HDMI and the in-wall HDMI.')).toBe(0);
});

it('uses uncited private decisions only as a veto, without exposing their contents', () => {
  const { text, row, device } = inspectedAccessPoint();
  const result = assess([...text, 'Do not reuse the cable in the library. Private@example.org'], [row], [device]);
  expect(result.prewire[0].status).toBe('unknown');
  expect(JSON.stringify(result)).not.toContain('@');
});
