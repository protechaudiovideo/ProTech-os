import { it, describe, expect } from 'vitest';
import { agreedBlocks, spokenTurns } from '../../server/proposals/consultations/crew-blocks';
import { estimateStaffing } from '../../server/proposals/consultations/crew-headcount';
import { applyCrewCommitments } from '../../server/proposals/consultations/crew-commitments';
import { reviewCrewTime } from '../../server/proposals/consultations/crew-time-review';
import type { DraftPlan, DraftLine } from '@shared/schema/consultations';
import type { EstimateReport } from '@shared/estimating';

const amp = {
  name: 'Stereo amplifier',
  key: 'one',
  category: 'Audio',
  quantity: 1,
  laborHoursPerUnit: 0.5,
} as DraftLine;
function draft(): DraftPlan {
  return {
    title: 'Music',
    summary: '',
    scope: '',
    assumptions: [],
    lines: [{ ...amp }],
    rooms: [],
    openQuestions: [],
    labor: [],
    finished: true,
  };
}
const quote =
  "Ben: For the installation I'm putting down two and a half hours from when we start through showing you the controls. It'll be me and another technician working together the whole time.";
const clarify = "Client: I'd like to practice using the new remote. Is that included?";
const recap = "Ben: Yes. We'll connect the amp and go over both controls.";
const agree = "Client: Yes, let's do it that way.";
const pair = [quote, clarify, recap, agree].join('\n');
const stages =
  "Installer: My helper and I will spend the first two hours tuning the room and testing the controls. When the tests are done, he'll head out. Then I'll stay with you another 45 minutes to walk you through using it.";
const more =
  "Installer: I'll pass the remote to you. Where should we leave the old one?\nOwner: In the spare room.\nInstaller: We'll do the lesson right after setup.";
const split = [stages, clarify, more, agree].join('\n');
const get = (text: string) => agreedBlocks(spokenTurns(text));
describe('confirm a technical handoff across a short clarification', () => {
  it.each([
    [pair, 2.5, 5],
    [split, 2.75, 4.75],
  ] as const)('adds only the uncovered part and reconciles staffing %s', (text, h, people) => {
    const p = draft();
    const tasks: NonNullable<EstimateReport['laborTasks']> = [];
    for (let i = 0; i < 2; i++) applyCrewCommitments(p, tasks, text, true);
    expect(tasks).toMatchObject([{ hours: h - 0.5, credit: 0.5 }]);
    expect(reviewCrewTime(p, tasks, text, h)).toMatchObject([
      { kind: 'total', personHours: people, statedHours: h, status: 'matches' },
    ]);
  });
  it.each([
    pair.replace(agree, 'Owner: Maybe.'),
    pair.replace(agree, 'Owner: Yes, if that works.'),
    pair.replace(agree, 'Owner: Go ahead with it if the builder agrees.'),
    pair.replace(agree, 'Owner: Okay.'),
    pair.replace(agree, 'Owner: No, just send a quote.'),
    pair.replace(agree, 'Vendor: Yes, let’s do it that way.'),
    pair.replace(agree, 'Owner: Yes, let’s do it that way. Go ahead with a different installer.'),
    pair.replace(clarify, "Client: I'd like to practice but no more than two hours."),
    pair.replace(clarify, "Client: I'd like to try it if it's free."),
    pair.replace(clarify, "Client: I'd like to try it but the price is too much."),
    pair.replace(clarify, "Client: I'd like to practice after we change the hours."),
    pair.replace(clarify, "Client: I'd like to try it. Can we skip the rest?"),
    pair.replace(recap, "Ben: I'll leave the parcel outside."),
    pair.replace(recap, "Ben: We'll just connect it."),
    pair.replace(recap, "Ben: We'll connect it and do the lesson later for free."),
    pair.replace(recap, "Client: We'll connect it and go over both controls."),
    pair.replace(recap, "Ben: We'll connect it and go over both controls with three installers."),
    pair.replace(quote, quote.replace('hours', 'hours of downtime')),
    pair.replace(quote, quote.replace('hours', 'hours per person')),
    pair.replace(quote, quote.replace('hours', 'hours of waiting')),
    pair.replace(quote, quote.replace('hours', 'hours at the last job')),
    pair + '\nBen: Actually cancel the install.',
    split.replace("he'll head out", 'he might head out'),
    split.replace("he'll head out", "we'll work at the same time"),
    split.replace("he'll head out", "he'll remain there"),
    split.replace('another 45', 'the final 45'),
    split.replace('My helper and I', 'The three of us'),
    split.replace('walk you through', 'wait while you practice'),
    split.replace('right after setup', 'instead of setup'),
    split.replace('In the spare room.', 'No, please do not add any time.'),
    split.replace('In the spare room.', 'In the cabinet. Send someone else instead.'),
    split.replace(agree, "Client: Yes, let's do it that way, just one of you."),
    split + '\nOwner: I changed my mind.',
  ])('declines to add work when the exchange contains a conflict %s', (text) => expect(get(text)).toBeUndefined());
});

describe('explicit installer count without an agreed duration', () => {
  const who = "Ben: We'll send two installers together for the entire installation.";
  const final = "Owner: Let's go ahead with that.";
  const whole = [who, final].join('\n');
  const swap = "Installer: I'll send one technician to replace the amplifier.";
  const test = (text: string, plan = draft(), hours = 0.5) => estimateStaffing(plan, text, hours, []);
  it('keeps the assignment separate from chargeable labor and the buffer', () => {
    const p = draft();
    p.schedulingReserveHours = 3;
    const initial = structuredClone(p);
    expect(test(whole, p, 3.65)).toEqual({ people: 2, estimatedPersonHours: 7.3 });
    expect(p).toEqual(initial);
    expect(test('Owner: You can come anytime between eight and five.\n' + swap + '\n' + final)).toEqual({
      people: 1,
      estimatedPersonHours: 0.5,
    });
    expect(test(whole.replace('two installers', 'three technicians'), p, 1.25)).toEqual({
      people: 3,
      estimatedPersonHours: 3.75,
    });
  });
  it('avoids extrapolating a single installer across other work', () => {
    const p = draft();
    const text = swap + '\n' + final;
    expect(test(text, p, 1)).toBeUndefined();
    p.lines[0].quantity = 2;
    expect(test(text, p, 1)).toBeUndefined();
    expect(test(text.replace('amplifier', 'switch'))).toBeUndefined();
    expect(test(whole, draft(), 0)).toBeUndefined();
    expect(estimateStaffing(draft(), whole, 1, [{ kind: 'total', statedHours: 1, status: 'review' }])).toBeUndefined();
  });
  it.each([
    who,
    whole.replace('Ben:', 'Client:'),
    whole.replace('two installers', 'two or three installers'),
    whole.replace('together', ''),
    whole.replace('together', 'together for the first visit'),
    whole.replace('the entire installation', 'the first part'),
    whole.replace("We'll", 'We might'),
    whole.replace("We'll", "Usually we'll"),
    whole.replace('two', 'four or two'),
    whole.replace('two', 'twelve'),
    whole.replace('entire installation', 'entire installation if possible'),
    whole.replace('together', 'together for three hours'),
    whole.replace('for the', 'and a helper for the'),
    whole.replace(final, 'Client: Maybe.'),
    whole + '\nBen: Cancel that.',
    whole + '\nOwner: Actually can you send one installer?',
    whole + '\nClient: We changed our minds.',
    whole + '\nBen: One technician will finish alone.',
  ])('issues no staffing estimate for %s', (text) => expect(test(text)).toBeUndefined());
});

describe('unconfirmed split work in the private review', () => {
  it('raises one issue covering both periods while leaving hours unchanged', () => {
    const p = draft();
    const text = stages + '\nOwner: Please tell me more.';
    const tasks: NonNullable<EstimateReport['laborTasks']> = [];
    applyCrewCommitments(p, tasks, text, true);
    expect(tasks).toEqual([]);
    expect(reviewCrewTime(p, tasks, text, 0.5)).toEqual([
      { kind: 'total', statedHours: 2.75, comparedHours: 0.5, status: 'review' },
    ]);
    expect(p.openQuestions).toHaveLength(1);
    expect(p.labor).toEqual([]);
  });
  it.each(['Never mind.', "We won't need this.", 'Skip the lesson.', 'Not yet.', 'No thanks.'])(
    'never treats %s as an agreement',
    (reply) => {
      const p = draft(),
        text = stages + '\nOwner: ' + reply;
      expect(get(text)).toBeUndefined();
      expect(reviewCrewTime(p, [], text, 0.5).some((c) => c.statedHours === 2.75)).toBe(false);
    },
  );
  it.each([
    'Is that okay with your boss?',
    'Okay, still deciding.',
    'Yes, subject to approval.',
    'Okay, for free.',
    'Yes, we cannot afford that.',
  ])('keeps conditional or contested approvals out of the price %s', (reply) => {
    expect(get(quote + '\nOwner: ' + reply)).toBeUndefined();
  });
});

it('distinguishes a client remaining at home from an installer time condition', () => {
  const solo =
    'Ben: Give me two hours total. Just me. That covers connecting your stereo and showing you how to operate it.';
  expect(
    get(solo + ' You can stay here the whole time if you like.\nOwner: Works for me. Do you need anything?'),
  ).toMatchObject({ units: 200, personUnits: 200 });
  expect(get(solo + ' I can be here the whole time if I get free.\nOwner: Works for me.')).toBeUndefined();
});
