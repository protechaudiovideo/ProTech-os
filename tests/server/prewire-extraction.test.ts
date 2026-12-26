import { expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import type { PrewireRoute } from '@shared/schema/consultations';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';
import { plannedRoutes, routeCableType } from '../../server/proposals/consultations/prewire';
import { verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const route: PrewireRoute = {
  room: 'Loft',
  endpoint: 'ap',
  status: 'new',
  locations: 2,
  cablesPerLocation: 2,
  access: 'attic',
  path: 'A',
  cuts: false,
  transition: false,
  evidence: 'Pull two cables to each of two access points together through the attic.',
};

it('keeps mixed ownership separate, honors counts per endpoint and flags repeats', () => {
  const reuse = {
    ...route,
    status: 'reuse' as const,
    cablesPerLocation: null,
    access: 'unknown' as const,
    path: '',
    evidence: 'Reuse existing wiring for two access points.',
  };
  const other = { ...reuse, status: 'others' as const, evidence: 'The electrician will wire two access points.' };
  const questions = new Set<string>();
  const routes = [route, reuse, other];
  const transcript = routes.map((r) => r.evidence);
  expect(verifyPrewire(routes, transcript, /@/, questions)).toEqual(routes);
  expect(questions.size).toBe(0);
  expect(verifyPrewire([...routes, route], transcript, /@/, questions)).toEqual(routes);
  expect(questions.size).toBe(1);
});

it('does not accept unsupported counts, cuts, shared paths or access', () => {
  const evidence = 'Pull cable from floor 2 through the existing wall.';
  const questions = new Set<string>();
  expect(
    verifyPrewire([{ ...route, evidence, cuts: true, transition: true }], [evidence], /@/, questions),
  ).toMatchObject([
    { locations: null, cablesPerLocation: null, access: 'unknown', cuts: false, transition: false, path: '' },
  ]);
  expect(questions.size).toBe(1);
});

it.each([
  ['Library ceiling – 14/2 speaker wire', 'speaker', 'library', 'speaker'],
  ['Garage – 22/2 contact wire', 'other', 'garage', 'alarm'],
  ['Studio - Cat6 data cable', 'data', 'studio', 'data'],
] as const)('separates a wiring legend from the actual location in %s', (room, endpoint, place, family) => {
  const evidence = 'Pull one wire to the ' + place + '.';
  const input = {
    ...route,
    endpoint,
    room,
    evidence,
    locations: 1,
    cablesPerLocation: 1,
    path: '',
  };
  const read = (end: string) =>
    verifyPrewire([input], [evidence, 'The ceiling is open.', 'The panel is nearby.', end], /@/, new Set())[0];
  const actual = read('We can expand later without having to pull more wire or cable.');
  expect(actual).toMatchObject({
    room,
    status: 'new',
    locations: 1,
    cablesPerLocation: 1,
  });
  expect(routeCableType(actual)).toBe(family);
  expect(read('Cancel the wire in the ' + place + '.').status).toBe('unknown');
  expect(read('Do the wiring in the ' + place + ' later.').status).toBe('unknown');
  expect(read('The electrician will pull the cable in the ' + place + '.').status).toBe('unknown');
  expect(read('No new wiring.').status).toBe('unknown');
});

it.each(['speaker', 'other'] as const)(
  'keeps two powered-sub signal paths independent of the passive speaker count for %s',
  (endpoint) => {
    const evidence = 'We can get a separate line to each one back to the receiver.';
    const pair = 'Those two subs have their own power.';
    const sub = {
      ...route,
      endpoint,
      room: 'Theater',
      evidence,
      locations: 2,
      cablesPerLocation: 1,
      path: '',
    };
    const passive = {
      ...sub,
      endpoint: 'speaker' as const,
      evidence: 'Five speakers around the seating.',
      locations: 5,
      cablesPerLocation: null,
    };
    const prewire = verifyPrewire([sub, passive], [evidence, 'Do that.', pair, passive.evidence], /@/, new Set());
    expect(prewire).toMatchObject([
      {
        endpoint: 'other',
        status: 'new',
        locations: 2,
        cablesPerLocation: 1,
        provisional: true,
      },
      { endpoint: 'speaker', status: 'unknown' },
    ]);
    const plan = {
      prewire,
      title: '',
      scope: '',
      summary: '',
      assumptions: [],
      labor: [],
      rooms: [],
      openQuestions: [],
      finished: false,
      lines: [
        {
          key: '1',
          source: 'pricelist' as const,
          productId: 'p',
          sku: 'c',
          name: 'In-wall speaker',
          model: 'C',
          manufacturer: '',
          category: 'Speakers',
          room: 'Theater',
          quantity: 5,
          system: '',
          note: '',
          imageUrl: '',
          costCents: 100,
          priceCents: 200,
          msrpCents: null,
          taxable: true,
          laborHoursPerUnit: 1,
        },
      ],
    };
    const paths = plannedRoutes(plan, 'New build. We are doing all the low voltage.', [], () => {}).filter(
      (r) => r.status === 'new',
    );
    expect(paths.map((r) => [routeCableType(r), r.locations])).toEqual([
      ['other', 2],
      ['speaker', 5],
    ]);
    for (const t of [
      [evidence, 'Maybe.', pair],
      [evidence, 'We will run the display wiring.', pair],
      [evidence, 'Do that.', 'A sub is optional.'],
      [evidence, 'Do that.', pair, 'Skip those lines.'],
      [evidence, 'Do that.', pair, 'Actually, no subs.'],
      [evidence, 'Do that.', 'Could we add two subs?'],
    ])
      expect(verifyPrewire([sub], t, /@/, new Set())[0].status).toBe('unknown');
  },
);

it('isolates the new part of a mixed pull and does not confuse per-location cable counts with endpoint counts', () => {
  const mixed = 'Reuse existing wiring for two and run three new cables.';
  const incorrect = 'Pull two cables to each of four access points together through the attic.';
  const questions = new Set<string>();
  expect(
    verifyPrewire([{ ...route, evidence: mixed, locations: 3, cablesPerLocation: null }], [mixed], /@/, questions),
  ).toMatchObject([{ status: 'new', locations: 3 }]);
  expect(verifyPrewire([{ ...route, evidence: incorrect }], [incorrect], /@/, questions)).toMatchObject([
    { locations: null, cablesPerLocation: 2 },
  ]);
});

it.each([
  ['Install two wireless access points.', 'Install two wireless access points.'],
  ['Do not pull two new cables.', 'pull two new cables'],
  ['The electrician will pull two new cables.', 'pull two new cables'],
  ['Install two access points.', 'Install two access points.'],
  ['The client requested no new wiring.', 'Pull two new cables.'],
  ['Pull two new cables.', 'Pull two new cables from private@example.com.'],
])('holds unsupported work in %s', (sentence, evidence) => {
  const questions = new Set<string>();
  const result = verifyPrewire([{ ...route, evidence }], [sentence], /@/, questions);
  expect(result[0].status).toBe('unknown');
  expect(JSON.stringify(result)).not.toContain('@');
  expect(questions.size).toBe(1);
});

it('extracts routes on the existing metered pass and keeps them during equipment corrections', async () => {
  const hardware = {
    id: 'p1',
    name: 'Wireless access point',
    model: 'AP',
    category: 'Networking',
    manufacturer: 'Test',
    sku: 'AP',
    priceCents: 10000,
    costCents: 5000,
    labor: 0.5,
    pricingStatus: 'verified',
    active: true,
    discontinued: false,
    unit: 'ea',
    taxable: true,
    supplier: '',
    image: '',
  };
  const output = {
    title: 'Network',
    summary: 'Wireless coverage',
    scope: 'Loft wiring',
    assumptions: [],
    questions: [],
    items: [
      {
        productId: 'p1',
        room: 'Loft',
        system: 'Network',
        quantity: 2,
        basis: 'requested',
        citations: [route.evidence],
        reason: '',
      },
    ],
    prewire: [route],
  };
  const fetch = vi.fn(async (_url: string, _req?: RequestInit) =>
    Response.json({
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(output) }] }],
      usage: { input_tokens: 10, output_tokens: 10 },
    }),
  );
  const opts = {
    db: { execute: async () => ({ rows: [hardware] }) } as unknown as Db,
    apiKey: 'fake',
    signal: AbortSignal.timeout(5000),
    rulesText: '',
    transcript: route.evidence,
    fetch,
    onUsage: vi.fn(async () => {}),
  };
  const previous = await estimateAI(opts);
  expect(previous.plan.prewire).toEqual([route]);
  expect(opts.onUsage).toHaveBeenCalledTimes(1);
  const payload = JSON.parse(String(fetch.mock.calls[0][1]?.body));
  expect(payload.text.format.schema.required).toContain('prewire');
  expect(payload.text.format.schema.properties.prewire.items.required.sort()).toEqual(
    [...Object.keys(route), 'cites'].sort(),
  );
  output.items = [];
  output.prewire = [];
  const correction = await estimateAI(opts, { previous, products: [{ ...hardware, preferredFor: [] }], feedback: [] });
  expect(correction.plan.prewire).toEqual([route]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('holds separate pulls instead of pricing a bundle', () => {
  const q = 'Pull two cables to each of two access points on different routes.';
  const [r] = verifyPrewire([{ ...route, evidence: q }], [q], /@/, new Set());
  expect(r.status).toBe('unknown');
});

it.each([
  ['Run six new drops.', 6, 1],
  ['Pull two Cat6 cables to the TV.', 1, 2],
  ['Pull two cables to each of four access points.', 4, 2],
  ['Run three cables.', null, null],
  ['Pull 600 feet of Cat6.', null, null],
  ['Pull two or three new drops.', null, null],
])('recovers only unambiguous routing counts from %s', (evidence, locations, cablesPerLocation) => {
  const [r] = verifyPrewire(
    [{ ...route, evidence, locations: null, cablesPerLocation: null }],
    [evidence],
    /@/,
    new Set(),
  );
  expect(r).toMatchObject({ locations, cablesPerLocation });
});

it('retains evidence-backed totals and never doubles a pull across overlapping extracts', () => {
  const evidence = 'Run six new drops.';
  const r = { ...route, locations: 6, cablesPerLocation: 1, evidence };
  const checked = verifyPrewire([r, { ...r, room: 'Hall' }], [evidence], /@/, new Set());
  expect(checked).toMatchObject([{ locations: 6, cablesPerLocation: 1 }]);
});

it.each(['Could you run two drops?', 'We might pull two cables to the TV.', 'The electrician will run two drops.'])(
  'holds unconfirmed ownership in %s',
  (evidence) => {
    expect(verifyPrewire([{ ...route, evidence }], [evidence], /@/, new Set())[0].status).toBe('unknown');
  },
);

it('holds an earlier route after cancellation and does not inherit responsibility from the electrician', () => {
  const first = 'Run six new drops.';
  const mixed = 'The electrician will pull two cables and run six new drops.';
  for (const transcript of [[first, 'Actually, no new drops.'], [mixed]]) {
    const r = { ...route, locations: 6, cablesPerLocation: 1, evidence: transcript[0] };
    expect(verifyPrewire([r], transcript, /@/, new Set())[0].status).toBe('unknown');
  }
});
