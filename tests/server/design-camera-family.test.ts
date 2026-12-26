import { describe, it, expect } from 'vitest';
import type { DraftPlan, DraftLine } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';

const camera = 'UVC-G6-Pro-Turret';
const regular = 'UVC-G6-Turret-W';
const black = 'UACC-Camera-JB-B';
const white = 'UACC-Camera-JB-W';
const stock = [camera, regular, black, white].map(
  (sku, i): DraftLine => ({
    key: '',
    source: 'pricelist',
    productId: 'part-' + i,
    sku,
    model: sku === camera ? 'G6 Pro Turret' : sku,
    name: i < 2 ? 'UniFi ' + (i ? 'G6 Turret' : 'G6 Pro Turret') : 'UniFi Camera Junction Box',
    manufacturer: 'UniFi',
    quantity: 1,
    priceCents: 10000 + i,
    costCents: 0,
    msrpCents: null,
    category: 'Surveillance',
    system: '',
    room: '',
    note: '',
    taxable: true,
    laborHoursPerUnit: i < 2 ? 1 : 0,
    imageUrl: '',
  }),
);
const cameraRow = (room: string, cites = [1], overrides: Partial<Requirement> = {}): Requirement => ({
  role: 'camera',
  room,
  quantity: 1,
  state: 'include',
  cites,
  model: '',
  ...overrides,
});
const run = (text: string, rows: Requirement[], catalog = stock, initial: DraftLine[] = []) => {
  const proof: { lineKey: string; quote: string }[] = [];
  const plan: DraftPlan = {
    title: '',
    scope: '',
    summary: '',
    rooms: [],
    lines: initial,
    assumptions: [],
    openQuestions: [],
    labor: [],
    finished: true,
  };
  compileDesign(plan, rows, catalog, text, proof, []);
  return { proof, plan, sku: plan.lines.map((l) => l.sku) };
};
const entry = cameraRow('Pavilion');
const include = 'Install one white G6 Pro Turret at the pavilion.';
const group = [
  'Installer: Put one on the white patio.',
  'Another one on the white beam in the carport.',
  'The other one by the pergola.',
  'I can get black there.',
  'Use those in the G6 Pro Turret.',
  'We will provide a matching junction box behind each camera.',
  'Owner: Just do your three.',
].join(' ');
const placements = [
  cameraRow('Patio', [1, 5, 7]),
  cameraRow('Carport – white beam', [2, 5, 7]),
  cameraRow('Pergola – black finish', [3, 4, 5, 7]),
];
const all = placements.flatMap((r) => [r, { ...r, role: 'junction' as const, cites: [...r.cites, 6] }]);
describe('camera family, placement and matching hardware', () => {
  it('keeps agreed group choices and the exact active prices without promising a specific variant is available', () => {
    const { proof, plan, sku } = run(group, all);
    expect(sku).toEqual([camera, camera, camera, white, white, black]);
    expect(plan.lines.map((l) => l.priceCents)).toEqual([10000, 10000, 10000, 10003, 10003, 10002]);
    expect(plan.lines.slice(3).map((l) => l.room)).toEqual(placements.map((r) => r.room));
    expect(plan.lines[2].note).toMatch(/black.*confirm availability/i);
    expect(plan.lines[0].note).toContain('white');
    expect(plan.lines[2].model).toBe('G6 Pro Turret');
    expect(plan.lines[2].name).toBe('UniFi G6 Pro Turret');
    expect(plan.openQuestions.join(' ')).toMatch(/finishes with the supplier/i);
    expect(proof.slice(0, 3).every((p) => p.quote.includes('G6 Pro Turret'))).toBe(true);
    expect(proof.slice(3).every((p) => p.quote.includes('matching junction box'))).toBe(true);
    expect(proof.every((p) => group.includes(p.quote))).toBe(true);
    expect(stock[0].note).toBe('');
  });
  it.each(['G6 Pro Turret', 'UVC-G6-Pro-Turret', 'G6 Turret Pro', 'G six Pro turret'])(
    'uses the confirmed model for %s with no ID from the reader',
    (name) => {
      const { sku } = run(include.replace('G6 Pro Turret', name), [entry]);
      expect(sku).toContain(camera);
      expect(sku).not.toContain(regular);
    },
  );
  it.each(['', camera, 'G6 Pro Turret'])('accepts a supported model with exact order and model field "%s"', (model) => {
    expect(run(include, [{ ...entry, model }]).sku).toContain(camera);
  });
  it.each([
    'Should we install a white G6 Pro Turret in the pavilion?',
    'Do not install the white G6 Pro Turret in the pavilion.',
    'Install one optional G6 Pro Turret at the pavilion.',
    'Install a G6 Pro Turret or G6 Turret at the pavilion.',
    'Just like the previous job, a G6 Pro Turret was in their pavilion.',
    'Install a G6 Pro Turret at the garage.',
    'We have a G6 Pro Turret at the pavilion.',
    'Install the owner-supplied G6 Pro Turret in the pavilion.',
    'Install my G6 Pro Turret in the pavilion.',
    'Install our own G6 Pro Turret in the pavilion.',
    'Install the white G6 Pro Turret purchased by the owner in the pavilion.',
    'Install a G5 turret in the pavilion.',
    'Install a black UVC-G6-Pro-Turret-B at the pavilion.',
    include + ' Skip the camera in the pavilion.',
    include + ' The cameras will be supplied by others.',
    include + ' Actually scratch that.',
    include + ' Replace the cameras with a dome instead.',
    include + ' Hold off on everything.',
  ])('holds uncertain, non-catalog and reversed orders (%#)', (text) => {
    expect(run(text, [entry]).sku).toEqual([]);
  });
  it('holds a stale cheaper SKU and a price mismatch rather than substituting', () => {
    expect(run(include, [{ ...entry, model: regular }]).sku).toEqual([]);
    expect(run(include, [entry, entry]).sku).toEqual([]);
    for (const prices of [stock.slice(1), [...stock, stock[0]], [{ ...stock[0], priceCents: 0 }, ...stock.slice(1)]]) {
      const result = run(include, [entry], prices);
      expect(result.sku).toEqual([]);
      expect(result.plan.openQuestions.join(' ')).toMatch(/no substitute/i);
    }
  });
  it('checks whether an omitted citation could mask a requested upgrade', () => {
    expect(run('Install a camera in the pavilion. Make it a G6 Pro Turret at the pavilion.', [entry]).sku).toEqual([]);
    expect(run('Install one white G6 Turret at the pavilion.', [entry]).sku).toEqual([regular, white]);
  });
  it('removes a stale machine suggestion even without a functional camera row', () => {
    const bad = [
      { ...stock[1], key: 'L1', room: 'Pavilion' },
      { ...stock[3], key: 'L2', room: 'Pavilion' },
    ];
    const result = run(include, [], stock, bad);
    expect(result.sku).toEqual([]);
    expect(result.plan.openQuestions.join(' ')).toContain('No standard substitution');
    expect(run(include, [entry], stock, bad).sku).toEqual([camera, white]);
    expect(
      run(
        'Install the white G6 Turret at the pavilion. Make it the G6 Pro Turret at the pavilion.',
        [entry],
        stock,
        bad,
      ).sku,
    ).toEqual([]);
  });
  it('keeps a dropped, unverified or separately owned item out of the quote', () => {
    for (const state of ['exclude', 'existing', 'optional', 'others', 'unknown'] as const)
      expect(run(include, [entry, { ...entry, state }]).sku).toEqual([]);
    expect(run(group.replace('Just do your three.', 'Maybe.'), all).sku).toEqual([]);
    expect(run(group.replace('Just do your three.', 'Just do your two.'), all).sku).toEqual([]);
    expect(
      run(
        group,
        all.map((r) => (r.room.startsWith('Pergola') ? { ...r, room: 'Other patio – black finish' } : r)),
      ).sku,
    ).toEqual([camera, camera, white, white]);
  });
  it('never infers a black camera from the surface alone or from an invented room detail', () => {
    expect(run('Install a G6 Pro Turret on the black post at the pavilion.', [entry]).sku).toEqual([]);
    expect(run(include, [{ ...entry, room: 'Pavilion – black finish' }]).sku).toEqual([]);
  });
  it('associates directly specified hardware with its own location only', () => {
    const two =
      include +
      ' Supply a matching white junction box in the pavilion. ' +
      'Supply a black G6 Pro Turret for the gallery. Supply a matching black junction box in the gallery.';
    const orders = [
      entry,
      cameraRow('Pavilion', [1, 2], { role: 'junction' }),
      cameraRow('Gallery', [3]),
      cameraRow('Gallery', [3, 4], { role: 'junction' }),
    ];
    expect(run(two, orders).sku).toEqual([camera, camera, white, black]);
    expect(run(two.replace('black junction box in the gallery', 'black junction box in the shed'), orders).sku).toEqual(
      [camera, camera, white],
    );
    expect(run(two, [...orders.slice(0, 3), cameraRow('Gallery', [2, 3], { role: 'junction' })]).sku).toEqual([
      camera,
      camera,
      white,
    ]);
  });
  it('does not sell a white box for a dark camera just because the black box is unavailable', () => {
    const blackOnly = run(
      group,
      all,
      stock.filter((p) => p.sku !== black),
    );
    expect(blackOnly.sku).toEqual([camera, camera, camera, white, white]);
    expect(blackOnly.plan.openQuestions.join(' ')).toContain(black);
    expect(run(include.replace('white', 'black'), [entry]).sku).toEqual([camera]);
    expect(run(include + ' No junction boxes.', [entry]).sku).toEqual([camera]);
    expect(run(include + ' Install a black junction box.', [entry]).sku).toEqual([camera]);
    expect(run(include + ' Direct mounting only.', [entry]).sku).toEqual([camera]);
  });
});
