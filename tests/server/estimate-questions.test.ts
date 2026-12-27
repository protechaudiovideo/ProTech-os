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

it('groups a matching move and model check with the credited hours without dropping another room', () => {
  const { plan, report } = fixture();
  const description = 'Move the existing 55-inch TV on its feet and set up the existing Fire TV Stick';
  plan.labor = [{ key: 'task-display-reconnect', description, room: 'Office', hours: 1.33, note: '' }];
  const check = 'Design review · Verify access, supplied models and provisional setup time in Office before approval.';
  const request = 'What are the model numbers of the existing 55-inch TV and Fire TV Stick for the Office?';
  const items = [check, request];
  const cues = ownerConfirmations(plan, report, items);
  expect(cues).toEqual(expect.arrayContaining([expect.stringContaining(request + ' Check access and the 1.33 hours')]));
  expect(cues.join(' ')).not.toContain('provisional setup time');
  const variant = request.replace('model numbers', 'exact models');
  expect(ownerConfirmations(plan, report, [check, variant]).join(' ')).toContain(variant + ' Check access and the 1.33 hours');
  expect(items).toEqual([check, request]);
  for (const other of [
    request.replace('Office', 'Loft'),
    request.replace('55-inch', '58-inch'),
    request.replace('Fire TV Stick', 'Roku'),
  ]) {
    expect(ownerConfirmations(plan, report, [check, other]).join(' ')).toContain('provisional setup time in Office');
  }
});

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

it('merges equivalent site visits and keeps the approved route and timing constraints', () => {
  const { plan, report } = fixture();
  const a =
    'When will the builder release the framing before drywall and allow a return for finishing? Confirm the approved pathway and access to the cabinet.';
  const b =
    "When will framing be available before drywall, and when can we return for trim and testing? Confirm the builder's pathway and access to the cabinet before pulling.";
  const c = b.replace('drywall', 'insulation');
  expect(ownerConfirmations(plan, report, [a])).toEqual([a]);
  const merged = ownerConfirmations(plan, report, [a, b, c]);
  expect(merged).toHaveLength(2);
  expect(merged.join(' ')).toMatch(
    /before drywall.*trim and testing.*approved pathway and access to the cabinet before pulling/,
  );
  expect(merged).toContain(c);
});

it('combines matching plan requests without losing measurements, design details or separate dates', () => {
  const { plan, report } = fixture();
  const a =
    'Can we get the scaled floor plans, reflected ceiling plan and hallway closing date to confirm the cabinet locations before rough-in?';
  const b =
    'Can we get the scaled floor and ceiling plans and the hallway closing date to confirm locations and measure the 8 cable routes before rough-in?';
  const c = b.replace('hallway', 'kitchen');
  const merged = ownerConfirmations(plan, report, [a, b, c]);
  expect(merged).toHaveLength(2);
  expect(merged).toContain(c);
  expect(merged[0]).toMatch(/hallway closing date.*reflected ceiling plan.*cabinet locations.*8 cable routes/);
});

it('recognizes marking synonyms only for the same route and leaves changed access conditions intact', () => {
  const { plan, report } = fixture();
  const q = 'When will the utilities be flagged for the trench route?';
  const later = q + ' Verify the $150 after-hours surcharge before booking.';
  const summary = ownerConfirmations(plan, report, [q, q.replace('flagged', 'marked'), later]);
  expect(summary.join(' ')).toContain('$150');
  expect(summary.filter((s) => s.includes('trench route'))).toHaveLength(2);
  expect(summary.join(' ')).toContain('before booking');
});

it('highlights potential bulk duplicates without matching unverified models or clearing their holds', () => {
  const { plan, report } = fixture();
  const item = { room: 'Utility', sku: 'pack', quantity: 1, hours: 0, equipmentCents: 100, evidence: 'private' };
  report.items = [
    { ...item, name: 'Cat 6 Jacks (White, 10-Pack)' },
    { ...item, name: '14/2 Direct Burial Speaker Wire (250 ft)' },
  ];
  report.pendingProducts = ['Cat 6 jack', '12/2 direct burial speaker wire'].map((name) => ({
    name,
    query: name,
    status: 'needs_match',
  }));
  const before = structuredClone(report);
  const first = ownerConfirmations(plan, report, []).join(' ');
  expect(first).toContain('priced jack pack');
  expect(first).not.toMatch(/speaker wire roll|private/);
  expect(first).toContain('availability and price');
  expect(report).toEqual(before);
  report.items[1].name = '12/2 Direct-Burial Speaker Wire (250 ft)';
  report.items[0].equipmentCents = 0;
  const second = ownerConfirmations(plan, report, []).join(' ');
  expect(second).toContain('priced speaker wire roll');
  expect(second).not.toContain('jack pack');
});

it('explains missing wiring materials once while preserving the exact cut footage and safety checks', () => {
  const { plan, report } = fixture();
  report.hours = 1;
  report.completeness!.wiring.runs = 2;
  const scope = 'Labor only. Confirm who supplies equipment and materials before quoting.';
  const finding =
    'Critical · No selected equipment — No active proposal lines to compare. Save the intended equipment or confirm the existing system.';
  report.engineering.findings = [finding];
  const cut =
    'Design review · Verify 126 ft of Cat 6. Confirm jacket rating and how to bill cut cable before charging for a full box.';
  const summary = ownerConfirmations(plan, report, [scope, cut]);
  expect(summary.join(' ')).toMatch(/Critical.*labor.*supplies materials.*126 ft.*jacket rating/i);
  expect(summary).not.toContain(scope);
  report.completeness!.wiring.runs = 0;
  expect(ownerConfirmations(plan, report, [scope, cut])).toContain(finding);
});

it('keeps player verification and the existing time allowance together without hiding another decision', () => {
  const { plan, report } = fixture();
  const task = { key: 'task-apple-reconnect', description: 'Reconnect', room: 'Lounge', hours: 0.58, note: '' };
  const ask = 'Which model number is on the owner’s Apple TV 4K?';
  const verify =
    'Design review · Verify the supplied Apple TV 4K model, connections and provisional setup time in Lounge before approval.';
  plan.labor = [task];
  const merged = ownerConfirmations(plan, report, [ask, verify]);
  expect(merged.filter((q) => q.includes('Apple TV'))).toHaveLength(1);
  expect(merged.join(' ')).toContain('connections in Lounge. Confirm that 35 minutes is enough');
  const detailed = ask.replace(
    '?',
    ' so the lounge installation and setup labor can be matched to the correct version?',
  );
  expect(ownerConfirmations(plan, report, [verify, detailed])).toEqual(merged);
  for (const other of [
    ask.replace('?', ' or will you replace it?'),
    ask.replace('?', ' and what is the price?'),
    ask.replace('?', ' and who will connect it?'),
    detailed.replace('lounge', 'kitchen'),
  ]) {
    expect(ownerConfirmations(plan, report, [other, verify]).filter((q) => q.includes('Apple TV'))).toHaveLength(2);
  }
  plan.labor = [];
  expect(ownerConfirmations(plan, report, [ask, verify]).join(' ')).not.toContain('35 minutes');
});

it('asks once for the same supplied display and player while keeping the labor and fit decision', () => {
  const { plan, report } = fixture();
  const main =
    'What are the model numbers of the existing 65-inch loft TV and the owner’s spare Apple TV 4K so the TV mounting and player setup labor can be matched to the supplied equipment?';
  const repeated = 'Which 65-inch TV and spare Apple TV 4K models will the owner supply for mounting and setup?';
  const hold =
    'Design review · Verify supplied equipment models, mounting compatibility and provisional setup time before approval.';
  const risk = 'Critical · Confirm the TV wall supports the intended load.';
  const questions = [main, hold, repeated + ' Confirm the mounting clearance.', risk];
  const before = structuredClone(questions);
  const summary = ownerConfirmations(plan, report, questions);
  expect(summary.filter((q) => q.includes('Apple TV'))).toHaveLength(1);
  expect(summary.join(' ')).toMatch(/65-inch loft TV.*mount compatibility and provisional setup labor before approval/);
  expect(summary).toContain(risk);
  expect(questions).toEqual(before);
  for (const other of [
    repeated.replace('65', '75'),
    repeated.replace('4K', 'HD'),
    repeated + ' Confirm written permission before drilling.',
  ]) {
    expect(ownerConfirmations(plan, report, [main, other])).toContain(other);
  }
  expect(ownerConfirmations(plan, report, [main, main.replace('loft', 'office'), repeated])).toContain(repeated);
});

it('keeps storage, power and handoff checks when a separate installer owns all runs', () => {
  const { plan, report } = fixture();
  plan.prewire = ['West', 'East'].map((room) => ({
    room,
    status: 'others',
    endpoint: 'camera',
    locations: 1,
    cablesPerLocation: 1,
    path: '',
    access: 'unknown',
    cuts: false,
    transition: false,
    evidence: 'private passage',
  }));
  const recorder =
    'Critical · Identify the UniFi Protect recording host and verify camera capacity, retention and storage. Check for an existing recorder first.';
  const power =
    'Critical · Confirm switching, uplinks and power for 2 potential wired endpoints. Check ports and PoE budget.';
  const route = 'Confirm wiring routes, new cable counts and access conditions against the consultation.';
  const supplied = ['recorder', 'switch'].map(
    (type) => 'Verify existing or separately supplied ' + type + ' in IT room and any contracted installation labor.',
  );
  const full = [power, recorder, ...supplied, route];
  const before = structuredClone({ plan, report, full });
  const summary = ownerConfirmations(plan, report, full).join(' ');
  expect(summary).toMatch(
    /Critical.*switch ports.*uplink.*PoE.*2 possible devices.*recorder.*UniFi Protect.*camera capacity, storage and retention/,
  );
  expect(summary).toMatch(/2 cable runs.*handoff tests/);
  expect(summary).not.toMatch(/Identify the UniFi|who pulls|private/);
  expect({ plan, report, full }).toEqual(before);
  expect(ownerConfirmations(plan, report, [power, recorder])).toContain(recorder);
  const changed = recorder + ' Confirm insurer sign-off before commissioning.';
  expect(ownerConfirmations(plan, report, [...full, changed])).toContain(changed);
  for (const status of ['unknown', 'new'] as const) {
    plan.prewire[0].status = status;
    expect(ownerConfirmations(plan, report, full).join(' ')).toContain('who pulls');
  }
});

it('flags a likely duplicate interconnect across different units and keeps its full product hold', () => {
  const { plan, report } = fixture();
  const query = '4 m stereo RCA male to male audio cable';
  const item = {
    name: 'RCA Cable (13.1 ft)',
    sku: 'Test B3',
    quantity: 1,
    room: 'Audio',
    equipmentCents: 3700,
    hours: 0.1,
    evidence: 'private',
  };
  report.pendingProducts = [{ room: 'Audio', name: query, query, quantity: 1, status: 'needs_match' }];
  report.items = [item];
  const text = () => ownerConfirmations(plan, report, []).join(' ');
  expect(text()).toMatch(/priced RCA cable in Audio before adding another.*availability and price/);
  expect(report.pendingProducts).toHaveLength(1);
  for (const override of [
    { room: 'Office' },
    { quantity: 2 },
    { name: 'RCA Cable (6.5 ft)' },
    { name: 'XLR Cable (13.1 ft)' },
    { clientSupplied: true as const },
    { name: 'RCA adapter cable (13.1 ft)' },
  ]) {
    report.items = [{ ...item, ...override }];
    expect(text()).not.toContain('before adding another');
  }
});

it('cautions about a priced speaker pair only for the same family, location and quantity', () => {
  const { plan, report } = fixture();
  const search = {
    room: 'Office',
    name: 'Origin Acoustics Composer C65 in-wall speaker',
    quantity: 2,
    query: 'C65',
    status: 'needs_match' as const,
  };
  const item = {
    name: 'Origin Acoustics Composer In-Wall Speakers (Pair)',
    sku: 'CIW65',
    quantity: 1,
    room: 'Office',
    equipmentCents: 100,
    hours: 1,
    evidence: 'private',
  };
  report.pendingProducts = [search];
  report.items = [item];
  const before = structuredClone({ plan, report });
  const text = () => ownerConfirmations(plan, report, []).join(' ');
  expect(text()).toMatch(/priced CIW65 pair in Office.*before sourcing.*availability and price/);
  expect({ plan, report }).toEqual(before);
  for (const override of [
    { room: 'Lobby' },
    { name: 'Different speaker pair' },
    { sku: 'CIW67' },
    { quantity: 2 },
    { equipmentCents: 0 },
    { clientSupplied: true as const },
  ]) {
    report.items = [{ ...item, ...override }];
    expect(text()).not.toContain('before sourcing');
  }
  report.items = [item];
  for (const override of [{ room: '' }, { quantity: 1 }, { name: 'Origin Acoustics Composer C67 in-wall speaker' }]) {
    report.pendingProducts = [{ ...search, ...override }];
    expect(text()).not.toContain('before sourcing');
  }
});

it('keeps unresolved retained input wiring under review and flags setup time without assuming new runs', () => {
  const { plan, report } = fixture();
  const check = 'Wiring incomplete in Office. Confirm who pulls each route, locations, cables per location and access.';
  plan.labor = [
    {
      key: 'task-video-inputs',
      description: 'Reconnect the existing disc player',
      room: 'Office',
      hours: 0.25,
      note: '',
    },
  ];
  plan.prewire = [
    {
      room: 'Office',
      endpoint: 'display',
      status: 'unknown',
      locations: 1,
      cablesPerLocation: null,
      path: '',
      access: 'unknown',
      transition: false,
      cuts: false,
      evidence: 'Installed cable',
    },
  ];
  const read = () => ownerConfirmations(plan, report, [check]).join(' ');
  expect(read()).toContain(
    'Check access, cable counts and connections for each input. Verify setup time and who handles any new runs.',
  );
  plan.labor.push({ key: 'task-video-training', description: 'Guided practice', room: 'Office', hours: 0.5, note: '' });
  expect(read()).toContain('setup and practice time');
  const before = plan.prewire;
  for (const change of [
    { room: 'Garage' },
    { status: 'new' as const },
    { cuts: true },
    { transition: true },
    { access: 'blocked' as const },
  ]) {
    plan.prewire = [{ ...before[0], ...change }];
    expect(read()).toContain('who pulls each run');
    plan.prewire = before;
  }
  report.completeness!.wiring.runs = 1;
  expect(read()).toContain('who pulls each run');
});

it('asks once for a missing price with the quantity and location, even for a single order', () => {
  const {plan,report} = fixture();
  report.pendingProducts = [{name:'Beam XA40', query:'XA40', quantity:2, room:'West hall', status:'needs_price',
    evidence:'Private installer note', sourceUrl:'https://example.test/private'}];
  const result = ownerConfirmations(plan,report,['Confirm outstanding equipment for lighting · XA40']);
  expect(result).toHaveLength(1);
  expect(result[0]).toContain('2 × Beam XA40 in West hall');
  expect(result[0]).not.toMatch(/private|https/i);
});
