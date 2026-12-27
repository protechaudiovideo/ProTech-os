import { describe, it, expect } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { cleanTranscript } from '../../server/proposals/consultations/design';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';
import { prewireAllowance } from '../../server/proposals/consultations/prewire';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';

const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
const wire = (room: string, evidence: string, change: Partial<PrewireRoute> = {}): PrewireRoute => ({
  room, endpoint: 'data', status: 'new', access: 'open', locations: 1, cablesPerLocation: 1,
  path: '', transition: false, cuts: false, evidence, ...change,
});
const line = (name: string, room: string, hours = 0, category = ''): DraftLine => ({
  room, name, key: name + room, sku: name, model: '', note: '', manufacturer: '', system: '', category,
  priceCents: 3000, costCents: 1200, msrpCents: null, quantity: 1, source: 'pricelist', productId: name,
  imageUrl: '', taxable: true, laborHoursPerUnit: hours,
});
const draft = (prewire: PrewireRoute[], lines: DraftLine[] = []): DraftPlan => ({
  title: '', scope: '', summary: '', rooms: prewire.map(r => r.room), prewire, lines,
  labor: [], assumptions: [], openQuestions: [], finished: true,
});

// Run the production transcript split, citation validation, route recovery and
// labor calculation together. Stock and forecast endpoints are separate inputs.
function read(transcript: string, rows: PrewireRoute[], lines: DraftLine[] = [], omit = '') {
  const text = cleanTranscript(transcript);
  const cites = text.flatMap((s, i) => omit && s.includes(omit) ? [] : [i + 1]);
  const requirements = rows.map(r => ({
    role: 'dataWire', state: r.status === 'reuse' ? 'existing' : 'include', room: r.room,
    quantity: r.cablesPerLocation, cites,
  }));
  const questions = new Set<string>();
  const checked = verifyPrewire(rows.map(r => ({ ...r, cites })), text, /private/i, questions, requirements);
  const prewire = completeRoutes(checked, text, questions);
  const plan = draft(prewire, lines);
  const tasks = estimateLabor(plan, history, transcript);
  return { prewire, plan, tasks, cable: tasks.find(t => t.newRuns) };
}

describe('confirmed, finished network feeds', () => {
  const evidence = 'Both terminated camera lines passed, so nothing new to run there.';
  const names = ['North Entry', 'South Steps'];
  const text = 'Client: Please cover the North Entry and South Steps.\nBen: Good. ' + evidence;
  const routes = names.map(room => wire(room, evidence, { endpoint: 'camera', status: 'reuse', access: 'unknown' }));
  const cameras = () => names.map(room => line('UniFi G6 Turret camera', room, 1));
  it('retains tested lines and device setup without inferring replacement cable or finish work', () => {
    const { prewire, cable, tasks, plan } = read(text, routes, cameras());
    expect(prewire.map(r => [r.status, r.locations, r.cablesPerLocation]))
      .toEqual([['reuse', 1, 1], ['reuse', 1, 1]]);
    expect(cable).toBeUndefined();
    expect(tasks).toEqual([]);
    expect(plan.labor).toEqual([]);
    expect(plan.lines).toEqual(cameras());
  });

  it('does not suppress the provisional pull at a new third camera or a separate AP', () => {
    const parts = [...cameras(), line('UniFi G6 Turret camera', 'Alley', 1), line('Access point', 'Lobby', 0.5)];
    expect(read(text, routes, parts).cable).toMatchObject({ newRuns: 2, hours: 1.7 });
  });

  it.each([
    ['missing room', text.replace('South Steps', 'Side Door')],
    ['unverified owner report', text.replace('Ben: Good', 'Owner: Good')],
    ['failed inspection', text + ' Actually both cables failed.'],
    ['different count', text.replace('Both', 'Three')],
    ['uncertain test', text.replace('Good. Both', 'If both').replace('there.', 'there?')],
  ])('does not certify the reader’s reuse claim with %s', (_, transcript) => {
    const r = routes.map(v => ({ ...v, evidence: transcript.includes('Three') ? evidence.replace('Both', 'Three') : v.evidence }));
    expect(read(transcript, r, cameras()).prewire.some(v => v.status === 'reuse')).toBe(false);
  });
});

describe('single confirmed bundle using client stock', () => {
  const evidence = 'Quote five new Cat6 cables from the utility closet to the one reception desk location.';
  const routes = [wire('Reception Desk', evidence, { path: 'closet to desk', cablesPerLocation: 5 })];
  const text = 'Client: I already own two boxes of Cat6.\nBen: Open studs. ' + evidence +
    " We're pulling all five together in one pull. We'll terminate both ends of each one, label and test them.\n" +
    "Client: No cutting anything open?\nBen: No, it's wide open.\nClient: Go ahead with the wiring quote.";

  it('charges the first route once and only finish work on each additional cable', () => {
    expect(read(text, routes).cable).toMatchObject({ newRuns: 5, hours: 1.6, credit: 0 });
    expect(read(text.replace('two boxes', 'seven boxes'), routes).cable).toMatchObject({ newRuns: 5, hours: 1.6 });
  });
  it.each([
    ['unmatched approval', text.replace('wiring quote', 'cabinet order')],
    ['installer self-approval', text.replace('Client: Go ahead', 'Ben: Go ahead')],
    ['client claims the pull', text.replace('Ben: Open', 'Client: Open')],
    ['wrong bundle size', text.replace('all five', 'all three')],
    ['missing common path', text.replace('in one pull', 'on separate paths')],
    ['withdrawn order', text + ' Cancel that wiring.'],
    ['reassigned termination', text + ' The electrician will finish both ends.'],
    ['missing test', text.replace('and test them', '')],
  ])('does not infer the bundle with %s', (_, t) => {
    expect(read(t, routes).cable).toBeUndefined();
  });
  it('requires the scope-specific approval to be cited', () => {
    expect(read(text, routes, [], 'Go ahead').cable).toBeUndefined();
  });
});

describe('independent pulls described in a single turn', () => {
  const east = "For the studio we'll pull two Cat6 cables together east from the closet to one desk opening.";
  const west = 'The training room gets two Cat6 cables together west from the closet to one opening by the bike.';
  const text = 'Client: I have six boxes of Cat6.\nBen: ' + east + ' ' + west +
    "\nClient: All at once?\nBen: Two separate pulls. Open framing. We'll terminate, label and test both ends of all four.";
  const routes = [
    wire('Studio', east, { cablesPerLocation: 2 }),
    wire('Training Room', west, { cablesPerLocation: 2 }),
  ];
  it('counts both routes with two pairs of ends on each, and charges no rack work', () => {
    expect(read(text, routes).cable).toMatchObject({ newRuns: 4, hours: 1.7 });
  });
  it.each([
    ['incorrect combined total', text.replace('all four', 'all six')],
    ['client suggestion', text.replace('The training', '\nClient: The training')],
    ['withdrawn route', text + ' Skip the training room cables.'],
    ['no path assignment', text.replace('Two separate pulls.', '')],
    ['uncertain finish', text.replace("We'll terminate", 'We might terminate')],
    ['other party handling termination', text.replace("We'll terminate", "Client: Yes. We'll terminate")],
  ])('does not extend the first promise with %s', (_, t) => {
    expect(read(t, routes).prewire.some(r => r.room === 'Training Room' && r.status === 'new')).toBe(false);
  });
});

describe('explicit combined access openings budget', () => {
  const evidence = "Quote one new Cat6 line from the basement cabinet to the upstairs office desk. We're doing the pull between floors through that finished chase, both ends, labels, test.";
  const routes = [wire('Upstairs Office Desk', evidence, { access: 'finished', transition: true, cuts: true })];
  const text = "Ben: We'll make an opening in the closet ceiling and a second in the office wall. Are you good with those two cuts?\n" +
    'Client: Go ahead. Our painter will patch them and do the paint.\nBen: ' + evidence + '\n' +
    'Ben: Add forty-five minutes of crew labor for making both access openings together, separate from running and finishing the cable.\nClient: Okay.';
  it('counts the agreed time once on top of finished routing and never bills patching or painting', () => {
    const { cable, plan, tasks } = read(text, routes);
    expect(cable).toMatchObject({ newRuns: 1, hours: 1.9, credit: 0 });
    expect(tasks).toHaveLength(1);
    expect(cable?.basis).toContain('0.75 crew h for the approved access openings together');
    expect(estimateLabor(plan, history, text)).toMatchObject([{ newRuns: 1, hours: 1.9 }]);
    expect(plan.labor).toHaveLength(1);
    expect(read(text.replace('forty-five', '30'), routes).cable?.hours).toBe(1.65);
  });
  it('credits a cut uplift in the route tier before adding remaining access time', () => {
    const open = { ...routes[0], access: 'open' as const, transition: false };
    expect(estimateLabor(draft([open]), history, text)[0].hours).toBe(1.35);
  });
  it('adds no untimed access charge, even when the installer already obtained approval to cut', () => {
    const unpriced = text.split('\nBen: Add')[0];
    const check = read(unpriced, routes);
    expect(check.cable).toMatchObject({ newRuns: 1, hours: 1.15 });
    expect(check.cable?.basis).not.toContain('approved access openings');
    const previouslyApproved = estimateLabor(draft(routes), history, unpriced);
    expect(previouslyApproved).toMatchObject([{ newRuns: 1, hours: 1.15 }]);
    expect(previouslyApproved[0].basis).not.toContain('approved access openings');
  });
  it('does not repeat work already covered by a matching explicit labor or catalog allowance', () => {
    const { plan } = read(text, routes);
    plan.labor.push({ key: 'access', room: routes[0].room, description: 'Access cuts', hours: 0.5, note: '' });
    expect(estimateLabor(plan, history, text)[0]).toMatchObject({ hours: 1.4, credit: 0.5 });
    const paid = line('Access openings', routes[0].room, 1, 'Service');
    expect(read(text, routes, [paid]).cable).toMatchObject({ hours: 1.15, credit: 0.75 });
  });
  it.each([
    ['a client guess', text.replace('Ben: Add', 'Client: Add')],
    ['a declined cut', text.replace('Go ahead.', 'No.')],
    ['a hypothetical time', text.replace('Add forty', 'Maybe add forty')],
    ['a per-cut estimate', text.replace('together', 'each')],
    ['a combined wiring total', text.replace('separate from', 'including')],
    ['a revocation', text + ' Cancel those cuts.'],
    ['a changed duration', text + ' Make those openings thirty minutes.'],
    ['openings by others', text + ' The builder will make the openings.'],
    ['an unverified order', text.replace('Add forty', 'Private: Add forty')],
  ])('keeps just the finished pull for %s', (_, transcript) => {
    expect(read(transcript, routes).cable?.hours).toBe(1.15);
  });
});

describe('staged work promised in several parts of the walk', () => {
  const pair = wire('Loft', 'Two separate Cat6 cables, same route.', {
    path: 'one plate', cablesPerLocation: 2, provisional: true,
  });
  const explanation = 'Ben: ' + pair.evidence +
    " I'll label them. Is that your patch panel?\nClient: Yes. We have room. Bring the plate.\n" +
    "Ben: Good. We'll pull both now while it's open and come back after drywall to terminate both ends and test both runs.";
  const run = (text: string, rows: PrewireRoute[] = [pair]) =>
    prewireAllowance(draft(rows), history, text, [], () => {});

  it('keeps one return for the pair after a discussion of the panel and trim', () => {
    expect(run(explanation)).toMatchObject({ runs: 2, target: 1, staged: { returns: new Map([['loft', 0.15]]) } });
  });

  it.each([
    explanation.replace('Bring the plate', 'We need another run'),
    explanation.replace('Ben: Good', 'Owner: Good'),
    explanation.replace('after drywall', 'after lunch'),
    explanation.replace('pull both now', 'pull one now'),
    explanation + ' Skip that return.',
  ])('does not carry a pair count to uncertain or changed work', t => {
    expect(run(t).target).toBe(0.85);
  });

  const routes = [
    wire('Meeting room', 'Pull two network cables to the meeting room before drywall.', { cablesPerLocation: 2 }),
    wire('Gate', 'Pull one Cat6 line for the camera at the gate.', { endpoint: 'camera', access: 'unknown', provisional: true }),
    wire('Courtyard', 'Leave two concealed speaker cables in the courtyard.', { endpoint: 'speaker', locations: 2 }),
    wire('Laundry', 'Install an alarm contact wire in the laundry.', { endpoint: 'other' }),
    wire('Hall', 'The electrician runs this to the hall.', { status: 'others' }),
  ];
  const walk = 'Ben: ' + routes.map(r => r.evidence).join(' ') + '\n';
  const record = "Ben: I'll take photos before the walls close. We'll give you the locations and the numbers and what each line tested at. ";
  const finish = "The network we'll test from both sides when we return to do all the jacks.";
  const handover = walk + record + finish;
  it('ties a network handover to counted network locations, regardless of cables and other systems', () => {
    const result = run(handover, routes);
    expect(result.staged.records).toEqual(new Map([['meeting room', 0.1], ['gate', 0.1]]));
    expect(result.staged.returns).toEqual(new Map([['meeting room', 0.15], ['gate', 0.15]]));
    expect(result.byRoom.get('courtyard')).toBe(1.2);
    expect(result.byRoom.get('laundry')).toBeCloseTo(0.6);
  });
  it('retains an explicitly included late jack but does not extend earlier photos to it', () => {
    const late = wire('Lobby', "I'll put it with the others, one more jack in the lobby.", { provisional: true });
    const result = run(handover + '\nBen: ' + late.evidence, [...routes, late]);
    expect(result.staged.returns.get('lobby')).toBe(0.15);
    expect(result.staged.records.has('lobby')).toBe(false);
  });
  it.each([
    handover.replace('Ben: I', 'Owner: I'),
    handover.replace('before the walls close', 'at lunch'),
    handover.replace('all the jacks', 'some of the jacks'),
    handover.replace('tested at', 'is called'),
    handover.replace('take photos', 'take speaker photos'),
    handover.replace('The network', 'Cancel those photos. The network'),
    handover.replace('we return', 'the builder returns'),
    handover.replace('we return', 'we might return'),
    handover + ' Skip the trim visit.',
  ])('never infers a handover from a partial, speculative or withdrawn promise', text => {
    expect(run(text, routes).staged.returns.size).toBe(0);
  });
});
