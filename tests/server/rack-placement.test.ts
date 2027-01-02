import { canAddDisplay, finishFront, isCover, ventCounts } from '@shared/rack-placement';
import { describe, expect, it } from 'vitest';
import {
  autoArrange, placeGroup, rackChecks, rackTotals, recommendRackSize, PROTECH_SETTINGS,
  type DeviceSpec, type Placement, type RackDoc,
} from '@shared/rackbuilder-rules';

const item = (model: string, ru: number | null = 1, overrides?: Partial<DeviceSpec>): DeviceSpec => ({
  id: model, model, manufacturer: null, category: 'source', ru, width: 'full', depthIn: 10, weightLb: 3,
  watts: null, btuOverride: null, poeBudgetW: null, poeDrawW: null, networkPorts: null, outletCount: null, ...overrides,
});
const placement = (modelId: string, id = modelId): Placement => ({ id, modelId, name: modelId, uBottom: 1 });
function job(heightU: number, ...items: DeviceSpec[]) {
  const specs = new Map(items.map(d => [d.id, d]));
  const doc: RackDoc = {
    version: 1, rack: { id: 'test', heightU, depthIn: 20, name: 'Main', type: 'floor' },
    devices: items.map(d => placement(d.id)),
  };
  return { doc, specs };
}
const power = item('WB-800-IPVM-12', 2, { manufacturer: 'WattBox', outletCount: 12, depthIn: 3.46 });
const receiver = item('AVR-X2800H', 4, { manufacturer: 'Denon', weightLb: 23 });

describe('ProTech placement', () => {
  it('covers fragmented openings and recovers the space when adding a device', () => {
    const { doc, specs } = job(10, item('Router'), item('Switch'));
    doc.devices[0].uBottom = 10;
    doc.devices[1].uBottom = 6;
    doc.devices = finishFront(doc, specs);
    expect(ventCounts(doc.devices, specs)).toEqual({ one: 2, two: 3 });
    expect(finishFront(doc, specs)).toEqual(doc.devices);
    expect(rackTotals(doc, specs).expansion.availableU).toBe(8);
    const next = placeGroup(doc, specs, placement('Switch', 'another'));
    expect(next?.some(p => p.id === 'another')).toBe(true);
    expect(ventCounts(next!, specs)).toEqual({ one: 1, two: 3 });
  });

  it('only credits the clear outer U of the power group and keeps cooling between amps', () => {
    const { doc, specs } = job(14, power, item('Amp A', 2), item('Amp B', 2));
    const settings = { ...PROTECH_SETTINGS, wattBoxDisplay: false, ventGapU: 2, brandPanel: false };
    const result = autoArrange(doc, specs, settings);
    const at = (id: string) => result.devices.find(p => p.id === id)!.uBottom;
    expect(at('Amp A') + 4).toBe(at(power.id));
    expect(at('Amp B') + 4).toBe(at('Amp A'));
    expect(rackChecks({ ...doc, devices: result.devices }, specs, settings).every(c => c.ok)).toBe(true);
  });

  it('rounds up reserve after accessories, never lets old settings lower it, and honors larger limits', () => {
    const { doc, specs } = job(21, ...Array.from({ length: 9 }, (_, i) => item('Studio source ' + i)));
    const legacy = { ...PROTECH_SETTINGS, reservePercent: 10, reserveMinU: 0 };
    const placed = { ...doc, devices: autoArrange(doc, specs, legacy).devices };
    expect(rackChecks(placed, specs, legacy)[0].ok).toBe(true);
    expect(rackTotals(placed, specs, undefined, legacy)).toMatchObject({
      ruUsed: 17, ruFree: 4, expansion: { requiredU: 5, availableU: 4, ok: false },
    });
    expect(recommendRackSize(doc, specs, legacy)?.heightU).toBe(24);
    expect(recommendRackSize(doc, specs, { ...legacy, reservePercent: 30 })?.heightU).toBe(27);
    expect(recommendRackSize(doc, specs, { ...legacy, reserveMinU: 11 })?.heightU).toBe(35);
    expect(rackTotals({ ...doc, rack: { ...doc.rack, heightU: 6 }, devices: [] }, specs, undefined, legacy)
      .expansion.requiredU).toBe(2);
    expect(doc.devices).toHaveLength(9);
  });

  it('counts required cooling once whether open or occupied by a vent, and rejects unknown heights', () => {
    const { doc, specs } = job(10, item('Amp', 8, { category: 'amplification' }));
    expect(rackTotals(doc, specs)).toMatchObject({ ruFree: 2, expansion: { requiredU: 2, availableU: 1, ok: false } });
    specs.set('vent', item('Vent 1U'));
    doc.devices.push({ ...placement('vent'), uBottom: 9 });
    expect(rackTotals(doc, specs)).toMatchObject({ ruFree: 1, expansion: { requiredU: 2, availableU: 1, ok: false } });
    doc.devices.push(placement('unknown'));
    expect(rackTotals(doc, specs).expansion).toMatchObject({ availableU: null, ok: false });
  });

  it('uses the branded panel as one spacer and leaves the extra U free', () => {
    const { doc, specs } = job(4, item('Router'), item('Switch'));
    const result = autoArrange(doc, specs);
    expect(result.devices.map(p => [p.uBottom, p.name])).toEqual([
      [1, 'Strong SR-VENT-1U'], [2, 'Switch'], [3, 'ProTech Branded panel'], [4, 'Router'],
    ]);
    expect(autoArrange({ ...doc, devices: result.devices }, specs)).toEqual(result);
  });

  it('keeps the supplied panel and both ordinary gaps in a tight 5U layout', () => {
    const panel = item('Branded panel', 1, { manufacturer: 'ProTech' });
    const { doc, specs } = job(5, item('Router'), item('Switch'), item('Core Nano'), panel);
    doc.devices[3].sourceKey = 'job-panel:0';
    const result = autoArrange(doc, specs);
    expect(result.unplaced).toEqual([]);
    expect(result.devices.filter(p => [1, 3, 5].includes(p.uBottom)).map(p => p.name)).toEqual(['Core Nano', 'Switch', 'Router']);
    expect(result.devices.filter(p => p.sourceKey === 'job-panel:0')).toHaveLength(1);
    expect(result.devices.filter(p => p.name.includes('VENT-1U'))).toHaveLength(1);
  });

  it('does not replace mandatory amplifier or WattBox ventilation with the logo', () => {
    const { doc, specs } = job(9, item('Router'), item('Switch'), power, item('Amp'));
    const settings = { ...PROTECH_SETTINGS, wattBoxDisplay: false };
    const { devices } = autoArrange(doc, specs, settings);
    expect(devices.find(p => p.name.includes('ProTech'))?.uBottom).toBe(8);
    expect(devices.filter(p => p.name.includes('VENT-2U')).map(p => p.uBottom)).toEqual([3, 5]);
    expect(devices.find(p => p.id === 'Amp')?.uBottom).toBe(2);
    expect(devices.filter(isCover).map(p => p.uBottom)).toEqual([1]);
    expect(rackChecks({ ...doc, devices }, specs, settings).every(c => c.ok)).toBe(true);
  });

  it('includes one panel without adding fixed spacers when ordinary spacing is off', () => {
    const { doc, specs } = job(4, item('Router'), item('Switch'));
    const { devices } = autoArrange(doc, specs, { ...PROTECH_SETTINGS, spacingU: 0 });
    expect(devices.filter(p => p.name.includes('ProTech'))).toHaveLength(1);
    expect(devices.some(p => !isCover(p) && p.name.includes('VENT'))).toBe(false);
  });

  it('honors a rack display override during arrangement and checks without changing other racks', () => {
    const { doc, specs } = job(6, power);
    const original = autoArrange(doc, specs);
    expect(canAddDisplay({ ...doc, devices: original.devices }, specs)).toBe(true);
    const rack = { ...doc.rack, wattBoxDisplay: false };
    const result = autoArrange({ ...doc, rack, devices: original.devices }, specs);
    expect(result.unplaced).toEqual([]);
    expect(result.devices.some(p => p.name.includes('WB-800-FP'))).toBe(false);
    const without = { ...doc, rack, devices: result.devices };
    expect(rackChecks(without, specs).every(c => c.ok)).toBe(true);
    expect(rackChecks({ ...without, rack: doc.rack }, specs).some(c => !c.ok)).toBe(true);
    expect(autoArrange(doc, specs)).toEqual(original);
    expect(autoArrange({ ...without, rack: { ...rack, wattBoxDisplay: true } }, specs,
      { ...PROTECH_SETTINGS, wattBoxDisplay: false })).toEqual(original);
  });

  it('keeps a faceplate from the job even when automatic displays are off', () => {
    const { doc, specs } = job(5, power, item('WB-800-FP'));
    doc.rack.wattBoxDisplay = false;
    doc.devices[1].sourceKey = 'job-display:0';
    expect(canAddDisplay(doc, specs)).toBe(false);
    expect(autoArrange(doc, specs).devices.find(p => p.sourceKey === 'job-display:0')?.uBottom).toBe(5);
  });

  it('centers the rear WattBox behind front vents and reuses the specified faceplate and panels', () => {
    const { doc, specs } = job(5, power, item('WB-800-FP'), item('SR-VENT-2U', 2, { depthIn: null }));
    doc.devices.push({ ...placement('SR-VENT-2U', 'second'), sourceKey: 'jobline-2' });
    const result = autoArrange(doc, specs);
    expect(result.unplaced).toEqual([]);
    expect(result.devices.map(p => [p.modelId, p.uBottom, p.face ?? 'front'])).toEqual([
      ['SR-VENT-2U', 1, 'front'], [power.id, 2, 'rear'], ['SR-VENT-2U', 3, 'front'], ['WB-800-FP', 5, 'front'],
    ]);
    expect(result.devices.some(p => p.sourceKey === 'jobline-2')).toBe(true);
    const planned = { ...doc, devices: result.devices };
    expect(rackTotals(planned, specs)).toMatchObject({ ruUsed: 5, outlets: 12 });
    expect(rackChecks(planned, specs).every(check => check.ok)).toBe(true);
    expect(autoArrange(planned, specs)).toEqual(result);
    expect(rackChecks(doc, specs)[0].problems.some(issue => issue.message.includes('rear'))).toBe(true);
  });

  it('keeps each assembly together, even when an existing linked vent is selected', () => {
    const { doc, specs } = job(15, power);
    const first = placeGroup({ ...doc, devices: [] }, specs, { ...doc.devices[0], uBottom: 2 })!;
    const two = placeGroup({ ...doc, devices: first }, specs, { ...placement(power.id, 'second'), uBottom: 9 })!;
    expect(two).toHaveLength(8);
    expect(new Set(two.map(p => p.id)).size).toBe(8);
    const lowerVent = first.find(p => p.uBottom === 1)!;
    const moved = placeGroup({ ...doc, devices: two }, specs, { ...lowerVent, uBottom: 3 })!;
    expect(moved.find(p => p.id === power.id)?.uBottom).toBe(4);
    expect(moved.find(p => p.id === 'second')?.uBottom).toBe(9);
    expect(placeGroup({ ...doc, devices: two }, specs, { ...lowerVent, uBottom: 4 })).toBeNull();
    expect(placeGroup({ ...doc, devices: two }, specs, { ...lowerVent, uBottom: 0 })).toBeNull();
  });

  it('rejects insufficient depth across both faces and missing vents', () => {
    const { doc, specs } = job(5, power, item('SR-VENT-2U', 2, { depthIn: 18 }));
    const placed = autoArrange(doc, specs);
    expect(rackChecks({ ...doc, devices: placed.devices }, specs)[0].ok).toBe(false);
    const withoutVent = placed.devices.filter(p => p.modelId !== 'SR-VENT-2U');
    expect(rackChecks({ ...doc, devices: withoutVent }, specs)[0].ok).toBe(false);
  });

  it('preserves working positions, shelf contents and a bottom expansion gap', () => {
    const { doc, specs } = job(27, item('AN-220-RT'), item('AN-220-SW-R-24-POE'), item('C4-CORE1', 1, { width: 'half' }),
      item('Apple TV', 1, { width: 'half' }), item('Luma NVR'), receiver, item('WB-OVRC-UPS-1100-1', 2, { manufacturer: 'WattBox' }),
      item('Episode Amp', 2), power);
    const out = autoArrange(doc, specs);
    const placed = { ...doc, devices: out.devices };
    const byId = (id: string) => out.devices.find(p => p.id === id)!;
    expect(out.unplaced).toEqual([]);
    expect(byId('AN-220-RT').uBottom).toBe(27);
    expect(byId('AN-220-SW-R-24-POE').uBottom).toBe(25);
    expect(byId('Apple TV').shelfId).toBeTruthy();
    expect(byId('Apple TV').shelfId).toBe(byId('C4-CORE1').shelfId);
    expect(byId('Apple TV').uBottom).toBeGreaterThan(byId('Luma NVR').uBottom);
    expect(byId('Luma NVR').uBottom).toBeGreaterThan(byId('Episode Amp').uBottom);
    expect(byId('Episode Amp').uBottom).toBeGreaterThan(byId(receiver.id).uBottom + 3);
    expect(byId(byId(receiver.id).shelfId!).name).toMatch(/SHELF-FIXED-2U/);
    expect(byId('WB-OVRC-UPS-1100-1').uBottom).toBe(1);
    expect(byId(receiver.id).uBottom).toBeGreaterThanOrEqual(6);
    expect(out.devices.filter(p => p.name.includes('ProTech'))).toHaveLength(1);
    expect(rackChecks(placed, specs).every(check => check.ok)).toBe(true);
    expect(autoArrange(placed, specs)).toEqual(out);
    expect(autoArrange({ ...doc, devices: [...doc.devices].reverse() }, specs)).toEqual(out);
    expect(rackTotals(placed, specs).expansion).toMatchObject({ requiredU: 6, ok: false });
    expect(recommendRackSize(doc, specs)?.heightU).toBe(35);
  });

  it('reports unconfirmed heights and shelf overload, and never truncates a receiver to the shelf height', () => {
    const { doc, specs } = job(12, receiver, item('Unspecified', null));
    const out = autoArrange(doc, specs);
    expect(out.unplaced).toEqual([{ placement: doc.devices[1], reason: 'Rack units not set' }]);
    expect(rackTotals({ ...doc, devices: out.devices }, specs).ruUsed).toBe(6);
    specs.set(receiver.id, { ...receiver, weightLb: 55 });
    expect(rackChecks({ ...doc, devices: out.devices }, specs)[0].problems[0].message).toMatch(/51 lb/);
    expect(recommendRackSize(doc, specs)).toBeNull();
    expect(autoArrange({ ...doc, rack: { ...doc.rack, depthIn: 14 } }, specs).devices).toHaveLength(0);
  });

  it('handles alternate defaults and size recommendations without moving a locked layout', () => {
    const { doc, specs } = job(24, item('Router'), item('Switch'), power);
    const custom = { ...PROTECH_SETTINGS, brandPanel: false, groupOrder: ['switch', 'router', 'sources', 'nvr', 'audio'],
      spacingU: 2, wattBoxDisplay: false };
    const planned = autoArrange(doc, specs, custom);
    expect(planned.devices.find(p => p.id === 'Switch')?.uBottom).toBe(24);
    expect(planned.devices.find(p => p.id === 'Router')?.uBottom).toBe(21);
    expect(planned.devices.some(p => /ProTech|800-FP/.test(p.name))).toBe(false);
    expect(doc.devices.every(p => p.uBottom === 1)).toBe(true);
    expect(recommendRackSize(doc, specs, custom)?.heightU).toBe(12);
    expect(recommendRackSize(doc, specs, { ...custom, reserveMinU: 8 })?.heightU).toBe(18);
    expect(autoArrange({ ...doc, rack: { ...doc.rack, heightU: 3 } }, specs).unplaced[0].placement.modelId).toBe(power.id);
  });
});
