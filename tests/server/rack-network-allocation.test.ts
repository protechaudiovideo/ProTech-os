import { describe, expect, it } from 'vitest';
import { editWiringLabel, panelSockets, planWiring, swapWiring, type NetworkReservations, type RackEndpoint, type WiringPlan } from '@shared/rack-wiring';
import { editWiringPath, orientNetwork, traceSocket } from '@shared/wiring-paths';
import type { DeviceSpec, RackDoc } from '@shared/rackbuilder-rules';

const router = 'AN-220-RT', main = 'AN-620-SW-R-24-POE', edge = 'AN-110-SW-R-16';
const client = (sourceKey: string, model: string, poeDrawW: number | null = null): RackEndpoint =>
  ({ sourceKey, name: model, model, location: 'Office', manufacturer: null, category: null, poeDrawW });
const t5 = client('screen', 'C4-T5IW8-WH');
const lutron = client('lights', 'Lutron RadioRA 3 Processor');
const tv = client('tv', 'Samsung TV');
function build(models: string[], lines: RackEndpoint[], previous?: WiringPlan, held?: NetworkReservations) {
  const devices = models.map((id, i) => ({ id, modelId: id, name: id, sourceKey: id, uBottom: 30 - i }));
  const doc: RackDoc = { version: 1, rack: { id: 'rack', name: 'Utility', heightU: 32, depthIn: 20, type: 'floor' }, devices };
  const specs = new Map<string, DeviceSpec>(models.map(model => [model, {
    id: model, model, manufacturer: null, category: null, ru: 1, depthIn: null, width: 'full', weightLb: null, watts: 20,
    btuOverride: null, poeDrawW: null, poeBudgetW: null, networkPorts: null, outletCount: null,
  }]));
  return planWiring(doc, specs, lines, previous, held);
}

describe('rack network allocation', () => {
  it('upgrades a legacy two-switch plan, keeping field notes while reclaiming unused copper and PoE', () => {
    const models = [router, main, edge];
    const preexisting = [
      ...Array.from({ length: 9 }, (_, i) => client('indoor' + i, 'AN-530-AP-I')),
      client('entry', 'UVC-G6-Entry'), client('outdoor', 'AN-520-AP-O'),
      ...Array.from({ length: 9 }, (_, i) => client('camera' + i, 'UVC-G6-Turret')),
      ...Array.from({ length: 3 }, (_, i) => client('audio' + i, 'Sonos Beam')),
    ];
    const before = build(models, preexisting);
    const [core, secondary] = before.panels;
    expect(core.usedW).toBe(400.82);
    delete core.sfpSockets;
    Object.assign(core.sockets[23], { reserved: true, label: 'Uplink · Router', sourceKey: router });
    secondary.sockets[15] = { number: 16, label: 'Reserved uplink', reserved: true };
    const extras = [client('table', 'Control4 T4 Series Tabletop Touchscreen'), t5,
      client('screen2', 'Control4 T5 Series In-Wall Touchscreen 8" White'),
      client('zones','QC-PROSIXC2W'), client('other','Smart TV')];
    for (const [i, extra] of extras.entries())
      Object.assign(secondary.sockets[i], { sourceKey: extra.sourceKey, autoLabel: extra.name,
        label: i === 1 || i === 2 ? 'Control4 T5 · Verify power before patching, no PoE here' : 'Do not patch · ' + extra.name });
    const previous = JSON.stringify(before);
    const lines = [...preexisting, ...extras, lutron, tv];
    const plan = build(models, lines, before);
    expect(JSON.stringify(before)).toBe(previous);
    const [a,b] = plan.panels;
    expect(a.sockets.slice(20,23).map(s => [s.sourceKey,s.watts])).toEqual([['screen',13],['screen2',13],['lights',4]]);
    expect(a.sockets[20].label).not.toContain('no PoE');
    expect(a.sockets[20].previousLabel).toContain('no PoE here');
    expect(a.sockets[20].note).toBeUndefined();
    expect(a.usedW).toBe(430.82);
    expect(a.sockets[23].sourceKey).toBeUndefined();
    expect(b.sockets.filter(s=>s.sourceKey?.startsWith('audio'))).toHaveLength(3);
    expect(b.usedW).toBe(0);
    expect(a.sfpSockets?.[0]).toMatchObject({ medium: 'sfp+', number: 25, sourceKey: router, pairedPort: 'lan-1', pairedDeviceId: router });
    expect(a.sfpSockets?.[0].note).toMatch(/RJ45.*2.5 Gb/);
    expect(a.sfpSockets?.[1]).toMatchObject({ number: 26, sourceKey: edge, downstream: true, pairedNumber: 16, pairedDeviceId: edge });
    expect(b.sfpSockets).toBeUndefined();
    expect(b.sockets[15]).toMatchObject({ reserved: true, pairedNumber: 26, pairedDeviceId: main, sourceKey: main });
    const route = traceSocket(plan, b, b.sockets.find(s => s.sourceKey === 'tv')!);
    expect(route.steps.join(' → ')).toMatch(/Router.*SFP\+ 25.*SFP\+ 26.*Port 16.*Samsung TV/);
    expect(route.warnings).toEqual([]);
    expect(plan.networkSkips?.map(s => s.sourceKey)).toEqual(['table','zones','other']);
    expect(plan.networkSkips?.every(s => s.reason.startsWith('Do not patch'))).toBe(true);
    expect(plan.networkClients?.some(c => c.sourceKey === 'other')).toBe(false);
    expect(plan.warnings.join(' ')).not.toContain('no available');
    const rebuilt = build(models, lines, plan);
    expect(rebuilt.panels).toEqual(plan.panels);
    expect(rebuilt.networkSkips).toEqual(plan.networkSkips);
  });

  it('distinguishes tabletop Wi-Fi and alarm wiring from in-wall touchscreens and never assigns a PoE client to a dry jack', () => {
    const lines = [client('table','C4-T4T10-WH'),client('zones','Resideo ProSeries Hardwired-to-Six Wireless Converter'),
      client('wall','C4-T4IW8-BL'),t5,lutron,tv];
    const plan = build([router,edge],lines);
    expect(plan.networkSkips?.map(c => c.sourceKey)).toEqual(['table','zones']);
    expect(plan.networkClients?.filter(c=>c.poeRequired).map(c => c.watts)).toEqual([13,13,4]);
    expect(plan.panels[0].sockets.filter(s => s.sourceKey).map(s => s.sourceKey)).toEqual(['tv',router]);
    expect(plan.warnings.filter(w => w.includes('no available PoE'))).toHaveLength(3);
    expect(plan.panels[0].sockets[15]).toMatchObject({ pairedPort: 'lan-1' });
  });

  it('pairs native gateway and switch SFP+ LAN jacks, keeps WAN free, and traces and edits the two switch ends', () => {
    const models = ['UDM-Pro', 'USW-Pro-24-POE', main];
    const plan = build(models, [tv]);
    const [a,b] = plan.panels;
    expect(a.sfpSockets?.[0]).toMatchObject({ pairedPort: 'lan-11', sourceKey: 'UDM-Pro', medium: 'sfp+' });
    expect(a.sfpSockets?.[1]).toMatchObject({ pairedNumber: 25, downstream: true });
    expect(b.sfpSockets?.[0]).toMatchObject({ pairedNumber: 26, medium: 'sfp+' });
    expect(a.sockets.concat(b.sockets).some(s => s.reserved)).toBe(false);
    const edited = editWiringLabel(plan, { deviceId: main, number: 25, label: 'Closet uplink' })!;
    const routed = editWiringPath(edited, { deviceId: main, number: 25, path: { run: 'A-18' } })!;
    const rebuilt = build(models, [tv], routed);
    const input = rebuilt.panels[1].sfpSockets![0];
    expect(input).toMatchObject({ label: 'Closet uplink', path: { run: 'A-18' } });
    expect(traceSocket(rebuilt, rebuilt.panels[1],input).steps.join(' → ')).toMatch(/LAN 11.*SFP\+ 26.*A-18.*SFP\+ 25/);
    expect(editWiringPath(routed, { deviceId: a.deviceId, number: 26, path: { run: 'a-18' } })).toBeNull();
  });

  it('orients a manually repatched cascade from the gateway even if the edge switch is first', () => {
    const plan = build([router,main,edge], [tv]);
    const [parent, child] = plan.panels;
    const a = parent.sfpSockets![1], b = child.sockets[15];
    for (const end of [a,b]) {
      end.manual = true;
      delete end.downstream;
    }
    plan.panels.reverse();
    orientNetwork(plan);
    expect(a.downstream).toBe(true);
    expect(b.downstream).toBe(false);
    expect(traceSocket(plan,child,b).steps.join(' → ')).toMatch(/Router.*SFP\+ 25.*SFP\+ 26.*Port 16/);
    for (const end of [a,b]) delete end.downstream;
    parent.sfpSockets![0] = { number: 25, medium: 'sfp+', label: 'Spare' };
    orientNetwork(plan);
    expect(a.downstream).toBeUndefined();
    expect(b.downstream).toBeUndefined();
    expect(plan.warnings.join(' ')).toContain('single upstream feed');
    parent.feed = 'Room 1 router';
    orientNetwork(plan);
    expect(a.downstream).toBe(true);
    expect(b.downstream).toBe(false);
  });

  it('keeps manual moves and reserves editor capacity without charging for the same endpoint twice', () => {
    const models = [router, 'USW-16-POE'];
    const original = build(models, [tv]);
    expect(original.panels[0].sockets[8].sourceKey).toBe('tv');
    const moved = swapWiring(original,{ deviceId: models[1], from: 9, to: 2 })!;
    const plan = build(models, [tv,t5,lutron,client('ap','IP camera',30)], moved,
      { sourceKeys: new Set(['screen']), sockets: [{ deviceId: models[1], number: 1, watts: 13 }] });
    const sw = plan.panels[0];
    expect(sw.sockets[0]).toEqual({ number: 1, label: 'Spare', poeMaxW: 32 });
    expect(sw.sockets[1]).toMatchObject({ sourceKey: 'tv', manual: true });
    expect(sw.usedW).toBe(4);
    expect(sw.sockets.some(s => s.sourceKey === 'screen' || s.sourceKey === 'ap')).toBe(false);
    expect(plan.networkClients?.map(c=>c.sourceKey)).toContain('screen');
    expect(plan.warnings.join(' ')).toContain('no available PoE');
  });

  it('preserves accepted copper and SFP numbers and an externally powered endpoint without inventing a switch load', () => {
    const models = [router,main,edge];
    const endpoints = [
      { ...client(router,router), networkClients: [{ number: 1, sourceKey: main, label: 'Core', watts: 0 }] },
      { ...client(main,main), assignedNetwork: true, networkUplink: 7,
        networkClients: [{ number: 26, sourceKey: edge, label: 'Edge', watts: 0 }] },
      { ...client(edge,edge), assignedNetwork: true, networkUplink: 2,
        networkClients: [{ number: 6, sourceKey: 'lights', label: 'Controls', watts: 4, injector: 'Power injector' }] },
      { ...lutron, assignedNetwork: true },
    ];
    const plan = build(models,endpoints);
    const [a,b] = plan.panels;
    expect(a.sockets[6]).toMatchObject({ sourceKey: router, reserved: true });
    expect(a.sfpSockets?.[1]).toMatchObject({ sourceKey: edge, pairedNumber: 2, downstream: true });
    expect(b.sockets[1]).toMatchObject({ sourceKey: main, pairedNumber: 26 });
    expect(b.sockets[5]).toMatchObject({ sourceKey: 'lights', path: { injector: 'Power injector' }, watts: 0 });
    expect(b.usedW).toBe(0);
    expect(plan.networkClients?.find(c => c.sourceKey === 'lights')).toMatchObject({ watts: 4, poeRequired: true });
    expect(plan.panels.flatMap(panelSockets).filter(s => s.sourceKey === 'lights')).toHaveLength(1);
    expect(build(models,endpoints,plan).warnings).toEqual(plan.warnings);
  });
});
