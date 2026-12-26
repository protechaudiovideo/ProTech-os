import { expect, it } from 'vitest';
import type { EstimateReport } from '@shared/estimating';
import type { DraftPlan } from '@shared/schema/consultations';
import { ownerConfirmations } from '../../server/proposals/consultations/estimate-questions';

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
    items: [],
    checks: [],
    customer: null,
    matchReason: '',
    recordedAt: null,
    benchmark: null,
    hours: 0,
    equipmentCents: 0,
    laborCents: 0,
    feesCents: 0,
    taxCents: 0,
    totalCents: 0,
    rateCents: 0,
    taxPercent: 0,
    history: { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] },
    engineering: { status: 'completed', findings: [], searches: 0, costCents: 0 },
    completeness: {
      status: 'review',
      blockers: [],
      priorities: [],
      missingSystems: [],
      options: [],
      wiring: { runs: 0, unresolved: 0, crewHours: 0, bulkCable: false },
    },
  };
  return { plan, report };
}

it('leaves a clear review alone and does not reopen known construction terms', () => {
  const { plan, report } = fixture();
  expect(ownerConfirmations(plan, report, [])).toEqual([]);
  plan.constructionType = 'existing';
  expect(
    ownerConfirmations(plan, report, [
      'Confirm whether this is new construction before presenting the payment schedule.',
    ]),
  ).toEqual([]);
});

it('keeps late owner decisions ahead of repetitive design reminders without mutating the full review', () => {
  const { plan, report } = fixture();
  const reminders = Array.from(
    { length: 28 },
    (_, i) => 'Design review · Confirm faceplate in Office ' + i + ' against the consultation.',
  );
  const visit = 'When can the building manager grant roof access?';
  const approval = 'Owner approval is required before cutting the stone wall.';
  report.questions = [...reminders, visit + ' Check the cable labels.', visit + ' Verify the connectors.', approval];
  report.checks = ['No confirmed tax jurisdiction. Review tax before presentation.'];
  const full = [...report.questions, ...report.checks];
  const before = structuredClone({ plan, report, full });
  const summary = ownerConfirmations(plan, report, full);
  expect(summary).toHaveLength(3);
  expect(summary).toContain(visit);
  expect(summary).toContain(approval);
  expect(summary.join(' ')).toMatch(/tax jurisdiction/);
  expect(summary.join(' ')).not.toContain('faceplate');
  expect({ plan, report, full }).toEqual(before);
});

it('retains exact unique safety findings and quantities across all critical sources', () => {
  const { plan, report } = fixture();
  const size =
    'Check requested speakers. The consultation indicates 8 or more and the estimate lists 4. Verify units and package sizes.';
  const hazard = 'Critical · Load exceeded — The assembly weighs 90 lb on a 60 lb mount. Stop installation.';
  const unknown = 'Critical · Additional structural approval required.';
  report.gaps = [{ critical: true, question: size }];
  report.engineering.findings = [hazard];
  report.completeness!.status = 'incomplete';
  report.completeness!.blockers = [size, hazard, unknown];
  const summary = ownerConfirmations(plan, report, [size, 'Critical · ' + size, hazard]);
  expect(summary).toContain(hazard);
  expect(summary).toContain(unknown);
  expect(summary.filter((q) => q.includes('speakers'))).toHaveLength(1);
  expect(summary.join(' ')).toMatch(/8\+ requested, 4 listed/);
  expect(summary.join(' ')).toMatch(/incomplete/i);
  expect(summary.join(' ')).toMatch(/before presenting/);
});

it('keeps unpriced products separate from a real wiring decision and never exposes private lookup data', () => {
  const { plan, report } = fixture();
  plan.pendingProducts = [
    { name: 'Recessed speaker', query: 'speaker', room: 'Library', status: 'needs_price', evidence: 'Private excerpt' },
  ];
  report.checks = ['Private listing https://example.test/lookup'];
  const full = [
    'Confirm outstanding equipment for audio and video · Recessed speaker · Trim adapter',
    'Wiring incomplete in Library. Confirm who pulls each route, locations, cables per location and access.',
    'Confirm wiring routes, new cable counts and access conditions against the consultation.',
    'Reconcile unpriced wiring before promising cable installation. Confirm access, responsibility and quantities.',
  ];
  const summary = ownerConfirmations(plan, report, full);
  expect(summary).toHaveLength(2);
  expect(summary.join(' ').match(/Recessed speaker/g)).toHaveLength(1);
  expect(summary.join(' ')).toContain('Trim adapter');
  expect(summary.join(' ')).toMatch(/unpriced.*Library.*access.*who pulls/i);
  expect(summary.join(' ')).not.toMatch(/Private|https/);
});

it('keeps commercial exceptions, conflicts, access and owner authorization even after many checks', () => {
  const { plan, report } = fixture();
  const decisions = [
    'The monthly amount discussed differs from the standard monitoring price. Which terms should we quote?',
    'The recap conflicts with the site visit on who supplies the receiver.',
    'The electrician needs owner permission to enter the locked loft.',
    'Do not charge the card until the change order is approved.',
    'Is the floor load safe for the new rack?',
  ];
  report.checks = ['Only one service plan can be the recommended one.'];
  const full = [
    ...Array(25).fill('Verify existing or separately supplied power in Office and any contracted installation labor.'),
    ...decisions,
    ...report.checks,
    'Confirm whether this is new construction before presenting the payment schedule.',
    'Verify catalog margin for Studio Speaker.',
  ];
  const summary = ownerConfirmations(plan, report, full);
  for (const q of [...decisions, ...report.checks]) expect(summary).toContain(q);
  expect(summary.join(' ')).toMatch(/new construction/);
  expect(summary.join(' ')).toMatch(/margin.*Studio Speaker/);
});

it('never converts an incomplete or engineering-only review into an empty list', () => {
  const { plan, report } = fixture();
  expect(ownerConfirmations(plan, report, ['Engineering requires review (paused).']).join(' ')).toMatch(/engineering/i);
  report.completeness!.status = 'incomplete';
  expect(ownerConfirmations(plan, report, []).join(' ')).toMatch(/incomplete/i);
});

it('keeps separate access restrictions and does not shorten an unfamiliar safety detail', () => {
  const { plan, report } = fixture();
  const visit = 'When can we access the mechanical room?';
  const notices = [
    visit + ' Confirm after-hours access only with the superintendent.',
    visit + ' Confirm approval for entry through the locked gate.',
    'Critical · Hardware and clearance — Matching specifications alone do not establish physical fit. Do not drill near the gas line.',
  ];
  const summary = ownerConfirmations(plan, report, notices);
  expect(summary).toContain(notices[2]);
  expect(summary.filter((s) => s.includes(visit))).toHaveLength(1);
  expect(summary.join(' ')).toContain('Confirm after-hours access only with the superintendent.');
  expect(summary.join(' ')).toContain('Confirm approval for entry through the locked gate.');
});

it('surfaces a measured fit constraint and a single pricing decision among routine checks', () => {
  const { plan, report } = fixture();
  const fit = 'Does the new display fit the 48-inch opening?';
  const terms = 'Which monitoring should we quote for this property — intrusion only, intrusion and fire, or neither?';
  const full = [
    'Check all mounting surfaces.',
    'Is the outlet ready?',
    fit,
    terms,
    'No confirmed tax jurisdiction. Review tax before presentation.',
    'Verify site jurisdiction and equipment tax before presentation.',
  ];
  const summary = ownerConfirmations(plan, report, full);
  expect(summary).toHaveLength(3);
  expect(summary).toContain(fit);
  expect(summary).toContain(terms);
  expect(summary.join(' ').match(/tax jurisdiction/g)).toHaveLength(1);
});

it('does not turn a long pending list into an equipment dump, hide financial exceptions or repeat private data', () => {
  const { plan, report } = fixture();
  report.pendingProducts = Array.from({ length: 17 }, (_, i) => ({
    name: 'Laboratory panel ' + i,
    query: 'Panel',
    status: 'needs_review',
    sourceUrl: 'https://example.test/private',
  }));
  const exception = 'Confirm the $250 surcharge with the client before revising the deposit.';
  const summary = ownerConfirmations(plan, report, [exception]);
  expect(summary).toHaveLength(2);
  expect(summary).toContain(exception);
  expect(summary.join(' ')).toContain('17 pending products');
  expect(summary.join(' ')).not.toContain('private');
});

it('breaks long critical summaries only between complete warnings and retains every count', () => {
  const { plan, report } = fixture();
  const systems = Array.from({ length: 18 }, (_, i) => 'speaker group ' + (i + 1));
  report.gaps = systems.map((name) => ({
    critical: true,
    question:
      'Check requested ' +
      name +
      '. The consultation indicates 6 or more and the estimate lists 2. Verify units and package sizes.',
  }));
  const lines = ownerConfirmations(plan, report, []).filter((s) => s.startsWith('Critical'));
  expect(lines.length).toBeGreaterThan(1);
  expect(lines.every((s) => s.length <= 200)).toBe(true);
  for (const system of systems) expect(lines.some((s) => s.includes(system + ' (6+ requested, 2 listed)'))).toBe(true);
});
