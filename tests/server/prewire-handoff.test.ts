import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { checkDependencies } from '../../server/proposals/consultations/estimate-dependencies';
import { verifyPrewire, completeRoutes } from '../../server/proposals/consultations/prewire-extraction';
import { networkHandoff } from '../../server/proposals/consultations/prewire-handoff';
import { changedWire } from '../../server/proposals/consultations/prewire-review';
import { reconcileWiringScope } from '../../server/proposals/consultations/prewire-scope';
import { prewireAllowance } from '../../server/proposals/consultations/prewire';

const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
const device = (name: string, room: string, quantity: number): DraftLine => ({
  key: room, name, room, quantity, sku: '', model: '', category: '', manufacturer: '', system: '',
  productId: room, priceCents: 10000, costCents: 5000, msrpCents: null, taxable: true, imageUrl: '',
  note: '', source: 'pricelist', laborHoursPerUnit: 1,
});
const devices = [device('Wi-Fi access point', 'Lounge', 2), device('PoE camera', 'Courtyard', 1)];
type Row = Parameters<typeof verifyPrewire>[0][number];
function row(endpoint: PrewireRoute['endpoint'], status: PrewireRoute['status'], evidence: string, cites: number[]): Row {
  return { room: endpoint === 'camera' ? 'Courtyard' : 'Lounge', endpoint, status, evidence, cites,
    locations: null, cablesPerLocation: null, access: 'unknown', path: '', cuts: false, transition: false };
}
function run(sentences: string[], readings: Row[], lines = devices) {
  const questions = new Set<string>();
  const prewire = completeRoutes(verifyPrewire(readings, sentences, /private/i, questions), sentences, questions);
  const plan: DraftPlan = { title: '', scope: '', summary: '', lines, rooms: [], assumptions: [],
    openQuestions: [...questions], labor: [], finished: false, prewire };
  const speech = sentences.join(' ');
  const allowance = prewireAllowance(plan, history, speech, lines, q => questions.add(q));
  const gaps = checkDependencies(plan, speech).map(g => g.key);
  return { plan, allowance, gaps, questions: [...questions] };
}

const assignment = [
  'Owner: Our IT contractor manages the router.', 'He is supplying the patch panel and uplinks.',
  'He is also handling all the runs, including outside.',
  'Two access points in the lounge.', 'One camera in the courtyard.',
];
const delegated = [row('ap','others',assignment[3],[3,4]),row('camera','others',assignment[4],[3,5])];

it('respects an explicit all-runs assignment even when the network reading omitted the routes', () => {
  const result = run(assignment, delegated);
  expect(result.plan.prewire?.map(r => r.status)).toEqual(['others', 'others']);
  expect(result.questions).toEqual([]);
  expect(result.gaps).not.toContain('network.cabling');
  for (const reading of [delegated, []])
    expect(run(assignment, reading).allowance).toMatchObject({ runs: 0, target: 0 });
  expect(networkHandoff(['Our network company will pull all the data drops.'])?.status).toBe('others');
});

it.each([
  'He is providing every cable.',
  'He might do all the runs.',
  'He is doing all the runs inside.',
  'He is doing all the runs except one.',
  'Installer: He is doing all the runs.',
  'He is doing all the speaker wiring.',
])('does not extend a partial, ambiguous or supply-only statement to the site — %s', change => {
  const text = [...assignment];
  text[2] = change;
  expect(networkHandoff(text)).toBeUndefined();
  expect(run(text, delegated).plan.prewire?.map(r => r.status)).toEqual(['unknown', 'unknown']);
});

it('keeps separately authorized pulls and termination work on retained cables', () => {
  const pull = 'Pull one Cat6 cable to the office.';
  const mixed = run([...assignment, pull], delegated);
  expect(mixed.allowance.runs).toBe(1);
  expect(mixed.plan.prewire?.some(r => r.status === 'new' && r.evidence === pull)).toBe(true);
  const existing = 'Use the existing data cable.';
  const finish = { ...row('data','reuse',existing,[1]), locations:1, cablesPerLocation:1 };
  const text = [existing, "We'll terminate both ends of that existing cable."];
  const plan = run(text, [], []).plan;
  plan.prewire = [finish];
  expect(prewireAllowance(plan,history,text.join(' '),[],()=>{}).target).toBe(0.25);
  expect(run([...assignment, 'ProTech will terminate the cables.'], delegated).gaps).toContain('network.cabling');
});

it('does not fabricate a change from a mounting observation and a separate purchase decision', () => {
  const observation = 'The conduit and mounting pad are ready.';
  const text = [observation, 'No new gate controls.'];
  const result = run(text, [row('camera','unknown',observation,[1])], []);
  expect(result.questions).not.toContain(changedWire);
  expect(result.plan.prewire?.[0].status).toBe('unknown');
});

it('keeps failed, contested, conditional or uncited outlet evidence open', () => {
  const text = ['Our tested data drops are in place.', 'We have tested jacks at both ends.', 'No new cable runs.'];
  const reading = row('ap','reuse',text[1],[1,2,3]);
  const present = run(text,[reading],devices.slice(0,1));
  expect(present.plan.prewire?.[0].status).toBe('reuse');
  expect(present.gaps).not.toContain('network.cabling');
  expect(present.allowance.target).toBe(0);
  for (const dispute of ['One cable failed.', 'Private: Replace those lines.', 'ProTech will pull two new cables.'])
    expect(run([...text,dispute],[reading]).plan.prewire?.[0].status).toBe('unknown');
  expect(run(text,[{...reading,cites:[1,2]}]).plan.prewire?.[0].status).toBe('unknown');
  const uncertain = 'Maybe we have tested jacks in the lounge.';
  expect(run([uncertain,text[2]],[row('ap','reuse',uncertain,[1,2])]).plan.prewire?.[0].status).toBe('unknown');
});

it('keeps a contractor supply clause separate from a promise to install new wire', () => {
  const text = 'Our network contractor is taking care of the camera cabling.';
  const {plan} = run([text],[row('camera','others',text,[1])],[]);
  for (const extra of ['', ' and we will pull two new cables']) {
    plan.scope = 'The network contractor provides power and cabling' + extra + '.';
    const checks: string[] = [];
    reconcileWiringScope(plan,undefined,false,q=>checks.push(q));
    expect(checks.length).toBe(extra ? 1 : 0);
  }
});

it('honors installed speaker lines and a tested display path independently of separate new work', () => {
  const speaker = 'We can use the speaker cables the builder left.';
  const hdmi = 'The HDMI from the receiver to the projector was tested yesterday.';
  const readings = [row('speaker','reuse',speaker,[1]),row('display','reuse',hdmi,[2])];
  expect(run([speaker,hdmi],readings,[]).plan.prewire?.map(r=>r.status)).toEqual(['reuse','reuse']);
  expect(run([speaker,hdmi,'The wiring was damaged.'],readings,[]).plan.prewire?.map(r=>r.status))
    .toEqual(['unknown','unknown']);
});

it('does not extend one tested AP connection to a second device in the same room', () => {
  const feed = 'There is a powered network drop here.';
  const test = 'The installer supplied a powered port and tested the cable.';
  const reading = {...row('ap','reuse',test,[1,2]), locations:1, cablesPerLocation:1};
  const result = run([feed,test],[reading],devices.slice(0,1));
  expect(result.plan.prewire?.[0]).toMatchObject({status:'reuse',locations:1,cablesPerLocation:1});
  expect(result.allowance.runs).toBe(1);
});

it('respects real termination labor on a delegated bundle without inferring extra pulls', () => {
  const evidence = 'The builder will pull five network lines to the reception desk.';
  const text = [...assignment,evidence,'ProTech will terminate both ends, label and test.','Approved.'];
  const plan = run(text,[]).plan;
  plan.prewire = [{ ...row('data','others',evidence,[]), room:'Reception desk', locations:1,cablesPerLocation:5 }];
  expect(prewireAllowance(plan,history,text.join(' '),devices,()=>{})).toMatchObject({runs:0,target:1.25});
});

it('does not charge an inferred pull on a termination-only handoff and still asks who runs the cable', () => {
  const text = ['The network contractor is installing all the jacks and testing the lines to every device.'];
  const result = run(text,[]);
  expect(result.allowance.runs).toBe(0);
  expect(result.questions.join(' ')).toContain('Confirm responsibility');
});

it('keeps a missing feed and a later site-wide reassignment unresolved', () => {
  expect(networkHandoff([...assignment, 'ProTech will pull all the runs instead.'])).toBeUndefined();
  const missing = 'No, we cannot find either one.';
  const text = ['Our tested data drops are in place.', 'Are both network cables in?', missing, 'No new cable runs.'];
  expect(run(text,[row('camera','reuse',missing,[1,2,3,4])]).plan.prewire?.[0].status).toBe('unknown');
});

it('does not allocate line-voltage controls to unrelated network drops', () => {
  const text = ['Your electrician can verify the switches and handle all the mains connections.', 'Yes.'];
  const reading = row('other','others',text[0],[1,2]);
  const result = run(text,[reading]);
  expect(result.plan.prewire?.[0].status).toBe('others');
  expect(result.allowance.runs).toBe(3);
});

it('keeps a client-supplied cable and a separately requested pull distinct', () => {
  const text = ['Our network contractor is supplying all the cables.', 'ProTech will pull one Cat6 cable to the office.'];
  expect(run(text,[],[]).allowance.runs).toBe(1);
  const ownerLead = "We're bringing the media player and its HDMI lead.";
  const lead = row('display','others',ownerLead,[1]);
  expect(run([ownerLead],[lead],[]).plan.prewire).toHaveLength(0);
  expect(run([ownerLead,'Run the cable through the wall.'],[lead],[]).plan.prewire?.some(r => r.status === 'unknown')).toBe(true);
});

it('does not price a failed network feed as a new pull without authorization', () => {
  const result = run([...assignment,'The cable failed.'],delegated);
  expect(result.allowance.runs).toBe(0);
  expect(result.plan.prewire?.some(r=>r.status==='unknown')).toBe(true);
});

it('never infers outside work from the seller’s own network crew or a hidden actor', () => {
  for (const statement of [
    'Installer: Our network team is handling all the cabling.',
    'Owner: Your network team will run all the data drops.',
    'Installer: Our network installer is doing all the runs.',
  ]) {
    expect(networkHandoff([statement])).toBeUndefined();
    const result = run([statement], [row('ap','others',statement,[1])]);
    expect(result.plan.prewire?.[0].status).toBe('unknown');
    expect(result.allowance.runs, statement + result.questions.join(' ')).toBe(3);
  }
  expect(networkHandoff(['Owner: Our IT contractor is here.', '', 'He is doing all the runs.'])).toBeUndefined();
});
