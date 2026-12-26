import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { addInstallationMaterials, materialSkus } from '../../server/proposals/consultations/installation-materials';
import { networkWork } from '../../server/proposals/consultations/estimate-labor';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';
import { prewireAllowance, routeCableType } from '../../server/proposals/consultations/prewire';

const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
const stock = (sku: string, room = '', name = sku): DraftLine => ({
  sku,
  room,
  name,
  source: 'pricelist',
  key: 'p-' + sku,
  productId: 'p-' + sku,
  model: sku,
  manufacturer: 'Catalog',
  category: '',
  system: '',
  note: '',
  imageUrl: '',
  quantity: 1,
  priceCents: 7500,
  costCents: 4000,
  msrpCents: null,
  laborHoursPerUnit: 0.1,
  taxable: true,
});
const inventory = materialSkus.map((s) => stock(s));
type Reading = Parameters<typeof verifyPrewire>[0][number];
type Requirements = Parameters<typeof verifyPrewire>[4];

function row(room: string, evidence: string, overrides: Partial<Reading> = {}): Reading {
  return {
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
    ...overrides,
  };
}
function assess(text: string[], rows: Reading[], requirements: Requirements = [], items: DraftLine[] = []) {
  const questions = new Set<string>();
  const restricted = /[$@]/;
  const verified = verifyPrewire(rows, text, restricted, questions, requirements);
  const routes = completeRoutes(
    verified,
    text.map((s) => (restricted.test(s) ? '' : s)),
    questions,
  );
  const plan: DraftPlan = {
    prewire: routes,
    title: '',
    summary: '',
    scope: '',
    rooms: [...new Set(items.map((i) => i.room))],
    lines: [...items],
    assumptions: [],
    openQuestions: [],
    finished: false,
    labor: [],
  };
  const transcript = text.join(' ');
  const allowance = prewireAllowance(plan, history, transcript, networkWork(items).endpoints, (q) => questions.add(q));
  addInstallationMaterials(plan, inventory, transcript, []);
  return {
    verified,
    accepted: routes.filter((r) => r.status === 'new'),
    allowance,
    quantity: (sku: string) => plan.lines.find((l) => l.sku === sku)?.quantity ?? 0,
  };
}

describe('wall signal cabling', () => {
  const offer = "I'd do a fifteen-foot in-wall HDMI from the rack through to the display.";
  const text = [
    offer,
    'Will it go through the opening?',
    'Yes.',
    'We can fit a brush plate here.',
    'Do one on the display side too and cover both ends.',
    'Do that.',
  ];
  const plates = 'ZX-120817X';
  it.each(['display', 'other'] as const)('treats a %s label as one passage and two finishes', (endpoint) => {
    const link = row('Den', offer, { endpoint, cites: [1, 4, 5, 6] });
    const data = row('Den', 'Pull two Cat6 cables to the TV.', {
      endpoint: 'display',
      cablesPerLocation: 2,
      path: 'wall',
    });
    const result = assess([...text, data.evidence + ' Together on the same path.'], [link, data]);
    expect(result.allowance.runs).toBe(3);
    expect(result.accepted.map(routeCableType)).toEqual(['hdmi', 'data']);
    expect(result.quantity(plates)).toBe(2);
    expect(assess([...text, 'Skip the short HDMI lead for the streamer.'], [link]).allowance.runs).toBe(1);
  });
  it('keeps same-room video and network pulls even when the reader has no shared path key', () => {
    const link = row('Den', offer, { endpoint: 'display' });
    const data = row('Den', 'Pull two Cat6 cables to the TV.', { endpoint: 'display', cablesPerLocation: 2 });
    const script = [data.evidence, ...text];
    for (const rows of [
      [data, link],
      [link, data],
    ]) {
      const result = assess(script, rows);
      expect(result.allowance.runs).toBe(3);
      expect(result.verified.map(routeCableType).sort()).toEqual(['data', 'hdmi']);
      expect(result.accepted.map(routeCableType).sort()).toEqual(['data', 'hdmi']);
      const recap = row('Den', 'Pull one cable to the TV.', { endpoint: 'display' });
      const repeated = assess([...script, recap.evidence], [...rows, { ...link }, { ...data }, recap]);
      expect(repeated.verified.filter((v) => v.status === 'new')).toHaveLength(2);
      expect(repeated.allowance.runs).toBe(3);
      expect(assess([...script, 'Skip the in-wall HDMI.'], rows).allowance.runs).toBe(2);
    }
  });

  it.each(['Den', 'Bedroom'])('keeps the HDMI in the other room when %s is cancelled', (room) => {
    const links = ['Den', 'Bedroom'].map((name) =>
      row(name, 'Pull one in-wall HDMI cable to the ' + name.toLowerCase() + ' TV.', { endpoint: 'display' }),
    );
    const words = links.map((r) => r.evidence);
    for (const link of links) expect(assess([link.evidence], [link]).allowance.runs).toBe(1);
    expect(assess(words, links).allowance.runs).toBe(2);
    const tentative = row('Library', "I'd do one in-wall HDMI cable to the library TV.", { endpoint: 'display' });
    expect(assess([tentative.evidence, ...words], [tentative, ...links]).accepted.map((r) => r.room)).toEqual([
      'Den',
      'Bedroom',
    ]);
    const result = assess([...words, 'Cancel the in-wall HDMI in the ' + room.toLowerCase() + '.'], links);
    expect(result.accepted.map((r) => r.room)).toEqual(links.filter((r) => r.room !== room).map((r) => r.room));
    expect(result.allowance.runs).toBe(1);
    expect(assess([...words, 'Cancel both HDMI runs.'], links).allowance.runs).toBe(0);
  });

  it.each([
    'Skip the in-wall HDMI.',
    'We will run that HDMI later.',
    'The contractor will pull that HDMI.',
    'Cancel the HDMI for $95.',
    'No new wiring.',
    'Skip both the short and the in-wall HDMI.',
  ])('withholds the passage and both finishes after "%s"', (decision) => {
    const result = assess([...text, 'Let me check.', decision], [row('Den', offer, { endpoint: 'other' })]);
    expect(result.allowance.runs).toBe(0);
    expect(result.quantity(plates)).toBe(0);
  });
  it('requires local acceptance for that link and a valid passage, without counting repeated labels twice', () => {
    const link = row('Den', offer, { endpoint: 'other' });
    expect(assess(text, [link, { ...link, endpoint: 'display' }]).allowance.runs).toBe(1);
    expect(
      assess(['Do that.', offer, 'Mount a speaker?', 'Do that.'], [{ ...link, cites: [1, 2, 4] }]).allowance.runs,
    ).toBe(0);
    expect(assess(text.slice(0, -1), [link]).allowance.runs).toBe(0);
    expect(assess(text, [{ ...link, cites: [1, 200] }]).allowance.runs).toBe(0);
    for (const other of [
      "I'd do a short patch HDMI for the streaming box.",
      "I'd do an in-wall HDMI extender kit.",
      'We could do a twenty foot in-wall HDMI.',
      'We have a ten foot in-wall HDMI already.',
    ]) {
      expect(assess([other, ...text.slice(1)], [{ ...link, evidence: other }]).allowance.runs, other).toBe(0);
    }
  });
});

describe('accepted data outlet schedules', () => {
  const text = [
    'Two up in reception, one at each desk.',
    'Give the technician a jack in the lab.',
    'Yes, do those three.',
    "We're running new Cat6 to everything.",
    'The first desk is under the window and the second desk is on the far wall.',
    'Three data drops.',
    'Install a 24-port patch panel in the equipment room.',
    'Include short patch cords.',
    'Bring two boxes of Cat6.',
  ];
  const req = {
    role: 'dataWire',
    state: 'include',
    room: 'Reception',
    anchor: text[0],
    quantity: 2,
    cites: [1, 3, 4, 6],
  };
  const first = row('Reception – first desk', text[4], { cites: [1, 3, 4, 5, 6] });
  const second = { ...first, room: 'Reception – second desk' };
  const lab = row('Lab', text[1], { cites: [2, 3, 4, 6] });
  const split = [first, second, lab];
  const combined = [row('Reception - desks', text[0], { locations: 2, cites: [1, 3, 4, 6] }), lab];
  const devices = [
    stock('U7-PRO', 'Reception', 'UniFi U7 Pro'),
    stock('USW-24', 'Equipment Room', 'UniFi 24-port switch'),
  ];
  it.each([
    ['split', split],
    ['grouped', combined],
  ] as const)('keeps the agreed quantity, stock and terminations with %s locations', (_, rows) => {
    const before = structuredClone(rows);
    const result = assess(text, rows, [req], devices);
    expect(result.allowance.runs).toBe(4);
    expect(result.accepted.map((r) => r.locations)).toEqual([2, 1]);
    expect(result.accepted[0].evidence).toBe(text[0]);
    expect(result.quantity('NST-CAT6-1000-BLU')).toBe(2);
    expect(result.quantity('UACC-Rack-Panel-Patch-Blank-24')).toBe(1);
    expect(result.quantity('UACC-Cable-Patch-EL-0.15M-W-24')).toBe(1);
    expect(result.quantity('352-V2710/WH/25')).toBe(1);
    expect(rows).toEqual(before);
  });
  it('keeps the evidence, approval, tally, location and ownership checks for a split bank of outlets', () => {
    const result = (words: string[], rows = split, requirement = req) =>
      assess(words, rows, [requirement]).allowance.runs;
    for (const [at, replacement] of [
      [2, 'Maybe those three.'],
      [3, 'The builder will run new Cat6 to everything.'],
      [5, 'Four data drops.'],
    ] as const)
      expect(result(text.map((s, i) => (i === at ? replacement : s)))).toBe(0);
    for (const changed of [
      { ...second, cites: [3, 4, 5, 6] },
      { ...second, cites: [1, 3, 4, 5, 6, 999] },
      { ...second, status: 'others' as const },
      { ...second, room: first.room },
      { ...second, room: 'Upstairs second desk' },
      { ...second, locations: 2 },
      { ...second, evidence: 'A different desk.' },
      { ...second, room: 'Reception – desk $15' },
    ])
      expect(result(text, [first, changed, lab]), changed.room).toBe(0);
    const floor = 'Floor two has reception, one at each desk.';
    expect(result([floor, ...text.slice(1)], split, { ...req, anchor: floor })).toBe(0);
    expect(result(text, split, { ...req, state: 'exclude' })).toBe(0);
    expect(result(text, split, { ...req, quantity: 3 })).toBe(0);
    expect(result(text, split, { ...req, cites: [2, 3, 4, 6] })).toBe(0);
  });
  it.each([
    'No new wiring.',
    'Hold off on those three.',
    'Actually, make that two data drops.',
    'The electrician will run the data drops.',
    'Cancel the data drops for $100.',
  ])('does not reinstate a withdrawn schedule after "%s"', (tail) => {
    for (const rows of [split, combined]) {
      const result = assess([...text, tail], rows, [req]);
      expect(result.allowance.runs).toBe(0);
      expect(result.quantity('352-V2710/WH/25')).toBe(0);
    }
  });
  it.each([
    'Do not pull Cat6 to the desks.',
    'Skip both desk lines.',
    'Cancel the two in reception.',
    'Cancel the 2 in the reception.',
    'Do not wire the desks.',
    'Do not run Ethernet to the desks.',
    'The electrician will pull the desk cables.',
    'Omit the desk wiring.',
    'Do not pull Cat six to those desks.',
    'The first desk gets a cable, the second desk does not.',
    'We can’t wire both desks.',
  ])('preserves the lab and access point when the two desks are withdrawn with %s', (decision) => {
    for (const rows of [split, combined]) {
      const result = assess([...text, decision], rows, [req], devices);
      expect(result.accepted.map((r) => r.room)).toEqual(['Lab']);
      expect(result.allowance.runs).toBe(2);
      expect(result.allowance.basis).toContain('Reception 1 × 1');
    }
  });
  it.each([
    'The electrician has run the two desk wires.',
    'The first desk gets a cable, the second desk does not.',
    'We can’t get to both desks.',
    'The desk path is blocked.',
    'The builder has installed the desk cables.',
    'Both desk jacks are by others.',
    'Those desk wires were pulled already.',
  ])('refuses to replace contradictory member evidence with an earlier count for %s', (evidence) => {
    const script = text.map((s, i) => (i === 4 ? evidence : s));
    const rows = [{ ...first, evidence }, { ...second, evidence }, lab];
    const result = assess(script, rows, [req]);
    expect(result.accepted.filter((r) => r.room.startsWith('Reception'))).toEqual([]);
    expect(result.allowance.runs).toBe(0);
  });
  it('does not trust an affirmative snippet of a contradictory or delegated source', () => {
    const evidence = 'The first desk gets a cable';
    const script = text.map((s, i) => (i === 4 ? evidence + ', the second desk does not.' : s));
    const rows = [{ ...first, evidence }, { ...second, evidence }, lab];
    expect(assess(script, rows, [req]).allowance.runs).toBe(0);
  });
  it('does not erase unresolved access, cuts or transitions when combining desk outlets', () => {
    for (const change of [{ access: 'blocked' as const }, { cuts: true }, { transition: true }]) {
      const result = assess(text, [first, { ...second, ...change }, lab], [req]);
      expect(result.allowance.runs).toBe(0);
    }
  });
  it('limits an exception to the affected work and preserves other installer commitments', () => {
    for (const rows of [split, combined]) {
      expect(assess([...text, 'Skip the desk drops.'], rows, [req], devices).allowance.runs).toBe(2);
      expect(
        assess(
          [...text, 'Skip the desk drops and camera wiring.'],
          rows,
          [req],
          [...devices, stock('camera', 'Reception', 'IP Camera')],
        ).allowance.runs,
      ).toBe(2);
      expect(assess([...text, 'No new wiring.'], rows, [req], devices).allowance.runs).toBe(0);
      expect(assess([...text, 'No new wiring, skip the desk drops.'], rows, [req], devices).allowance.runs).toBe(0);
      expect(assess([...text, 'No speaker wiring.'], rows, [req]).allowance.runs).toBe(3);
    }
  });
});
