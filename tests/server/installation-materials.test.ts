import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { addInstallationMaterials, materialSkus } from '../../server/proposals/consultations/installation-materials';

const data = 'NST-CAT6-1000-BLU';
const speaker = 'SP-142-500-WHT';
const alarm = 'SB-222PL-SLD-500-WH';
const buried = 'NST-122-DB-500-WH';
const jack = '352-V2710/WH/25';
const panel = 'WP-BPP-24';
const parts = 'Parts & Materials';
const plate = 'ZX-120817X';
const hardware = 'Vertical Wall-Mount Patch Panel Rack | 2U';
const cord = 'UACC-Cable-Patch-EL-0.15M-W-24';
const item = (sku: string, key = '', room = ''): DraftLine => ({
  sku,
  key,
  source: 'pricelist',
  productId: 'p-' + sku,
  name: sku,
  model: sku,
  manufacturer: 'Catalog',
  category: 'Parts',
  room,
  system: '',
  note: '',
  imageUrl: '',
  quantity: 1,
  priceCents: 3275,
  costCents: 2000,
  msrpCents: null,
  laborHoursPerUnit: 0.1,
  taxable: true,
});
const stock = materialSkus.map((sku) => item(sku));
function route(endpoint: PrewireRoute['endpoint'], evidence: string, locations = 1, room = 'Library'): PrewireRoute {
  return {
    room,
    endpoint,
    evidence,
    locations,
    cablesPerLocation: 1,
    status: 'new',
    path: '',
    access: 'open',
    transition: false,
    cuts: false,
  };
}
function run(
  text: string,
  prewire: PrewireRoute[],
  lines: DraftLine[] = [],
  inventory = stock,
  pendingProducts?: DraftPlan['pendingProducts'],
) {
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    assumptions: [],
    labor: [],
    openQuestions: [],
    finished: true,
    lines,
    prewire,
    pendingProducts,
    rooms: [...new Set(lines.map((l) => l.room))],
  };
  const proof = lines.map((l) => ({ lineKey: l.key, quote: text.split('. ')[0] }));
  const apply = () => addInstallationMaterials(plan, inventory, text, proof);
  apply();
  return {
    plan,
    proof,
    apply,
    skus: () => plan.lines.map((l) => l.sku),
    get: (sku: string) => plan.lines.find((l) => l.sku === sku),
  };
}

describe('installation stock and passive terminations', () => {
  it('keeps finished prewire passive, buying units once across several independent cable families', () => {
    const network = 'Pull 12 Cat six lines to the utility room.';
    const audio = 'Run a fourteen two to each speaker for future music.';
    const security = 'Install four alarm wires, twenty two two, to the doors.';
    const transcript = [
      'Prewire only.',
      network,
      audio,
      security,
      'Install a Strong 2U vertical bracket and the panel in the utility room.',
      'Include a twenty four port Wirepath panel.',
      'Install white Cat six jacks at both ends.',
      'We already have our patch cords.',
      'No alarm panel or speakers yet.',
    ].join(' ');
    const routes = [route('data', network, 12), route('speaker', audio, 4), route('other', security, 4)];
    const before = structuredClone(routes);
    const result = run(transcript, routes);
    expect(result.skus().sort()).toEqual([data, speaker, alarm, panel, hardware, jack, parts].sort());
    expect(result.plan.lines.every((l) => l.quantity === 1 && l.priceCents === 3275)).toBe(true);
    expect(result.plan.openQuestions.join(' ')).toContain('24 planned Cat 6 jack');
    expect(result.plan.openQuestions.join(' ')).toContain('4 alarm runs');
    const prior = structuredClone(result.plan);
    result.apply();
    expect(result.plan).toEqual(prior);
    expect(result.proof).toHaveLength(result.plan.lines.length);
    expect(result.proof.every((p) => transcript.includes(p.quote))).toBe(true);
    expect(result.plan.labor).toEqual([]);
    expect(routes).toEqual(before);
    expect(result.plan.finished).toBe(false);
  });

  it('handles pack boundaries separately from the number of ports, cables and cases', () => {
    const text =
      'Run 13 new Cat6 lines. Install a 24-port Wirepath patch panel in the equipment room. Include Cat6 jacks on both ends.';
    const result = run(text, [route('data', 'Run 13 new Cat6 lines.', 13)]);
    expect(result.get(jack)?.quantity).toBe(2);
    expect(result.get(data)?.quantity).toBe(1);
    expect(result.get(panel)?.quantity).toBe(1);
  });

  it('keeps alarm stock when the route quote ends before the spoken purpose of the opening wires', () => {
    const spec = "I'd pull twenty two two alarm wire to each opening where you want to know if the door is open.";
    const locations = 'One wire each to the workshop door and the side door.';
    const purpose = "I'll leave those by the board for the future alarm.";
    const text = [spec, 'Only the two house entries.', locations, purpose, 'No alarm panel or monitoring.'].join(' ');
    const rows = [route('other', locations, 1, 'Workshop Door'), route('other', locations, 1, 'Side Door')];
    const original = structuredClone(rows);
    const result = run(text, rows);
    expect(result.skus()).toEqual([alarm]);
    expect(result.proof[0].quote).toBe(spec);
    expect(result.plan.openQuestions.join(' ')).toContain('2 alarm runs');
    expect(rows).toEqual(original);
    expect(result.plan.labor).toEqual([]);
    const partial = run(text + ' The customer supplies alarm wire for the workshop door.', rows);
    expect(partial.plan.openQuestions.join(' ')).toContain('1 alarm run');
    expect(run(text + ' The owner supplies the alarm wire.', rows).skus()).toEqual([]);
    expect(run(text + ' We already have our door wires.', rows).skus()).toEqual([]);
    expect(run(text + ' No door wiring this time.', rows).skus()).toEqual([]);
    expect(run(text + ' Actually, skip the alarm wiring.', rows).skus()).toEqual([]);
  });

  it('requires direct alarm context, confirmed wire specification and an unambiguous opening route', () => {
    const spec = 'Use 22/2 alarm wire at each window.';
    const locations = 'Run one wire to each window.';
    const purpose = 'Those are for the future alarm.';
    const text = [spec, locations, purpose].join(' ');
    const rows = [route('other', locations, 2, 'Study Windows')];
    for (const uncertain of [
      text.replace('22/2', '22/4'),
      text.replace(spec, 'Use 22/2 alarm wire at the keypad.'),
      text.replace(spec, 'Could we use 22/2 alarm wire at each window?'),
      text.replace(purpose, 'We might get an alarm.'),
      text.replace(purpose, 'Those are not for the alarm.'),
      text.replace(purpose, 'The price is $120. ' + purpose),
      text + ' ' + locations,
    ])
      expect(run(uncertain, rows).skus(), uncertain).toEqual([]);
    const chime = 'Run one wire to the front door chime.';
    expect(run(text.replace(locations, chime), [route('other', chime)]).skus()).toEqual([]);
    expect(run(text, [{ ...rows[0], status: 'others' }]).skus()).toEqual([]);
    expect(run(text, [{ ...rows[0], locations: null }]).skus()).toEqual([]);
  });

  it('uses the field minimum and credits existing rack gear without duplicating a provisional stock line', () => {
    const desk = 'Run five data lines to the desks.';
    const camera = 'Run eleven new Cat six cables for cameras and wireless.';
    const text = [
      desk,
      camera,
      'We need more than a box of Cat six.',
      'Install the patch panel and short patch cords.',
      'Include jacks at the desks.',
      'Use the existing rack in the server room.',
    ].join(' ');
    const current = [item('USW-Pro-24-POE', 'L1', 'Server Room'), item(data, 'D3', 'Server Room')];
    const result = run(text, [route('data', desk, 5), route('camera', camera, 11)], current);
    expect(result.get(data)).toMatchObject({ quantity: 2, priceCents: 3275, key: 'D3' });
    expect(result.get(cord)).toMatchObject({ quantity: 1, room: 'Server Room' });
    expect(result.get('UACC-Rack-Panel-Patch-Blank-24')).toBeDefined();
    expect(result.get(jack)?.quantity).toBe(1);
    expect(result.plan.openQuestions.join(' ')).toContain('21 planned Cat 6 jack');
  });

  it('uses a specified burial cable and total, never the length of the trench or the number of runs', () => {
    const text = 'Run five 12/2 direct burial speaker lines, 735 feet total.';
    const result = run(text + ' A shared trench is 110 feet long.', [route('speaker', text, 5, 'Yard')]);
    expect(result.get(buried)?.quantity).toBe(2);
    expect(result.plan.openQuestions.join(' ')).toContain('735 ft');
    expect(result.get(speaker)).toBeUndefined();
    const spoken = 'Use twelve two direct burial for the whole job, five separate runs.';
    expect(run(spoken, [route('speaker', spoken, 5, 'Garden')]).get(buried)?.quantity).toBe(1);
    const noRating = 'Run five new speaker lines to the patio.';
    expect(run(noRating, [route('speaker', noRating, 5, 'Patio')]).skus()).toEqual([]);
  });

  it('holds a first-pass channel count when an in-wall pair still needs a catalog match', () => {
    const text = 'Run speaker wire for two future positions in the library.';
    const pending = (name: string) =>
      run(text, [route('speaker', text, 2)], [], stock, [
        { name, query: name, quantity: 2, room: 'Den', status: 'needs_match' },
      ]);
    const result = pending('Architectural in-wall pair');
    expect(result.skus()).toEqual([speaker]);
    expect(result.plan.openQuestions.join(' ')).toContain('final speaker runs');
    expect(result.plan.openQuestions.join(' ')).not.toContain('2 speaker runs');
    expect(pending('In-wall cable kit').plan.openQuestions.join(' ')).toContain('2 speaker runs');
  });

  it('separates total footage from box capacity, conflicting totals and per-foot charges', () => {
    const request = 'Pull eight new Cat 6 runs.';
    const footage = 'The Cat 6 total is 1,375 feet including slack.';
    const measured = run(request + ' ' + footage, [route('data', request, 8)]);
    expect(measured.get(data)?.quantity).toBe(2);
    expect(measured.plan.openQuestions.join(' ')).toContain('1375 ft');
    expect(measured.proof.every((p) => (request + ' ' + footage).includes(p.quote))).toBe(true);
    const conflict = run(
      request + ' ' + footage + ' Include one box of Cat6.',
      [route('data', request, 8)],
      [item(data, 'D2', 'Equipment Location')],
    );
    expect(conflict.skus()).toEqual([]);
    expect(conflict.proof).toEqual([]);
    const unrelated = run(request + ' The cost of Cat 6 is $2200. The total trench is 1300 ft.', [
      route('data', request, 8),
    ]);
    expect(unrelated.get(data)?.quantity).toBe(1);
    expect(unrelated.plan.openQuestions.join(' ')).toContain('provisional minimum');
  });

  it('keeps measured shared pulls and retained punch-downs separate from whole-stock purchases', () => {
    const pull = 'Two separate Cat 6 cables, same route.';
    const text = [
      'New construction. No cable to the garage now.',
      pull,
      'I measured fifty-eight feet each with the service loops.',
      'Is that your patch panel in the utility closet?',
      'Ours.',
      "It's staying.",
      'There are two spare Cat 6 ports to punch down on the back.',
      'The builder already installed the low voltage ring.',
      "You'll bring the white plate and the jacks, right?",
      'Installer: Yes.',
      'Terminate both ends and test both runs. No switch or router.',
    ].join(' ');
    const routes = [{ ...route('data', pull), cablesPerLocation: 2, provisional: true }];
    const lines = [
      item(data, 'D1', 'Equipment Location'),
      item(panel, 'L2', 'Utility Closet'),
      item(jack, 'L3', 'Library'),
    ];
    const result = run(text, routes, lines);
    const review = result.plan.openQuestions.join(' ');
    expect(result.skus()).toEqual([]);
    expect(result.proof).toEqual([]);
    expect(review).toContain('116 ft of Cat 6');
    expect(review).toContain('2 × 58 ft including service loops');
    expect(review).toContain('2 Cat 6 jacks and one white data plate');
    expect(review).toContain('25-pack');
    expect(review).toContain('existing ring');
    expect(review).toContain('jack color');
    expect(review).toContain('existing panel');
    expect(result.plan.finished).toBe(false);
    expect(result.plan.labor).toEqual([]);
    expect(result.plan.prewire).toEqual(routes);
    const before = structuredClone(result.plan);
    result.apply();
    expect(result.plan).toEqual(before);
  });

  it('keeps unconfirmed, conflicting and unrelated measurements out of the cut list', () => {
    const pull = 'Pull three Cat6 lines together.';
    const rows = [{ ...route('data', pull), cablesPerLocation: 3, provisional: true }];
    const measured = 'Each is forty-nine feet including slack.';
    const text = pull + ' ' + measured;
    expect(run(text, rows).plan.openQuestions.join(' ')).toContain('147 ft');
    const full = run(text + ' Include one full box of Cat6.', rows);
    expect(full.get(data)?.quantity).toBe(1);
    for (const change of [
      text.replace('including', 'plus'),
      text.replace('forty-nine', 'roughly forty-nine'),
      text + ' Correction, 65 feet each.',
      text + ' The total for Cat6 is 100 feet.',
      text.replace(measured, 'The conduit is forty-nine feet each including slack.'),
      text.replace(measured, 'The bid is $100. ' + measured),
      text + ' ' + pull,
    ]) {
      const result = run(change, rows, [item(data, 'D1', 'Library')]);
      expect(result.skus(), change).toEqual([]);
      expect(result.plan.openQuestions.join(' ')).not.toContain('147 ft');
    }
    const mismatch = run(text, [{ ...rows[0], cablesPerLocation: 2 }]);
    expect(mismatch.skus()).toEqual([]);
    expect(mismatch.plan.openQuestions.join(' ')).not.toContain('98 ft');
    expect(run(text, [{ ...rows[0], status: 'others' }]).skus()).toEqual([]);
  });

  it('requires accepted finishes and enough spare ports before counting outlet jacks only', () => {
    const pull = 'Run two Cat6 lines together.';
    const panelUse = 'Reuse the existing patch panel. It has two spare ports for punch-down.';
    const finish = 'Will you bring a wall plate and black jacks?';
    const text = [pull, 'Each is 53 feet with service loops.', panelUse, finish, 'Yes.'].join(' ');
    const rows = [{ ...route('data', pull), cablesPerLocation: 2 }];
    const review = (t: string) => run(t, rows).plan.openQuestions.join(' ');
    expect(review(text)).toContain('2 black Cat 6 jacks and one data plate');
    expect(review(text)).not.toContain('white');
    for (const changed of [
      text.replace('Yes.', 'Maybe.'),
      text.replace('Yes.', 'That costs $99. Yes.'),
      text.replace('two spare', 'one spare'),
      text + ' The customer supplies the jacks.',
      text + ' Skip the wall plate.',
    ]) {
      expect(review(changed)).not.toContain('2 black Cat 6 jacks');
    }
  });

  it('holds unpriced, ambiguous, contradictory and nonstandard stock without selecting a cheaper substitute', () => {
    const text = 'Pull four Cat 6 drops.';
    for (const catalog of [[], [...stock, item(data)], [{ ...item(data), priceCents: 0 }]]) {
      const result = run(text, [route('data', text, 4)], [], catalog);
      expect(result.skus()).toEqual([]);
      expect(result.plan.finished).toBe(false);
    }
    const unsupported = 'Use shielded Cat6A for four drops.';
    const held = run(unsupported, [route('data', unsupported, 4)], [item(data, 'D1', 'Basement')]);
    expect(held.skus()).toEqual([]);
    expect(held.proof).toEqual([]);
    const mixed = 'Pull two 14/2 and two 16/4 speaker cables.';
    expect(run(mixed, [route('speaker', mixed, 4)]).skus()).toEqual([]);
    const alternate = 'Install new Cat6A drops.';
    expect(run(alternate, [route('data', alternate, 3)], [item(data, 'D1')]).skus()).toEqual(['SP-CAT6A-1000-BLU']);
  });

  it('does not silently replace enhanced or mixed-rated network cable with the base cable or jacks', () => {
    const enhanced = 'Run two Cat six A lines and supply matching Cat six A jacks at both ends.';
    const enhancedPlan = run(enhanced, [route('data', enhanced, 2)]);
    expect(enhancedPlan.skus()).toEqual(['SP-CAT6A-1000-BLU']);
    expect(enhancedPlan.plan.openQuestions.join(' ')).toContain('jack terminations');
    const mixed = 'Pull standard Cat 6 in the office and plenum Cat 6 through the hall.';
    expect(run(mixed, [route('data', mixed, 2)]).skus()).toEqual([]);
  });

  it('keeps a reused panel, sizes only explicitly chosen wall finishes and honors a later cancellation', () => {
    const link = 'Install one in-wall HDMI from the credenza to the screen.';
    const plates = 'We could do a little brush plate there. Do one on the TV side too. Do that.';
    const cable = 'Run two new Cat 6 cables.';
    const text = [link, plates, 'Reuse the patch panel and short patch cords.', cable].join(' ');
    const routes = [route('display', link), route('data', cable, 2)];
    const result = run(text, routes);
    expect(result.get(plate)?.quantity).toBe(2);
    expect(result.get(panel)).toBeUndefined();
    expect(result.get(cord)).toBeUndefined();
    const changed = run(text + ' Actually, skip the brush plates and the Cat6 cables.', routes);
    expect(changed.skus()).toEqual([]);
  });

  it('never converts unknown, reused, delegated or unverified work to new stock', () => {
    const text = 'Run two new Cat6 lines.';
    for (const status of ['reuse', 'unknown', 'others'] as const)
      expect(run(text, [{ ...route('data', text), status }]).skus()).toEqual([]);
    expect(run(text, [{ ...route('data', text), locations: null }]).skus()).toEqual([]);
    expect(run('Owner supplies the cable.', [route('data', text, 2)]).skus()).toEqual([]);
    expect(run(text + ' The owner supplies the cable.', [route('data', text, 2)]).skus()).toEqual([]);
    expect(run(text + ' The electrician supplies the Cat6.', [route('data', text, 2)]).skus()).toEqual([]);
    expect(run('Labor only. ' + text, [route('data', text, 2)]).skus()).toEqual([]);
  });

  it('keeps location-specific exclusions separate from contracted runs and scheduled returns', () => {
    const office = 'Pull two new Cat six lines in the office.';
    const library = 'Pull speaker wire for two rear positions in the library.';
    const text = [
      'Prewire only.',
      'The builder already has the chime and they are wiring that separately.',
      'Labor only in the office.',
      office,
      library,
      'For the shed, do not bother with the wire or the new speaker.',
    ].join(' ');
    const result = run(
      text,
      [route('data', office, 2, 'Office'), route('speaker', library, 2)],
      [item(data, 'D1', 'Office')],
    );
    expect(result.skus()).toEqual([speaker]);
    expect(result.get(speaker)?.room).toBe('Library');
    expect(result.proof).toHaveLength(1);
  });

  it('does not sell a box per run or include delegated runs in a different room', () => {
    const hall = 'The contractor supplies Cat6 for the hall.';
    const den = 'Run four Cat6 lines in the den.';
    const result = run(
      hall + ' ' + den,
      [route('data', hall, 2, 'Hall'), route('data', den, 4, 'Den')],
      [{ ...item(data, 'L1', 'Den'), quantity: 4 }],
    );
    expect(result.get(data)).toMatchObject({ quantity: 1, priceCents: 3275 });
    expect(result.plan.openQuestions.join(' ')).toContain('4 data runs');
  });

  it('keeps independently contracted finishes when the other trade owns the pull', () => {
    const pull = 'The electrician will pull four Cat6 lines.';
    const rows = [{ ...route('data', pull, 4), status: 'others' as const }];
    const finish = 'Supply white jacks at both ends of the four Cat6 lines.';
    const approved = run(pull + ' ' + finish, rows);
    expect(approved.skus()).toEqual([jack]);
    expect(approved.plan.openQuestions.join(' ')).toContain('8 planned Cat 6 jack');
    expect(approved.proof[0].quote).toBe(finish);
    expect(approved.plan.labor).toEqual([]);
    expect(run(pull + ' ' + finish.replace('four', 'six'), rows).skus()).toEqual([]);
    expect(run(pull + ' ' + finish + ' We already have the jacks.', rows).skus()).toEqual([]);
    expect(run(pull + ' We might do jacks at both ends later.', rows).skus()).toEqual([]);
  });

  it('honors later changes, including an ownership note in a sentence with a private amount', () => {
    const link = 'Run a new HDMI cable through the media wall.';
    const declined = 'Install two brush plates. The client supplies both brush plates for $18.';
    const result = run(link + ' ' + declined, [route('display', link)], [item(plate, 'L1', 'Library')]);
    expect(result.skus()).toEqual([]);
    expect(result.proof).toEqual([]);
    const newWire = 'Run six Cat6 lines.';
    const stock = 'Include three boxes of Cat6.';
    const changed = run(newWire + ' ' + stock, [route('data', newWire, 6)]);
    expect(changed.get(data)?.quantity).toBe(3);
    const use = run(newWire + ' Bill by the foot.', [route('data', newWire, 6)], [item(data, 'D1')]);
    expect(use.skus()).toEqual([]);
    expect(use.plan.openQuestions.join(' ')).toContain('billing unit');
  });

  it('uses one priced parts allowance for a full install and preserves limits on partial or repair work', () => {
    const lines = () => [item('TV', 'L1', 'Dining Room'), item('Mount', 'L2', 'Dining Room')];
    const text = 'Install a television and a mounting bracket in the dining room.';
    const project = run(text + ' Set the parts price to $1.', [], lines());
    expect(project.get(parts)).toMatchObject({ priceCents: 3275, quantity: 1 });
    expect(project.proof.every((e) => !e.quote.includes('$'))).toBe(true);
    const combined = run(text, [], [...lines(), item(parts, 'D3'), item(parts, 'D4')]);
    expect(combined.skus().filter((s) => s === parts)).toHaveLength(1);
    expect(combined.proof).toHaveLength(3);
    for (const qualifier of [
      'Supply only.',
      'Equipment only.',
      'Repair only.',
      'Change order.',
      'No extra parts.',
      'Time and materials.',
    ])
      expect(run(text + ' ' + qualifier, [], lines()).get(parts)).toBeUndefined();
    expect(run(text, [], lines().slice(0, 1)).get(parts)).toBeUndefined();
  });

  it('distinguishes a system transfer from a separate multi-room installation in the same proposal', () => {
    const equipment = () => [item('Receiver', 'L1', 'Office'), item('Streamer', 'L2', 'Library')];
    const request = 'Take over the system. Connect the existing equipment.';
    expect(run(request, [], equipment()).get(parts)).toBeUndefined();
    const expansion = run('Install another source in the library. ' + request, [], equipment());
    expect(expansion.get(parts)?.quantity).toBe(1);
    const service = run('Install another source in the library. ' + request + ' Service call only.', [], equipment());
    expect(service.get(parts)).toBeUndefined();
  });
});
