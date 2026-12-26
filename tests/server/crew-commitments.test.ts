import { expect, it, describe } from 'vitest';
import type { DraftPlan } from '@shared/schema/consultations';
import type { EstimateReport } from '@shared/estimating';
import { applyCrewCommitments, crewSchedule } from '../../server/proposals/consultations/crew-commitments';

const total = 'The full job is five crew hours total. That is what I am putting on this proposal.';
const lesson = "Owner: Please add that practice session.\nBen: Put forty-five extra minutes on top of the normal installation and check.";
function run(text: string, prior: DraftPlan['labor'] = []) {
  const plan: DraftPlan = {
    title: '', scope: '', summary: '', rooms: [], finished: true, assumptions: [], openQuestions: [], labor: [...prior],
    lines: [{
      key: '1', source: 'pricelist', productId: 'model', name: 'Wired camera', quantity: 2, laborHoursPerUnit: 1,
      room: 'Office', system: 'Camera', sku: 'C', model: 'C', manufacturer: 'AV', note: '', category: 'Camera',
      costCents: 10000, priceCents: 20000, msrpCents: null, taxable: false, imageUrl: '',
    }],
  };
  const tasks: NonNullable<EstimateReport['laborTasks']> = [];
  applyCrewCommitments(plan, tasks, text);
  applyCrewCommitments(plan, tasks, text);
  return { plan, tasks };
}
const training = { key: 'task-camera-training', description: 'Guided practice with recordings', hours: .5, note: '', room: '' };

describe('explicit installation time after calculating device and task coverage', () => {
  it.each([2, 3, 4])('credits every existing task once for a crew of %i', n => {
    const r = run('[00:22:14] Ben: We will have ' + n + ' technicians there. ' + total + '\nBen: ' + total, [training]);
    expect(r.plan.labor).toHaveLength(2);
    expect(r.tasks).toMatchObject([{ hours:2.5, credit:2.5 }]);
  });
  it.each([
    ["Ben: I'll quote the whole install at six and a half crew hours.", 4.5],
    ['Estimator: The complete project will be 4.25 crew hours.', 2.25],
    ['ProTech: Budget three hours total for this job.', 1],
    ['Ben: Put twenty-five crew hours on the full installation estimate.', 23],
    ['Ben: I will quote 150 minutes total for the installation.', .5],
    ["Ben: Put two hours and forty-five minutes of installation labor on this proposal for the entire crew, start to finish.", .75],
    ["Ben: Allow two hours, fifteen minutes of labor total for the visit.", .25],
    ["Ben: "+total+"\nBen: That covers the entire install. We don't need new cable.", 3],
    ["Client: Can we pay for another forty-five minutes on top of the usual setup?\nBen: Yes. Include one extra forty-five-minute hands-on lesson, same day.", .75],
    [lesson, .75],
    ['Client: I want a hands-on lesson.\nBen: Allow an extra 30 minutes for the lesson.', .5],
  ])('has a single, credited increment for %s', (text, expected) => {
    expect(run(text).tasks.map(t => t.hours)).toEqual([expected]);
  });
  it('recognizes training as a top-up and preserves negotiated work', () => {
    expect(run(lesson,[training]).tasks).toMatchObject([{ hours:.25, credit:.5 }]);
    const exact=run(lesson, [{...training,hours:.75}]);
    expect(exact.tasks).toEqual([]);
    expect(exact.plan.openQuestions).toEqual([]);
  });
  it.each([
    'Homeowner: '+total, 'Drew: '+total, 'Speaker 1: '+total,
    'Ben: Our appointment window will be five hours. The job is going on this quote.',
    'Ben: The whole job yesterday was five crew hours total. I billed it on that proposal.',
    'Ben: If we do the entire installation I will quote five crew hours total.',
    'Ben: I might quote four crew hours total for this installation.',
    "Ben: I'm quoting five to six crew hours total for the whole project.",
    "Ben: I'm quoting 5-6 crew hours total for the whole project.",
    'Ben: Do I put five hours total for the whole job on the proposal?',
    'Ben: I would put 8 crew hours of driving on that entire job.',
    'Ben: The whole job is 10 technician-hours. I am writing the quote.',
    'Ben: Quote the whole install at 6 crew hours per floor.',
    'Ben: The project last month took 3 hours. That invoice was paid.',
    'Ben: Allow an extra hour for cleanup and loading on top of the normal install.',
    'Owner: Please add a lesson.\nBen: Put 30 minutes on top of the regular installation for driving.',
    'Ben: '+total+'\nOwner: Skip that.',
    'Ben: '+total+'\nBen: Scratch the five-hour total.',
    lesson+'\nOwner: No extra lesson please.',
    lesson+'\nBen: Drop that.',
    'Ben: Add an extra hour for the practice session.',
    'Ben: '+total+'\nCustomer: Nope.',
    'Ben: Budget five hours total for the installation of the rack.',
    'Ben: Quote the full installation at 6 crew hours plus programming.',
    'Ben: I originally put 6 crew hours total on this job in the estimate.',
    'Ben: Include 6 crew hours of project management for the whole job.',
    'Ben: Quote 6 crew hours total for this job, for procurement.',
    'Ben: Allow 5 crew hours for cleanup on the entire project.',
    'Ben: I will quote the whole installation at 6 crew hours at no charge.',
    'Ben: Quote 7 crew hours for the full installation excluding trim.',
    'Ben: I will quote the whole installation at 6 crew hours of monitoring.',
    'Ben: Quote three crew hours or four hours for the job.',
    'Ben: Allow three hours and seventy minutes for the full installation.',
    'Ben: Allow five hours and 30 minutes for four team members on the schedule.',
    'Ben: Budget five hours and twenty minutes total for the entire job per floor.',
    'Client: Could we pay for another 30 minutes?\nBen: Sure. Include one extra 45-minute hands-on lesson.',
    'Ben: This should take the entire crew 30 minutes per device. Include it in the quote.',
  ])('declines an unsupported increase · %s', text => {
    expect(run(text).tasks).toEqual([]);
  });
  it.each([
    'Ben: '+total+'\nBen: Quote 7 hours total for this job.',
    'Ben: Quote one crew hour for the entire project.',
    'Ben: '+total+'\n'+lesson,
    'Ben: Budget 999 crew hours for the complete installation.',
  ])('preserves current hours and holds conflicts · %s', text => {
    const {plan,tasks} = run(text);
    expect(tasks).toEqual([]);
    expect(plan.finished).toBe(false);
    expect(plan.openQuestions).toHaveLength(1);
  });
});

describe('one wiring budget per job', () => {
  function wiring(phrase: string) {
    const { plan } = run('', [{ key: 'task-cable', description: 'Prewire routing, termination, labeling and testing', hours: 3, room: '', note: '' }]);
    const tasks = [{ task: 'Prewire routing, termination, labeling and testing', hours: 3, credit: 1, newRuns: 6, basis: 'Six new pulls.' }];
    applyCrewCommitments(plan, tasks, phrase);
    applyCrewCommitments(plan, tasks, phrase);
    return { plan, tasks };
  }
  it('keeps a flat, inclusive labor total and credits existing termination labor', () => {
    const r = wiring('Installer: Quote all the cable work at eight crew hours total.');
    expect(r.plan.labor).toHaveLength(1);
    expect(r.plan.labor[0].hours).toBe(7);
    expect(r.tasks[0]).toMatchObject({hours:7,credit:1});
  });
  it.each([
    'Ben: Quote all wiring at two crew hours per box.',
    'Ben: Quote all the cable pulls at five crew hours each.',
    'Homeowner: Please quote all the cabling at eight crew hours total.',
    'Ben: If we need it, quote the whole prewire at ten crew hours.',
    "Ben: Quote all wiring at eight crew hours.\nClient: Forget that, the builder is doing all wiring.",
  ])('does not use uncertain scope · %s', (s) => expect(wiring(s).tasks[0].hours).toBe(3));
});

describe('calendar time and paid scope stay independent', () => {
  const make = (s: string) => {
    const r=run(s);
    r.plan.lines[0].name='Residential gateway';
    return { reserve: crewSchedule(r.plan,s), charged:r.tasks };
  };
  it.each([
    ['Ben: Hold an extra 45 minutes on the calendar.', .75],
    ['Installer: Reserve two extra hours unbilled.',2],
    ['Ben: We have to wait for Comcast to activate the modem.',.75],
    ['Ben: We have to wait for the ISP cutover. Leave 90 extra minutes on the calendar.',1.5],
  ])('places one additional calendar block · %s', (s, hours) => {
    const r=make(s);
    expect(r.reserve?.hours).toBe(hours);
    expect(r.charged).toEqual([]);
  });
  it.each([
    'Owner: Hold three extra hours on the calendar.',
    'Ben: Hold the entire job for five hours on the calendar.',
    'Ben: We can do cable work while we wait for Comcast activation.',
    'Ben: We have to wait for Comcast to activate the modem.\nOwner: The modem is already active with Comcast.',
    'Ben: The owner will call Verizon for activation before we arrive.',
    'Ben: Hold an extra 45 minutes on the calendar.\nBen: Cancel that buffer.',
    'Ben: Hold 10 extra minutes on the calendar per room.',
    'Ben: Allow an extra 30 minutes for cleanup.',
    'Ben: We might have to wait for the ISP cutover.',
    "Ben: We won't have to wait for Verizon activation.",
    'Ben: Hold an extra 45 minutes on the calendar.\nClient: Nope.',
    'Ben: We have to wait for Comcast to activate the modem.\nOwner: No waiting for the carrier.',
  ])('does not infer a reserve · %s', (s) => expect(make(s).reserve).toBeUndefined());
});
