import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import {
  addInstallationMaterials,
  confirmedCableDelivery,
  hasCablePackRequest,
} from '../../server/proposals/consultations/installation-materials';

const sku = 'NST-CAT6-1000-BLU';
const cable: DraftLine = {
  key: '',
  sku,
  productId: 'cable-fixture',
  source: 'pricelist',
  manufacturer: 'Example',
  name: 'Cat 6 Cable (1,000 ft)',
  model: 'Unshielded blue Cat6',
  category: 'Bulk Cable',
  note: '',
  taxable: true,
  quantity: 1,
  priceCents: 21703,
  costCents: 14000,
  laborHoursPerUnit: 0.5,
  msrpCents: null,
  imageUrl: '',
  system: '',
  room: '',
};
const spec = 'One full 1,000-foot box of blue Cat 6 riser cable, correct?';
const accept = 'Yes. Please leave it sealed. Can you leave it in the garage?';
const promise = 'We’ll deliver a separate unopened box for you.';
const current = 'The desk lines will come off the stock we carry in our truck.';
const agreed = [
  '[00:02:05] Installer: ' + spec,
  '[00:02:09] Customer: ' + accept,
  '[00:02:15] Installer: ' + promise + ' ' + current,
].join('\n');
const route: PrewireRoute = {
  room: 'Den',
  endpoint: 'data',
  status: 'new',
  path: 'closet-den',
  locations: 1,
  cablesPerLocation: 2,
  evidence: 'Pull both Cat6 cables together from the closet to the den.',
  access: 'basement',
  transition: false,
  cuts: false,
};
function check(
  text: string,
  prewire: PrewireRoute[] = [route],
  lines: DraftLine[] = [{ ...cable, key: 'D1', room: 'Closet', quantity: 2 }],
  inventory = [cable],
) {
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    labor: [],
    openQuestions: [],
    assumptions: [],
    finished: true,
    rooms: ['Den'],
    prewire: structuredClone(prewire),
    lines: structuredClone(lines),
  };
  const transcript = [...prewire.map((r) => r.evidence), text].join('\n');
  const proof = lines.map((l) => ({ lineKey: l.key, quote: 'Previously generated stock' }));
  const update = () => addInstallationMaterials(plan, inventory, transcript, proof);
  const confirmed = () => confirmedCableDelivery(plan, transcript);
  update();
  return { plan, confirmed, proof, update };
}

describe('shipment of unopened cable alongside work using installation stock', () => {
  it.each([1, 2, 7, 16])('quotes one intact box independently of %i cables pulled', (cablesPerLocation) => {
    const routes = [{ ...route, cablesPerLocation }];
    const { plan, proof, update, confirmed } = check(agreed, routes);
    expect(hasCablePackRequest(agreed)).toBe(true);
    expect(plan.lines).toMatchObject([
      {
        sku,
        room: 'Garage',
        system: 'Cable Delivery',
        priceCents: cable.priceCents,
        quantity: 1,
        laborHoursPerUnit: 0,
      },
    ]);
    expect(plan.prewire).toEqual(routes);
    expect(plan.labor).toEqual([]);
    expect(confirmed()).toEqual({ boxes: 1, fromStock: true });
    expect(proof).toEqual([{ lineKey: plan.lines[0].key, quote: promise }]);
    expect(plan.openQuestions.join(' ')).toMatch(/riser marking/);
    expect(plan.openQuestions.join(' ')).toMatch(/bill cut cable/);
    expect(plan.openQuestions.join(' ')).not.toMatch(/provisional minimum|\d+ ft|ordered cable/);
    const first = structuredClone(plan);
    update();
    expect(plan).toEqual(first);
    expect(proof).toHaveLength(1);
    expect(cable.laborHoursPerUnit).toBe(0.5);
  });

  it('handles explicitly ordered sealed boxes on their own, without requiring a new run', () => {
    const sale = [
      'Owner: Please deliver two sealed thousand foot boxes of blue Cat six.',
      'Installer: We will bring two unopened boxes.',
    ].join('\n');
    const { plan, confirmed } = check(sale, [], []);
    expect(plan.lines).toMatchObject([{ sku, quantity: 2, laborHoursPerUnit: 0 }]);
    expect(confirmed()).toEqual({ boxes: 2, fromStock: false });
    expect(plan.prewire).toEqual([]);
    expect(plan.labor).toEqual([]);
    expect(plan.openQuestions).toEqual([]);
  });

  it('does not convert separate stock into pulls, extra stock or assumed installation footage', () => {
    const other = { ...route, room: 'Shed', status: 'others' as const, locations: null, cablesPerLocation: null };
    const { plan, confirmed } = check(agreed, [route, other]);
    expect(plan.lines).toMatchObject([{ quantity: 1, laborHoursPerUnit: 0 }]);
    expect(plan.prewire).toEqual([route, other]);
    expect(confirmed()).toEqual({ boxes: 1, fromStock: true });
    const noSource = check(agreed.replace(current, ''));
    expect(noSource.confirmed()).toEqual({ boxes: 1, fromStock: false });
    expect(noSource.plan.openQuestions.join(' ')).toContain('installed cable separately');
  });

  it('holds the actual cut cable charge when the crew is using its own stock without any sale', () => {
    const { plan, confirmed } = check('Installer: We’ll use the data cable from our van stock.');
    expect(plan.lines).toEqual([]);
    expect(plan.prewire).toEqual([route]);
    expect(plan.openQuestions.join(' ')).toContain('bill cut cable');
    expect(confirmed()).toBeUndefined();
  });

  it('keeps delivery independent of the installation lengths, source and stock on the truck', () => {
    const text = agreed.replace(current, 'We’ll use the installed wire from our van stock. We won’t open that box.');
    const { plan, confirmed } = check(text + '\nInstaller: Allow 1,200 feet of Cat6 total for the current runs.');
    expect(confirmed()).toEqual({ boxes: 1, fromStock: true });
    expect(plan.lines).toMatchObject([{ quantity: 1, laborHoursPerUnit: 0 }]);
    const unsure = check(agreed.replace(current, 'We might use the cable from our truck.'));
    expect(unsure.confirmed()).toEqual({ boxes: 1, fromStock: false });
    expect(unsure.plan.openQuestions.join(' ')).toContain('Confirm the source');
    const incomplete = check(agreed.replace(promise, 'I may bring an unopened box.').replace(current, ''));
    expect(incomplete.confirmed()).toBeUndefined();
    expect(incomplete.plan.lines).toEqual([]);
  });

  it('does not turn leftover quantities from a regular order into a separate shipment', () => {
    const normal =
      'Customer: Can you supply six boxes of the blue Cat6 cable?\nInstaller: Sure. Keep the rest, sealed boxes and any partials.';
    const { plan, confirmed } = check(normal);
    expect(plan.lines).toMatchObject([{ sku, quantity: 6, laborHoursPerUnit: 0 }]);
    expect(confirmed()).toBeUndefined();
  });

  it.each([
    agreed.replace('1,000-foot', '500-foot'),
    agreed.replace('Cat 6', 'Cat 6A'),
    agreed.replace('blue', 'white'),
    agreed.replace('riser', 'shielded'),
    agreed.replace('One full', 'One or two full'),
    agreed.replace('separate unopened box', 'pair of unopened boxes'),
    agreed.replace('a separate unopened box', 'two sealed boxes'),
    agreed.replace(accept, 'Maybe. Please leave it sealed if we decide later.'),
    agreed.replace(accept, 'No, do not deliver it.'),
    agreed.replace(accept, 'Yes. Please leave two sealed boxes.'),
    agreed.replace(accept, 'Could you price the unopened box?'),
    agreed.replace('Customer:', 'Installer:'),
    agreed.replaceAll('Installer:', 'Electrician:'),
    agreed.replace('Customer:', 'Customer: Yes.\nOwner:'),
    agreed.replace(promise, 'We might bring a separate unopened box.'),
    agreed.replace(promise, 'We’ll bring an unopened box if they approve it.'),
    agreed.replace(promise, 'We’ll deliver a separate unopened box for $200.'),
    agreed.replace(spec, 'Internal: ' + spec),
    agreed + '\nOwner: Cancel the delivery.',
    agreed + '\nCustomer: I already bought a box.',
    agreed + '\nOwner: Hold off on that.',
    agreed + '\nCustomer: Make that two.',
    agreed + '\nOwner: Actually make it green.',
    agreed + '\nCustomer: I’ll buy it.',
    agreed + '\nClient: Open the box for our new runs.',
    agreed + '\nOwner: Actually, please use the cable from that box instead.',
    agreed + '\nPrivate: Skip the box for $190.',
    agreed + '\nClient: Quote two boxes of Cat6 instead.',
    agreed + '\nClient: Don’t bring it.',
  ])('does not charge when purchase evidence is conditional, conflicting, unsafe or withdrawn (%#)', (text) => {
    const { plan, confirmed } = check(text);
    expect(confirmed()).toBeUndefined();
    expect(plan.lines).toEqual([]);
    expect(plan.openQuestions.length).toBeGreaterThan(0);
  });

  it('does not let an unrelated optional device cancel delivery', () => {
    const { confirmed } = check(agreed + '\nOwner: We talked about another access point. Hold off on that.');
    expect(confirmed()).toEqual({ boxes: 1, fromStock: true });
  });

  it('keeps non-generated lines untouched and requires a valid catalog sale for any delivery copy', () => {
    const manual = { ...cable, key: 'manual', room: 'Garage', quantity: 3 };
    const existing = check(agreed, [route], [manual]);
    expect(existing.plan.lines).toEqual([manual]);
    expect(existing.confirmed()).toBeUndefined();
    for (const catalog of [[], [cable, cable], [{ ...cable, priceCents: 0 }]]) {
      const result = check(agreed, [route], [], catalog);
      expect(result.plan.lines).toEqual([]);
      expect(result.confirmed()).toBeUndefined();
      expect(result.plan.openQuestions.join(' ')).toContain('catalog entry');
    }
    for (const change of [{ quantity: 2 }, { priceCents: 0 }, { laborHoursPerUnit: 1 }, { system: 'Prewire' }]) {
      const result = check(agreed);
      Object.assign(result.plan.lines[0], change);
      expect(result.confirmed()).toBeUndefined();
    }
  });
});
