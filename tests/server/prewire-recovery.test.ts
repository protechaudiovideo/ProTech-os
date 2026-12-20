import { expect, it } from 'vitest';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';
import { estimateCompleteness } from '../../server/proposals/consultations/estimate-completeness';

const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
function assess(input: string[], model: PrewireRoute[] = []) {
  const questions = new Set<string>();
  const prewire = completeRoutes(verifyPrewire(model, input, /@/, questions), input, questions);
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
