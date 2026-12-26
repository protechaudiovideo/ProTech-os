import { expect, it, describe } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import type { EstimateReport } from '@shared/estimating';
import { applyCrewCommitments } from '../../server/proposals/consultations/crew-commitments';
import { reviewCrewTime } from '../../server/proposals/consultations/crew-time-review';
import { oneDuration } from '../../server/proposals/consultations/crew-duration';
import { holdUnseenChanges } from '../../server/proposals/consultations/prewire-review';
import { plannedRoutes } from '../../server/proposals/consultations/prewire';

type Tasks = NonNullable<EstimateReport['laborTasks']>;
const product = (sku: string, h: number, quantity = 1): DraftLine => ({
  key: sku,
  source: 'pricelist',
  productId: sku,
  sku,
  room: 'Conference',
  system: 'Networking',
  model: sku,
  name: sku,
  manufacturer: 'Test',
  quantity,
  category: 'Networking',
  note: '',
  priceCents: 5000,
  costCents: 3000,
  msrpCents: null,
  taxable: true,
  imageUrl: '',
  laborHoursPerUnit: h,
});
const feed = (room: string): PrewireRoute => ({
  room,
  endpoint: 'ap',
  status: 'reuse',
  access: 'unknown',
  cuts: false,
  transition: false,
  locations: 1,
  cablesPerLocation: 1,
  evidence: 'The drop is in use.',
  path: '',
});
const plan = (): DraftPlan => ({
  title: 'Wireless handoff',
  summary: '',
  scope: '',
  labor: [],
  rooms: [],
  assumptions: [],
  openQuestions: [],
  finished: true,
  lines: [product('AN-220-RT', 2.25), product('AN-220-SW-F-8-POE', 1), product('AN-520-AP-I', 0.5, 2)],
  prewire: [feed('Conference'), feed('Lobby')],
});
const task = () => [
  { task: 'Network installation, configuration and coverage checks', credit: 4.25, hours: 0, basis: 'Standard' },
];
const all =
  'Installer: Put our crew down for three and a quarter hours on site for everything. This includes both access points, the router and switch swap and a wired test. That is the full team allowance.';
const pull =
  'ProTech: We will have our crew down for two hours for the pair. That covers pulling both lines, labeling, terminating and testing.';
function wired(text: string, count = 2) {
  const a = plan();
  a.prewire = [{ ...feed('Desk'), status: 'new', cablesPerLocation: count, endpoint: 'data' }];
  a.labor = [{ key: 'task-cable', description: 'Cable work', room: 'Desk', hours: 1.1, note: '' }];
  const tasks: Tasks = [{ task: 'Cable work', hours: 1.1, credit: 0, basis: 'One pull', newRuns: count }];
  for (let i = 0; i < 2; i++) applyCrewCommitments(a, tasks, text, true);
  return { a, tasks };
}
describe('installer elapsed time on the newly assembled job', () => {
  it.each([
    ['another hour and a quarter', 125],
    ['an extra hour and a half', 150],
    ['another hour', 100],
    ['four hours and a half', 450],
    ['one hour and three quarters', 175],
    ['a half-hour', 50],
  ] as const)('recognizes %s', (s, v) => {
    expect(oneDuration(s)?.units).toEqual(v);
  });
  it('credits standard setup once on a matched swap without changing any AP hours or store values', () => {
    const a = plan(),
      t = task();
    for (let i = 0; i < 2; i++) applyCrewCommitments(a, t, all, true);
    expect(a.lines.map((l) => l.laborHoursPerUnit)).toEqual([1.25, 1, 0.5]);
    expect(t[0].credit).toBe(3.25);
    expect(t[0].basis).toContain('Catalog total 4.25');
    expect(a.labor).toEqual([]);
    expect(a.openQuestions).toEqual([]);
    expect(plan().lines[0].laborHoursPerUnit).toBe(2.25);
  });
  it('does not reduce previously selected estimates automatically', () => {
    const a = plan();
    applyCrewCommitments(a, task(), all);
    expect(a.lines[0].laborHoursPerUnit).toBe(2.25);
    expect(a.finished).toBe(false);
  });
  it.each([
    'new wire',
    'another department',
    'open price',
    'short visit',
    'missing gear',
    'uncertain',
    'change',
    'appointment',
    'per person',
    'staff hours',
    'partial',
    'declined',
    'owner',
    'to be done later',
    'question',
    'travel',
  ])('preserves current time for %s', (why) => {
    const a = plan();
    let raw = all;
    if (why === 'new wire') a.prewire![1].status = 'new';
    if (why === 'another department') a.lines.push(product('Camera', 0));
    if (why === 'open price')
      a.pendingProducts = [{ name: 'Switch', query: 'Switch', quantity: 1, status: 'needs_match' }];
    if (why === 'short visit') raw = raw.replace('three and a quarter', 'one');
    if (why === 'missing gear') a.lines.pop();
    if (why === 'uncertain') raw = raw.replace('Put', 'Maybe put');
    if (why === 'change') raw += '\nCustomer: Scratch that.';
    if (why === 'appointment') raw = raw.replace('on site', 'on site for the appointment');
    if (why === 'per person') raw = raw.replace('hours', 'hours per technician');
    if (why === 'staff hours') raw = raw.replace('hours', 'person-hours');
    if (why === 'partial') raw = raw.replace('everything', 'everything except new cable');
    if (why === 'declined') raw += '\nOwner: Cancel the visit.';
    if (why === 'owner') raw = raw.replace('Installer', 'Customer');
    if (why === 'to be done later') raw = raw.replace('on site', 'on site if everything fits');
    if (why === 'question') raw = raw.replace('everything.', 'everything?');
    if (why === 'travel') raw = raw.replace('on site', 'including travel time on site');
    applyCrewCommitments(a, task(), raw, true);
    expect(a.lines[0].laborHoursPerUnit).toBe(2.25);
    expect(a.labor).toEqual([]);
  });
  it.each([
    'Client: Cancel everything.',
    "Client: Let's hold off for now.",
    'Client: Skip the access point.',
    'Ben: Correction. Make it two hours instead.',
    'Ben: The client gets that at no charge.',
    'Ben: Do not bill any labor.',
    'Client: Never mind.',
    'Client: Omit the TV installation.',
  ])('honors a later change · %s', (later) => {
    const a = plan();
    applyCrewCommitments(
      a,
      task(),
      "Ben: We'll install and test the new access point. Allow six hours on site for the crew. That covers the whole thing.\nBen: Are you around tomorrow?\n" +
        later,
      true,
    );
    expect(a.labor).toEqual([]);
    expect(a.lines[0].laborHoursPerUnit).toBe(2.25);
  });
  it.each([
    '4—6 hours',
    'three or 4.5 hours',
    'a maximum of four hours',
    'at most four hours',
    'four hours give or take',
    'four hours as a placeholder',
    'four hours for now',
    'four hours or so',
  ])('rejects an uncertain duration · %s', (text) => {
    const a = plan();
    applyCrewCommitments(a, task(), all.replace('three and a quarter hours', text), true);
    expect(a.lines[0].laborHoursPerUnit).toBe(2.25);
    expect(a.labor).toEqual([]);
  });
  it.each([
    'This is only a ballpark.',
    'This is a guess.',
    'No extra charge.',
    'This is the amount we billed last month.',
    "Let's hold off for now.",
  ])('uses the surrounding sentences · %s', (s) => {
    const a = plan();
    applyCrewCommitments(a, task(), all + ' ' + s, true);
    expect(a.lines[0].laborHoursPerUnit).toBe(2.25);
    expect(a.labor).toEqual([]);
  });
  it.each(['no access points', 'four access points', 'only one of the access points', 'some of the access points'])(
    'rejects a mismatched replacement count %s',
    (word) => {
      const a = plan();
      applyCrewCommitments(a, task(), all.replace('both access points', word), true);
      expect(a.lines[0].laborHoursPerUnit).toBe(2.25);
      expect(a.finished).toBe(false);
    },
  );
  it.each([
    'It is per technician.',
    "That's four man hours.",
    'That includes two hours of travel.',
    'This only covers phase one.',
    'This does not include setup.',
    "Budget only, this isn't approved.",
    "It's not billable.",
    "We'll do the install ourselves.",
    "We've changed our minds.",
    'Leave the install off.',
    "No, let's wait.",
  ])('rejects a qualified total through all paths %s', (word) => {
    const a = plan();
    applyCrewCommitments(
      a,
      task(),
      'Ben: Put six crew hours on the proposal for the whole installation. ' + word,
      true,
    );
    expect(a.labor).toEqual([]);
  });
  it.each([
    "That's per cable.",
    "That's per box.",
    'Per reel.',
    'Two hours per line.',
    'Client: No wiring.',
    'Client: My electrician is doing that pull.',
    'Owner: We did the drops already.',
    'Ben: Change that to one run instead.',
    'Customer: Cancel everything except the access points.',
  ])('rejects a narrowed, changed or unit wiring instruction %s', (s) => {
    expect(wired(pull + '\n' + s).a.labor[0].hours).toBe(1.1);
  });
  it.each([
    'The job is on hold.',
    'We are not moving forward.',
    'I never approved it.',
    'Drop the work.',
    'That was for the other client.',
    'Make that two.',
    'Correction, cut it in half.',
    'Two hours for everything, confirmed.',
  ])('holds later changes · %s', (s) => {
    const a = plan();
    applyCrewCommitments(a, task(), all + '\nClient: Thanks.\nInstaller: ' + s, true);
    expect(a.lines[0].laborHoursPerUnit).toBe(2.25);
    expect(a.labor).toEqual([]);
  });
  it.each([
    '1,25 hours',
    '1,30 hours',
    '1,000 hours',
    'minus 4.5 hours',
    '−4 hours',
    '- 4 hours',
    '2 days 4 hours',
    'three days and 4 hours',
    '1 hour and 45',
    'one hour and thirty',
    '3 hours max',
    '3 hours tops',
    '$24 hours',
    '4 hours or more',
  ])('declines partial numbers %s', (s) => {
    expect(oneDuration(s)).toBeUndefined();
    const a = plan();
    applyCrewCommitments(a, task(), all.replace('three and a quarter hours', s), true);
    expect(a.labor).toEqual([]);
    expect(a.lines[0].laborHoursPerUnit).toBe(2.25);
  });
  it('ignores an installer mistake after an explicit duration', () => {
    const a = plan();
    applyCrewCommitments(a, task(), all + '\nInstaller: That was a mistake. I meant three hours.', true);
    expect(a.lines[0].laborHoursPerUnit).toBe(2.25);
  });
  it('credits a pair of finished cables once', () => {
    const { a, tasks } = wired(pull);
    expect(a.labor.map((l) => l.hours)).toEqual([2]);
    expect(tasks[0].hours).toBe(2);
    expect(reviewCrewTime(a, tasks, pull, 4)).toMatchObject([
      { kind: 'wiring', statedHours: 2, comparedHours: 2, status: 'matches' },
    ]);
  });
  it('adds only a single agreed cable allowance regardless of device count', () => {
    const r = wired(
      "Ben: I'll allow thirty minutes per access point. Add another hour and a quarter for one data drop, terminated at both ends. That's for our crew.",
      1,
    );
    expect(r.tasks[0].hours).toBe(1.25);
  });
  it('does not treat the pair as an agreement for other cuts or assume more time from packaging', () => {
    expect(wired(pull, 3).a.labor[0].hours).toBe(1.1);
    expect(wired(pull, 3).a.finished).toBe(false);
    expect(wired(pull.replace('pair', 'two boxes')).a.labor[0].hours).toBe(1.1);
    expect(wired(pull.replace('pair', 'pair per installer')).a.labor[0].hours).toBe(1.1);
    expect(wired(pull + '\nOwner: Skip these runs.').a.labor[0].hours).toBe(1.1);
    expect(wired(pull + '\nCustomer: Actually, skip the pair.').a.labor[0].hours).toBe(1.1);
  });
});

describe('independent timing review without changing a price', () => {
  it.each([
    'Installer: We will allocate nine hours total on site for the whole visit.',
    'Speaker 2: We will allocate nine hours total for installation.',
    'Installer: We need nine hours for troubleshooting the old equipment.',
    'Estimator: I will assign nine hours to configure the receivers.',
    'Ben: Put nine crew hours on the installation, this is private.',
  ])('flags a missing allowance even without a model citation, %s', (s) => {
    const a = plan(),
      before = structuredClone(a.lines);
    for (let i = 0; i < 2; i++)
      expect(reviewCrewTime(a, task(), s, 4.25)[0]).toMatchObject({ statedHours: 9, status: 'review' });
    expect(a.finished).toBe(false);
    expect(a.openQuestions).toHaveLength(1);
    expect(a.lines).toEqual(before);
    expect(a.labor).toEqual([]);
    expect(JSON.stringify(a)).not.toContain('private');
  });
  it.each([1, 2, 3, 4])('keeps %i people separate from elapsed time', (n) => {
    const s =
      'Installer: ' + n + ' technicians will work together start to finish. Quote five crew hours total for this job.';
    const a = plan();
    const match = reviewCrewTime(a, [], s, 5);
    expect(match).toMatchObject([{ statedHours: 5, crewSize: n, personHours: n * 5, status: 'matches' }]);
    expect(a.labor).toEqual([]);
  });
  it.each([
    'Three technicians normally work together start to finish.',
    'Two technicians on site only for setup.',
    'Two technicians together start to finish. Then I work alone.',
    'Two installers for the whole job. Maybe another tech.',
  ])('does not assume the team stays all day for %s', (s) => {
    const match = reviewCrewTime(plan(), [], 'Installer: ' + s + ' Quote five crew hours total for this job.', 5);
    expect(match[0].crewSize).toBeUndefined();
  });
  it('checks an explicit unit against the AP line even if total labor is higher', () => {
    const a = plan();
    const r = reviewCrewTime(a, task(), 'Ben: Allow forty five minutes per access point for installation.', 4.25);
    expect(r).toMatchObject([{ kind: 'unit', statedHours: 0.75, comparedHours: 0.5, status: 'review' }]);
  });
  it('accepts a sentence reference without pricing from a model or copying the cited words', () => {
    const a = plan();
    const text =
      'Speaker 1: We will try the primary rack.\nSpeaker 2: The proposed commissioning will require 7 hours.';
    expect(reviewCrewTime(a, task(), text, 4.25)).toEqual([]);
    expect(
      reviewCrewTime(a, task(), text, 4.25, [
        { kind: 'separate', cite: 2 },
        { kind: 'total', cite: 3 },
      ]),
    ).toEqual([{ kind: 'separate', cite: 2, statedHours: 7, status: 'review' }]);
    expect(a.labor).toEqual([]);
    expect(JSON.stringify(a)).not.toContain('proposed commissioning');
  });
  it.each([
    'Owner: Put nine hours of labor on this proposal.',
    'Partner: I will need nine crew hours for installation.',
    'Installer: The recording will run for nine hours.',
    'Installer: Last month this cabinet took nine hours to install.',
    'Installer: We usually allow nine hours on a whole job.',
    'Installer: We might allow nine hours of labor if it changes.',
    'Installer: Allow nine hours for the internet outage.',
    'Installer: Give him the nine hours total for monitoring.',
    'Installer: Allocate nine hours on site for availability.',
    'Installer: Can we put nine hours on site on Monday?',
    'Installer: Plan on nine hours for procurement.',
    'Installer: Schedule nine hours travel for the crew.',
    'Installer: Allow nine hours of labor per technician.',
    'Installer: Plan on nine hours for loading and cleanup.',
    'Installer: Allow nine crew hours total for this job.\nCustomer: Never mind.',
    'Installer: Allow nine crew hours for one setup.\nBen: Scratch that.',
    'Ben: That was an example of a job where I would book nine hours for the crew.',
    'Installer: Allow nine to twelve hours on site.',
    'Installer: Reserve nine hours for the crew on the calendar as an unbilled buffer.',
  ])('does not hold or price a false commitment from %s', (s) => {
    const a = plan();
    const c = reviewCrewTime(a, task(), s, 4.25, [{ kind: 'total', cite: 1 }]);
    expect(c.some((r) => r.status === 'review')).toBe(false);
    expect(a.finished).toBe(true);
    expect(a.labor).toEqual([]);
  });
  it.each([
    'Cancel the Conference cable, our private line will do.',
    'Skip the Conference Cat6 because the price is high.',
    'Our builder will pull that Conference cable for $195.',
  ])('an omitted sentence can only remove uncertain work · %s', (s) => {
    const a = plan();
    for (const r of a.prewire!) r.status = 'new';
    const source = 'Installer: Two new Cat6 for the access points.\nClient: ' + s;
    holdUnseenChanges(a, source);
    const r = plannedRoutes(a, source, a.lines.slice(2), () => {});
    expect(r.map((x) => x.status)).toEqual(['unknown', 'new']);
    expect(a.finished).toBe(false);
    expect(JSON.stringify(a)).not.toMatch(/private|195|high/);
    applyCrewCommitments(a, task(), all, true);
    expect(a.lines[0].laborHoursPerUnit).toBe(2.25);
  });
  it('ignores private material that does not change a pull', () => {
    const a = plan();
    holdUnseenChanges(a, "Owner: Don't share that password. Our cable price is private. We'll keep the equipment.");
    expect(a.finished).toBe(true);
  });
});
