import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';
import { prewireAllowance, routeDemand } from '../../server/proposals/consultations/prewire';
import { reconcileWiringScope } from '../../server/proposals/consultations/prewire-scope';

type Requirement = Omit<NonNullable<Parameters<typeof verifyPrewire>[4]>[number], 'cites'>;
const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
const route = (room: string, evidence: string, setup: Partial<PrewireRoute> = {}): PrewireRoute => ({
  room, endpoint: 'data', status: 'new', locations: 1, cablesPerLocation: 1, path: '',
  access: 'unknown', cuts: false, transition: false, evidence, ...setup,
});
const camera = (room: string): DraftLine => ({
  key: room, room, sku: 'UVC-G6-Turret', name: 'UniFi G6 Turret camera', quantity: 1, laborHoursPerUnit: 1,
  model: '', note: '', manufacturer: '', category: '', system: 'Cameras', imageUrl: '',
  priceCents: 35000, costCents: 19000, msrpCents: null, taxable: true, source: 'pricelist', productId: room,
});
function read(text: string[], rows: PrewireRoute[], requirements: Requirement[], omit = '', devices: DraftLine[] = []) {
  const cites = text.flatMap((s, i) => omit && s.includes(omit) ? [] : [i + 1]);
  const questions = new Set<string>();
  const input = rows.map(r => ({ ...r, cites }));
  const req = requirements.map(v => ({ ...v, cites }));
  const checked = verifyPrewire(input, text, /private/i, questions, req);
  const prewire = completeRoutes(checked, text.map(s => /private/i.test(s) ? '' : s), questions);
  const plan: DraftPlan = {
    prewire, rooms: rows.map(r => r.room), title: '', summary: '', scope: '', assumptions: [], labor: [],
    openQuestions: [], lines: devices, finished: false,
  };
  const cost = prewireAllowance(plan, history, text.join(' '), devices, () => {});
  return { prewire, cost, plan, questions, demand: routeDemand(prewire) };
}

describe('measured stock cut and an existing feed', () => {
  const coil = 'There is a wire coiled at the lobby ceiling.';
  const cut = "I'll cut 125 feet of Cat6 from my roll for this one line.";
  const rows = [
    route('Lobby entrance', coil, { endpoint: 'camera', status: 'reuse', access: 'finished' }),
    route('Receiving door', cut, { endpoint: 'camera', access: 'open' }),
  ];
  const orders = rows.map(r => ({ role: 'camera', room: r.room, state: 'include', quantity: 1 }));
  const devices = rows.map(r => camera(r.room));
  const walk = [
    'Installer: One over the lobby entrance and one at the receiving door.', 'Owner: Yes.',
    coil, 'Installer: The label reads lobby spare.', 'I have the tester.', 'It reads all eight.',
    'Both ends are terminated.', cut, "We'll terminate it, label it and test it.",
    'Owner: Great.', 'Both cameras and the cable for the receiving door.',
  ];
  it.each([true, false])('assigns one new run once with additional wire records %s', addRecords => {
    const wire = rows.map(r => ({
      role: 'dataWire', room: r.room, state: r.status === 'reuse' ? 'existing' : 'include', quantity: 1,
    }));
    const { cost, prewire } = read(walk, [...rows].reverse(), addRecords ? [...orders, ...wire] : orders, '', devices);
    expect(prewire.map(r => [r.status, r.access])).toEqual([['new', 'unknown'], ['reuse', 'unknown']]);
    expect(cost).toMatchObject({ runs: 1, provisional: 0, target: 0.85 });
    expect(cost.byRoom).toEqual(new Map([['receiving door', 0.85]]));
  });
  it('never lets the spare suppress a third, unrelated endpoint', () => {
    const sales = read(walk, rows, orders, '', [...devices, camera('Cafe')]);
    expect(sales.cost).toMatchObject({ runs: 2, provisional: 1 });
  });
  it.each([
    ['missing inspection', 'I have the tester.', 'I have the ladder.'],
    ['port count', 'reads all eight', 'reads all eight ports'],
    ['another room', 'lobby spare', 'cabinet spare'],
    ['partial continuity', 'reads all eight', 'reads only six'],
    ['unfinished end', 'Both ends are terminated', 'One end is terminated'],
    ['owner test', 'Installer: The label', 'Owner: The label'],
    ['uncertain test', 'reads all eight', 'might read all eight'],
  ])('does not replace an unresolved coil based on %s', (_, phrase, changed) => {
    const { cost, prewire } = read(walk.map(s => s.replace(phrase, changed)), rows, orders, '', devices);
    expect(prewire[0].status).toBe('unknown');
    expect(cost.byRoom.has('lobby entrance')).toBe(false);
  });
  it.each([
    ['no finishing', 'terminate it, label it and test it', 'deliver the material'],
    ['customer not approving', 'Owner: Great.', 'Owner: Maybe later.'],
    ['same destination as the spare', 'cable for the receiving door', 'cable for the lobby entrance'],
    ['withdrawal', 'Both cameras and the cable for the receiving door.', 'Cancel the receiving door cable.'],
  ])('does not revive a held measured cut from the camera count on %s', (_, phrase, changed) => {
    const { cost } = read(walk.map(s => s.replace(phrase, changed)), rows, orders, '', devices);
    expect(cost.runs).toBe(0);
  });
  it('will not certify both locations on one citation or against a contradictory count', () => {
    expect(read(walk, rows, orders, 'reads all', devices).cost.runs).toBe(0);
    expect(read(walk, rows, [...orders, {
      role: 'dataWire', room: rows[1].room, state: 'include', quantity: 5,
    }], '', devices).cost.runs).toBe(0);
    expect(read([...walk, 'Private: the cable failed.'], rows, orders, 'Private', devices).cost.runs).toBe(0);
  });
});

describe('one ordinal cable after a multi-port outlet', () => {
  const primary = "We'd run two dedicated Cat6 cables to the double";
  const secondary = 'pull the third over to the workstation';
  const work = [
    'Client: We need one in the studio by the workstation.', 'Also the receiving cabinet.',
    'Estimator: One jack at the workstation and a double below.',
    primary + ' and ' + secondary + '.',
    "We'll use your materials for all three.",
    "We'll terminate both ends, label them and test each line.",
    "I'll write this as labor only for the three drops.", 'Client: Great.',
  ];
  const rows = [
    route('Studio workstation', secondary),
    route('Receiving cabinet', primary, { cablesPerLocation: 2, path: 'dual', endpoint: 'display' }),
  ];
  const need = [
    { role: 'dataWire', room: 'Studio', state: 'include', quantity: 1 },
    { role: 'dataWire', room: 'Receiving', state: 'include', quantity: 2 },
  ];
  it.each(['data', 'display'] as const)('prices only the two routes and one additional termination for %s', endpoint => {
    const { prewire, demand, cost } = read(work, [rows[0], { ...rows[1], endpoint }], need);
    expect(prewire.map(r => [r.endpoint, r.locations, r.cablesPerLocation]))
      .toEqual([['data', 1, 1], ['data', 1, 2]]);
    expect(demand).toMatchObject({ networkRuns: 3, provisional: false });
    expect(cost).toMatchObject({ runs: 3, target: 1.95, materials: [] });
    expect(cost.byRoom.get('studio workstation')).toBeCloseTo(0.85);
    expect(cost.byRoom.get('receiving cabinet')).toBeCloseTo(1.1);
  });
  it('uses a different group size and the next ordinal, independent of packaging', () => {
    const text = work.map(s => s.replace('two', 'three').replace('double', 'triple').replace('third', 'fourth')
      .replace('all three', 'all four').replace('three drops', 'four drops'));
    const group = { ...rows[1], evidence: primary.replace('two', 'three').replace('double', 'triple'), cablesPerLocation: 3 };
    const tail = { ...rows[0], evidence: secondary.replace('third', 'fourth') };
    const result = read(['Client: I have six boxes of cable.', ...text], [group, tail], [need[0], { ...need[1], quantity: 3 }]);
    expect(result.cost).toMatchObject({ runs: 4, target: 2.2 });
  });
  it.each([
    ['conflicting stock', 'all three', 'all four'],
    ['wrong total', 'three drops', 'five drops'],
    ['unverified room', 'receiving cabinet', 'other cabinet'],
    ['unverified first jack', 'One jack', 'One port'],
    ['tentative', 'Estimator: One', 'Customer: One'],
    ['outsourced', 'labor only', 'materials only'],
    ['no test', 'test each', 'look at each'],
    ['client refusal', 'Client: Great.', 'Client: Not sure.'],
  ])('does not infer accepted work with %s', (_, phrase, replacement) => {
    expect(read(work.map(s => s.replace(phrase, replacement)), rows, need).cost.runs).toBe(0);
  });
  it.each(['Skip the new cabling.', 'Make that two.', 'The electrician will run those wires.',
    'The owner will finish both ends.', 'Leave the third out.', 'Cancel one of the two.',
    'Change the double to a single.', 'Customer: I will terminate those.',
    'We need separate paths.', "Customer: We'll pull them ourselves.", 'Private: Cancel all cables.'])(
    'checks uncited reversals including %s', reversal => {
      expect(read([...work, reversal], rows, need, reversal).cost.runs).toBe(0);
    },
  );
  it('checks the ordinal, source, positions, ownership and independent requirement quantities', () => {
    expect(read(work, rows, need, 'labor only').cost.runs).toBe(0);
    expect(read(work, rows, [need[0], { ...need[1], quantity: 4 }]).cost.runs).toBe(0);
    const badOrdinal = secondary.replace('third', 'fourth');
    expect(read(work.map(s => s.replace(secondary, badOrdinal)), [{ ...rows[0], evidence: badOrdinal }, rows[1]], need).cost.runs).toBe(0);
    expect(read(work, [{ ...rows[0], room: 'Studio cabinet' }, rows[1]], need).cost.runs).toBe(0);
  });
});

describe('retained connections in one confirmed room', () => {
  const feed = 'Just the one here using that existing cable.';
  const unit = route('Solarium ceiling', feed, { endpoint: 'ap', status: 'reuse' });
  const requirements = [
    { role: 'ap', room: 'Solarium', state: 'include', quantity: 1 },
    { role: 'dataWire', room: 'Solarium', state: 'existing', quantity: 1 },
  ];
  const ap = ['Installer: That is a network jack.', 'I have the tester on this line.', 'Power at the far end.',
    'Owner: The solarium can go ahead.', 'Installer: ' + feed];
  it('joins a tested powered feed and its device without inferring an extra location', () => {
    expect(read(ap, [unit], requirements).prewire).toMatchObject([
      { status: 'reuse', room: 'Solarium', locations: 1, cablesPerLocation: 1 },
    ]);
  });
  it.each(['Power at', 'tester', 'network jack', 'go ahead'])('requires a cited %s statement', omit => {
    expect(read(ap, [unit], requirements, omit).prewire[0].locations).toBeNull();
  });
  const wall = "That cable in the wall is good.";
  const display = route('Lounge', wall, { endpoint: 'display', status: 'reuse', access: 'finished' });
  const mount = [{ role: 'tiltMount', room: 'Lounge', quantity: 1, state: 'include' }];
  const picture = ["Installer: I'll test the HDMI and check the wiring in the wall.", wall, 'No reason to replace the cable.'];
  it('keeps an inspected in-wall HDMI without claiming a new pull', () => {
    expect(read(picture, [display], mount).prewire[0]).toMatchObject({ status: 'reuse', locations: 1, cablesPerLocation: 1 });
    expect(read([...picture, 'Actually replace that cable.'], [display], mount).prewire[0].status).toBe('unknown');
    expect(read(picture, [display], mount, 'HDMI').prewire[0].status).toBe('unknown');
  });
  const labels = 'Lounge left, lounge right.';
  const connect = 'We will connect the existing lounge speaker wires to an amp.';
  const audio = ['Installer: ' + labels, 'Test each lounge lead.', 'Left.', 'Right.', connect,
    'The work includes connecting the existing pair.'];
  const speakers = route('Lounge', labels, { endpoint: 'speaker', status: 'reuse', locations: 2 });
  const pair = [{ role: 'ceilingSpeaker', state: 'existing', room: 'Lounge', quantity: 2 }];
  it.each([labels, connect])('accepts cited stereo evidence at either end of the check, %s', evidence => {
    const r = read(audio, [{ ...speakers, evidence }], pair);
    expect(r.prewire[0]).toMatchObject({ status: 'reuse', locations: 2, cablesPerLocation: 1 });
    expect(r.cost.runs).toBe(0);
  });
  it.each(['Left.', 'Right.', 'Test each', 'connecting the existing pair'])('requires the stereo evidence %s', omit => {
    expect(read(audio, [speakers], pair, omit).prewire[0].status).toBe('unknown');
  });
  it('separates reconnecting a retained pair from supplying any new cable in the same sentence', () => {
    const text = 'Supply the lounge amplifier and connect the existing left and right speaker wires.';
    const check = (scope: string, leads = [speakers]) => {
      const { plan } = read(audio, leads, pair);
      plan.scope = scope;
      const holds: string[] = [];
      reconcileWiringScope(plan, undefined, false, q => holds.push(q));
      return { scope: plan.scope, holds };
    };
    expect(check(text)).toEqual({ scope: text, holds: [] });
    expect(check(text, []).holds).toHaveLength(1);
    expect(check(text.replace('lounge', 'loft')).holds).toHaveLength(1);
    expect(check(text.replace('lounge', 'loungeroom')).holds).toHaveLength(1);
    expect(check(text.replace('.', ' in the vestibule.')).holds).toHaveLength(1);
    expect(check(text.replace('existing', 'new')).holds).toHaveLength(1);
    expect(check(text.replace('.', ' and pull another cable.')).holds).toHaveLength(1);
  });
});
