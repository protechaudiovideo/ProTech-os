import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { rackCapacity } from '../../server/proposals/consultations/design-capacity';
import { rackRequest } from '../../server/proposals/consultations/room-evidence';

const wall = 'SR-WMS-18U', rolling = 'SR-FS-SYSTEM-DC-21U', shelf = 'SR-SHELF-2U';
const stock = ['0E-WMR8RMS', 'SR-WM-10U', 'SR-WMS-12U', wall, rolling, shelf, 'WB-800-IPVM-6',
  'WB-800-FP', 'RP1U-BLANK-CE', 'SR-VENT-1U', 'SR-VENT-2U', 'SR-LACEBAR-H-OFF2'];
function part(sku: string): DraftLine {
  return {
    key: sku, source: 'pricelist', productId: sku, manufacturer: 'Test', name: sku, model: sku, sku,
    category: 'Equipment', quantity: 1, priceCents: 100, costCents: 50, msrpCents: null, system: '',
    room: 'Office', note: '', taxable: true, laborHoursPerUnit: 0.5, imageUrl: '',
  };
}
function design(text: string, equipment: string[] = [], overrides: Partial<Requirement> = {}, available = stock) {
  const plan: DraftPlan = {
    title: '', scope: '', summary: '', rooms: [], lines: equipment.map(part), assumptions: [], openQuestions: [],
    labor: [], finished: false, prewire: [],
  };
  const proof = plan.lines.map(l => ({ lineKey: l.key, quote: text.split('. ')[0] + '.' }));
  const rack: Requirement = { role: 'rack', model: '', room: 'Office', quantity: 1, state: 'include', cites: [1], ...overrides };
  compileDesign(plan, [rack], available.map(part), text, proof, []);
  return {
    parts: plan.lines.flatMap((l) => Array<string>(l.quantity).fill(l.sku)),
    checks: plan.openQuestions.join(' '),
    source: (sku: string) => proof.find(p => p.lineKey === plan.lines.find(l => l.sku === sku)?.key)?.quote,
  };
}

it('keeps the single frame order separate from accessory sizes and uses the actual size citation', () => {
  const order = 'Supply a twenty-one U rolling equipment rack with a 1U vent.';
  const result = design('Install a rack in the office. Include a power strip. ' + order);
  expect(result.parts).toContain(rolling);
  expect(result.source(rolling)).toBe(order);
  expect(result.parts).not.toContain('0E-WMR8RMS');
  expect(rackRequest('A 21RU rack with wheels and a two U shelf.', '')?.sku).toBe(rolling);
  expect(rackRequest('A twenty one you rolling rack.', '')?.sku).toBe(rolling);
});

it('uses a firm order after general discussion without ignoring optional specifications or a cancellation', () => {
  const order = 'Order a twenty-one U rolling rack.';
  const purchase = design('Maybe we need rack space later. ' + order, [], { cites: [1, 2] });
  expect(purchase.parts).toContain(rolling);
  expect(purchase.source(rolling)).toBe(order);
  for (const text of [
    'Maybe get a 21U rolling rack. Add a rack.',
    'Maybe get a 15U rolling rack. ' + order,
    'Maybe add a rolling rack. Order a 21U wall rack.',
    order + ' Cancel the rack.',
    'Reuse the existing rack. ' + order,
  ]) expect(design(text, [], { cites: [1, 2] }).parts).not.toContain(rolling);
});

it('does not transfer an adjacent owner order, cancellation, or different room onto a generic request', () => {
  for (const next of ['The client supplies the 21U rolling rack.', 'Skip the rack.', 'Do not supply a rack.']) {
    expect(design('Install a rack in the office. ' + next).parts.join(' ')).not.toMatch(/SR-WM|SR-FS|0E-WMR/);
  }
  expect(design('Install a rack in the office. Order a 21U rolling rack in the kitchen.').parts).not.toContain(rolling);
});

it('requires a clear, available frame and does not change style, size or brand to force a fit', () => {
  for (const request of [
    'A freestanding rack', 'A 16U mobile equipment rack', 'A Middle Atlantic 21U rolling rack',
    'A 15 or 21U rolling rack', 'A 15U or 21U rolling rack', 'A 21U rolling or wall mounted rack',
    'An existing rolling rack on casters', 'An 8U lockable equipment rack', 'A custom rack on wheels',
    'Maybe get a 21U rolling rack', 'A wall mounted rack on wheels', 'An enclosed rack',
  ]) expect(rackRequest(request, ''), request).toBeNull();
  expect(rackRequest('21U rolling rack', 'SR-FS-SYSTEM-DC-15U')).toBeNull();
  expect(rackRequest('12U wall rack', wall)).toBeNull();
  const unavailable = design('Add a 21U rolling rack.', [], {}, stock.filter(s => s !== rolling));
  expect(unavailable.parts.join(' ')).not.toMatch(/SR-WM|SR-FS|0E-WMR/);
  expect(unavailable.checks).toContain('No substitute');
});

it('uses a locking enclosure, including when the measured equipment needs a larger one', () => {
  expect(design('Install a wall-mounted rack that locks.').parts).toContain('SR-WMS-12U');
  expect(design('Supply an eighteen U lockable wall rack.').parts).toContain(wall);
  const equipment = ['DEN-AVR-X2800H', 'C4-CORE3', 'AN-220-RT', 'AN-220-SW-R-16-POE', 'C4-CORE5'];
  const result = design('Install a locking equipment rack.', equipment);
  expect(result.parts, JSON.stringify(result)).toContain(wall);
  expect(result.parts.filter(s => s === shelf)).toHaveLength(1);
  expect(design('Install a 12U locking rack.', equipment).parts.join(' ')).not.toMatch(/SR-WM|SR-SHELF/);
});

it.each(['AVR-S980H', 'DEN-AVR-X2800H', 'DEN-AVR-S970H'])('fits %s on a receiver shelf and counts its bay only once', (sku) => {
  const equipment = [sku, 'C4-CORE3', 'AN-220-RT', 'AN-220-SW-R-16-POE', 'WB-800-IPVM-6', 'WB-800-FP', 'RP1U-BLANK-CE'];
  const size = (requested?: string) => rackCapacity(equipment.map(part), { requested });
  expect(size()).toMatchObject({ sku: wall, shelves: 1, occupied: 13, issues: [] });
  expect(size('SR-WMS-12U').sku).toBeNull();
  expect(size('SR-FS-SYSTEM-DC-15U').sku).toBeNull();
  expect(size(rolling)).toMatchObject({ sku: rolling, occupied: 13, shelves: 0, vents2: 0 });
  expect(rackCapacity([...equipment, rolling].map(part))).toEqual(size(rolling));
  equipment.push(shelf);
  expect(size()).toMatchObject({ sku: wall, shelves: 0, occupied: 13, issues: [] });
});

it('keeps incomplete layouts out of both wall and rolling orders', () => {
  for (const requested of [wall, rolling]) {
    expect(rackCapacity([part('DEN-AVR-UNKNOWN')], { requested }).sku).toBeNull();
    expect(rackCapacity([{ ...part('UNVR'), quantity: 20 }], { requested }).sku).toBeNull();
    expect(rackCapacity([part('WB-800-FP')], { requested }).sku).toBeNull();
  }
  expect(design('Add a 21U rolling rack.', ['DEN-AVR-UNKNOWN']).parts).not.toContain(rolling);
});

it('does not rebill the bundled, already quoted, or customer-provided hardware', () => {
  const equipment = ['DEN-AVR-S970H'];
  const kit = design('Add a 21U rolling rack.', equipment);
  expect(kit.parts).toContain(rolling);
  expect(kit.parts).not.toContain(shelf);
  expect(kit.parts).not.toContain('SR-VENT-2U');
  expect(design('Install a wall rack.', [...equipment, shelf]).parts.filter(s => s === shelf)).toHaveLength(1);
  expect(design('Install a wall rack. Reuse our receiver shelf.', equipment).parts).not.toContain(shelf);
  expect(design('Keep the existing rack.', equipment, { state: 'existing' }).parts).toEqual(equipment);
});
