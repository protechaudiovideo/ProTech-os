import { expect, it, describe } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import type { EstimateReport } from '@shared/estimating';
import { applyCrewCommitments } from '../../server/proposals/consultations/crew-commitments';
import { reviewCrewTime } from '../../server/proposals/consultations/crew-time-review';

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

import { agreedBlocks, spokenTurns } from '../../server/proposals/consultations/crew-blocks';
const read = (s: string) => agreedBlocks(spokenTurns(s));
const solo =
  "Estimator: Give me two hours total. It's just me on this one. That covers connecting the speakers and showing you how to group them.";
const yes = '\nOwner: Works for us.';
const split =
  "Installer: Allow 90 minutes with both of us here to hang the set. After that I'll stay by myself another half hour to check the picture and teach you the remote.";
const wire =
  "Ben: I'd have three of us here for two hours, start to finish. That includes the plates and testing.\nClient: All three for the same two hours? That's fine.\nBen: I'll write it up for labor only on those three runs.";
function plan(hours = 0.5): DraftPlan {
  return {
    title: 'Upgrade',
    summary: '',
    scope: '',
    labor: [],
    rooms: [],
    assumptions: [],
    openQuestions: [],
    finished: true,
    lines: [product('Device', hours)],
  };
}
function check(t: string, p = plan()) {
  const tasks: Tasks = [];
  for (let i = 0; i < 2; i++) applyCrewCommitments(p, tasks, t, true);
  return { p, tasks };
}
function routed(hours = 1.95, n = 3) {
  const p = plan();
  p.lines = [];
  p.prewire = [{ ...feed('Desk'), status: 'new', endpoint: 'data', cablesPerLocation: n }];
  p.labor = [{ key: 'task-cable', description: 'Cable work', room: 'Desk', note: '', hours }];
  const tasks: Tasks = [{ task: 'Cable work', hours, credit: 0, basis: 'Routing estimate.', newRuns: n }];
  return { p, tasks };
}
describe('elapsed work when a helper leaves or joins for only one task', () => {
  it.each([
    ['half hour', 2, 3.5],
    ['45 minutes', 2.25, 3.75],
    ['1 hour', 2.5, 4],
  ])('credits a separate %s only after the previous task', (time, elapsed, people) => {
    const text = split.replace('half hour', String(time)) + yes;
    const { p, tasks } = check(text, plan(1));
    expect(p.labor).toMatchObject([{ hours: Number(elapsed) - 1 }]);
    expect(tasks).toMatchObject([{ hours: Number(elapsed) - 1, credit: 1 }]);
    expect(reviewCrewTime(p, tasks, text, Number(elapsed))).toMatchObject([
      {
        status: 'matches',
        statedHours: elapsed,
        personHours: people,
        blocks: [
          { hours: 1.5, people: 2 },
          { hours: Number(elapsed) - 1.5, people: 1 },
        ],
      },
    ]);
  });
  it("checks that a client's confirmation keeps the solo finish separate", () => {
    expect(read(split + '\nClient: That works. The two of you and then just you.')).toMatchObject({
      units: 200,
      personUnits: 350,
    });
    expect(read(split + '\nClient: That works. The three of you and then just you.')).toBeUndefined();
    expect(read(split + '\nClient: That works. The two of you the entire time.')).toBeUndefined();
  });
  it('counts direct solo work once without upgrading a single person to a crew', () => {
    const text = solo + yes;
    const { p, tasks } = check(text);
    expect(p.labor).toMatchObject([{ hours: 1.5 }]);
    expect(reviewCrewTime(p, tasks, text, 2)).toMatchObject([{ status: 'matches', crewSize: 1, personHours: 2 }]);
  });
  it('accepts an installer statement with fractional timestamps, customer assent and a helper', () => {
    expect(read('[00:30:58.122] ' + split.replace('90 minutes', 'an hour and a half') + yes)).toMatchObject({
      units: 200,
      personUnits: 350,
    });
  });
  it('does not lower or duplicate existing item coverage', () => {
    const { p, tasks } = check(split + yes, plan(2.5));
    expect(p.labor).toEqual([]);
    expect(p.finished).toBe(false);
    expect(reviewCrewTime(p, tasks, split + yes, 2.5)).toMatchObject([
      { status: 'review', statedHours: 2, comparedHours: 2.5 },
    ]);
    expect(check(split + yes, plan(2)).tasks).toEqual([]);
  });
  it('keeps manual labor intact and holds a mismatch for review', () => {
    const p = plan();
    p.labor = [{ key: 'manual', description: 'Project setup', room: '', hours: 1, note: '' }];
    expect(check(solo + yes, p).tasks).toEqual([]);
    expect(p.labor).toHaveLength(1);
    expect(p.finished).toBe(false);
  });
  it('cannot create an installation without evidence for the work', () => {
    const p = plan();
    p.lines = [];
    check(solo + yes, p);
    expect(p.labor).toEqual([]);
    expect(p.finished).toBe(false);
  });
  it.each([
    solo,
    solo + '\nClient: No.',
    solo + '\nOwner: Okay, if the bank says yes.',
    solo + '\nSomeone: Okay.',
    solo.replace('Estimator:', 'Speaker 2:') + yes,
    solo.replace('Estimator:', 'Owner:') + yes,
    solo.replace('Give me', 'Maybe give me') + yes,
    solo.replace('two', 'two to three') + yes,
    solo.replace('two', 'two or three') + yes,
    solo.replace('two', '-2') + yes,
    solo.replace('two', 'zero') + yes,
    solo.replace('two', 'seventeen') + yes,
    solo.replace('two', 'fourteen thousand') + yes,
    solo.replace('hours', 'person-hours') + yes,
    solo.replace('hours', 'hours per device') + yes,
    solo.replace('hours', 'hours each') + yes,
    solo.replace('hours', 'hours of downtime') + yes,
    solo.replace('hours', 'hours of travel') + yes,
    solo.replace('hours', 'hours unpaid') + yes,
    solo.replace('hours', 'hours on the calendar') + yes,
    solo.replace('total', 'total if possible') + yes,
    solo.replace('total', 'total for the first visit') + yes,
    solo.replace('connecting', 'waiting before connecting') + yes,
    solo.replace('That covers', 'That might cover') + yes,
    solo.replace("It's just me on this one.", '') + yes,
    solo + '\nCustomer: Sounds good, but no extras.',
    solo + yes + '\nBen: Actually I meant 3 hours.',
    solo + yes + '\nClient: Never mind.',
    solo + yes + '\nClient: No more labor please.',
    solo + yes + '\nClient: I changed my mind.',
    solo + yes + '\nOwner: My brother will do it instead.',
    solo + yes + '\nClient: Please remove the install.',
    solo + yes + '\nBen: Do not charge that labor.',
    solo + yes + '\nBen: That was a mistake.',
    split.replace('After that', 'At the same time') + yes,
    split.replace('After that', 'While you do that') + yes,
    split.replace('another half hour', 'for the last half hour') + yes,
    split.replace('After that', 'During this') + yes,
    split.replace('After that', 'Next, if you want') + yes,
    split.replace('another', 'only') + yes,
    split.replace('After that', 'After that I might') + yes,
    split.replace('by myself', 'with the two of us') + yes,
    split.replace('90 minutes', '90 minutes total') + yes,
    split.replace('teach', 'skip') + yes,
    split + yes + '\nBen: My helper will not be there after all.',
  ])('does not generate a charge for uncertain, overlapping or revoked periods %s', (text) => {
    expect(read(text)).toBeUndefined();
    expect(check(text).tasks).toEqual([]);
  });
});
describe('an approved labor-only wiring visit', () => {
  it('uses one inclusive allowance for all routes, without a charge for every technician', () => {
    const { p, tasks } = routed();
    for (let i = 0; i < 2; i++) applyCrewCommitments(p, tasks, wire, true);
    expect(tasks).toMatchObject([{ hours: 2, newRuns: 3 }]);
    expect(p.labor).toMatchObject([{ key: 'task-cable', hours: 2 }]);
    expect(reviewCrewTime(p, tasks, wire, 2)).toMatchObject([
      { kind: 'total', personHours: 6, crewSize: 3, statedHours: 2, status: 'matches' },
    ]);
  });
  it.each([1, 2, 4, 9])('holds when calculated routes differ (%i)', (n) => {
    const { p, tasks } = routed(1, n);
    applyCrewCommitments(p, tasks, wire, true);
    expect(p.labor).toMatchObject([{ hours: 1 }]);
    expect(p.finished).toBe(false);
  });
  it('keeps an established allowance higher than the stated hours', () => {
    const { p, tasks } = routed(3);
    applyCrewCommitments(p, tasks, wire, true);
    expect(p.labor).toMatchObject([{ hours: 3 }]);
    expect(p.finished).toBe(false);
  });
  it('does not alter a historical rate adjustment or add a second labor line', () => {
    const { p, tasks } = routed();
    applyCrewCommitments(p, tasks, wire, false);
    expect(p.labor).toMatchObject([{ hours: 1.95 }]);
    expect(p.finished).toBe(false);
  });
});

describe('comparing a stated duration independently of its price', () => {
  it.each(['Allow', 'Give me', 'Plan for', 'Figure on', 'We need'])('checks "%s" even before owner assent', (words) => {
    const text = solo.replace('Give me', words);
    const { p, tasks } = check(text);
    expect(tasks).toEqual([]);
    expect(reviewCrewTime(p, tasks, text, 0.5)).toMatchObject([
      { kind: 'total', statedHours: 2, status: 'review', comparedHours: 0.5 },
    ]);
    expect(p.finished).toBe(false);
    expect(check(text + yes).tasks).toMatchObject([{ credit: 0.5, hours: 1.5 }]);
  });
  it.each([
    'That covers the morning availability.',
    'That covers an outage.',
    'That covers two hours of driving.',
    'That covers travel and installing equipment.',
    'That covers waiting for the installer.',
  ])('rejects non-installation time %s', (context) => {
    const s = 'Ben: Give me two hours total. ' + context;
    const { p, tasks } = check(s);
    expect(tasks).toEqual([]);
    expect(reviewCrewTime(p, tasks, s, 0.5).some((t) => t.status === 'review')).toBe(false);
  });
});

describe('same visit expressed different ways', () => {
  it.each([
    [
      'Figure an hour and forty-five minutes for two of us to mount the screen. Then let him go and give me 30 minutes on my own for setup.',
      2.25,
      4,
    ],
    [
      "Budget two and a half hours altogether. The final forty-five minutes are just me checking the picture and training. Before then we're both hanging the display.",
      2.5,
      4.25,
    ],
    [
      "Put us both on for two hours to install the bracket. I'll send her home. Allow another three quarters of an hour for me to test the screen.",
      2.75,
      4.75,
    ],
    [
      "My helper will be with me for the first two hours and a quarter. Both of us hang the panel. I'll finish by myself. Give me 45 minutes after she leaves to test the remote.",
      3,
      5.25,
    ],
    ["I'll be the only one here. Allow two hours for me to install the system and walk you through it.", 2, 2],
    [
      "It's just me. By the time we've connected the speakers, we're at two hours and forty-five minutes. I'll put down that much for the whole thing.",
      2.75,
      2.75,
    ],
    [
      "I'll be on my own. Carry three hours from the time I start wiring to the time we're done with the walkthrough. That includes teaching.",
      3,
      3,
    ],
    ['Make it an hour and a half for the job, just me. That includes mounting and tuning.', 1.5, 1.5],
    [
      'Put the three of us down for three hours apiece. We start together. We will finish testing by the end of those three hours.',
      3,
      9,
    ],
    [
      'Figure two hours and fifteen minutes with three of us working together. That time takes us through testing.',
      2.25,
      6.75,
    ],
    [
      "I'll bring two guys with me. Count on two hours for the whole crew, all of us here until we've got the system tested.",
      2,
      6,
    ],
    [
      'Allow two and three-quarter hours from when three of us start until we all leave. That includes all wiring and testing.',
      2.75,
      8.25,
    ],
  ])('uses elapsed %s', (s, h, person) => {
    const text = 'ProTech: ' + s + yes;
    const r = check(text);
    expect(r.tasks).toMatchObject([{ hours: Number(h) - 0.5, credit: 0.5 }]);
    expect(reviewCrewTime(r.p, r.tasks, text, Number(h))).toMatchObject([
      { status: 'matches', statedHours: h, personHours: person },
    ]);
  });
  it.each([
    'Put the three of us down for three hours apiece. That covers the installation.',
    'Put the two of us down for two hours apiece. We start together and finish testing by the end of those three hours.',
    'Put the two of us down for two hours apiece. That covers four hours of installation.',
    'Give me three hours, just for the first visit. That covers installing the wiring.',
    'Allow three hours total. I am alone for now. This includes installing the bracket.',
    'Give me two hours total for a diagnostic visit. That covers wiring if the test fails.',
    'Give me two hours total. Just me. That includes installation but I already billed you.',
    "It's just me. By the time I've connected the speakers we are at three hours. That is not a quote.",
    'We need two hours for the first tech. Another three for the second tech to wire it up.',
    'Allow two hours total. The last thirty minutes are just me testing. The rest is not confirmed.',
    'Allow two hours total. The last three hours are just me testing. Before that we are both installing the receiver.',
    'Allow five hours for both of us to hang a monitor. Then another hour on my own to test it, at no cost.',
  ])('keeps ambiguity outside incremental labor %s', (s) => {
    expect(read('Ben: ' + s + yes)).toBeUndefined();
  });
});

describe('distinguishing a duration from instructions about the work', () => {
  const run =
    "Ben: All three of us will be working at the same time for two and a half hours. We'll split up to run the cables and test each line. That's all in that time.";
  it.each([
    [run, 250, 750],
    [
      "Ben: I'll come by myself and do the whole job in three hours, right through programming and showing you on each device.",
      300,
      300,
    ],
    [
      "Ben: Give us two hours and fifteen minutes. That's me and two other installers working together the whole way, testing each line.",
      225,
      675,
    ],
    [
      "Ben: We'll leave the system just the way it is. I'll put a crew of three on it for three hours straight. We all stay through testing.",
      300,
      900,
    ],
    [
      "Ben: There'll be two of us to hang the screen. I'm allowing two hours for that part. I'll let my helper go and finish up solo. That's another three quarters of an hour to program your remote.",
      275,
      475,
    ],
    [
      'Ben: Put us down for two and a half hours total. The first two working together are both of us mounting the display. The last half hour is just me setting up the remote.',
      250,
      450,
    ],
  ] as const)('prices only the elapsed duration of %s', (text, units, personUnits) => {
    expect(read(text + yes)).toMatchObject({ units, personUnits });
  });
  it.each([
    run.replace('for two', 'for up to two') + yes,
    run.replace('hours.', 'hours on each device.') + yes,
    run.replace('hours.', 'hours per cable.') + yes,
    run.replace('hours.', 'hours of waiting.') + yes,
    run.replace('hours.', 'hours on our last job.') + yes,
    run + '\nOwner: Okay, two of you for two and a half hours.',
    run + '\nOwner: Sounds good, three of you for three hours.',
    run + yes + '\nOwner: Cancel the install.',
    'Ben: Put us down for two hours total. The first two working together are both of us mounting the display. The last half hour is just me testing.' +
      yes,
  ])('requires agreement on who is present and for how long %s', (text) => {
    expect(read(text)).toBeUndefined();
    expect(check(text).tasks).toEqual([]);
  });
});
