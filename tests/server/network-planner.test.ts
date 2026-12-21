import { describe, it, expect } from 'vitest';
import { calculateNetwork, hardwareFor, NETWORK_HARDWARE } from '@shared/network-planner';
import type { NetworkNode } from '@shared/network-types';
const calc = (...nodes: NetworkNode[]) => calculateNetwork({ nodes });
const root = { id: 'root', sku: 'USW-Pro-Max-24-PoE' };
const flex = { id: 'flex', sku: 'USW-Flex', parent: 'root' };
const cam = { id: 'cam', sku: 'UVC-G6-Turret-W', parent: 'flex' };
const cams = [cam, { ...cam, id: 'cam2' }];
const clients = (n: number, sku = 'LAN', parent = root.id) =>
  Array.from({ length: n }, (_, i) => ({ id: 'client' + i, sku, parent }));
describe('Network Planner', () => {
  it('resolves exact catalog aliases and excludes lookalikes', () => {
    for (const hw of NETWORK_HARDWARE)
      for (const key of [hw.sku, ...(hw.aliases ?? [])]) expect(hardwareFor(key.toLowerCase())).toBe(hw);
    expect(hardwareFor('USW-Flex-Utility')).toBeUndefined();
    expect(hardwareFor('USW-Flex (46W)')?.sku).toBe('USW-Flex');
    expect(hardwareFor('USW-Pro-XG-48-PoE (1080W)')?.budgets?.AC).toBe(972);
  });
  it.each([
    ['AN-220-SW-R-16-POE', 10],
    ['USW-16-POE (42W)', 10],
    ['AN-220-SW-R-24-POE', 18],
    ['USW-Pro-24-PoE', 18],
    ['USW-48-PoE', 38],
  ] as const)('counts copper uplinks and leaves expansion on %s', (sku, limit) => {
    const r = { ...root, sku };
    const pass = calc(r, ...clients(limit - 1), { id: 'dark', sku: 'LAN', dark: true });
    expect(pass).toMatchObject({ status: 'pass', devices: limit - 1, dark: 1, switches: [{ used: limit, limit }] });
    expect(calc(r, ...clients(limit)).issues).toContainEqual(
      expect.objectContaining({ code: 'expansion', level: 'error' }),
    );
    expect(calc({ ...r, existing: true }, ...clients(limit)).status).toBe('review');
    expect(
      calc({ ...r, uplink: hardwareFor(sku)!.ports!.at(-1)!.number, cableMbps: 1000 }, ...clients(limit)).status,
    ).toBe('pass');
  });
  it('calculates child demand once and allocates a high-power feed when needed', () => {
    const fail = calc(root, { ...flex, port: 1 }, ...cams);
    expect(fail.status).toBe('fail');
    expect(fail.switches[1]).toMatchObject({ watts: 25, budget: 20 });
    expect(fail.issues.some((i) => i.message.includes('Try free port'))).toBe(true);
    const pass = calc(root, flex, ...cams);
    expect(pass.status).toBe('pass');
    expect(pass.devices).toBe(2);
    expect(pass.switches).toMatchObject([
      { used: 2, watts: 30, reserved: 36 },
      { used: 3, watts: 25, reserved: 30, budget: 46 },
    ]);
    expect(pass.links.find((l) => l.id === 'flex')).toMatchObject({ uplink: 1, feed: 'PoE++', watts: 30 });
  });
  it.each([
    ['PoE+', 16, 'fail'],
    ['PoE++', 46, 'pass'],
    ['PoE+++', 76, 'pass'],
  ] as const)('applies a %s feed on Flex 2.5G PoE', (feed, budget, status) => {
    const plan = calc({ ...root, sku: 'USW-Pro-XG-48-PoE' }, { ...flex, sku: 'USW-Flex-2.5G-8-PoE', feed }, ...cams);
    expect(plan.status).toBe(status);
    expect(plan.switches[1].budget).toBe(budget);
    expect(plan.switches[0].watts).toBe(39);
  });
  it('requires the exact adapter and carries no DC load on a fiber uplink', () => {
    const child = { ...flex, sku: 'USW-Flex-2.5G-8-PoE', port: 25, uplink: 9, cableMbps: 10000 };
    expect(calc(root, { ...child, feed: 'AC' }, ...cams).status).toBe('fail');
    const pass = calc(root, { ...child, injector: 'UACC-Adapter-AC-210W' }, ...cams);
    expect(pass.status).toBe('pass');
    expect(pass.switches).toMatchObject([
      { used: 1, watts: 0 },
      { used: 2, budget: 196 },
    ]);
    expect(pass.links[1].speed).toBe(10000);
  });
  it('honors locked assignments and input-only ports', () => {
    const plan = calc(root, { ...flex, locked: true, port: 1 }, { ...cam, port: 1 });
    expect(plan.status).toBe('fail');
    expect(plan.links.find((l) => l.id === 'flex')?.port).toBe(1);
    expect(calc(root, { ...flex, port: 24 }, ...cams, { ...cam, parent: 'root', id: 'extra', port: 24 }).status).toBe(
      'fail',
    );
  });
  it('never downgrades the required PoE type for a lower steady draw', () => {
    const ap = { id: 'ap', sku: 'AN-530-AP-I', parent: 'root' };
    expect(calc({ ...root, sku: 'AN-220-SW-R-24-POE' }, ap).status).toBe('fail');
    expect(calc(root, { ...ap, port: 1 }).status).toBe('fail');
    expect(calc(root, ap).status).toBe('pass');
    expect(calc(root, { ...ap, feed: 'passive' }).status).toBe('fail');
  });
  it('distinguishes an electrical overload, reserve shortfall and unknown rating', () => {
    const r = { ...root, sku: 'USW-16-POE' };
    expect(calc(r, ...clients(3, 'UVC-G6-Turret')).status).toBe('review');
    expect(calc(r, ...clients(4, 'UVC-G6-Turret')).status).toBe('fail');
    expect(calc(r, ...clients(1, 'UNKNOWN-POE'))).toMatchObject({ status: 'review', switches: [{ watts: null }] });
    expect(calc(cam).status).toBe('fail');
    expect(calc({ ...cam, parent: undefined }).status).toBe('review');
  });
  it('handles two downstream switches, with injected power off the primary budget', () => {
    const leaf = { id: 'leaf', parent: 'flex', sku: 'USW-Flex' };
    const plan = calc(root, flex, leaf, { ...cam, parent: 'leaf' });
    expect(plan.switches.map((s) => s.watts)).toEqual([22.5, 17.5, 12.5]);
    expect(calc(root, { ...flex, injector: 'U-PoE++' }, ...cams).switches[0].watts).toBe(0);
    expect(calc(root, { ...flex, injector: 'U-PoE' }, ...cams).status).toBe('fail');
  });
  it('computes throughput on each path, excludes local traffic and limits injector links', () => {
    const ap = { id: 'ap', sku: 'U7-Pro', parent: 'root' };
    const limited = calc(root, ap);
    expect(limited.links[1].speed).toBe(2500);
    expect(limited.issues.some((i) => i.code === 'ceiling')).toBe(true);
    expect(limited.status).toBe('pass');
    expect(calc({ ...root, cableMbps: 1000 }, { ...ap, requiredMbps: 2500 }).status).toBe('fail');
    expect(calc(root, { ...ap, requiredMbps: 2500 }).status).toBe('pass');
    expect(
      calc(
        root,
        { ...ap, requiredMbps: 2500, injector: 'U-PoE+', destination: 'nas' },
        { id: 'nas', sku: 'LAN', parent: 'root' },
      ).status,
    ).toBe('fail');
    const loads = clients(2).map((n) => ({ ...n, trafficMbps: 600 }));
    expect(calc({ ...root, cableMbps: 1000 }, ...loads).status).toBe('fail');
    const local = calc(
      root,
      ...loads.map((n, i) => ({ ...n, destination: 'nas' + i })),
      { id: 'nas0', sku: 'LAN', parent: 'root' },
      { id: 'nas1', sku: 'LAN', parent: 'root' },
    );
    expect(local.status).toBe('pass');
    expect(local.links[0].trafficMbps).toBe(0);
    expect(local.links.find((l) => l.id === 'nas0')?.trafficMbps).toBe(600);
  });
  it('detects cycles, duplicate ids and unreachable destinations', () => {
    expect(calc({ ...root, parent: 'flex' }, flex).status).toBe('fail');
    expect(calc(root, root).status).toBe('fail');
    expect(calc(root, { ...cam, parent: 'root', destination: 'missing' }).status).toBe('fail');
  });
  it('reserves only LAN ports on gateways', () => {
    const plan = calc({ ...root, sku: 'UDM-SE (180W)' }, ...clients(2, 'U7-Pro'));
    expect(plan.status).toBe('pass');
    expect(plan.switches[0]).toMatchObject({ used: 2, capacity: 8, budget: 180 });
    expect(calc({ ...root, sku: 'UDM-SE' }, ...clients(3, 'U7-Pro')).status).toBe('fail');
  });

  it('keeps all eight high-powered ports available for devices on a Pro 24', () => {
    const r = calc({ ...root, sku: 'USW-Pro-24-PoE' }, ...clients(8, 'AN-530-AP-I'));
    expect(r.status).toBe('pass');
    expect(r.links[0].uplink).toBeLessThanOrEqual(16);
    expect(r.links.slice(1).every((l) => l.port > 16)).toBe(true);
  });
  it('matches each supply to a powered device without double counting ports', () => {
    const supply = { id: 'ac', sku: 'UACC-Adapter-AC-210W' };
    const child = { ...flex, sku: 'USW-Flex-2.5G-8-PoE', injector: supply.sku };
    const plan = calc(root, supply, child, ...cams);
    expect(plan).toMatchObject({
      status: 'pass',
      devices: 2,
      switches: [
        { watts: 0, used: 2 },
        { watts: 25, budget: 196 },
      ],
    });
    expect(calc(root, supply).status).toBe('review');
    expect(calc(root, supply, child, { ...child, id: 'extra' }).status).toBe('fail');
    expect(calc(root, supply, { ...child, feed: 'PoE++' }).status).toBe('fail');
    expect(calc(root, { ...supply, parent: 'root' }).status).toBe('fail');
  });
  it('keeps known overloads visible when one additional draw is unknown', () => {
    const result = calc({ ...root, sku: 'USW-16-POE' }, ...clients(4, 'UVC-G6-Turret'), {
      id: 'missing',
      sku: 'UNKNOWN-POE',
      parent: 'root',
    });
    expect(result.status).toBe('fail');
    expect(result.switches[0].watts).toBeNull();
    expect(result.issues.some((i) => i.code === 'budget')).toBe(true);
  });
  it('requires review of multiple disconnected roots', () => {
    expect(calc(root, { ...root, id: 'isolated' }).status).toBe('review');
  });

  it('warns before connecting passive power and keeps injection off the parent budget', () => {
    const result = calc(root, { ...cam, parent: 'root', injector: 'U-PoE' });
    expect(result.status).toBe('review');
    expect(result.issues.some((i) => i.code === 'passive-injector')).toBe(true);
    expect(result.links[1].watts).toBe(12.5);
    expect(result.switches[0].watts).toBe(0);
    expect(calc(root, { ...flex, injector: 'U-PoE++' }, ...cams).status).toBe('pass');
  });
  it('shows class reservations separately from the rated load and planning allowance', () => {
    const result = calc({ ...root, sku: 'USW-16-POE' }, ...clients(2, 'AN-520-AP-I'));
    expect(result.status).toBe('pass');
    expect(result.issues.some((i) => i.code === 'class-reservation')).toBe(true);
    expect(result.switches[0]).toMatchObject({ watts: 30.56, reserved: 36.68 });
  });
  it('prevents hiding an active device as an unused prewire', () => {
    expect(calc(root, { ...cam, dark: true, parent: 'root' }).status).toBe('fail');
  });

  it('reserves multi-gig ports for measured requirements before optional speed', () => {
    const aps = clients(8, 'U7-Pro').map((n) => ({ ...n, requiredMbps: 2500 }));
    const withFasterDevice = calc(
      { ...root, uplink: 1 },
      ...aps.map((n) => ({ ...n, destination: 'nas' })),
      { id: 'optional', sku: 'U7-Pro-XGS', parent: 'root' },
      { id: 'nas', sku: 'LAN', parent: 'root' },
    );
    // An actual 1G NAS defeats the requested speed, even when all AP links fit.
    expect(withFasterDevice.issues.some((i) => i.node === 'nas' && i.code === 'speed')).toBe(true);
    expect(withFasterDevice.links.filter((l) => l.id.startsWith('client')).every((l) => l.speed === 2500)).toBe(true);
    expect(withFasterDevice.links.find((l) => l.id === 'optional')?.speed).toBe(1000);
  });
  it('never suggests a port consumed by another manual assignment', () => {
    const fixed = clients(8).map((n, i) => ({ ...n, port: i + 17 }));
    const result = calc({ ...root, sku: 'USW-Pro-24-PoE' }, { ...flex, port: 1 }, ...fixed, ...cams);
    expect(result.status).toBe('fail');
    expect(result.issues.some((i) => i.message.includes('Try free port'))).toBe(false);
  });
});
