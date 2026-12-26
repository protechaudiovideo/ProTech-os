import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { quoteWithdrawalReason } from '../../server/proposals/consultations/quote-withdrawal';

const stock = ['AN-320-AP-I', 'AN-520-AP-I', 'AN-520-AP-O', 'AN-820-AP-I'].map(
  (sku): DraftLine => ({
    key: '',
    productId: sku,
    sku,
    source: 'pricelist',
    model: sku,
    name: sku + ' Wireless Access Point',
    manufacturer: 'Araknis Networks',
    category: 'Networking > Wireless Access Points',
    quantity: 1,
    room: '',
    system: '',
    note: '',
    costCents: 50,
    priceCents: 100,
    msrpCents: null,
    taxable: true,
    laborHoursPerUnit: 0.5,
    imageUrl: '',
  }),
);
function radio(room: string, cites: number[], extra: Partial<Requirement> = {}): Requirement {
  return { role: 'ap', state: 'include', room, quantity: 1, model: '', cites, ...extra };
}
function draft(text: string[], requirements: Requirement[], catalog = stock) {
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
    prewire: [],
  };
  const evidence: { lineKey: string; quote: string }[] = [];
  compileDesign(plan, requirements, catalog, text.join('\n'), evidence, []);
  return {
    lines: plan.lines.map((l) => [l.room, l.sku, l.quantity]),
    hours: plan.lines.reduce((sum, l) => sum + l.quantity * l.laborHoursPerUnit, 0),
    routes: plan.prewire,
    evidence,
  };
}
it('honors a definite spoken order for named radios in two rooms and rejects tentative alternatives', () => {
  const a = "We're going to supply and install one Araknis 820 indoor access point in the office and one Araknis 820 indoor access point in the library.";
  const inputs = [radio('Office',[1]),radio('Library',[1])];
  expect(draft([a],inputs).lines).toEqual([['Office','AN-820-AP-I',1],['Library','AN-820-AP-I',1]]);
  expect(draft([a.replace('supply', 'supply if approved')],inputs).lines).toEqual([]);
  expect(draft([a.replace('office','office or studio')],inputs).lines).toEqual([]);
  expect(draft([a.replace('and one Araknis 820','and one Araknis 520')],inputs).lines).toEqual([]);
});
const suggestion = "I'd do one Araknis 320 indoor access point in the library and another 320 in the study.";
const choice = 'Tech: Same 320 indoor if we include that room.';
const order = 'Client: All three, installed together.';
const model = 'Tech: Okay, three of those Araknis 320s.';
const areas = 'Library, study and music room.';
const standard = [suggestion, choice, order, model, areas];
const third = radio('Music room', [1, 2, 3, 4, 5], { anchor: 'Same 320 indoor' });

describe('confirmed radio groups', () => {
  it('prices each accepted indoor unit once, including a previously conditional extension', () => {
    const proposal = draft(standard, [radio('Library', [1, 3, 4, 5]), radio('Study', [1, 3, 4, 5]), third]);
    expect(proposal.lines).toEqual([
      ['Library', 'AN-320-AP-I', 1],
      ['Study', 'AN-320-AP-I', 1],
      ['Music room', 'AN-320-AP-I', 1],
    ]);
    expect(proposal.hours).toBe(1.5);
    expect(proposal.evidence.map((e) => e.quote)).toEqual([model, model, model]);
  });

  it('honors a smaller order without inventing work on an unused, tested cable', () => {
    const text = [
      suggestion,
      choice,
      'The third cable is already wired.',
      'Client: Leave the music room alone.',
      "Let's just do the other two.",
      'Two of those Araknis 320s.',
      'Library and study.',
      "I'll send a quote for the two installed.",
    ];
    const active = [radio('Library', [1, 5, 6, 7, 8]), radio('Study', [1, 5, 6, 7, 8])];
    const spare = radio('Music room', [3], { role: 'dataWire', state: 'existing' });
    const option = radio('Music room', [1, 2, 4, 6, 7], { state: 'optional' });
    const result = draft(text, [...active, spare, option]);
    expect(result.lines).toEqual([
      ['Library', 'AN-320-AP-I', 1],
      ['Study', 'AN-320-AP-I', 1],
    ]);
    expect(result.hours).toBe(1);
    expect(result.routes).toEqual([]);
    expect(draft(text, [radio('Music room', [1, 2, 5, 6, 7, 8])]).lines).toEqual([]);
  });

  it('accepts a verified series and location alias with a separate quote commitment', () => {
    const text = [
      suggestion.replaceAll('320', '820').replace('study', 'hallway'),
      'Okay, 2 of the Araknis 820s.',
      'Library and hall.',
      "We'll prepare an estimate for both installed.",
    ];
    expect(draft(text, [radio('Hallway', [1, 2, 3, 4])]).lines).toEqual([['Hallway', 'AN-820-AP-I', 1]]);
  });

  it.each([
    ['unselected', [suggestion, choice, 'Can you quote all three?', model, areas]],
    ['wrong count', [suggestion, choice, 'Do both.', model, areas]],
    ['different order', [suggestion, choice, order, model, 'Library, study and media room.']],
    ['duplicate names', [suggestion, choice, order, model, 'Music room, study and music room.']],
    ['wrong series', [suggestion, choice, order, model.replace('320', '520'), areas]],
    [
      'different series for one room',
      [suggestion.replace('another 320', 'another 520'), choice, order, model, areas],
    ],
    ['unsupported rating', [suggestion.replace('indoor', 'outdoor'), choice, order, model, areas]],
    ['customer-owned', [suggestion.replace('one', 'my'), choice, order, model, areas]],
    ['conditional on builder', [suggestion, 'Same 320 indoor if the builder agrees.', order, model, areas]],
    ['owned after agreement', [...standard, 'The owner will provide both Araknis 320s.']],
    ['uncited withdrawal', [...standard, 'Leave the music room alone.']],
    ['all radios withdrawn', [...standard, 'Cancel those 320s.']],
    ['specs only', ['The Araknis 320 indoor access point is popular.', choice, order, model, areas]],
  ] as [string, string[]][])('withholds a radio when the evidence is %s', (_, text) => {
    expect(draft(text, [third]).lines).toEqual([]);
  });

  it('requires a unique active candidate, one unit per room and adjacent model and location evidence', () => {
    for (const items of [stock.slice(1), [...stock, stock[0]]])
      expect(draft(standard, [third], items).lines).toEqual([]);
    expect(draft(standard, [{ ...third, quantity: 3 }]).lines).toEqual([]);
    expect(
      draft(
        [...standard.slice(0, 4), 'Next we checked cameras.', areas],
        [{ ...third, cites: [1, 2, 3, 4, 6] }],
      ).lines,
    ).toEqual([]);
    expect(
      draft(
        [...standard, "I'll send you a quote for the two installed."],
        [{ ...third, cites: [1, 2, 3, 4, 5, 6] }],
      ).lines,
    ).toEqual([]);
  });

  it.each([
    'Leave the music room TV alone.',
    "Don't leave the music room alone.",
    'Should we skip the music room?',
    'Skip the upstairs music room.',
  ])('keeps an approved room despite %s', (tail) => {
    expect(draft([...standard, tail], [third]).lines).toEqual([['Music room', 'AN-320-AP-I', 1]]);
  });
});

describe('clear no-quote decisions', () => {
  it.each([
    "[00:02:54] Client: Let's cancel the whole thing. Don’t write a quote for anything.",
    'Owner: Please do not draft an estimate for any of that.',
    "Let's cancel the whole thing, don't write a proposal for anything.",
    'Okay, no proposal at all.',
  ])('stops on %s and accepts a specific later instruction to restart', (decision) => {
    expect(quoteWithdrawalReason(decision)).toMatch(/withdrawn/i);
    expect(quoteWithdrawalReason(decision, "Don't write a new proposal.")).toMatch(/withdrawn/i);
    expect(quoteWithdrawalReason(decision, 'Owner: Go ahead and write the quote after all.')).toBeNull();
  });
  it.each([
    "Cancel the whole thing. Don't write a quote for anything in the study.",
    "Don't write a proposal for the speakers. Please quote the access points.",
    "Let's cancel the whole thing, don't write a proposal for anything upstairs.",
    'No proposal at all for the kitchen.',
    "Don't cancel the whole thing.",
    'If the owner moves, no quote at all.',
    "Don't write a quote for anything?",
    'Story: No proposal at all.',
  ])('does not treat %s as a whole-quote cancellation', (s) => expect(quoteWithdrawalReason(s)).toBeNull());
});
