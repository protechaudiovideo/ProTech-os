import { expect, it } from 'vitest';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { cleanTranscript } from '../../server/proposals/consultations/design';
import {
  confirmedDeviceRooms,
  reconcileWiringChecks,
  testedReuse,
} from '../../server/proposals/consultations/prewire-confirmed';
import { verifyPrewire, completeRoutes } from '../../server/proposals/consultations/prewire-extraction';

const work = { task: 'Wire', newRuns: 2, hours: 2, credit: 0, basis: '' };
const verify = 'Verify the 2 new cable runs, shared pulls, access and terminations before presentation.';
const rating = 'Verify jacket rating.';
const pull = 'ProTech will pull two new Cat6 home runs from the rack.';
const details = 'One cable per camera. Both are separate paths through open studs.';
const install = [pull, details, 'ProTech will terminate both ends, label and test both runs.'].join(' ');
const numbered = [
  'Speaker 2: ProTech will install one camera in the Gallery.',
  'Speaker 2: ProTech will install one camera in the Hall.',
  'Speaker 1: Two cameras.',
  'Speaker 2: ' + install,
];
const named = numbered.map((s) =>
  s.replace('Speaker 1:', 'Owner:').replace('Speaker 2:', 'Installer:').replace('ProTech will', 'We will'),
);
const words = (speech: string[]) => cleanTranscript(speech.join('\n'));
const qty = (s: string) => (s.toLowerCase() === 'two' ? 2 : 1);
const routes = (statement: string) =>
  ['Gallery', 'Hall'].map((room, i) => ({
    room,
    status: 'new' as const,
    endpoint: 'camera' as const,
    path: '',
    access: 'open' as const,
    transition: false,
    cuts: false,
    locations: 1,
    cablesPerLocation: 1,
    evidence: statement,
    cites: [1 + i, 3, 4, 5, 6, 7],
  }));
function checks(items: PrewireRoute[], speech: string[]) {
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    assumptions: [],
    lines: [],
    rooms: [],
    labor: [],
    openQuestions: [verify, rating],
    prewire: items,
    finished: false,
  };
  reconcileWiringChecks(plan, words(speech), [work]);
  return plan.openQuestions;
}
it.each([
  'Actually, skip the television.',
  'Maybe we will buy an OLED TV later.',
  'Choose the black soundbar instead.',
])('keeps two explicit independent runs despite a separate product decision — %s', (correction) => {
  for (const speech of [numbered, named]) {
    const text = words([...speech, 'Speaker 1: ' + correction]);
    const evidence = speech === named ? install.replace('ProTech will', 'We will') : install;
    const rows = routes(evidence);
    expect(confirmedDeviceRooms(rows, text, qty).size).toBe(2);
    const q = new Set<string>();
    const actual = completeRoutes(verifyPrewire(rows, text, /redacted/i, q), text, q);
    expect(actual.map((r) => [r.room, r.status, r.cablesPerLocation])).toEqual([
      ['Gallery', 'new', 1],
      ['Hall', 'new', 1],
    ]);
    expect(q.size).toBe(0);
    expect(checks(actual, [...speech, correction])).toEqual([rating]);
  }
});

it.each([
  'Actually skip that.',
  'Actually skip the camera.',
  'Skip the television and cancel the runs.',
  'The electrician will pull these.',
  'Actually, skip the Hall.',
  'Hold off on those.',
  'Change that to three.',
  'Actually, skip the TV cables.',
  'Skip the TV, not the wire.',
  'Our contractor will pull the wiring.',
])('keeps wiring review after an unresolved or conflicting instruction — %s', (correction) => {
  const speech = [...numbered, 'Speaker 1: ' + correction];
  expect(confirmedDeviceRooms(routes(install), words(speech), qty).size).toBe(0);
  expect(checks(routes(install), speech)).toContain(verify);
});
it.each([
  'We will',
  'I will',
  'Client: ProTech will',
  'Our contractor will',
  'Maybe ProTech will',
  'If approved ProTech will',
])('requires explicit responsibility on numbered wiring instructions — %s', (prefix) => {
  const replacement = install.replace('ProTech will', prefix);
  const speech = numbered.map((s) => s.replace(install, replacement));
  expect(confirmedDeviceRooms(routes(replacement), words(speech), qty).size).toBe(0);
  expect(checks(routes(replacement), speech)).toContain(verify);
});
it('does not carry company identity over to unrelated or anonymous room, termination or testing instructions', () => {
  const speech = numbered.map((s) => s.replace('ProTech will install', 'We will install'));
  expect(confirmedDeviceRooms(routes(install), words(speech), qty).size).toBe(0);
  const workOnly = pull + ' ' + details;
  expect(
    checks(routes(workOnly), [
      ...numbered.slice(0, 3),
      'Speaker 2: ' + workOnly,
      'Speaker 1: We will terminate and test.',
    ]),
  ).toContain(verify);
});
it('keeps a verified reuse decision independent from a later purchase and rejects a failed cable', () => {
  const evidence = 'ProTech tested all existing data cables and confirmed they are good to reuse.';
  const row: PrewireRoute = {
    ...routes(evidence)[0],
    endpoint: 'data',
    status: 'reuse',
    locations: null,
    cablesPerLocation: null,
  };
  const speech = ['Speaker 2: ' + evidence, 'Speaker 1: Maybe get a new projector later.'];
  expect(testedReuse(row, words(speech))).toBe(true);
  for (const correction of [
    'One cable failed.',
    'The data cable is damaged.',
    'Actually, replace them.',
    'The electrician will pull the new cables.',
  ])
    expect(testedReuse(row, words([...speech, correction]))).toBe(false);
});
it.each([
  'We will terminate both ends and test both runs.',
  'The homeowner will terminate and test both runs.',
  'ProTech will test both runs. We will terminate both ends.',
  'ProTech will not terminate both ends or test.',
])('keeps the handoff open if the same numbered source does not cover both finishing tasks — %s', (part) => {
  const updated = install.replace(/ProTech will terminate.*$/, part);
  expect(
    checks(
      routes(updated),
      numbered.map((s) => s.replace(install, updated)),
    ),
  ).toContain(verify);
});
it('does not accept a company name attached to unrelated work as proof of the pull', () => {
  const revised = install.replace('ProTech will pull', 'ProTech will install the display, and we will pull');
  const speech = numbered.map((s) => s.replace(install, revised));
  expect(confirmedDeviceRooms(routes(revised), words(speech), qty).size).toBe(0);
  expect(checks(routes(revised), speech)).toContain(verify);
});
it('does not use a separate participant’s test to establish reuse', () => {
  const evidence = 'ProTech will install the display. We tested all data cables and they are good to reuse.';
  const row: PrewireRoute = {
    ...routes(evidence)[0],
    endpoint: 'data',
    status: 'reuse',
    locations: null,
    cablesPerLocation: null,
  };
  expect(
    testedReuse(
      row,
      words([
        'Speaker 2: ProTech will install the display.',
        'Speaker 1: We tested all data cables and they are good to reuse.',
      ]),
    ),
  ).toBe(false);
});
it('requires the same device and counted route when a numbered voice identifies the supplier', () => {
  for (const variation of ['alarm', 'projector', 'access point', 'speaker'])
    expect(
      confirmedDeviceRooms(
        routes(install),
        words(numbered.map((s) => s.replace('one camera', 'one ' + variation))),
        qty,
      ).size,
    ).toBe(0);
  const workOnly = pull + ' ' + details;
  expect(
    checks(routes(workOnly), [
      ...numbered.slice(0, 3),
      'Speaker 2: ' + workOnly,
      'Speaker 1: ProTech will terminate and test the other system.',
    ]),
  ).toContain(verify);
});
it('does not transfer the tested status of cables between different types or accept a dangling condition', () => {
  const speech = ['ProTech tested all the existing cables and confirmed they are good to reuse.'];
  const row: PrewireRoute = {
    ...routes(speech[0])[0],
    endpoint: 'data',
    status: 'reuse',
    locations: null,
    cablesPerLocation: null,
  };
  expect(testedReuse(row, [...speech, 'If the electrician confirms.'])).toBe(false);
  expect(testedReuse(row, [...speech, 'Change that to new wiring.'])).toBe(false);
});
it('keeps a change open when the same route mentions the device being cancelled', () => {
  const update = install.replace('rack.', 'rack in the TV area.');
  const speech = [...numbered.map((s) => s.replace(install, update)), 'Speaker 1: Actually, skip the TV.'];
  expect(confirmedDeviceRooms(routes(update), words(speech), qty).size).toBe(0);
  expect(checks(routes(update), speech)).toContain(verify);
});
