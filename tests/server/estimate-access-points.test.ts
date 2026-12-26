import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, designSkus, type Requirement } from '../../server/proposals/consultations/design';

const stock = designSkus.map(
  (sku): DraftLine => ({
    key: '',
    productId: sku,
    sku,
    source: 'pricelist',
    model: sku,
    category: 'Equipment',
    name: /-AP-[IO]$/.test(sku) ? sku + ' Wireless Access Point' : sku,
    manufacturer: '',
    quantity: 1,
    room: '',
    system: '',
    note: '',
    priceCents: 100,
    costCents: 50,
    msrpCents: null,
    taxable: true,
    laborHoursPerUnit: 0.5,
    imageUrl: '',
  }),
);
function row(room: string, cites: number[], extra: Partial<Requirement> = {}): Requirement {
  return { role: 'ap', room, cites, state: 'include', quantity: 1, model: '', ...extra };
}
function design(text: string, rows: Requirement[], catalog = stock, prewire: DraftPlan['prewire'] = []) {
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    rooms: [],
    lines: [],
    openQuestions: [],
    assumptions: [],
    labor: [],
    finished: false,
    prewire,
  };
  const evidence: { lineKey: string; quote: string }[] = [];
  compileDesign(plan, rows, catalog, text, evidence, []);
  const units = plan.lines.filter((p) => p.system === 'Wi-Fi');
  return {
    plan,
    parts: units.map((p) => [p.room, p.sku, p.quantity]),
    decisions: units.map((p) => evidence.find((e) => e.lineKey === p.key)?.quote),
  };
}

describe('access point decisions', () => {
  it.each(['outdoor version of the Araknis 520', 'outdoor 520 on the covered terrace'])(
    'prices each approved series independently and keeps the final placement with either cited phrase (%s)',
    (anchor) => {
      const speech = [
        "I'd use an Araknis 520 indoor access point in the library.",
        'We could put another indoor 520 in the conservatory.',
        'The gym has concrete walls.',
        "I'd put a smaller Araknis unit here.",
        'The 320 indoor Wi-Fi 6.',
        'Yes, include the 320 in the gym on this estimate.',
        'This is the outdoor version of the Araknis 520.',
        'Take the indoor one in the conservatory off and put the outdoor 520 on the covered terrace instead.',
        "I don't want both.",
      ];
      const result = design(speech.join(' '), [
        row('Library', [1]),
        row('Gym', [3, 4, 5, 6], { anchor: '320 indoor Wi-Fi 6' }),
        row('Covered Terrace', [7, 8, 9], { role: 'outdoorAP', anchor }),
        row('Conservatory', [2, 8, 9], { state: 'exclude' }),
      ]);
      expect(result.parts).toEqual([
        ['Library', 'AN-520-AP-I', 1],
        ['Gym', 'AN-320-AP-I', 1],
        ['Covered Terrace', 'AN-520-AP-O', 1],
      ]);
      expect(result.decisions).toEqual([speech[0], speech[5], speech[7]]);
      expect(result.plan.lines.some((p) => /-SW-|-RT$/.test(p.sku))).toBe(false);
    },
  );

  it.each([
    ['Use an Araknis three twenty indoor access point in the studio.', 'AN-320-AP-I'],
    ['Install the 820 series indoor AP in the studio.', 'AN-820-AP-I'],
    ['Install an Araknis 530 indoor Wi-Fi 7 access point in the studio.', 'AN-530-AP-I'],
    ['Install AN-320-AP-I in the studio.', 'AN-320-AP-I'],
    ['For the studio, use an Araknis 320 indoor.', 'AN-320-AP-I'],
    ['Install an access point in the 320 square foot studio.', 'AN-520-AP-I'],
    ['Use the existing Araknis 220 switch. Install one access point in the studio.', 'AN-520-AP-I'],
  ])('resolves only an AP model, including in %s', (text, sku) => {
    expect(design(text, [row('Studio', [1, 2])]).parts).toEqual([['Studio', sku, 1]]);
  });

  it.each([
    'Araknis 320 indoor Wi-Fi 6.',
    'Maybe include an Araknis 320 indoor access point in the studio.',
    'Include an Araknis 320 indoor access point in the studio?',
    'Do not order the Araknis 320 indoor AP in the studio.',
    'The owner supplies the 320 indoor access point in the studio.',
    'Install a 320 or 520 indoor access point in the studio.',
    'Install the Araknis 999 indoor access point in the studio.',
    'Install the Araknis seven twenty indoor access point in the studio.',
    'Install the Araknis 320 indoor access point in the studio. It must be Wi-Fi seven.',
    'Install an Araknis 320 Wi-Fi 7 access point in the studio.',
    'Install an Araknis 320 indoor AP in the studio. Skip the 320 in the studio.',
    'Install an Araknis 320 indoor AP in the studio. Take the indoor one in the studio off.',
    'Use UniFi for the network. Add an Araknis 820 indoor AP in the studio.',
    'Install an AP in the studio. The 320 indoor Wi-Fi 6 is optional.',
  ])('does not silently substitute a standard model for %s', (text) => {
    expect(design(text, [row('Studio', [1, 2])]).parts).toEqual([]);
  });

  it.each([
    'At the studio we use an Araknis 320 indoor.',
    'In the studio, we use an Araknis 320 indoor access point.',
    'I use an Araknis 320 indoor in the studio.',
    'We usually install the Araknis 320 indoor in the studio.',
    'Use my Araknis 320 indoor in the studio.',
    'The owner will buy the Araknis 320 indoor for the studio.',
    'The 320 indoor is what we use in the studio.',
    'We need to check the Araknis 320 indoor in the studio.',
  ])('does not treat descriptions or work on owned equipment as orders (%s)', (speech) => {
    expect(design(speech, [row('Studio', [1])]).parts).toEqual([]);
  });

  it.each([
    'Cancel the 320.',
    'Actually, omit the three twenty.',
    'Take the AN-320-AP-I off.',
    'I don’t want the 320.',
    'The client will provide the 320.',
    'The customer is bringing the 320.',
    'The 320 is owner-provided.',
    'Omit the 320 at $400.',
    'The 320 will be supplied by the homeowner.',
    'I’ll buy the 320 myself.',
    'We already own the 320.',
    'I already paid for the 320.',
    'No new 320.',
    'Leave the 320 out of the price.',
    'They ordered the 320 yesterday.',
    'Cancel the 320, it costs $400.',
    'The owner will supply the Araknis 320 for the studio at a cost of $400.',
  ])('checks unquoted refusals and sourcing without exposing filtered words (%s)', (correction) => {
    const r = design('Use the Araknis 320 indoor in the studio. ' + correction, [row('Studio', [1])]);
    expect(r.parts).toEqual([]);
    expect(JSON.stringify(r)).not.toMatch(/\$400|it costs|at a cost of/);
  });

  it.each([
    'Cancel the 320 in the den.',
    'Cancel the 320 cable.',
    'Do not cancel the 320.',
    'Should we cancel the 320?',
    'The owner will provide the cable for the 320.',
    'The 320 in the den is supplied by the homeowner.',
    'The customer will buy the 820.',
  ])('does not cancel a confirmed unit from unrelated or uncertain evidence (%s)', (correction) => {
    const r = design('Use the Araknis 320 indoor in the studio. ' + correction, [row('Studio', [1])]);
    expect(r.parts).toEqual([['Studio', 'AN-320-AP-I', 1]]);
  });

  it('does not sell a customer-owned unit even when the model anchor is verified', () => {
    const r = design('Install my Araknis 320 indoor in the studio.', [
      row('Studio', [1], { anchor: 'Araknis 320' }),
    ]);
    expect(r.parts).toEqual([]);
    const split = design('This is my Araknis 320 indoor AP. Put it in the studio.', [
      row('Studio', [1, 2], { anchor: 'Araknis 320' }),
    ]);
    expect(split.parts).toEqual([]);
  });

  it('honors a later confirmed order and never uses redacted text to support a new purchase', () => {
    const renewed = 'Cancel the 320. Actually, include the Araknis 320 indoor in the studio.';
    expect(design(renewed, [row('Studio', [2])]).parts).toEqual([['Studio', 'AN-320-AP-I', 1]]);
    const withheld = 'Install the Araknis 320 indoor in the studio for $400.';
    expect(design(withheld, [row('Studio', [1])]).parts).toEqual([]);
  });

  it('preserves a counted recap across two confirmed locations, including spoken model numbers', () => {
    const t = 'One in the loft and one in the study. Two Araknis five twenty indoor APs, loft and study.';
    const result = design(t, [row('Loft', [1, 2]), row('Study', [1, 2])]);
    expect(result.parts).toEqual([
      ['Loft', 'AN-520-AP-I', 1],
      ['Study', 'AN-520-AP-I', 1],
    ]);
  });

  it('keeps a replacement order separate from an inventory and a declined additional location', () => {
    const t =
      'Araknis three twenty, indoor. Put the new one up. ' +
      'I don’t think we need another access point upstairs. Keep the hall, one replacement in the den.';
    const result = design(t, [row('Den', [1, 2, 3, 4]), row('Upstairs', [3], { state: 'exclude' })]);
    expect(result.parts).toEqual([['Den', 'AN-320-AP-I', 1]]);
    expect(result.decisions).toEqual(['Keep the hall, one replacement in the den.']);
  });

  it('requires an independent quantity and never uses a series number as the count', () => {
    const speech = 'Install an Araknis 320 indoor access point in the studio.';
    expect(design(speech, [row('Studio', [1], { quantity: 320 })]).parts).toEqual([]);
    expect(design(speech, [row('Studio', [1], { quantity: 3 })]).parts).toEqual([]);
    expect(design(speech, [row('Studio', [1], { quantity: null })]).parts).toEqual([]);
  });

  it('holds conflicting model selections for the same room', () => {
    const speech = 'Use a 320 indoor AP in the loft. Use an 820 indoor AP in the loft.';
    expect(design(speech, [row('Loft', [1, 2])]).parts).toEqual([]);
    expect(design(speech, [row('Loft', [1]), row('Loft', [2])]).parts).toEqual([]);
    expect(design(speech, [row('Loft', [1], { model: 'AN-520-AP-I' })]).parts).toEqual([]);
  });

  it('honors a model withdrawal even when the correction was omitted from the quoted evidence', () => {
    const speech = 'Add a 320 indoor AP in the studio. ';
    const request = [row('Studio', [1])];
    expect(design(speech + 'Do not include the 320 in the studio.', request).parts).toEqual([]);
    expect(design(speech + 'Skip the 520 in the studio.', request).parts).toEqual([['Studio', 'AN-320-AP-I', 1]]);
    expect(design(speech + 'Skip the 320 in the den.', request).parts).toEqual([['Studio', 'AN-320-AP-I', 1]]);
  });

  it('requires an affirmative placement in the named room for shorthand and rejects unsupported ratings', () => {
    const r = row('Upper Deck', [1, 2], { role: 'outdoorAP' });
    const speech = 'This is the outdoor version of the Araknis 520. ';
    for (const change of [
      'Put the outdoor 520 on the porch.',
      'Maybe put the outdoor 520 on the upper deck.',
      'Put the outdoor 320 on the upper deck.',
      'We have an outdoor 520 on the upper deck.',
    ]) {
      expect(design(speech + change, [r]).parts).toEqual([]);
    }
    expect(design('Install the 820 outdoor access point on the upper deck.', [r]).parts).toEqual([]);
    expect(design('Install AN-520-AP-I on the upper deck.', [{ ...r, model: 'AN-520-AP-I' }]).parts).toEqual([]);
  });

  it('enforces uncited reversals without dropping the replacement or the unrelated room', () => {
    const t =
      'Use a 520 indoor AP in the study. Install an indoor access point in the den. ' +
      'Take the indoor one in the den off and put the outdoor Araknis 520 on the terrace instead.';
    expect(
      design(t, [row('Study', [1]), row('Den', [2]), row('Terrace', [3], { role: 'outdoorAP' })]).parts,
    ).toEqual([
      ['Study', 'AN-520-AP-I', 1],
      ['Terrace', 'AN-520-AP-O', 1],
    ]);
  });

  it('keeps the confirmed model out of the estimate if active stock is missing or ambiguous', () => {
    const sku = 'AN-320-AP-I';
    for (const catalog of [stock.filter((l) => l.sku !== sku), [...stock, stock.find((l) => l.sku === sku)!]]) {
      const r = design('Install the Araknis 320 indoor AP in the studio.', [row('Studio', [1])], catalog);
      expect(r.parts).toEqual([]);
      expect(r.plan.openQuestions.join(' ')).toMatch(/catalog|match the requested/i);
    }
  });
});

describe('declined wiring', () => {
  it('does not create a reuse route or override a confirmed AP pull from a declined desk wire with mixed citations', () => {
    const speech =
      'We discussed running a wire along the baseboard to the desk. Do not do that. ' +
      'Install one access point in the studio.';
    for (const room of ['Studio', 'Studio Desk']) {
      const r = design(
        speech,
        [
          row(room, [1, 2, 3], {
            state: 'exclude',
            role: 'dataWire',
            anchor: 'running a wire along the baseboard',
          }),
          row('Studio', [3]),
        ],
        stock,
        [
          {
            room: 'Studio',
            endpoint: 'ap',
            status: 'new',
            locations: 1,
            cablesPerLocation: 1,
            access: 'open',
            path: '',
            cuts: false,
            transition: false,
            evidence: 'Pull cable to the studio access point.',
          },
        ],
      );
      expect(r.plan.prewire).toMatchObject([{ room: 'Studio', endpoint: 'ap', status: 'new' }]);
    }
  });

  it('still holds a conflicting new AP cable when the customer declines that pull', () => {
    const r = design(
      'Do not run any new cables for the study access point.',
      [row('Study', [1], { state: 'exclude', role: 'dataWire' })],
      stock,
      [
        {
          room: 'Study',
          endpoint: 'ap',
          status: 'new',
          locations: 1,
          cablesPerLocation: 1,
          access: 'open',
          path: '',
          cuts: false,
          transition: false,
          evidence: 'Pull cable to the study access point.',
        },
      ],
    );
    expect(r.plan.prewire?.some((p) => p.status === 'new')).toBe(false);
    expect(r.plan.lines.some((p) => /CAT6/.test(p.sku))).toBe(false);
  });
});
