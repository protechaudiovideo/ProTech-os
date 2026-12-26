import { describe, expect, it } from 'vitest';
import { calculateNetwork } from '@shared/network-planner';
import { networkCoverage } from '@shared/network-coverage';
import { quoteLineSchema } from '@shared/proposals/schemas';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { connectNetwork, dataDrops, digest, rebaseMap } from '../../server/engineering/network-map';
import { compileDesign, designSkus } from '../../server/proposals/consultations/design';
import { planEquipmentLinks } from '../../server/proposals/consultations/network-drops';

function line(sku: string, room = 'Rack', name = sku, manufacturer = ''): DraftLine {
  return {
    key: sku,
    name,
    sku,
    room,
    manufacturer,
    model: sku,
    source: 'pricelist',
    productId: sku,
    system: '',
    category: '',
    quantity: 1,
    priceCents: 100,
    costCents: 50,
    msrpCents: null,
    laborHoursPerUnit: 1,
    taxable: true,
    imageUrl: '',
    note: '',
  };
}
function route(
  room: string,
  evidence: string,
  endpoint: PrewireRoute['endpoint'] = 'display',
  count = 2,
): PrewireRoute {
  return {
    room,
    evidence,
    endpoint,
    status: 'new',
    locations: 1,
    cablesPerLocation: count,
    path: '',
    access: 'open',
    transition: false,
    cuts: false,
  };
}
const pair = 'Run two Cat 6 cables behind the TV, one to the soundbar and one to the TV.';
const video = 'Pull two Cat sixes to the ceiling.';
const control = 'One is for the network connection to the projector.';
const source = 'Put the Apple TV in the rack.';
function create(): DraftPlan {
  return {
    title: '',
    summary: '',
    scope: '',
    rooms: [],
    assumptions: [],
    labor: [],
    openQuestions: [],
    finished: false,
    lines: [
      line('TV', 'Den', '65 inch TV'),
      line('speaker', 'Den', 'Soundbar'),
      line('mount', 'Den', 'TV mount'),
      line('pj', 'Movie', 'Laser projector'),
      line('driver', 'Movie', 'Projector driver'),
      line('Cinema50', 'Rack', 'Cinema 50 receiver', 'Marantz'),
      line('4S-AMPLTIUS1BLK', 'Rack', 'Amp Multi', 'Sonos'),
      line('MN893LL/A', 'Rack', 'Apple TV 4K', 'Apple'),
      line('C4-T5IW8-WH', 'Kitchen', 'In-wall touchscreen'),
    ],
    prewire: [
      route('Den', pair),
      route('Movie', video),
      route('Loft', 'Leave two Cat 6 cables behind a blank.'),
      route('Kitchen', 'Power the touchscreen through one Cat 6.', 'touchscreen', 1),
      route('Office', 'One jack at each desk.', 'data'),
      route('Studio', 'One for the printer.', 'data', 1),
    ],
  };
}
function prepare(
  plan: DraftPlan,
  sentences: string[] = [pair, video, control, 'The other is HDBaseT.', source, "We'll hardwire it."],
) {
  return planEquipmentLinks(
    plan,
    'Rack',
    sentences,
    (l) => (l.sku === 'MN893LL/A' ? source : undefined),
    (q) => plan.openQuestions.push(q),
  );
}

describe('consultation LAN evidence', () => {
  it.each([' - ', ' – ', ' — '])(
    'links a named projector endpoint once with the original route digest (%s)',
    (dash) => {
      const p = create();
      const projector = p.prewire![1];
      projector.room = 'Movie' + dash + 'projector';
      prepare(p);
      expect(dataDrops(p).filter((n) => n.label === 'Laser projector')).toMatchObject([{ room: 'Movie' }]);
      expect(p.openQuestions.join(' ')).not.toContain('wired display equipment');
      projector.room = 'Basement' + dash + 'projector';
      expect(dataDrops(p).some((n) => n.label === 'Laser projector')).toBe(false);
    },
  );
  it('keeps distinct rooms, competing routes and a later projector cancellation out of the switch map', () => {
    for (const scenario of ['room', 'duplicate', 'dark', 'multiple', 'data', 'unlabeled']) {
      const p = create();
      p.prewire![1].room = scenario === 'room' ? 'Movie – West' : 'Movie – projector';
      if (scenario === 'duplicate') p.prewire!.push(route('Movie', 'Leave the projector unpatched.'));
      if (scenario === 'multiple') p.lines.push(line('pj2', 'Movie', 'Second projector'));
      if (scenario === 'data') p.prewire!.push(route('Movie', 'One Cat 6 jack at the projector.', 'data', 1));
      prepare(p, [
        video,
        scenario === 'unlabeled' ? 'For the video extender.' : control,
        scenario === 'dark' ? 'Do not connect the Movie projector.' : 'The other is for video.',
      ]);
      expect(
        dataDrops(p).some((n) => n.label === 'Laser projector'),
        scenario,
      ).toBe(false);
    }
  });
  it('keeps confirmed links separate from provisional rack ports and reproduces one map after replay', () => {
    const p = create();
    expect(prepare(p)).toBe(2);
    expect(p.openQuestions).toHaveLength(1);
    const drops = dataDrops(p);
    expect(drops.map((n) => n.label)).toEqual([
      'Data jack 1',
      'Data jack 2',
      'Data jack 1',
      '65 inch TV',
      'Soundbar',
      'Laser projector',
      'Apple TV 4K',
    ]);
    expect(new Set(drops.map((n) => n.id)).size).toBe(drops.length);
    expect(prepare(p)).toBe(2);
    expect(dataDrops(p)).toEqual(drops);
    expect(networkCoverage(p.lines.at(-1)!)?.missing).toHaveLength(1);
    expect(networkCoverage({ sku: 'C4-T5IW8-WH', name: 'Mounting kit' })).toBeNull();
    expect(networkCoverage({ sku: 'C4-T5IW8-BOX', name: 'Backbox' })).toBeNull();
  });

  it('keeps unused drops dark and avoids duplicate LANs when a display is already in the data routes', () => {
    const p = create();
    p.prewire!.push(
      route('Den', pair, 'data'),
      route('Den', pair, 'data'),
      route('Counter', 'Leave the future register unpatched.', 'data', 1),
      route('Store', 'One per register.', 'data'),
    );
    prepare(p);
    expect(dataDrops(p).filter((n) => n.room === 'Den')).toHaveLength(2);
    expect(dataDrops(p).filter((n) => n.dark)).toHaveLength(1);
    expect(dataDrops(p).filter((n) => n.room === 'Store' && !n.dark)).toHaveLength(2);
  });

  it('does not turn video, passive parts, Wi-Fi or a different room into patch instructions', () => {
    const p = create();
    p.lines.push(line('MN893LL/A', 'Other', 'Apple TV 4K', 'Apple'));
    p.prewire![0].evidence = 'Two Cat 6 to the TV. Leave them unpatched.';
    expect(prepare(p, [video, 'One is for HDBaseT.', source, 'Use Wi-Fi only for the Apple TV.'])).toBe(2);
    expect(p.wiredEquipment).toBeUndefined();
    expect(dataDrops(p)).toHaveLength(3);
    p.prewire![0].status = 'others';
    prepare(p, [video, video, control]);
    expect(dataDrops(p)).toHaveLength(3);
  });

  it('invalidates moved or replaced equipment and altered routes without trusting JSONB key order', () => {
    const p = create();
    prepare(p);
    p.prewire![1] = Object.fromEntries(Object.entries(p.prewire![1]).reverse()) as PrewireRoute;
    expect(dataDrops(p)).toHaveLength(7);
    p.prewire![1].evidence = 'Use only the dedicated extender.';
    p.lines[0].room = 'Elsewhere';
    p.lines[1].sku = 'other';
    p.lines[7].quantity = 2;
    expect(dataDrops(p)).toHaveLength(3);
  });

  it('does not attach a different endpoint mentioned in the next sentence to a quoted source', () => {
    const p = create();
    expect(prepare(p, [source, "We'll hardwire the label printer."])).toBe(3);
    expect(dataDrops(p).some((n) => n.label === 'Apple TV 4K')).toBe(false);
  });

  it('does not re-count touchscreen or dedicated video routes and holds a later local withdrawal', () => {
    const p = create();
    p.prewire!.push(
      route('Kitchen', 'Install the touchscreen data jack.', 'data', 1),
      route('Office', 'Dedicated HDBaseT only.', 'data', 1),
    );
    prepare(p, [pair, 'Leave the Den TV unpatched.']);
    expect(dataDrops(p).map((n) => n.label)).toEqual(['Data jack 1', 'Data jack 2', 'Data jack 1', 'Soundbar']);
    expect(p.openQuestions.join(' ')).toContain('conflicting LAN');
  });

  it('removes only stale generated suggestions and flags a previously applied map for manual review', () => {
    const p = create();
    prepare(p);
    const base = connectNetwork([{ id: 'switch', sku: 'AN-220-SW-R-24-POE' }]);
    const plan = connectNetwork([...base.nodes, ...dataDrops(p)]);
    const prev = {
      plan,
      result: calculateNetwork(plan),
      applied: false,
      stale: false,
      basis: digest(base),
      generation: 1,
    };
    const quote = p.lines.map((l) =>
      quoteLineSchema.parse({
        id: 'line_' + p.lines.indexOf(l),
        name: l.name,
        sku: l.sku,
        location: l.room,
        quantity: l.quantity,
      }),
    );
    expect(rebaseMap(base, prev, quote).plan.nodes).toEqual(plan.nodes);
    const edited = quote.slice(1);
    const after = rebaseMap(base, prev, edited);
    expect(after.plan.nodes).toEqual(plan.nodes.filter((n) => n.label !== '65 inch TV'));
    const manual = rebaseMap(base, { ...prev, applied: true }, edited);
    expect(manual).toEqual({ plan, stale: true, applied: false });
  });

  it('keeps an exact ordered switch on hold until the specific panel draw and port class are verified', () => {
    const p = create();
    const transcript = [
      'Install a full Araknis network.',
      'Use an Araknis 220 24 port PoE switch.',
      'Install a 27U floor rack.',
      pair,
      video,
      control,
      source,
      "We'll hardwire it.",
    ].join(' ');
    compileDesign(
      p,
      [
        { role: 'network', state: 'include', quantity: 1, room: 'Rack', model: '', cites: [1] },
        { role: 'switch', state: 'include', quantity: 1, room: 'Rack', model: '', cites: [2] },
        { role: 'rack', state: 'include', quantity: 1, room: 'Rack', model: '', cites: [3] },
      ],
      designSkus.map((sku) => line(sku)),
      transcript,
      [{ lineKey: 'MN893LL/A', quote: source }],
      [],
    );
    expect(p.lines.some((l) => l.sku === 'AN-220-SW-R-24-POE')).toBe(true);
    expect(p.openQuestions.join(' ')).toContain('Missing PoE specification for C4-T5IW8-WH');
    expect(p.finished).toBe(false);
    expect(p.openQuestions.join(' ')).toContain('2 tentative rack LAN');
    expect(p.openQuestions.join(' ')).toContain('excludes unverified loads');
    expect(p.assumptions.join(' ')).not.toContain('tentative');
  });
});
