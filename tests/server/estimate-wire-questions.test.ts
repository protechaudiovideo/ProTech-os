import { expect, it } from 'vitest';
import type { EstimateItem, EstimateReport } from '@shared/estimating';
import type { DraftPlan } from '@shared/schema/consultations';
import { ownerConfirmations } from '../../server/proposals/consultations/estimate-questions';

const routing = (room: string) =>
  'Confirm provisional wiring allowance in ' +
  room +
  '. Confirm who pulls each route, locations, cables per location and access.';
const minimum = (kind: string) =>
  'Design review · Measure ' +
  kind +
  ' runs including slack. Stock quantity is a provisional minimum. Verify jacket rating, stock on hand and cut footage versus whole rolls before quoting.';
const wire: EstimateItem = {
  name: 'Wirepath Cat 6 Cable (1,000 ft)',
  sku: 'NST-CAT6-1000-BLU',
  room: 'Studio',
  quantity: 1,
  hours: 0,
  equipmentCents: 38166,
  evidence: 'private',
};
const speaker = {
  ...wire,
  name: 'Wirepath 14/2 Speaker Wire (White, 500 ft)',
  sku: 'SP-142-500-WHT',
  equipmentCents: 45638,
};

function fixture() {
  const plan: DraftPlan = {
    title: '',
    scope: '',
    summary: '',
    assumptions: [],
    rooms: [],
    lines: [],
    labor: [],
    openQuestions: [],
    finished: false,
  };
  const report: EstimateReport = {
    title: '',
    scope: '',
    summary: '',
    assumptions: [],
    questions: [],
    checks: [],
    customer: null,
    matchReason: '',
    recordedAt: null,
    benchmark: null,
    hours: 0,
    rateCents: 0,
    taxPercent: 0,
    equipmentCents: 83804,
    laborCents: 0,
    feesCents: 0,
    taxCents: 0,
    totalCents: 83804,
    history: { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] },
    engineering: { status: 'completed', findings: [], searches: 0, costCents: 12345 },
    items: [wire, speaker],
    completeness: {
      status: 'incomplete',
      priorities: [],
      missingSystems: [],
      options: [],
      blockers: [routing('Studio')],
      wiring: { runs: 6, provisionalRuns: 6, unresolved: 4, crewHours: 4.5, bulkCable: true },
    },
  };
  return { plan, report };
}

it('adds the two stock lines once to the existing wiring decision and keeps the original technical holds', () => {
  const { plan, report } = fixture();
  const rooms = 'Studio TV wall, Studio golf computer desk, Studio rear ceiling';
  const planCheck =
    'Design review · Provide a floor plan or approximate home size and a sketch of the equipment location and cable paths.';
  const critical = 'Critical · Check the load limit before mounting.';
  const review = [routing(rooms), minimum('3 data'), minimum('2 speaker'), planCheck, critical];
  report.completeness!.blockers = [...review];
  report.technicalReview = [...review];
  report.items.push({ ...wire, name: 'Highwings In-Wall HDMI 2.1 Cable (20 ft)', equipmentCents: 4399 });
  const before = structuredClone({ plan, report, review });
  const summary = ownerConfirmations(plan, report, review);
  expect(summary).toEqual([
    critical,
    'Provisional wiring in ' +
      rooms +
      ' · Confirm a floor plan or size and route sketch, access, cable counts, and who pulls each run. Check cut footage vs. full rolls ($838.04 in bulk wire).',
    'Incomplete estimate · Verify engineering details in the estimate before presenting.',
  ]);
  expect({ plan, report, review }).toEqual(before);
});

it('uses already extended sell amounts and ignores non-stock, supplied, invalid and per-foot amounts', () => {
  const { plan, report } = fixture();
  report.items = [
    { ...wire, quantity: 2, equipmentCents: 76332 },
    speaker,
    { ...wire, clientSupplied: true },
    { ...wire, quantity: 0 },
    { ...wire, quantity: -1 },
    { ...wire, equipmentCents: -100 },
    { ...wire, equipmentCents: Number.NaN },
    { ...wire, name: 'Cat 6 patch cables (box)' },
    { ...wire, name: 'Cable pull line (500 ft)' },
    { ...wire, name: 'Network equipment box' },
    { ...wire, name: 'Bulk Cat 6 Cable sold by the foot' },
    { ...wire, name: '14/2 Speaker Wire (500 ft spool, per foot)' },
    { ...wire, name: 'Cat 6 Bulk Cable /ft' },
  ];
  const summary = ownerConfirmations(plan, report, []);
  expect(summary.join(' ').match(/\$[\d,.]+/g)).toEqual(['$1,219.70']);
  expect(summary.join(' ')).not.toMatch(/private|cost|margin/i);
});

it('uses a provisional stock minimum for measured routes and leaves confirmed rolls alone', () => {
  const { plan, report } = fixture();
  report.completeness!.wiring.provisionalRuns = 0;
  report.completeness!.blockers = [
    'Confirm wiring routes, new cable counts and access conditions against the consultation.',
  ];
  report.items = [{ ...wire, name: 'Cat 6 Cable Box' }];
  expect(ownerConfirmations(plan, report, [minimum('3 data')])[0]).toContain('full rolls ($381.66 in bulk wire)');
  expect(ownerConfirmations(plan, report, [])[0]).toBe(
    'Wiring · Confirm access, cable counts, and who pulls each run.',
  );
});

it('keeps the cut cable decision when a single verified run needs a stock check',()=>{
 const {plan,report}=fixture();
 report.completeness!.wiring={runs:1,provisionalRuns:0,unresolved:0,bulkCable:true,crewHours:.85};
 report.completeness!.blockers=[];
 report.items=[wire];
 const checks=['Verify the 1 new cable run, shared pulls, access and terminations before presentation.',minimum('1 data')];
 const summary=ownerConfirmations(plan,report,checks);
 expect(summary.join(' ')).toContain('$381.66 in bulk wire');
 expect(summary.join(' ')).not.toContain('Verify the 1 new');
});

it('does not add a roll decision for non-stock, unpriced or supplied materials', () => {
  const { plan, report } = fixture();
  const expected = 'Provisional wiring in Studio · Confirm access, cable counts, and who pulls each run.';
  for (const item of [
    { ...wire, name: 'Cat 6 cable (10 ft)' },
    { ...wire, name: 'Installation Parts and Materials' },
    { ...wire, name: 'Cat 6 Jacks (25-Pack)' },
    { ...wire, equipmentCents: 0 },
    { ...wire, clientSupplied: true as const },
  ]) {
    report.items = [item];
    expect(ownerConfirmations(plan, report, [minimum('3 data')])[0]).toBe(expected);
  }
});

it('keeps a compact shared critical check without dropping access or adding another question', () => {
  const { plan, report } = fixture();
  const panel =
    'Critical · The blank patch panel needs compatible inserts. Confirm the count and source or remove the panel from the design.';
  report.completeness!.blockers = [routing('Studio rear ceiling')];
  const summary = ownerConfirmations(plan, report, [panel]);
  expect(summary).toHaveLength(2);
  expect(summary[0]).toMatch(
    /Critical.*blank patch panel.*Studio rear ceiling.*access.*who pulls.*cut footage vs\. full rolls\.$/,
  );
  expect(summary[0].length).toBeLessThanOrEqual(200);
});

it('preserves a separate owner pricing decision without repeating the roll check', () => {
  const { plan, report } = fixture();
  const question = 'Should we price cut footage or full rolls before approval?';
  const summary = ownerConfirmations(plan, report, [minimum('3 data'), question]);
  expect(summary.filter((q) => q.includes('cut footage'))).toEqual([question]);
});

it('keeps the provisional network check even when the subtotal cannot be safely represented', () => {
  const { plan, report } = fixture();
  report.completeness!.wiring.provisionalRuns = 0;
  report.completeness!.blockers = [];
  report.items = [{ ...wire, equipmentCents: Number.MAX_SAFE_INTEGER }, speaker];
  const note = 'Confirm provisional network wiring. Verify cable counts per device, access and who pulls each route.';
  expect(ownerConfirmations(plan, report, [note])[0]).toBe(
    'Wiring · Confirm access, cable counts, and who pulls each run. Check cut footage vs. full rolls.',
  );
});

it('does not create wiring questions from stock alone or add a roll check to a plan-only request', () => {
  const { plan, report } = fixture();
  report.completeness!.blockers = [];
  expect(ownerConfirmations(plan, report, [])).toEqual([
    'Incomplete estimate · Resolve all blockers before presenting.',
  ]);
  const summary = ownerConfirmations(plan, report, ['Attach the current scaled floor plans.']);
  expect(summary[0]).toBe('Confirm scaled plans.');
});

const modelRequest =
  'Which turntable and five-disc changer models should be used to record the owner-supplied connection and setup labor in the breakfast room?';
function players() {
  const { plan, report } = fixture();
  const description = 'Connect both existing players, name their inputs and balance playback levels';
  plan.scope = report.scope =
    'We’ll check the LINE setting on your turntable and connect it to one amplifier. Your CD player will feed the other.';
  plan.labor = [{ key: 'task-retained-sources', description, room: 'Breakfast Room', hours: 0.5, note: '' }];
  report.laborTasks = [{ task: description, hours: 0.5, credit: 0, basis: '' }];
  report.rateCents = 29500;
  report.laborCents = 14750;
  report.hours = 0.5;
  report.items = [];
  report.completeness!.blockers = ['Design review · Check amplification against the speaker loads.'];
  report.technicalReview = [modelRequest, 'No confirmed tax jurisdiction. Review tax before presentation.'];
  return { plan, report };
}

it('keeps a model check with the existing setup allowance and other presentation checks', () => {
  const { plan, report } = players();
  const before = structuredClone({ plan, report });
  expect(ownerConfirmations(plan, report, report.technicalReview!)).toEqual([
    'Incomplete estimate · Verify the owner’s turntable and five-disc changer models in Breakfast Room (30 minutes allowed for both setups), tax jurisdiction, and engineering details in the estimate before presenting.',
  ]);
  expect({ plan, report }).toEqual(before);
});

it('requires one charged allowance for the matching player pair and room', () => {
  const { plan, report } = players();
  const task = plan.labor[0];
  for (const labor of [
    [],
    [task, task],
    [{ ...task, key: 'task-audio-training' }],
    [{ ...task, hours: 0 }],
    [{ ...task, room: 'Den' }],
    [{ ...task, note: 'Only if compatible' }],
  ]) {
    expect(ownerConfirmations({ ...plan, labor }, report, [modelRequest])).toContain(modelRequest);
  }
  for (const change of [
    { laborCents: 0 },
    { rateCents: 0 },
    { laborTasks: [] },
    { laborTasks: [{ ...report.laborTasks![0], credit: 0.5 }] },
    { scope: report.scope.replace('CD player', 'tape deck') },
    { checks: [modelRequest] },
  ]) {
    expect(ownerConfirmations(plan, { ...report, ...change }, [modelRequest])).toContain(modelRequest);
  }
  report.completeness!.blockers.push(modelRequest);
  expect(ownerConfirmations(plan, report, [])).toContain(modelRequest);
});

it('recognizes a request to estimate the same setup using different wording', () => {
  const { plan, report } = players();
  const request =
    'What exact record player and CD player model numbers are needed to estimate existing setup labor in Breakfast Room?';
  const entries = ownerConfirmations(plan, report, [request]);
  expect(entries.join(' ')).toContain(
    'turntable and CD player models in Breakfast Room (30 minutes allowed for both setups)',
  );
  expect(entries).not.toContain(request);
});

it('preserves compatibility, ownership, conditional scope and safety decisions in full', () => {
  const { plan, report } = players();
  for (const question of [
    modelRequest + ' Check compatibility with the phono preamp.',
    modelRequest + ' Verify the owner supplies both players.',
    modelRequest.replace('breakfast room?', 'breakfast room if the CD player works?'),
    modelRequest.replace('five-disc changer', 'tape deck'),
    modelRequest + ' Confirm safe outlet access before installation.',
    'Which turntable and five-disc changer models will the owner supply?',
  ]) {
    expect(ownerConfirmations(plan, report, [question])).toContain(question);
  }
  const detailed = modelRequest + ' Confirm the preamp is compatible.';
  const merged = ownerConfirmations(plan, report, [modelRequest, detailed]);
  expect(merged.filter((q) => q.includes('turntable'))).toEqual([detailed]);
});

it('quotes the provisional allowance once only when the pricing and routing agree', () => {
  const {plan,report} = fixture();
  const task = {task:'Cable pulls',newRuns:6,provisionalRuns:6,hours:4.5,credit:0,basis:'independent check'};
  report.laborTasks = [task];
  const summary = () => ownerConfirmations(plan,report,[]);
  expect(summary().join(' ')).toContain('6 runs and 4.5 crew hours allowed');
  expect(summary().join(' ')).toContain('who pulls each run');
  expect(summary().join(' ')).toContain('full rolls');
  expect(summary().join(' ')).toContain('Incomplete estimate');
  for (const tasks of [[], [task,task],[{...task,newRuns:7}],[{...task,hours:4.6}],[{...task,credit:1}],
    [{...task,provisionalRuns:5}]]) {
    report.laborTasks = tasks;
    expect(summary().join(' ')).not.toContain('crew hours allowed');
  }
});

it('distinguishes unresolved rows in different rooms even when the device name repeats', () => {
  const {plan,report} = fixture();
  const pending = {name:'Custom speaker', query:'Custom speaker',status:'needs_match' as const};
  report.pendingProducts = [{ ...pending,room:'Study', quantity:2 },{ ...pending,room:'Pool', quantity:1 }];
  const text = ownerConfirmations(plan,report,[]).join(' ');
  expect(text).toContain('2 × Custom speaker in Study');
  expect(text).toContain('1 × Custom speaker in Pool');
  report.pendingProducts = Array.from({length:11},(_,i) => ({...pending,room:'Room '+(i+1)}));
  expect(ownerConfirmations(plan,report,[]).join(' ')).toContain('11 pending requests');
});

it('calls out missing installation time only on an unresolved, priced in-wall display cable in the same room', () => {
  const { plan, report } = fixture();
  plan.prewire = [{
    room: 'Studio', endpoint: 'display', status: 'unknown', locations: null, cablesPerLocation: null,
    access: 'unknown', cuts: false, transition: false, path: '', evidence: 'Through the existing pipe.',
  }];
  report.completeness!.wiring = { runs: 0, unresolved: 1, crewHours: 0, bulkCable: false };
  report.completeness!.blockers = [routing('Studio').replace('Confirm provisional wiring allowance','Wiring incomplete')];
  const lead = { ...wire, name: 'In-wall HDMI cable', installMinutes: 0 };
  report.items = [lead];
  const result = ownerConfirmations(plan, report, []).join(' ');
  expect(result).toContain('no installation time');
  expect(result).toContain('who pulls each run');
  for (const change of [{room: 'Bedroom'}, {installMinutes: 10}, {equipmentCents: 0}, {name: 'HDMI cable'}]) {
    report.items = [{ ...lead, ...change }];
    expect(ownerConfirmations(plan, report, []).join(' ')).not.toContain('no installation time');
  }
});
