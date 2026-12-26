import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { cleanTranscript, compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { accessPhoneHandoff } from '../../server/proposals/consultations/installation-access-evidence';
import { checkDependencies } from '../../server/proposals/consultations/estimate-dependencies';

const stock = ['AN-520-AP-I', 'AN-820-AP-I', 'AN-220-RT', 'AN-220-SW-R-16-POE'].map((sku): DraftLine => ({
  key: '',
  productId: sku,
  sku,
  source: 'pricelist',
  model: sku,
  name: sku.includes('-AP-') ? 'Wireless access point' : sku,
  manufacturer: 'Araknis',
  category: 'Networking',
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
}));
const feed = 'Only one here using the current cable.';
const retained = "We won't touch the remaining APs.";
const offer = 'Technician: We will provide and mount it and test the signal.';
const words = [
  'Technician: We are in the art studio.',
  'Homeowner: Can we put one of these disks on the line?',
  'Technician: You have an Araknis gateway and a PoE switch.',
  'We have power at the jack.',
  offer,
  'Homeowner: Please add it to our quote.',
  'Homeowner: The annex is not ready.',
  'Leave the annex for later.',
  "Don't include anything for that.",
  'The art studio should proceed.',
  'Technician: Good.',
  feed,
  retained,
];
const radio: Requirement = {
  role: 'ap',
  state: 'include',
  room: 'Art studio',
  model: '',
  quantity: 1,
  cites: [1, 2, 5, 6, 10, 12, 13],
  anchor: 'remaining APs',
};
const line: PrewireRoute = {
  room: 'Art studio ceiling',
  status: 'reuse',
  endpoint: 'ap',
  locations: 1,
  cablesPerLocation: 1,
  access: 'unknown',
  path: '',
  transition: false,
  cuts: false,
  evidence: feed,
};
const network: Requirement[] = [
  { ...radio, role: 'router', room: 'Equipment cupboard', state: 'existing', cites: [3], anchor: 'Araknis gateway' },
  { ...radio, role: 'switch', room: 'Equipment cupboard', state: 'existing', cites: [3], anchor: 'PoE switch' },
  { ...radio, role: 'dataWire', state: 'existing', cites: [1, 4, 12], anchor: 'current cable' },
  { ...radio, room: 'Other rooms', state: 'existing', quantity: null, cites: [12, 13], anchor: 'remaining APs' },
];
function draft(
  source = words,
  requirement: Partial<Requirement> = {},
  route: Partial<PrewireRoute> = {},
  catalog = stock,
  questions: string[] = [],
) {
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    rooms: [],
    lines: [],
    openQuestions: [...questions],
    assumptions: [],
    labor: [],
    finished: false,
    prewire: [{ ...line, ...route }],
  };
  const proof: { lineKey: string; quote: string }[] = [];
  const existing = network.map((r) =>
    r.role === 'dataWire' ? { ...r, cites: [1, 4, cleanTranscript(source.join('\n')).indexOf(feed) + 1] } : r,
  );
  compileDesign(plan, [{ ...radio, ...requirement }, ...existing], catalog, source.join('\n'), proof, []);
  return { plan, proof, products: plan.lines.map((p) => [p.room, p.sku, p.quantity, p.laborHoursPerUnit]) };
}

describe('separately confirmed indoor coverage', () => {
  it.each(['remaining APs', 'one of these disks'])(
    'uses the approved supply and installation, even if the first anchor is “%s”',
    (anchor) => {
      const { plan, proof, products } = draft(words, { anchor });
      expect(products).toEqual([['Art studio', 'AN-520-AP-I', 1, 0.5]]);
      expect(proof.map((e) => e.quote)).toEqual([offer]);
      expect(plan.prewire).toEqual([{ ...line, room: 'Art studio' }]);
      expect(plan.openQuestions.join(' ')).toContain('standard indoor access point');
    },
  );
  it('has identical evidence with an unrelated inquiry absent or a sensitive sentence filtered out', () => {
    const text = words.slice();
    text.splice(6, 3, 'Homeowner: Thank you.', 'Technician: Of course.', 'Homeowner: Good.');
    const expected = draft(text);
    expect(expected.products).toEqual(draft().products);
    text.splice(4, 0, 'Private note about an Araknis 820 and network password.');
    const result = draft(text);
    expect(result).toEqual(expected);
    expect(JSON.stringify(result)).not.toMatch(/820|password|private/i);
  });
  it('moves a separately deferred pathway to future scope while preserving mixed and current-work checks', () => {
    const source = words.slice();
    source.splice(
      6,
      1,
      'Installer: Is there conduit between the buildings?',
      'Can the contractor arrange access at both ends?',
    );
    source[8] = 'Homeowner: Leave the annex as a question for now.';
    const request = { cites: [1, 2, 5, 6, 11, 13, 14] };
    const future = 'Can the contractor check the conduit to the annex and provide access at both ends?';
    const mixed = 'Can we verify the pathway from the art studio to the annex and access at both ends?';
    const current = 'Do we have access to test the network?';
    const { plan, products } = draft(source, request, {}, stock, [future, mixed, current]);
    expect(products).toHaveLength(1);
    expect(plan.openQuestions).toEqual(expect.arrayContaining([mixed, current]));
    expect(plan.openQuestions).not.toContain(future);
    expect(plan.assumptions).toEqual([
      expect.stringMatching(/outside this proposal.*future connection.*access at both ends/i),
    ]);
    const pending = draft(words, {}, {}, stock, [future]).plan;
    expect(pending.openQuestions).toContain(future);
    expect(pending.assumptions).toEqual([]);
  });
  it.each([
    [1, 'Homeowner: Would an antenna help?'],
    [2, 'Technician: You may have an Araknis gateway and a PoE switch.'],
    [3, 'We might have power at the jack.'],
    [4, 'Technician: We will provide it if we have one.'],
    [4, 'Homeowner: I will provide it and mount it.'],
    [5, 'Technician: Please add it to our quote.'],
    [5, 'Homeowner: Please add it to our quote if the line checks out.'],
    [7, 'Leave the art studio for later.'],
    [9, 'The annex can go ahead.'],
    [9, 'The art studio can proceed if the landlord agrees.'],
    [11, 'Only two here using the current cable.'],
    [12, "We won't touch any of the APs."],
  ] as [number, string][])('requires a supported single-room order at turn %i (%s)', (i, text) => {
    const edited = words.slice();
    edited[i] = text;
    expect(draft(edited).products).toEqual([]);
  });
  it.each([
    'Customer: Scratch that.',
    'Homeowner: We will order it ourselves.',
    'Owner: Wait until next week.',
    'Owner: Skip the art studio.',
    'Owner: I changed my mind.',
    'Customer: Only if the other building is ready.',
    'Technician: We found a failed wire.',
    'Owner: Our electrician will supply the hardware.',
    'Customer: Leave it off.',
    'Customer: The wireless AP is mine.',
    'Customer: Please make it two.',
    'Customer: We will use our own unit.',
    'Homeowner: I have already bought one.',
    'Customer: No more installation.',
  ])('withdraws on later conflicting direction, even when uncited (%s)', (reply) => {
    expect(draft([...words, reply]).products).toEqual([]);
  });
  it('requires matching and countable existing cable proof and exactly one active catalog item', () => {
    for (const patch of [
      { quantity: null },
      { quantity: 2 },
      { anchor: 'unsupported input' },
      { model: 'AN-820-AP-I' },
      { room: 'Annex' },
      { cites: [1, 2, 5, 6, 12, 13] },
    ])
      expect(draft(words, patch).products).toEqual([]);
    for (const patch of [
      { status: 'unknown' as const },
      { room: 'Loft' },
      { locations: null },
      { provisional: true },
      { access: 'blocked' as const },
      { evidence: 'A different feed.' },
    ])
      expect(draft(words, {}, patch).products).toEqual([]);
    expect(draft(words, {}, {}, stock.slice(1)).products).toEqual([]);
    expect(draft(words, {}, {}, [...stock, stock[0]]).products).toEqual([]);
  });
});

describe('existing network safeguards', () => {
  const keep = [
    'Owner: That black device is our gateway.',
    'Installer: This switch provides PoE for the two radios.',
    'We will keep both devices in place.',
  ];
  function gaps(text: string[], routes = [line, { ...line, room: 'Loft' }]) {
    return checkDependencies(
      { summary: '', scope: '', lines: routes.map((r) => ({ ...stock[0], room: r.room })), prewire: routes },
      text.join('\n'),
    );
  }
  it('keeps gateway, switching and PoE review without looking for equipment the installer explicitly retained', () => {
    const checks = gaps(keep);
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ critical: true, searches: [] });
    expect(checks[0].question).toMatch(/gateway.*ports.*uplink.*PoE/i);
  });
  it.each(['Install a new router.', 'The switch is broken.', 'Replace that switch.'])(
    'does not clear outstanding equipment after %s',
    (change) => {
      expect(gaps([...keep, change]).some((g) => g.searches.length)).toBe(true);
    },
  );
});

describe('device-specific network handoff', () => {
  const promised =
    'Technician: We will supply and install it, set it up, then test your phone for coverage at your desk.';
  function handoff(quote = promised, extra = '', change: Partial<DraftLine> = {}, evidence = quote) {
    const { plan } = draft();
    const line = plan.lines[0];
    Object.assign(line, change);
    const script = words.slice();
    script[4] = quote;
    const messages: string[] = [];
    accessPhoneHandoff(
      plan,
      [{ room: line.room, line, role: 'ap', owned: !!line.clientSupplied, units: line.quantity, evidence }],
      [...script, extra].join('\n'),
      (heading, text) => messages.push(heading + ' ' + text),
    );
    return messages;
  }
  it('requires a priced install, a confirmed test location and a personal-device walkthrough', () => {
    expect(handoff()).toEqual([
      expect.stringMatching(/Testing and Handover.*existing network.*your phone at the desk\./),
    ]);
    expect(handoff(offer)).toEqual([]);
    expect(handoff(promised, '', { priceCents: 0 })).toEqual([]);
    expect(handoff(promised, '', { clientSupplied: true })).toEqual([]);
    expect(handoff(promised, '', { quantity: 2 })).toEqual([]);
    expect(handoff(promised, '', {}, 'A different quote')).toEqual([]);
    expect(handoff(promised.replace('your phone', 'our phone'))).toEqual([]);
    expect(handoff(promised.replace('set it up, ', ''))).toEqual([]);
    expect(handoff(promised.replace('at your desk', 'for now'))).toEqual([]);
    expect(handoff(promised.replace('set it up', 'set it up and enter the password'))).toEqual([]);
  });
  it.each([
    'Owner: Do not use my phone.',
    'Owner: Let’s skip that.',
    'Technician: Replace the old switch.',
    'Owner: My phone is unavailable.',
  ])('omits the promise after %s', (extra) => {
    expect(handoff(promised, extra)).toEqual([]);
  });
});
