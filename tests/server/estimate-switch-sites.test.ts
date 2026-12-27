import { expect, it } from 'vitest';
import { splitQuoteAssumptions } from '@shared/proposals/proposal-text';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';

const small = 'AN-220-SW-R-16-POE', large = 'AN-220-SW-R-24-POE';
const unifi = 'USW-16-POE (42W)', flex = 'USW-Flex (46W)';
const part = (sku: string, room = '', quantity = 1): DraftLine => ({
  sku, room, quantity, name: sku, key: sku + room, productId: 'stock-' + sku, source: 'pricelist', model: sku,
  manufacturer: sku.startsWith('AN-') ? 'Araknis' : 'UniFi', category: '', system: '', priceCents: 50000,
  costCents: 25000, msrpCents: null, taxable: true, note: '', imageUrl: '', laborHoursPerUnit: 0.5,
});
const request = (room: string, ...cites: number[]): Requirement =>
  ({ role: 'switch', room, cites, model: '', quantity: 1, state: 'include' });
const stock = [small, large, unifi, flex, 'U7-PRO', 'AN-530-AP-I', 'AN-520-AP-I'].map(s => part(s));
const root = 'Install a new Araknis sixteen-port PoE switch in the office.';
const remote = 'Provide one 16 port PoE switch in the workshop.';
const orders = [request('Office', 1), request('Workshop', 2)];
function run(speech: string[], rows = orders, lines: DraftLine[] = [], prewire: PrewireRoute[] = [], catalog = stock, owned: DraftLine[] = []) {
  const plan: DraftPlan = {
    title: '', summary: '', scope: '', lines, rooms: [], labor: [], openQuestions: [], assumptions: [], finished: false, prewire,
  };
  const proof = lines.map(l => ({ lineKey: l.key, quote: speech[l.room === 'Office' ? 0 : 1] }));
  compileDesign(plan, rows, catalog, speech.join('\n'), proof, [], undefined, owned);
  const switches = plan.lines.filter(l => /^(?:USW-|AN-\d+-SW)/.test(l.sku));
  return {
    switches: switches.map(l => [l.room, l.sku, l.quantity]),
    proof: switches.map(l => proof.find(e => e.lineKey === l.key)?.quote),
    sizing: plan.assumptions.filter(s => s.startsWith('Network ·')),
    review: plan.openQuestions.join(' '), plan,
  };
}
const first = ['Office', small, 1], second = ['Workshop', small, 1];
const data = (room: string, locations: number): PrewireRoute => ({
  access: 'unknown', transition: false, cuts: false,
  room, locations, endpoint: 'data', cablesPerLocation: 1, path: 'unknown', status: 'new', evidence: 'Active data jacks in ' + room,
});

it('keeps independent orders and budgets both ends of each uplink, even when extracted in reverse', () => {
  const result = run([root, remote], [...orders].reverse(), [part(small, 'Workshop'), part('SONOS-PORT', 'Workshop', 2)],
    [data('Office', 3), data('Workshop', 4), data('Guest Suite', 1)]);
  expect(result.switches).toEqual([first, second]);
  expect(result.proof).toEqual([root, remote]);
  expect(result.sizing).toEqual([
    expect.stringContaining('6/16 ports (0 PoE, 1 LAN, 4 extra drops, 1 uplink)'),
    expect.stringContaining('7/16 ports (0 PoE, 2 LAN, 4 extra drops, 1 uplink)'),
  ]);
  expect(result.review).toContain('uplink');
  expect(result.review).not.toContain('duplicate switch');
  expect(splitQuoteAssumptions(result.sizing.map(s => '• ' + s).join('\n')).customer).toBe('');
});

it('reads a rack list, a separate closet and a settled PoE correction independently from a tentative cable', () => {
  const words = [
    'The wall rack will include the router.', 'A brand new Araknis twenty four port PoE switch.',
    'Label that rack as the archive.', 'Now the closet off the art studio.', 'Install the new rack on that wall.',
    "We'll put a sixteen port switch in there, non-PoE, actually let's make it PoE and maybe pull new cable.",
  ];
  const rows = [request('Archive', 2, 3), request('Art Studio Closet', 4, 6)];
  const result = run(words, rows);
  expect(result.switches).toEqual([['Archive', large, 1], ['Art Studio Closet', small, 1]]);
  expect(result.proof).toEqual([words[1], words[5]]);
});

it.each([
  'We might add a 16 port PoE switch in the workshop.',
  'Add another sixteen-port PoE switch in the workshop if needed.',
  'Supply a sixteen-port switch in the workshop, PoE or non-PoE.',
  'Add a non-PoE sixteen-port switch in the workshop.',
  'The owner will provide a 16-port PoE switch in the workshop.',
  'For the previous job we did install a sixteen port PoE switch in the workshop.',
  'We already have a 16 port PoE switch in the workshop.',
  'Add a new 16 port PoE switch in the garage.',
  'Install a forty port PoE switch in the workshop.',
  'Install a Cisco 16 port PoE switch in the workshop.',
  'Install two 16 port PoE switches in the workshop.',
  'Move the same 16 port PoE switch to the workshop.',
  'Provide a 16 port PoE switch in the workshop?',
])('does not add a new site from incomplete, mismatched or unsupported evidence · %s', words => {
  expect(run([root, words]).switches).toEqual([first]);
});

it.each([
  'Cancel that.',
  'Cancel the workshop switch at $425.',
  'Keep the original switch in the workshop.',
  'Omit the second switch.',
  'The client supplies the workshop switch.',
  'Change the workshop switch to 24 ports instead.',
])('honors a reversal omitted from the selected quotes · %s', reversal => {
  expect(run([root, remote, reversal]).switches).toEqual([first]);
});

it('keeps ownership, ambiguous prices, recaps and physically repeated locations out of separate purchases', () => {
  expect(run([root, remote], [orders[0], { ...orders[1], state: 'existing' }]).switches).toEqual([first]);
  expect(run([root, remote], [orders[0], { ...orders[1], quantity: 2 }]).switches).toEqual([first]);
  expect(run([root, remote], [orders[0], request('Workshop', 1)]).switches).toEqual([first]);
  expect(run([root], [orders[0], orders[0]]).switches).toEqual([first]);
  expect(run([root, remote], orders, [], [], [...stock, part(small)]).switches).toEqual([]);
  expect(run([root, remote], orders, [], [], stock.filter(p => p.sku !== small)).switches).toEqual([]);
});

it('does not pool spare ports, PoE budget or per-port limits across racks', () => {
  expect(run([root, remote], orders, [], [data('Office', 8), data('Workshop', 9)]).switches).toEqual([first, second]);
  expect(run([root, remote], orders, [], [data('Workshop', 10)]).switches).toEqual([first]);
  const wifi = { ...request('Workshop', 3), role: 'ap' as const };
  const unsupported = run([root, remote, 'Install one Araknis 530 indoor access point in the workshop.'], [...orders, wifi]);
  expect(unsupported.switches).toEqual([first]);
  expect(unsupported.review).toContain('60 W');
  const swapped = run([root, remote], orders, [], [data('Office', 9)]);
  expect(swapped.switches).toEqual([]);
  expect(swapped.review).toContain('11 occupied ports');
});

it('keeps a separate five-port edge switch out of the two full-sized rack orders', () => {
  const text = ['Install a UniFi 16 port PoE switch in the office.', remote, 'Order a UniFi five port switch in the gym.'];
  const result = run(text, [...orders, request('Gym', 3)]);
  expect(result.switches).toEqual([['Office', unifi, 1], ['Workshop', unifi, 1], ['Gym', flex, 1]]);
  expect(result.sizing[0]).toContain('3/16 ports');
  expect(result.sizing[1]).toContain('1/16 ports');
  expect(result.review).toContain('downstream PoE load');
  const ap = { ...request('Gym', 4), role: 'ap' as const };
  const overload = run([...text, 'Install one UniFi access point in the gym.'], [...orders, request('Gym', 3), ap]);
  expect(overload.switches).toEqual([['Office', unifi, 1], ['Workshop', unifi, 1]]);
  expect(overload.review).toContain('compatible powered uplink');
  const tentative = run([...text.slice(0, 2), 'Maybe use a five port switch in the gym.'], [...orders, request('Gym', 3)]);
  expect(tentative.switches).toHaveLength(2);
});

it('counts the load of client equipment separately without selling another unit', () => {
  const owned = (sku: string) => ({ ...part(sku, 'Workshop'), clientSupplied: true as const, priceCents: 0 });
  for (const sku of [small, 'AN-530-AP-I']) {
    const result = run([root, remote], orders, [], [], stock, [owned(sku)]);
    expect(result.switches).toEqual([first]);
    expect(result.plan.lines.some(l => l.room === 'Workshop')).toBe(false);
  }
});

it('respects two different explicit models and preserves a repeated recap as one purchase', () => {
  const words = ['Order an AN-220-SW-R-16-POE for the office.', 'Install an AN-220-SW-R-24-POE in the workshop.'];
  const exact = orders.map((o,i) => ({ ...o, model: i ? large : small }));
  expect(run(words, exact).switches).toEqual([first, ['Workshop', large, 1]]);
  expect(run([root, remote, remote], [orders[0], request('Workshop', 2, 3)]).switches).toEqual([first, second]);
});

it('uses the full manufacturer switch name without turning a different series or a veto into a second order', () => {
  const sku = 'USW-Pro-24-POE';
  const u = {...part(sku), name:'UniFi Switch Pro 24 PoE', model:'Pro 24 PoE'};
  const quote = (variant:string) => run([
    'Supply one UniFi Switch Pro 24 PoE for the workshop.',
    variant,
  ],[{ ...request('Workshop',1),model:u.name },{ ...request('Office',2),model:u.name }],[],[],[u]);
  const result = quote('Order a UniFi Switch Pro 24 PoE in the office.');
  expect(result.switches).toHaveLength(2);
  expect(result.switches).toContainEqual(['Office',sku,1]);
  expect(result.switches).toContainEqual(['Workshop',sku,1]);
  for (const phrase of ['Maybe install a UniFi Switch Pro 24 PoE in the office.',
    'Order a UniFi Switch Pro Max 24 PoE in the office.', 'Order a UniFi Switch Pro 24 PoE adapter in the office.']) {
    expect(quote(phrase).switches.some(([room])=>room==='Office')).toBe(false);
  }
});

it('preserves sales units of separately ordered cable bars on an existing rack', () => {
  const item = {
    ...part('SR-LACEBAR-H-OFF2', 'Office', 2), manufacturer: 'Strong',
    name: 'Strong 2" Offset Cable Bars (5-Pack)', model: 'Horizontal Lacing L Bar with 2" Offset - Pack of 5',
  };
  const rack: Requirement = { ...request('Office',2), role: 'rack', state: 'existing' };
  const bars = (...later: string[]) => run(['Order eight cable bars for the office.',
    'Keep the existing rack in the office.', ...later], [rack], [{ ...item }], [], [item]).plan.lines
    .filter(l => l.sku === item.sku).map(l => l.quantity);
  expect(bars()).toEqual([2]);
  expect(bars('The cable bars are already included.')).toEqual([]);
});

it('checks power controls and signed off vent dimensions in an existing rack', () => {
  const skus = ['WB-800-IPVM-6','WB-800-FP','SR-VENT-1U','SR-VENT-2U'];
  const order = (text:string, sku:string) => {
    const rows:Requirement[] = [
      { ...request('Office',2), role:'rack', state:'existing' },
      { ...request('Office',3), role:'power', model:skus[0] },
      { ...request('Office',3), role:'faceplate', model:skus[1] },
    ];
    const r=run([text, 'Keep the existing rack in the office.',
      'Install one WattBox 800 series six outlet power conditioner in the office with one front display panel.'],
      rows,[part(sku,'Office',3)],[],skus.map(s=>part(s)));
    return r.plan;
  };
  const direct='Use three Strong two space vent panels in the office.';
  const sold=order(direct,'SR-VENT-2U');
  expect(sold.lines.filter(l=>l.sku==='SR-VENT-2U').map(l=>l.quantity)).toEqual([3]);
  expect(sold.lines.filter(l=>l.sku==='WB-800-FP').map(l=>l.quantity),JSON.stringify([sold.openQuestions,sold.lines.map(l => l.sku)])).toEqual([1]);
  expect(sold.openQuestions.join(' ')).not.toMatch(/verify requested model for faceplate/i);
  expect(order(direct,'SR-VENT-1U').lines.some(l=>l.sku==='SR-VENT-1U')).toBe(false);
  expect(order(direct.replace('Use','Maybe use'),'SR-VENT-2U').lines.some(l=>l.sku==='SR-VENT-2U')).toBe(false);
});
