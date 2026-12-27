import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import {
  completeRoutes,
  prewireRoutes,
  providerPrewireRoutes,
  verifyPrewire,
} from '../../server/proposals/consultations/prewire-extraction';
import {
  plannedRoutes,
  prewireAllowance,
  routeCableType,
  routeDemand,
} from '../../server/proposals/consultations/prewire';
import { reconcileWiringScope } from '../../server/proposals/consultations/prewire-scope';

const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
const route = (room: string, evidence: string, override: Partial<PrewireRoute> = {}): PrewireRoute => ({
  room,
  evidence,
  endpoint: 'data',
  locations: 1,
  cablesPerLocation: 1,
  status: 'new',
  access: 'unknown',
  path: '',
  cuts: false,
  transition: false,
  ...override,
});
const plan = (prewire: PrewireRoute[], lines: DraftLine[] = []): DraftPlan => ({
  prewire,
  title: '',
  summary: '',
  scope: '',
  rooms: [],
  assumptions: [],
  lines,
  openQuestions: [],
  finished: false,
  labor: [],
});
const device = (room: string, name = 'Wireless Access Point', quantity = 1): DraftLine => ({
  room,
  name,
  quantity,
  source: 'catalog',
  key: room + name,
  productId: name,
  manufacturer: '',
  model: '',
  sku: '',
  system: '',
  category: '',
  note: '',
  laborHoursPerUnit: 0.5,
  costCents: 100,
  priceCents: 200,
  msrpCents: null,
  taxable: true,
  imageUrl: '',
});
function assess(
  text: string[],
  rows: Parameters<typeof verifyPrewire>[0],
  lines: DraftLine[] = [],
  requirements?: Parameters<typeof verifyPrewire>[4],
) {
  const questions = new Set<string>();
  const verified = verifyPrewire(rows, text, /@/, questions, requirements);
  const routes = completeRoutes(verified, text, questions);
  const draft = plan(routes, lines);
  const allowance = prewireAllowance(draft, history, text.join(' '), lines, (q) => questions.add(q));
  return { routes, allowance, verified, questions: [...questions] };
}

describe('installed endpoints during a walkthrough', () => {
  const observed = (room: string, evidence: string, endpoint: 'ap' | 'camera' = 'ap') =>
    route(room, evidence, { endpoint, status: 'unknown', locations: null, cablesPerLocation: null });
  const panel = route('Closet', 'The network jacks are punched down and numbered.', {
    status: 'reuse', locations: null, cablesPerLocation: null,
  });
  const camera = (room: string, count = 1) => device(room, 'PoE camera', count);
  function runs(rows: PrewireRoute[], devices: DraftLine[], text = rows.map(r => r.evidence).join(' ')) {
    const draft = plan(rows, devices);
    const planned = plannedRoutes(draft, text, devices, () => {});
    const demand = routeDemand(planned);
    const allowance = prewireAllowance(draft, history, text, devices, () => {});
    expect(allowance.runs).toBe(demand.networkRuns);
    return demand.networkRuns;
  }

  it('does not infer a cable purchase or pull for a finished outdoor jack, but keeps inspection open', () => {
    const jack = observed('Gazebo', 'They left a finished network jack under the gazebo roof.');
    const ap = device('Gazebo');
    const text = jack.evidence + ' Put one outdoor access point there.';
    expect(runs([jack], [ap], text)).toBe(0);
    expect(plannedRoutes(plan([jack]), text, [ap], () => {})).toEqual([jack]);
    expect(jack.status).toBe('unknown');
    expect(runs([jack], [ap, device('Garden Cottage')], text)).toBe(1);
    expect(runs([jack, jack], [ap, ap, camera('Gazebo')], text)).toBe(2);
    const disputed = observed(jack.room, jack.evidence, 'camera');
    expect(runs([jack, disputed], [ap, camera('Gazebo')], text)).toBe(2);
  });

  it('credits numbered drops once and retains separately ordered pulls and unmatched devices', () => {
    const east = observed('Library', 'The line comes out here.');
    const west = observed('Office', 'Twenty goes into the office.');
    const pull = route('Atrium', 'Pull two Cat6 runs to the atrium.', { locations: 2 });
    const speech = "Where's nineteen? In the library. " + east.evidence + ' ' + west.evidence;
    const devices = [device('Library'), device('Office'), device('Atrium'), device('Shed')];
    expect(runs([panel, east, west, pull], devices, [panel.evidence, speech, pull.evidence].join(' '))).toBe(3);
    expect(runs([east, west], devices, speech)).toBe(4);
    expect(runs([panel, east], [device('Library')], panel.evidence + ' ' + speech.replace('library', 'den'))).toBe(1);
  });

  it('uses the number of witnessed camera connections, never the port count or a spare power socket', () => {
    const tails = observed('Carport Exterior', 'Those two cable tails over the carport have connectors.', 'camera');
    const plugs = observed('Vestibule', 'In the vestibule look at these two ceiling plugs.', 'camera');
    const socket = observed('Deck', 'There is space for the plug at the deck.', 'camera');
    const text = [panel.evidence, tails.evidence, 'Put cameras on the carport exterior.', plugs.evidence, socket.evidence].join(' ');
    expect(runs([panel, tails, plugs, socket], [camera('Carport Exterior', 3), camera('Vestibule', 2), camera('Deck')], text)).toBe(2);
    expect(runs([plugs], [camera('Vestibule', 2)])).toBe(2);
  });

  it('uses one matching camera connection when both locations are identified', () => {
    const pair = observed('West Terrace', 'Look at these two ceiling plugs on the west terrace.', 'camera');
    const east = observed('Courtyard', 'Same connection as the terrace, with the plug overhead.', 'camera');
    const text = [panel.evidence, pair.evidence, 'This is the courtyard.', east.evidence, 'Put the camera in the courtyard.'].join(' ');
    expect(runs([panel, east, pair], [camera('West Terrace', 2), camera('Courtyard', 2)], text)).toBe(1);
    expect(runs([panel, east], [camera('Courtyard')], text)).toBe(1);
    expect(runs([panel, east, pair], [camera('Courtyard')], text.replace('This is the courtyard.', ''))).toBe(1);
  });

  it.each([
    'What if there is a finished network jack in the studio?',
    'There should be a finished network jack in the studio.',
    'The finished network jack in the studio does not work.',
    'At our last house we had a finished network jack in the studio.',
    'They left a finished network jack in the pantry.',
    'Install a finished network jack in the studio.',
    'There is a finished network jack for the studio TV.',
    'The finished network jack in the studio failed.',
    'The finished network jack in the studio is for the camera.',
    'They left a finished network jack in the studio. It failed. Pull a new cable.',
    'They left a finished network jack in the studio. Pull a replacement cable to the studio.',
  ])('keeps a provisional AP run for unrelated or superseded evidence — %s', text => {
    expect(runs([observed('Studio', text.split('. ')[0])], [device('Studio')], text)).toBe(1);
  });
});

describe('walkthrough route evidence', () => {
  it('takes exact consecutive excerpts, keeps verified evidence and strips sentence numbers', () => {
    const text = ['Pull two Cat6 cables to the TV.', 'Use the same path before drywall.'];
    const raw = route('Media', text.join(' '), { cablesPerLocation: 2, path: 'display', access: 'open' });
    expect(providerPrewireRoutes.safeParse([raw]).success).toBe(false);
    expect(prewireRoutes.parse([raw])).toEqual([raw]);
    const rows = providerPrewireRoutes.parse([{ ...raw, cites: [2, 1] }]);
    const { verified, allowance } = assess(text, rows);
    expect(verified).toEqual([raw]);
    expect(allowance).toMatchObject({ runs: 2, target: 0.85 });
    expect(verifyPrewire(rows, [text[0], 'Wait.', text[1]], /@/, new Set())[0].status).toBe('unknown');
  });

  it('reconciles a room proposal with a later decision and an independently cited shared wall plate', () => {
    const text = [
      'I would give you two Cat six cables out of the same plate.',
      'Both together in the library.',
      'We can pull both at once.',
    ];
    const row = route('Library', text[0], { cablesPerLocation: 2, path: 'south' });
    const result = assess(
      text,
      [{ ...row, cites: [1, 2, 3] }],
      [],
      [{ role: 'dataWire', room: 'Library', state: 'include', quantity: 2, cites: [1, 2, 3] }],
    );
    expect(result.verified).toMatchObject([
      { locations: 1, cablesPerLocation: 2, status: 'new', path: 'south', provisional: true },
    ]);
    expect(result.allowance).toMatchObject({ runs: 2, target: 1.1 });
  });

  it('allocates a stated drop total only when every desk has evidence and the installer owns the work', () => {
    const text = [
      'One for the printer and one for the computer.',
      'Get a jack at reception.',
      'Yes, do those three.',
      'We are running new Cat6 to everything.',
      'Three data drops.',
    ];
    const rows = [route('Workshop', text[0], { locations: 2 }), route('Reception', text[1])];
    const devices = [device('Workshop'), device('Reception', 'IP Camera')];
    expect(assess(text, rows, devices).allowance.runs).toBe(5);
    expect(assess(text.slice(0, 4), rows).allowance.runs).toBe(0);
    expect(
      assess([...text.slice(0, 3), 'The builder will run new Cat6 to everything.', text[4]], rows).allowance.runs,
    ).toBe(0);
    expect(assess(text, [{ ...rows[0], locations: 3 }, rows[1]]).allowance.runs).toBe(0);
  });

  it('preserves named branches of a single per-opening instruction once each', () => {
    const statement = 'Pull one wire each, east door, west door and north door.';
    const rows = ['East Door', 'West Door', 'North Door', 'East Door'].map((room) =>
      route(room, statement, { endpoint: 'other' }),
    );
    const { routes, allowance } = assess([statement], rows);
    expect(allowance.runs).toBe(3);
    expect(routes.filter((r) => r.status === 'new')).toHaveLength(3);
    expect(assess([statement], [route('Attic', statement)]).allowance.runs).toBe(0);
  });

  it('keeps a new route for future hardware and an independent late destination alongside a priced route', () => {
    const first = 'Run two data drops in the library.';
    const text = [first, 'Run one drop in the office for a future camera.', 'No cameras now.'];
    const { allowance, routes } = assess(text, [route('Library', first, { locations: 2 })]);
    expect(allowance.runs).toBe(3);
    expect(routes).toContainEqual(expect.objectContaining({ room: 'Office', locations: 1, endpoint: 'camera' }));
    expect(assess([...text, 'No new wiring.'], []).allowance.runs).toBe(0);
  });

  it('retains direct independent instructions, withholds an ambiguous recap and keeps counts off lengths', () => {
    const text = ['Installers: Pull two drops in the library.', 'Run three drops in the kitchen.'];
    expect(assess(text, []).allowance.runs).toBe(5);
    expect(assess(['Run two drops in the library.', 'Run three drops in the library.'], []).allowance.runs).toBe(0);
    expect(assess(['Run three drops in the kitchen.', 'Run three drops.'], []).allowance.runs).toBe(3);
    expect(assess(['Run 180 ft of cable in the library.'], []).allowance.runs).toBe(0);
  });

  it('retains exact adjacent evidence and never restores a contradictory count in the recovery pass', () => {
    const text = ['We will pull two cables.', 'To each of three cameras.'];
    const [r] = assess(text, []).routes;
    expect(r).toMatchObject({ evidence: text.join(' '), locations: 3, cablesPerLocation: 2 });
    const statement = 'Run four new drops in the den.';
    expect(assess([statement], [route('Den', statement, { locations: 8 })]).allowance.runs).toBe(0);
    expect(assess(['We will pull', '', 'Three new drops.'], []).allowance.runs).toBe(0);
    expect(assess(['Run one cable to each of 0 displays.'], []).allowance.runs).toBe(0);
  });

  it('holds conflicting recaps even if one or both was extracted as an agreed count', () => {
    const text = ['Run two drops in the library.', 'Run three drops in the library.'];
    const rows = text.map((s, i) => route('Library', s, { locations: i + 2 }));
    for (const input of [rows, [rows[0]], [rows[1]]]) expect(assess(text, input).allowance.runs).toBe(0);
  });

  it('follows a late cancellation only in the named room', () => {
    const text = [
      'Run two drops in the library.',
      'Run one drop in the garage.',
      'All right.',
      'Let me check.',
      'Actually, skip the drops in the library.',
    ];
    const rows = [route('Library', text[0], { locations: 2 }), route('Garage', text[1])];
    for (const input of [rows, []]) {
      const { routes, allowance } = assess(text, input);
      expect(allowance.runs).toBe(1);
      expect(routes.filter((r) => r.status === 'new')).toMatchObject([{ room: 'Garage' }]);
      expect(assess([text[0], text[1], text[4]], input).allowance.runs).toBe(1);
    }
  });

  it('uses a cited question only with a specific later authorization for the same work', () => {
    const offer = 'Should we pull two Cat6 cables to the desk?';
    const decision = 'Yes, do that.';
    const rows = [{ ...route('Desk', decision, { cablesPerLocation: 2 }), cites: [1, 2] }];
    expect(assess([offer, decision], rows).allowance.runs).toBe(2);
    expect(assess([offer.replace('desk', 'projector'), decision], rows).allowance.runs).toBe(0);
    expect(assess([offer, decision, 'Actually, hold off on those.'], rows).allowance.runs).toBe(0);
    expect(assess(['Run three new drops.', "We'll do those next season."], []).allowance.runs).toBe(0);
  });

  it('only accepts a split speaker schedule with a matching total, cable type and positive commitment', () => {
    const text = [
      'Run 16/2 to each speaker.',
      'Five separate runs.',
      'Two here in the office.',
      'The other three in the shop.',
      "We'll label those wires.",
    ];
    const rows = [
      route('Office', text[2], { endpoint: 'speaker', locations: 2 }),
      route('Shop', text[3], { endpoint: 'speaker', locations: 3 }),
    ];
    expect(assess(text, rows).allowance.runs).toBe(5);
    expect(assess(text.slice(0, 4), rows).allowance.runs).toBe(0);
    expect(assess([text[0], 'Seven separate runs.', ...text.slice(2)], rows).allowance.runs).toBe(0);
  });

  it('splits a common instruction only on distinct cited room allocations', () => {
    const text = [
      'Pull a cable to each speaker.',
      'Six separate runs.',
      'Two up here in the office.',
      'The other four in the library.',
      "We'll test those wires.",
    ];
    const rows = [
      { ...route('Office', text[0], { endpoint: 'speaker', locations: 2 }), cites: [1, 2, 3, 5] },
      { ...route('Library', text[0], { endpoint: 'speaker', locations: 4 }), cites: [1, 2, 4, 5] },
    ];
    expect(assess(text, rows).allowance.runs).toBe(6);
    expect(assess(text, [rows[0], { ...rows[1], cites: rows[0].cites }]).allowance.runs).toBe(0);
    expect(assess(text, [{ ...rows[0], cites: [1, 2, 3, 55] }, rows[1]]).allowance.runs).toBe(0);
    expect(assess(text, [rows[0], { ...rows[1], room: 'Garage' }]).allowance.runs).toBe(0);
  });

  it('requires an explicit split recap to allocate a buried speaker total from a device anchor', () => {
    const text = [
      'Porch, a pair of speakers on the wall.',
      'Four lines running to the planters.',
      "We'll bury the cable.",
      'Use direct burial speaker wire.',
      'For the whole project use direct burial, six separate runs.',
      'Plus the two inside.',
    ];
    const rows = [
      { ...route('Porch', text[0], { endpoint: 'speaker', locations: 2 }), cites: [1, 5, 6] },
      { ...route('Terrace', text[1], { endpoint: 'speaker', locations: 4 }), cites: [2, 3, 4, 5] },
    ];
    expect(assess(text, rows).allowance.runs).toBe(6);
    expect(assess(text, [{ ...rows[0], cites: [1, 5] }, rows[1]]).allowance.runs).toBe(0);
    expect(assess([...text.slice(0, -1), 'Plus two other options.'], rows).allowance.runs).toBe(0);
    expect(assess(text, [{ ...rows[0], room: 'Lounge' }, rows[1]]).allowance.runs).toBe(0);
  });

  it('requires an immediate cited wire clarification when the camera anchor names a placement', () => {
    const text = ['One network wire for each camera.', 'One at the dock.', 'Wire for that.'];
    const row = { ...route('Dock', text[1], { endpoint: 'camera' }), cites: [1, 2, 3] };
    expect(assess(text, [row]).allowance.runs).toBe(1);
    expect(assess(text, [{ ...row, cites: [1, 2] }]).allowance.runs).toBe(0);
    expect(assess([...text.slice(0, 2), 'Wire for that?'], [row]).allowance.runs).toBe(0);
  });

  it('accepts a cited access point count and a separate ceiling location with an agreed wiring total', () => {
    const text = [
      'One wire goes to every access point.',
      'I want to put one by the entrance.',
      'The lobby ceiling is accessible.',
      'That gives us two altogether.',
    ];
    const row = { ...route('Lobby', text[2], { endpoint: 'ap' }), cites: [1, 2, 3, 4] };
    const req = [{ role: 'dataWire', room: 'Lobby', state: 'include', quantity: 1, cites: [1, 2, 3, 4] }];
    expect(assess(text, [row], [], req).allowance.runs).toBe(1);
    expect(assess(text, [{ ...row, cites: [1, 3, 4] }], [], req).allowance.runs).toBe(0);
    expect(assess([text[0], 'Should I put one there?', ...text.slice(2)], [row], [], req).allowance.runs).toBe(0);
  });

  it.each([
    'The contractor will run two new cables to the desk.',
    'Do not pull two new cables to the desk.',
    'Run two cables to the desk later.',
    'Should we run two cables to the desk?',
    'Run two cables to the desk only if the existing cables fail.',
    'Use two cable boxes for the desk.',
    'We had two cables to the desk at the previous building.',
    'Run 600 feet of Cat6.',
    'Pull two patch cords to the desk.',
    'Pull one new cable to the desk on each of two different routes.',
  ])('never promotes non-contract work from an unrelated citation in "%s"', (statement) => {
    const text = [statement, 'Yes, do that in the office.'];
    const r = route('Desk', statement, { cablesPerLocation: 2 });
    expect(assess(text, [{ ...r, cites: [1, 2] }]).allowance.runs).toBe(0);
  });

  it('keeps private and fabricated context out of a proposal', () => {
    const text = ['Two cables at the desk.', 'Private@example.org asked us to do that.'];
    const raw = route('Study', text[0], { cablesPerLocation: 2 });
    for (const cites of [[1, 2], [1, 99], [2]]) {
      const result = assess(text, [{ ...raw, cites }]);
      expect(result.allowance.runs).toBe(0);
      expect(JSON.stringify(result)).not.toContain('@');
    }
  });
});

describe('wiring labor boundaries', () => {
  it('counts terminations and repositioning once on retained cable, without a new pull', () => {
    const text = [
      'Two Cat6 runs are already there.',
      'Move the one into the library.',
      'Bring the other one toward the hall.',
      'We will put ends on both sides of each, label and test them.',
    ];
    const rows = ['Library', 'Hall'].map((room, i) => ({
      ...route(room, text[i + 1], { status: 'reuse', endpoint: 'ap' }),
      cites: [1, i + 2, 4],
    }));
    const result = assess(text, rows, [device('Library'), device('Hall')]);
    expect(result.routes).toHaveLength(2);
    expect(result.allowance).toMatchObject({ runs: 0, target: 0.8, newRuns: false });
    expect(result.allowance.basis).toContain('existing cables');
    expect(
      assess(
        text.slice(0, 3),
        rows.map(({ cites: _, ...r }) => r),
      ).allowance.target,
    ).toBe(0);
  });

  it('does not duplicate an unresolved copy of a verified existing or delegated route', () => {
    const raw = route('East', 'Reuse existing cable at the East AP.', { status: 'reuse', endpoint: 'ap' });
    const other = route('West', 'The builder will run the West AP cable.', { status: 'others', endpoint: 'ap' });
    const rows = [raw, other].flatMap((r) => [r, { ...r, status: 'unknown' as const }]);
    const { routes, allowance } = assess([raw.evidence, other.evidence], rows, [device('East'), device('West')]);
    expect(routes.map((r) => r.status)).toEqual(['reuse', 'others']);
    expect(allowance).toMatchObject({ target: 0, runs: 0 });
  });

  it('only charges for finishing counted retained cables when that work is agreed', () => {
    const evidence = 'Reuse two existing drops.';
    const rows = [route('West', evidence, { status: 'reuse', locations: 2 })];
    expect(assess([evidence, 'Reterminate both of those.'], rows).allowance).toMatchObject({
      target: 0.5,
      runs: 0,
      newRuns: false,
    });
    expect(assess([evidence, 'Should we reterminate both of those?'], rows).allowance.target).toBe(0);
  });

  it('keeps cable TV service and projector mount drops separate from data paths', () => {
    const p = plan([]);
    const result = plannedRoutes(
      p,
      'Do you stream or pay for cable service?\n\nNo cable. Measure the mount drop there.',
      [device('Lobby')],
      () => {},
    );
    expect(routeDemand(result).networkRuns).toBe(1);
  });

  it('does not charge for existing or delegated endpoints when the model omitted their routes', () => {
    const p = plan([]);
    const lines = [device('North'), device('South')];
    const result = plannedRoutes(p, "The wire's already there for both.", lines, () => {});
    expect(routeDemand(result)).toMatchObject({ networkRuns: 0 });
    expect(
      routeDemand(plannedRoutes(p, 'The electrician will pull all the wiring.', lines, () => {})).networkRuns,
    ).toBe(0);
  });

  it('separates wire roles at a display or a door, keeping packaging out of demand', () => {
    const rows = [
      route('Media', 'Pull two Cat6 cables to the TV.', { endpoint: 'display', cablesPerLocation: 2 }),
      route('Media', 'Run an in-wall HDMI cable.', { endpoint: 'display' }),
      route('Rear Door', 'One 22/2 alarm contact wire.', { endpoint: 'other' }),
      route('Rear Door', 'Pull one Cat6 for a doorbell.', { endpoint: 'other' }),
      route('Ceiling', 'Pull two speaker wires.', { endpoint: 'speaker' }),
      route('Desk', 'I will connect the network jack.', { status: 'reuse' }),
    ];
    expect(rows.map(routeCableType)).toEqual(['data', 'hdmi', 'alarm', 'data', 'speaker', 'data']);
    expect(routeDemand(rows)).toEqual({ networkRuns: 3, shadeRuns: 0, provisional: false });
  });

  it('keeps labor for explicitly contracted passive speakers provisional and respects exclusions', () => {
    const r = route('Landing', 'One pair of ceiling speakers.', { endpoint: 'speaker', status: 'unknown' });
    const l = device('Landing', 'In-Wall Speakers (Pair)');
    const p = plan([r], [l]);
    const confirmed = "New construction. We're doing all the low voltage.";
    expect(prewireAllowance(p, history, confirmed, [], () => {})).toMatchObject({
      runs: 2,
      provisional: 2,
      target: 1.2,
    });
    expect(prewireAllowance(p, history, 'Did the builder quote speaker wiring?\n' + confirmed, [], () => {}).runs).toBe(
      2,
    );
    expect(prewireAllowance(p, history, 'New construction.', [], () => {}).runs).toBe(0);
    expect(prewireAllowance(p, history, confirmed.slice(0, -1) + '?', [], () => {}).runs).toBe(0);
    expect(prewireAllowance(p, history, confirmed + ' Reuse existing speaker wiring.', [], () => {}).runs).toBe(0);
    expect(p.prewire).toEqual([r]);
  });

  it('keeps excavation and restoration out of the price pending review even with a spoken labor figure', () => {
    const text = ['Run two drops in the garden.', "We'll bury the cable.", 'Allow 30 hours.'];
    const result = assess(text, []);
    expect(result.allowance.target).toBe(1.7);
    expect(result.questions.join(' ')).toContain('trenching');
    expect(result.allowance.basis).not.toContain('30');
    const quoted = assess([...text, 'Allow seven to nine hours to dig the trench.'], []);
    expect(quoted.allowance.target).toBe(1.7);
    expect(quoted.questions.join(' ')).toContain('7 to 9 crew hours');
  });

  it('applies the same site access allowance to equivalent descriptions of a finished residence', () => {
    const text = "We'll run three new cables.";
    for (const site of ['A finished home.', 'A finished house.']) {
      expect(assess([site, text], []).allowance.target).toBe(1.65);
    }
    expect(assess(['If this were a finished house.', text], []).allowance.target).toBe(1.35);
  });

  it('requires a separate finish visit and measured records for additional rough-in labor', () => {
    const first = 'Run two data drops before drywall.';
    const photos = 'We will take pictures before they close the wall. Record the measurements.';
    const trim = 'We will come back for the jacks.';
    expect(assess([first, photos], []).allowance.target).toBe(1.2);
    expect(assess([first, trim], []).allowance.target).toBe(1.2);
    expect(assess([first, photos, trim], []).allowance.target).toBe(1.7);
  });

  it('does not leave an unpriced present-tense pull in scope because hardware is for later', () => {
    const p = plan([]);
    p.scope = 'Reuse existing cabling. Run two cables for future cameras. Future hardware is excluded.';
    const questions: string[] = [];
    reconcileWiringScope(p, undefined, false, (q) => questions.push(q));
    expect(p.scope).toBe('Reuse existing cabling. Future hardware is excluded.');
    expect(questions).toHaveLength(1);
  });

  it('removes promises for unpriced in-wall work and unsupported cable multiples', () => {
    const p = plan([]);
    p.scope = 'Pull an in-wall HDMI cable. Connect the patch cable.';
    reconcileWiringScope(p, undefined, false, () => {});
    expect(p.scope).toBe('Connect the patch cable.');
    p.scope = 'Run two data cables to each of three workstations. Install three jacks.';
    reconcileWiringScope(p, { newRuns: 3 }, false, () => {});
    expect(p.scope).toBe('Install three jacks.');
  });
});
