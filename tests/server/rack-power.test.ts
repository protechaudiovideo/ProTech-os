import { expect, it } from 'vitest';
import { rackModels } from '@shared/rack-art';
import { evidence, powerFields } from '@shared/rack-power';
import { rackTotals, type DeviceSpec, type RackDoc } from '@shared/rackbuilder-rules';
import { planWiring } from '@shared/rack-wiring';

it('requires an input figure or an explicit research outcome for each library model', () => {
  for (const d of rackModels) {
    const ref = evidence[d.model];
    if (d.watts == null) expect(ref, d.model).toBeDefined();
    if (!ref) continue;
    expect(ref.note.length).toBeGreaterThan(10);
    if (ref.basis === 'unknown') expect(ref.watts).toBeUndefined();
    else {
      expect(ref.watts).toBeGreaterThan(0);
      expect(new URL(ref.url).protocol).toBe('https:');
    }
    expect(powerFields({ ...d, watts: null }).power.basis, d.model).toBe(ref.basis);
  }
  for (const key of Object.keys(evidence)) expect(rackModels.filter(d => d.model === key), key).toHaveLength(1);
});

it('distinguishes exact aliases, manual overrides, standby, DC ratings and missing AC input', () => {
  const amp = { manufacturer: 'Sonos', model: 'Amp' };
  expect(powerFields(amp)).toMatchObject({ watts: null, power: { basis: 'standby', watts: 7.3 } });
  expect(powerFields({ ...amp, model: 'Amp Multi' })).toMatchObject({ watts: 180, power: { basis: 'typical' } });
  expect(powerFields({ ...amp, model: 'Port' })).toMatchObject({ watts: null, power: { basis: 'supply', watts: 12 } });
  expect(powerFields({ ...amp, model: 'Amp Multi', sku: 'Amp' }).watts).toBeNull();
  expect(powerFields({ manufacturer: 'Other', model: 'Amp Multi' }).watts).toBeNull();
  expect(powerFields({ ...amp, name: 'Replacement adapter' }).power.basis).toBe('unknown');
  for (const watts of [0, 99]) expect(powerFields({ ...amp, watts })).toMatchObject({ watts, power: { derived: false } });
  expect(powerFields({ model: 'C4-CORE3' }).watts).toBe(18);
  expect(powerFields({ brand: 'Roku', model: 'Ultra', sku: 'ROKU-ULTRA-3' }).watts).toBe(4.5);
  expect(powerFields({ brand: 'Roku', model: 'Ultra' }).watts).toBeNull();
  for (const model of ['WB-800-IPVM-12', 'XLS 1502', 'OR500LCDRM1U', 'X1 TV Box'])
    expect(powerFields({ model })).toMatchObject({ watts: null, power: { needsReview: true } });
});

it('keeps DC and standby out of AC and heat, and maps three PoE feeds separately', () => {
  const specs = new Map<string, DeviceSpec>();
  const doc: RackDoc = { version: 1, rack: { id: 'r', name: 'AV', heightU: 42, depthIn: 22, type: 'floor' }, devices: [] };
  for (const model of ['AN-620-SW-R-24-POE', 'MC-TX1-RACK', 'QIO-GP8X8', 'Amp', 'Amp Multi', 'WB-800-IPVM-12', 'Port']) {
    const d = rackModels.find(x => x.model === model)!;
    doc.devices.push({ id: model, modelId: model, name: model, sourceKey: model, uBottom: 40 - specs.size * 3 });
    specs.set(model, { id: model, manufacturer: d.manufacturer, model, category: d.category, ru: 1, width: 'full', depthIn: 12,
      weightLb: null, btuOverride: null, poeDrawW: null, poeBudgetW: d.poeBudgetW ?? null,
      networkPorts: d.networkPorts ?? null, outletCount: d.outletCount ?? null, ...powerFields(d) });
  }
  const plan = planWiring(doc, specs, []);
  expect(rackTotals(doc, specs, plan)).toMatchObject({ watts: 268.5, estimatedWattsCount: 2, unknown: { watts: 3 },
    btu: Math.round(268.47 * 3.412141633), poeUsedW: 61.6 });
  const ports = plan.panels.find(p => p.kind === 'network')!.sockets;
  expect(ports.filter(s => s.watts === 15.4)).toHaveLength(4);
  const pdu = plan.panels.find(p => p.kind === 'power')!;
  expect(pdu.usedW).toBeCloseTo(268.47);
  expect(pdu.sockets.filter(s => s.sourceKey).map(s => s.sourceKey)).not.toContain('QIO-GP8X8');
});
