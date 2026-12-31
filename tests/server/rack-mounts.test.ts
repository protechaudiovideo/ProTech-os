import { describe, expect, it } from 'vitest';
import { starters } from '@shared/rack-models';
import { isCore3, isSonosAmp, isSonosAmpMulti, sonosAmpMountCapacity, isSonosAmpMultiMount } from '@shared/rack-placement';
import { autoArrange, isFree, isHalf, placeGroup, rackChecks, type DeviceSpec, type RackDoc } from '@shared/rackbuilder-rules';
import { planWiring } from '@shared/rack-wiring';

const single = 'Sonos Amp Rack Mount', dual = 'RSHA-SONOS-AMP2', multi = 'Amp Multi Rack Mount';
function fixture(...models: string[]) {
  const specs = new Map<string, DeviceSpec>();
  for (const model of models) {
    const seed = starters.find(s => s.model === model)!;
    specs.set(model, { ru: null, depthIn: null, weightLb: null, width: null, watts: null, btuOverride: null,
      poeBudgetW: null, poeDrawW: null, networkPorts: null, outletCount: null, ...seed, id: model });
  }
  const doc: RackDoc = {
    version: 1, rack: { id: 'test', name: 'Test', type: 'floor', heightU: 27, depthIn: 18.25 },
    devices: models.map((modelId, i) => ({ id: String(i), modelId, name: modelId, sourceKey: 'unit-' + i, uBottom: 1 })),
  };
  function arrange() {
    const result = autoArrange(doc, specs);
    const rack = { ...doc, devices: result.devices };
    expect(result.unplaced).toEqual([]);
    expect(rackChecks(rack, specs).flatMap(c => c.problems)).toEqual([]);
    expect(autoArrange(rack, specs)).toEqual(result);
    const at = (index: number) => rack.devices.find(p => p.id === String(index))!;
    return { rack, at };
  }
  return { doc, specs, arrange };
}

describe('model-specific rack supports', () => {
  it('distinguishes amplifier, controller, mount and unrelated inventory lines', () => {
    expect(isSonosAmp({ model: 'Sonos-Amp' })).toBe(true);
    expect(isSonosAmp({ manufacturer: 'Sonos', model: 'Amp' })).toBe(true);
    for (const model of ['Sonos Amp cable', 'Sonos Amp mounting bracket', 'Sonos Amp Multi', 'Sonos Connect:Amp', 'Episode Amp', single])
      expect(isSonosAmp({ model }), model).toBe(false);
    expect(isSonosAmpMulti({ sku: '4S-AMPLTIUS1BLK' })).toBe(true);
    expect(isSonosAmpMultiMount({ sku: '4S-RKMTAWW1BLK', name: single })).toBe(true);
    expect(sonosAmpMountCapacity({ model: '4S-RKMTAWW1BLK', name: single })).toBe(0);
    expect(sonosAmpMountCapacity({ manufacturer: 'Sonos', model: 'Amp Rack Mount' })).toBe(1);
    expect(sonosAmpMountCapacity({ manufacturer: 'RackStackMount', model: 'Amp Rack Mount' })).toBe(1);
    expect(sonosAmpMountCapacity({ manufacturer: 'Middle Atlantic', name: '2 RU Anodized Custom Shelf For (2) Sonos Amps' })).toBe(2);
    expect(isCore3({ model: 'C4-CORE3' })).toBe(true);
    expect(isCore3({ model: 'Control4 CORE 3 bracket' })).toBe(false);
    expect(isCore3({ model: 'C4-CORE3 Cable' })).toBe(false);
  });

  it('gives a legacy half-width CORE 3 the entire 1U rail and reuses the existing Strong shelf under the Amp', () => {
    const { specs, arrange } = fixture('CORE 3', 'Amp', 'SR-SHELF-2U', 'Amp Multi');
    const core = specs.get('CORE 3')!;
    core.width = 'half';
    expect(isHalf(core)).toBe(false);
    const { at, rack } = arrange();
    expect(at(0).shelfId).toBeUndefined();
    expect(at(0).side).toBeUndefined();
    expect(at(1)).toMatchObject({ shelfId: '2', groupId: '2', uBottom: at(2).uBottom });
    expect(at(3).shelfId).toBeUndefined();
    expect(rack.devices.filter(p => /shelf/i.test(p.name))).toEqual([at(2)]);
    expect(isFree(rack, specs, at(0).uBottom, 1, 'right')).toBe(false);
  });

  it.each([[18.25, 'Strong SR-SHELF-FIXED-2U'], [14, 'Strong SR-SHELF-FIXED-2U-9D']] as const)(
    'adds one suitable 2U shelf for a pair of standard Amps in a %s inch rack', (depth, name) => {
      const { doc, arrange } = fixture('Amp', 'Amp');
      doc.rack.depthIn = depth;
      const { at, rack } = arrange();
      const shelves = rack.devices.filter(p => /shelf/i.test(p.name));
      expect(shelves.map(p => p.name)).toEqual([name]);
      expect(at(0)).toMatchObject({ shelfId: shelves[0].id, side: 'left' });
      expect(at(1)).toMatchObject({ shelfId: shelves[0].id, side: 'right' });
    });

  it('uses the actual single and Multi kits once, preserving project identities and both sides of the rail', () => {
    const { specs, arrange } = fixture('Amp', single, 'Amp Multi', multi, 'CORE 3');
    const { rack, at } = arrange();
    expect(at(0)).toMatchObject({ side: 'right', shelfId: '1', uBottom: at(1).uBottom });
    expect(at(2)).toMatchObject({ shelfId: '3', uBottom: at(3).uBottom });
    expect(at(1).sourceKey).toBe('unit-1');
    expect(at(3).sourceKey).toBe('unit-3');
    expect(rack.devices.some(p => /shelf/i.test(p.name))).toBe(false);
    expect(isFree(rack, specs, at(0).uBottom, 2, 'left')).toBe(false);
    expect(placeGroup(rack, specs, { ...at(0), id: 'extra', uBottom: at(0).uBottom, side: 'left' })).toBeNull();
    const moved = placeGroup(rack, specs, { ...at(0), uBottom: 2, side: 'left' })!;
    expect(moved.find(p => p.id === '0')).toMatchObject({ uBottom: 2, side: 'right' });
    expect(moved.find(p => p.id === '1')?.uBottom).toBe(2);
  });

  it('respects the capacities of the single and double mounts and adds a shelf only for overflow', () => {
    const { at, rack } = fixture('Amp', 'Amp', 'Amp', 'Amp', dual, single).arrange();
    const amps = [at(0), at(1), at(2), at(3)];
    expect(amps.filter(a => a.shelfId === '4')).toHaveLength(2);
    expect(amps.filter(a => a.shelfId === '5')).toHaveLength(1);
    expect(rack.devices.filter(p => /SHELF-FIXED-2U/i.test(p.name))).toHaveLength(1);
  });

  it('never connects a dedicated mount to power or the network', () => {
    const { specs, arrange } = fixture('Amp', single, 'Amp Multi', multi, 'WB-800-IPVM-12', 'AN-220-SW-R-24-POE');
    const { rack } = arrange();
    const wiring = planWiring(rack, specs, []);
    expect(wiring.panels).toHaveLength(2);
    for (const panel of wiring.panels) {
      const keys = panel.sockets.map(s => s.sourceKey);
      expect(keys).toContain('unit-0');
      expect(keys).toContain('unit-2');
      expect(keys).not.toContain('unit-1');
      expect(keys).not.toContain('unit-3');
    }
  });
});
