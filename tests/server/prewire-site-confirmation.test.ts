import { describe, expect, it } from 'vitest';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { cleanTranscript } from '../../server/proposals/consultations/design';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';
import { prewireAllowance } from '../../server/proposals/consultations/prewire';

type Requirement = NonNullable<Parameters<typeof verifyPrewire>[4]>[number];
const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
const route = (room: string, evidence: string, setup: Partial<PrewireRoute> = {}): PrewireRoute => ({
  room,
  endpoint: 'ap',
  status: 'new',
  locations: 1,
  cablesPerLocation: 1,
  path: '',
  access: 'unknown',
  cuts: false,
  transition: false,
  evidence,
  ...setup,
});
function evaluate(
  text: string,
  rows: PrewireRoute[],
  options: { omit?: string; wireCount?: number; optional?: string; extra?: Requirement; existing?: boolean } = {},
) {
  const source = text.includes('Private:') ? text.split(/\r?\n|(?<=[.!?])\s+/) : cleanTranscript(text);
  const cites = source.flatMap((s, i) => (options.omit && s.includes(options.omit) ? [] : [i + 1]));
  const requirements: Requirement[] = [];
  for (const r of rows) {
    if (r.endpoint !== 'data')
      requirements.push({ role: r.endpoint, room: r.room, quantity: 1, state: 'include', cites });
    if (r.status !== 'reuse' || options.existing)
      requirements.push({
        role: 'dataWire',
        room: r.room,
        quantity: options.wireCount ?? r.cablesPerLocation,
        state: r.status === 'others' ? 'others' : r.status === 'reuse' ? 'existing' : 'include',
        cites,
        anchor: r.evidence,
      });
  }
  if (options.extra) requirements.push(options.extra);
  if (options.optional)
    requirements.push({
      role: 'ap',
      state: 'optional',
      room: rows[0].room,
      cites,
      anchor: options.optional,
      quantity: 1,
    });
  const questions = new Set<string>();
  const checked = verifyPrewire(
    rows.map((r) => ({ ...r, cites })),
    source,
    /private/i,
    questions,
    requirements,
  );
  const prewire = completeRoutes(checked, source, questions);
  const plan: DraftPlan = {
    prewire,
    rooms: rows.map((r) => r.room),
    title: '',
    summary: '',
    scope: '',
    assumptions: [],
    labor: [],
    openQuestions: [],
    lines: [],
    finished: false,
  };
  const allowance = prewireAllowance(plan, history, text, [], () => {});
  return { prewire, questions, allowance };
}

describe('site verification for mixed existing and new device wiring', () => {
  const tested = 'A cable behind each and both passed back at the panel.';
  const proposed = 'pull one Cat6 from the equipment closet to the library';
  const radios = [
    route('Foyer', tested, { status: 'reuse' }),
    route('Downstairs landing', tested, { status: 'reuse' }),
    route('Library', proposed),
  ];
  const inspect =
    'Owner: One in the foyer and one at the bottom of the stairs.\nInstaller: ' +
    tested +
    " We'll use those. I’d put an access point at each position.";
  const price =
    'Installer: We could ' +
    proposed +
    ' through the chase.\n' +
    'Homeowner: Include the new access point too.\n' +
    'Installer: Allow sixty minutes for that one library cable, terminated at both ends. That covers the crew.\n' +
    'Homeowner: Sounds good.';

  it('counts a confirmed additional cable once without pricing two working drops', () => {
    const result = evaluate(inspect + '\n' + price, radios);
    expect(result.prewire.map((r) => r.status)).toEqual(['reuse', 'reuse', 'new']);
    expect(result.questions.size).toBe(0);
    expect(result.allowance).toMatchObject({ runs: 1, provisional: 0, target: 0.85 });
    expect(result.allowance.byRoom).toEqual(new Map([['library', 0.85]]));
  });
  it.each([
    ['single position', inspect.replace('bottom of the stairs', 'foyer')],
    ['unverified cable', inspect.replace('both passed', 'both might work')],
    ['no reuse commitment', inspect.replace("We'll use those.", 'Check the ceiling.')],
    ['different trade', inspect.replace('Installer:', 'Neighbor:')],
    ['subsequent failure', inspect + ' Both drops failed later testing.'],
    ['uncertain position', inspect.replace('One in', 'Possibly one in')],
  ])('does not infer working drops from %s', (_, text) => {
    const result = evaluate(text, radios.slice(0, 2));
    expect(result.prewire.some((r) => r.status === 'reuse')).toBe(false);
    expect(result.allowance.runs).toBe(0);
  });
  it.each([
    ['uncited allowance', price, 'sixty'],
    ['uncited approval', price, 'Sounds good'],
    ['no approval', price.replace('Sounds good.', 'Let me think.')],
    ['estimate by client', price.replace('Installer: Allow', 'Client: Allow')],
    ['different destination', price.replace('library cable', 'garage cable')],
    ['another task', price.replace('terminated at both ends', 'including mounting')],
    ['conditional price', price.replace('Allow sixty', 'Maybe allow sixty')],
    ['wrong source', price.replace('equipment closet to the library', 'library to the corridor')],
    ['customer reverses decision', price + ' Actually skip the cable.', 'skip'],
    ['private withdrawal', price + ' Private: Cancel the library cable.'],
    ['conditional proposal', price.replace('We could', 'If the old one fails, we could')],
    ['different answer', price.replace('That covers the crew.', 'How about a new router?')],
    ['different responsibility', price + ' The homeowner will pull the cable.'],
    ['owner takeover', price + " We'll run that cable ourselves."],
    ['new count in a follow-up', price + ' Actually make that three.'],
    ['not the same room', price.replace('library cable', 'loft cable by the library wall')],
    ['withdrawn without repeating the room', price + ' Never mind.'],
  ])('does not turn a tentative route into billable work on %s', (_, text, omit?: string) => {
    const actual = evaluate(text, [radios[2]], { omit });
    expect(actual.allowance.runs).toBe(0);
  });
  it('requires independent corroboration of the proposed quantity and scope', () => {
    expect(evaluate(price, [radios[2]], { wireCount: 3 }).allowance.runs).toBe(0);
    expect(
      evaluate(price, [radios[2]], {
        extra: {
          role: 'dataWire',
          state: 'optional',
          room: 'Library',
          quantity: 1,
          cites: [1],
        },
      }).allowance.runs,
    ).toBe(0);
  });

  const good = 'The shed has a working data cable already.';
  const count = 'One new Ethernet line.';
  const cameras = [
    route('Shed – driveway', good, { status: 'reuse', endpoint: 'camera' }),
    route('Garden wall by the pond', count, { endpoint: 'camera', access: 'attic' }),
  ];
  const visit =
    'ProTech: ' +
    good +
    " We'll keep that. For the pond I'd go from the rack through the attic. " +
    count +
    " We'd install that camera there.\nBuyer: Can we see both?\n" +
    "ProTech: We'll connect both cameras to the recorder.\nBuyer: I want the driveway and garden wall done.";
  it('binds the separate count sentence to a single route, mount and approved destination', () => {
    const result = evaluate(visit, cameras);
    expect(result.prewire.map((r) => [r.status, r.locations, r.cablesPerLocation])).toEqual([
      ['reuse', 1, 1],
      ['new', 1, 1],
    ]);
    expect(result.questions.size).toBe(0);
    expect(result.allowance).toMatchObject({ runs: 1, provisional: 0, target: 0.85 });
  });
  it.each([
    ['a different target', visit.replace('For the pond', 'For the rear entry')],
    ['missing installation', visit.replace("We'd install that camera there.", 'There is a camera there.')],
    ['no installer commitment', visit.replace("We'll connect", 'You can connect')],
    ['a different selection', visit.replace('garden wall done', 'front entry done')],
    ['late cancellation', visit + ' Leave out the garden wall cable.'],
    ['unapproved extra', visit.replace(count, 'Possibly ' + count)],
    ['missing camera citation', visit, 'install that camera'],
  ])('leaves %s unpriced', (_, text, omit?: string) => {
    expect(evaluate(text, cameras, { omit }).allowance.runs).toBe(0);
  });
});

describe('confirmed replacements on a pair of existing network feeds', () => {
  const proof = 'Both have Ethernet lines back to this switch.';
  const rows = [
    route('Entrance', proof, { status: 'reuse' }),
    route('Second floor', proof, { status: 'reuse', transition: true }),
  ];
  const agreement =
    'Technician: The other two are your current access points. ' +
    proof +
    " We'll reuse those cables and install two indoor units.\nCustomer: Agreed.";

  it('keeps exactly two current feeds without any inter-floor routing or cable allowance', () => {
    const result = evaluate(agreement, rows, { existing: true });
    expect(result.prewire).toHaveLength(2);
    for (const entry of result.prewire) {
      expect(entry).toMatchObject({ status: 'reuse', locations: 1, cablesPerLocation: 1, transition: false });
    }
    expect(result.questions.size).toBe(0);
    expect(result.allowance).toMatchObject({ runs: 0, target: 0, newRuns: false });
  });
  it.each([
    ['wrong device', agreement.replace('access points', 'speakers')],
    ['wrong quantity', agreement.replace('install two', 'install one')],
    ['ambiguous reuse', agreement.replace("We'll reuse", 'We might reuse')],
    ['unknown speaker', agreement.replace('Technician', 'Guest')],
    ['rejected proposal', agreement.replace('Agreed.', 'No.')],
    ['subsequent failure', agreement + ' Both cables failed today.'],
    ['subsequent refusal', agreement + " We won't use those lines."],
  ])('does not allocate a verified pair on %s', (_, text) => {
    const result = evaluate(text, rows, { existing: true });
    expect(result.prewire.some((r) => r.status === 'reuse' && r.locations && r.cablesPerLocation)).toBe(false);
    expect(result.allowance.runs).toBe(0);
  });
  it('requires matching device and wire citations for every member', () => {
    for (const options of [
      {},
      { existing: true, omit: 'current access' },
      { existing: true, wireCount: 4 },
      { existing: true, omit: 'Agreed.' },
    ]) {
      const { prewire } = evaluate(agreement, rows, options);
      expect(prewire.some((r) => r.status === 'reuse' && r.locations && r.cablesPerLocation)).toBe(false);
    }
  });
});

describe('a pair at one plate and a separate delivery', () => {
  const pair = 'two separate network lines together in one wall plate';
  const trade = 'My brother is handling the wiring for the studio later this summer.';
  const routes = [
    route('Study', pair, { endpoint: 'data', path: 'wall', cablesPerLocation: 2, access: 'basement' }),
    route('Studio', trade, { endpoint: 'data', status: 'others', locations: null, cablesPerLocation: null }),
  ];
  const request =
    'Client: I need one for the printer and one for the laptop.\n' +
    'Estimator: So ' +
    pair +
    '. We can enter from the basement. ' +
    'Our crew will allow three hours for both. That covers running both lines, terminating and testing them. ' +
    'The two study connections use our stock.';
  const delivery =
    '\nClient: ' +
    trade +
    ' Can he have two unopened boxes of cable?\n' +
    "Estimator: We'll bring two sealed boxes. We'll leave the studio to your brother.";
  it('allows one basement route and one extra cable without pulling, terminating or counting a sealed box', () => {
    const result = evaluate(request + delivery, routes);
    expect(result.prewire).toMatchObject([
      { status: 'new', locations: 1, cablesPerLocation: 2, path: 'wall' },
      { status: 'others', locations: null, cablesPerLocation: null },
    ]);
    expect(result.questions.size).toBe(0);
    expect(result.allowance).toMatchObject({ runs: 2, provisional: 0, target: 1.1, delegated: 0 });
  });
  it('scopes a later hold only to an independently cited device decision', () => {
    const option = 'a wireless unit';
    const text = request + '\nClient: I was thinking of ' + option + '. Hold off on that.';
    expect(evaluate(text, [routes[0]], { optional: option }).allowance.runs).toBe(2);
    expect(evaluate(text, [routes[0]]).allowance.runs).toBe(0);
    expect(evaluate(text + ' Skip the wiring.', [routes[0]], { optional: option }).allowance.runs).toBe(0);
  });
  it.each([
    ['no client need', request.replace('I need', 'Some people need')],
    ['a conditional allowance', request.replace('will allow', 'might allow')],
    ['no shared pull', request.replace('running both lines', 'placing the boxes')],
    ['another room', request.replace('study connections', 'foyer connections')],
    ['split routing', request + ' Use different paths.'],
    ['changed number', request + ' Make that one cable.'],
    ['later delegation', request + ' The electrician will run both lines.'],
    ['revised pair', request + ' Make it three.'],
    ['a separate kind of installation', request.replace('running both lines', 'running both speaker wires')],
    ['unrelated allowance', request.replace('for both', 'for both TVs')],
    ['client pulling the pair', request + "\nClient: I'll pull them myself."],
    ['cancelled job', request + ' Cancel everything.'],
    ['private hold', request + ' Private: Skip those cables.'],
  ])('does not grant a pair on %s', (_, text) => {
    expect(evaluate(text, [routes[0]]).allowance.runs).toBe(0);
  });
  it('requires a matching trade handoff', () => {
    const mismatch = delivery.replace('your brother', 'your electrician');
    expect(evaluate(mismatch, [routes[1]]).prewire[0].status).toBe('unknown');
    expect(evaluate(delivery + ' Actually take over the studio.', [routes[1]]).prewire[0].status).toBe('unknown');
  });
});
