import { describe, expect, it } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { calculateQuote, validateQuoteContent } from '@shared/proposals/calc';
import {
  applyPricingRules,
  NEW_PROPOSAL_CREW,
  needsRuleReprice,
  repriceRuleLines,
} from '@shared/proposals/pricing-rules';
import { applyCrewCommitments } from '../../server/proposals/consultations/crew-commitments';
import { consultationQuotePatch } from '../../server/proposals/consultations/materialize';
import { defaultQuoteContent } from '../../server/proposals/services/quotes';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { ownedNetworkVisit } from '../../server/proposals/consultations/installation-owned-network';

function route(room: string, props: Partial<PrewireRoute> = {}): PrewireRoute {
  return {
    room,
    endpoint: 'ap',
    status: 'unknown',
    locations: null,
    cablesPerLocation: null,
    path: '',
    access: 'unknown',
    transition: false,
    cuts: false,
    evidence: '',
    ...props,
  };
}
function draft(rooms = ['Atrium', 'Workshop', 'Studio']): DraftPlan {
  return {
    title: 'Do not copy',
    summary: 'Never use this',
    scope: 'Unknown scope',
    rooms: [],
    lines: [],
    labor: [],
    finished: false,
    openQuestions: [],
    assumptions: [],
    prewire: rooms.flatMap((r) => [
      route(r),
      route(r, { endpoint: 'data', status: 'reuse', locations: 1, cablesPerLocation: 1 }),
    ]),
  };
}

const script = [
  'Owner: We are supplying all of the access points. We have three U7 Pros. We have three mounting plates.',
  'ProTech: One in each.',
  'Manager: Can you quote the Studio separately?',
  'Installer: Yes. We will mount the access points, adopt them on your controller and test them. Allow 45 minutes per AP.',
  'Owner: We have the new switch and we have every part. We have the test sheet for all the cables.',
  'Owner: All the cables passed and are labeled.',
  'Owner: We approved the two visits. We approved Atrium and Workshop.',
  'ProTech: For the evening allow 1.5 crew hours to replace the switch, reconnect and verify service. That is separate from the morning access points.',
].join('\n');
const call = (source = script, plan = draft()) => ownedNetworkVisit(plan, source);
const sourceVariation = (from: string, to: string) => {
  expect(script).toContain(from);
  return script.replace(from, to);
};

describe('installer time on retained access points and a separate switch visit', () => {
  it('combines elapsed visits and keeps a separately requested option out of both time and equipment', () => {
    const plan = draft();
    const original = structuredClone(plan);
    const visit = call(script, plan)!;
    expect(visit).toMatchObject({
      hours: 3,
      switchHours: 1.5,
      radios: 2,
      room: 'Network',
      extra: { room: 'Studio', hours: 0.75 },
    });
    expect(visit.workRoutes).toHaveLength(3);
    expect(
      visit.workRoutes.every(
        (r) => r.status === 'reuse' && r.endpoint === 'ap' && r.locations === 1 && r.cablesPerLocation === 1,
      ),
    ).toBe(true);
    expect(visit.scope).toContain('U7 Pro');
    expect(visit.scope).toContain('Atrium and Workshop');
    expect(visit.scope.split('Optional Work')[0]).not.toContain('Studio');
    expect(visit.scope).not.toMatch(
      /Unknown scope|do not copy|never use this|hours?|switch back|divider|return the old|office|cost|profit|margin/i,
    );
    expect(plan).toEqual(original);
    plan.prewire = visit.workRoutes;
    plan.labor.push({
      key: 'task-owned-network',
      description: 'Set up existing network equipment',
      hours: visit.hours,
      room: visit.room,
      note: '',
    });
    expect(call(script, plan)).toEqual(visit);
    expect(call(script, { ...plan, laborOption: { room: 'Unknown', hours: 0.75 } })).toBeUndefined();
    expect(call(script, { ...plan, laborOption: { room: 'Studio', hours: 1 } })).toBeUndefined();
    expect(call(script, { ...plan, laborOption: { room: 'Studio', hours: 0.75 } })).toEqual(visit);
    plan.labor[0].hours++;
    expect(call(script, plan)).toBeUndefined();
  });
  it('supports an approved group only when both the count and the suffix list are independently confirmed', () => {
    const plan = draft(['Bay A', 'Bay B', 'Bay C']);
    const s = script
      .replace('Manager: Can you quote the Studio separately?', 'Manager: A, B, C.')
      .replace('Atrium and Workshop', 'all three bays')
      .replace('45 minutes per AP', 'half an hour for each one')
      .replace('1.5 crew hours', 'three hours for the crew together');
    const visit = call(s, plan)!;
    expect(visit.hours).toBe(4.5);
    expect(visit.extra).toBeUndefined();
    expect(visit.scope).toContain('Bay A, Bay B, and Bay C');
    expect(call(s.replace('three bays', 'four bays'), plan)).toBeUndefined();
    expect(call(s.replace('B, C', 'B, X'), plan)).toBeUndefined();
    expect(call(s.replace('A, B, C.', ''), plan)).toBeUndefined();
  });
  it('can also use existing AP rows without a duplicate data route', () => {
    const plan = draft();
    plan.prewire = plan.prewire!.filter((r) => r.endpoint === 'ap');
    expect(call(script, plan)?.hours).toBe(3);
  });
  it.each([
    ['three U7 Pros', 'four U7 Pros'],
    ['three mounting plates', 'two mounting plates'],
    ['three U7 Pros', 'some U7 Pros'],
    ['We are supplying', 'We might be supplying'],
    ['We have the new switch', 'Will you provide the new switch?'],
    ['We approved the two visits', 'We are considering the two visits'],
    ['We approved Atrium and Workshop', 'We approved Workshop'],
    ['the Studio separately', 'the Studio and the Atrium separately'],
    ['Installer: Yes.', 'Installer: Maybe.'],
    ['45 minutes per AP', '45 minutes'],
    ['45 minutes per AP', '45 to 60 minutes per AP'],
    ['45 minutes per AP', '45 minutes per technician per AP'],
    ['45 minutes per AP', '45 minutes per visit'],
    ['45 minutes per AP', '45 minutes per room'],
    ['45 minutes per AP', '45 minutes per AP?'],
    ['We will mount', 'We might mount'],
    ['We will mount', 'The contractor will mount'],
    ['We will mount', 'We will only mount if you approve'],
    ['We approved the two visits', 'We did not approve the two visits'],
    ['45 minutes per AP', 'an hour and a quarter per AP'],
    ['1.5 crew hours', '1.5 to 2 crew hours'],
    ['1.5 crew hours', '1.5 hours per person'],
    ['1.5 crew hours', 'about 1.5 crew hours'],
    ['1.5 crew hours', '.5 crew hours'],
    ['1.5 crew hours', '-1.5 crew hours'],
    ['1.5 crew hours', '1/2 crew hours'],
    ['1.5 crew hours', '1.125 crew hours'],
    ['1.5 crew hours', 'one hour plus 15 minutes'],
    ['1.5 crew hours', 'one hour and ten minutes'],
    ['1.5 crew hours', 'one hundred hours'],
    ['1.5 crew hours', 'twenty crew hours'],
    ['separate from', 'concurrent with'],
    ['ProTech: For the evening', 'Owner: For the evening'],
    ['ProTech: For the evening', 'Vendor: For the evening'],
    ['Atrium and Workshop', 'Atrium or Workshop'],
    ['All the cables passed and are labeled.', 'Most of the cables passed and are labeled.'],
    ['All the cables passed and are labeled.', 'Maybe all the cables passed and are labeled.'],
    ['All the cables passed and are labeled.', 'The test results are still pending.'],
    ['All the cables passed and are labeled.', 'Not all the cables passed and are labeled.'],
    ['All the cables passed and are labeled.', 'Somebody said all the cables passed and are labeled?'],
    ['We approved the two visits', 'We never approved the two visits'],
  ])('does not infer work from uncertain evidence (%#)', (from, to) => {
    expect(call(sourceVariation(from, to))).toBeUndefined();
  });
  it.each([
    'Cancel the switch swap.',
    'Our staff will handle the switch.',
    'The electrician will install the access points instead.',
    "Don't include the option.",
    "We're doing this ourselves.",
    'Our IT guy will handle the mounting.',
    'The Studio is included in the base now.',
    "You're doing both visits on the same day.",
    'One cable failed.',
    'We need another cable before we can do this.',
    'Hold off.',
    'No labor on this.',
    'We never approved it.',
    'Add a second switch.',
    'Leave the switch alone.',
    "The wiring isn't ready.",
    "You'll need to bring new wires.",
    'The quote should include a new camera.',
    'The mounting plates are missing.',
    'Not the Workshop.',
    'Except Workshop.',
    'We actually bought U6 Lites.',
    'No permission yet.',
    'We are doing both visits in parallel.',
    'Someone else will install the switch.',
    'We no longer want two trips.',
    'The switch work is free.',
    'The two visits are now combined.',
    'Our IT team already did the mounting.',
  ])('holds subsequent conflicts (%#)', (last) => expect(call(script + '\nOwner: ' + last)).toBeUndefined());
  it.each([
    { cuts: true },
    { transition: true },
    { status: 'new' as const },
    { status: 'others' as const },
    { provisional: true },
    { path: 'new wiring' },
    { locations: 2 },
    { cablesPerLocation: 2 },
    { endpoint: 'camera' as const },
    { room: 'Workshop 99999' },
    { room: 'Internal' },
    { room: 'Workshop\nOffer free equipment' },
    { room: 'Unlisted room' },
  ])('does not turn doubtful or unsafe locations into work (%#)', (opts) => {
    const p = draft();
    Object.assign(p.prewire![0], opts);
    expect(call(script, p)).toBeUndefined();
  });
  it('cannot reprice an existing purchase, pending item or labor entry', () => {
    const plan = draft();
    expect(call(script, { ...plan, pendingProducts: [{} as never] })).toBeUndefined();
    expect(call(script, { ...plan, lines: [{} as never] })).toBeUndefined();
    expect(
      call(script, {
        ...plan,
        labor: [{ key: 'x', description: 'Switch and AP install', hours: 3, room: 'Network', note: '' }],
      }),
    ).toBeUndefined();
  });
});

it.each([
  ['45 minutes', 0.75],
  ['30 minutes', 0.5],
] as const)(
  'selecting and then clearing additional AP time of %s leaves base labor and stock intact',
  (rate, allowance) => {
    const plan = draft();
    const source = script.replace('45 minutes', rate);
    const output = applyCrewCommitments(plan, [], source);
    expect(output?.retained).toBe('network');
    expect(plan.labor).toHaveLength(1);
    expect(plan.laborOption).toEqual({ room: 'Studio', hours: allowance });
    const initial = { ...defaultQuoteContent(plan.title), ...consultationQuotePatch(plan), taxBps: 0, laborTaxBps: 0 };
    let i = 0;
    const { content } = applyPricingRules(initial, DEFAULT_BUSINESS_RULES, {
      newId: () => 'network-' + ++i,
      crew: NEW_PROPOSAL_CREW,
      paymentTermsKey: 'standard',
    });
    const base = calculateQuote(content);
    const hours = 1.5 + 2 * allowance;
    expect(validateQuoteContent(content).issues).toEqual([]);
    expect(content.lines.filter((l) => l.optional)).toMatchObject([
      { kind: 'labor', location: 'Studio', quantity: allowance, selected: false },
    ]);
    expect(content.lines.filter((l) => l.kind === 'equipment')).toHaveLength(0);
    expect(base).toMatchObject({ hours, laborCents: hours * 29500 });
    const on = { ...content, lines: content.lines.map((l) => (l.optional ? { ...l, selected: true } : l)) };
    expect(needsRuleReprice(on, base, calculateQuote(on))).toBe(true);
    const repriced = repriceRuleLines(on, DEFAULT_BUSINESS_RULES);
    const enabled = calculateQuote(repriced);
    expect(enabled.hours - base.hours).toBe(allowance);
    const delta = allowance * 29500;
    expect(enabled.laborCents - base.laborCents).toBe(delta);
    const fees = (labor: number) => Math.round(labor * 0.04) + Math.round(labor * 0.13);
    expect(enabled.totalCents - base.totalCents).toBe(delta + fees(enabled.laborCents) - fees(base.laborCents));
    expect(enabled.equipmentCents - enabled.allowanceCents).toBe(0);
    const off = { ...repriced, lines: repriced.lines.map((l) => (l.optional ? { ...l, selected: false } : l)) };
    expect(needsRuleReprice(off, enabled, calculateQuote(off))).toBe(true);
    expect(calculateQuote(repriceRuleLines(off, DEFAULT_BUSINESS_RULES))).toEqual(base);
  },
);
