import { expect, it } from 'vitest';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';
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
