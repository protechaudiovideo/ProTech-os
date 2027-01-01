import { expect, it } from 'vitest';
import { profiles } from '../../server/rackbuilder/lib/signals';
import { terminalLayout } from '../../client/src/pages/rackbuilder/terminal-layout';

// Keep catalog identities independent of the renderer. Resolve fresh port
// definitions just as the project importer does, including every kit chassis.
const models = [
  ['ASUS', 'NUC13ANHi5'],
  ['AVPro Edge', 'AC-MV-41'],
  ['Apple', 'TV 4K 128 GB (Wi-Fi and Ethernet)', 'A1842'],
  ['Autonomic', 'MA4', 'AU-M3', 'AU-MMS-1E'],
  ['Barco', 'ClickShare C-10'],
  ['Behringer', 'X32 RACK', 'XR18'],
  ['Binary', 'B-660-MTRX-4x4', 'B-660-MTRX-8X8'],
  ['Bluesound Professional', 'B100S'],
  ['Bose Professional', 'ESP-880A'],
  ['Crestron', 'CP4'],
  ['Crown', 'XLS 1502'],
  ['Denon', 'HEOS Link HS2'],
  ['Episode', 'EA-AMP-8D-70A', 'EA-DYN-8D-100', 'EA-DYN-12D-100', 'EA-RSP-16D-100', 'EA-AMP-HYB-2D-1000',
    'EA-COM-DSP-8-4', 'EA-300-LYNK', 'EA-RSP-2D-200', 'EA-RSP-8D-100', 'EA-RSP-12D-100'],
  ['GMKtec', 'G5S'],
  ['Global Caché', 'IP2IR'],
  ['HEOS', 'HEOS AMP HS2'],
  ['IC Realtime', 'NVR-EG08POE-1U4K1', 'NVR-MX08POE-1U16MP1-10TB'],
  ['JBL', 'CSMA 2120'],
  ['Just Add Power', 'MC-TX1-RACK'],
  ['K-Array', 'KA02 I', 'KA04', 'Kommander-KA14', 'KA18', 'Kommander-KA28', 'Kommander-KA34', 'KA68'],
  ['LEA Professional', 'LEA-CONNECT-354', 'CS168', 'LEA-CONNECT-168D'],
  ['Luma Surveillance', 'LUM-221-NVR-8CH-0T', 'LUM-221-NVR-8CH-4T'],
  ['Marantz', 'AV 20', 'AV 30'],
  ['OREI', 'UHD48-EX230-K', 'UHD44-EXB400R-K'],
  ['Panasonic', 'DP-UB820-K'],
  ['Q-SYS', 'Core 110f'],
  ['QSC', 'SPA-QF 60X4', 'MP-M80', 'QIO-GP8X8', 'QIO-ML2X2'],
  ['Russound', 'D850'],
  ['Shure', 'BLX24R/SM58-H10', 'SLXD14D-H55', 'SLXD24/B58-H55', 'SLXD24D+/B58-G57', 'SLXD24D/SM58'],
  ['Sonance', 'DSP 2-750 MKIII'],
  ['Sonifex', 'RB-UL4'],
  ['Sonos', 'Port', 'Connect:Amp'],
  ['Sony', 'UBPX700U'],
  ['Triad Speakers', 'TS-PAMP4-125-V2', 'TS-PAMP8-125-V2', 'TS-AMS8-V2', 'TS-AMS16', 'TS-SA1-200'],
  ['UniFi', 'UNVR-G2'],
  ['Verizon', 'Fios TV One', 'Fios TV One Mini'],
  ['Xfinity', 'X1 TV Box'],
  ['Zero-Ohm Systems', 'Renegade 2K-2'],
].flatMap(([brand, ...list]) => list.map(model => ({ brand, model })));

it('keeps all 77 rack catalog entries in the illustration checks', () => {
  expect(models).toHaveLength(77);
  expect(new Set(models.map(m => m.brand + ' ' + m.model)).size).toBe(77);
});

it.each(models)('$brand $model maps each signal to a valid, separate target or alternate role', ({ brand, model }) => {
  const parts = profiles({ brand, model, sku: '', name: '', category: '' });
  if (brand === 'OREI') {
    expect(parts.map(p => p.part)).toEqual(['tx', 'rx1', 'rx2', 'rx3', 'rx4']);
  } else {
    expect(parts).toHaveLength(1);
  }
  for (const p of parts) {
    const unit = { ...p, id: p.label, name: p.label, sourceKey: model };
    const layout = terminalLayout(unit);
    expect(layout, p.label).toBeDefined();
    const { width, height, sockets } = layout!;
    expect([width, height].every(Number.isFinite)).toBe(true);
    expect(width).toBeGreaterThan(0);
    expect(height).toBeGreaterThan(0);
    const ports = new Map(p.ports.map(port => [port.id, port]));
    expect(ports.size).toBe(p.ports.length);
    const targets = sockets.filter(s => s.id);
    expect(targets.length).toBeGreaterThan(0);
    expect(new Set(targets.map(t => t.id)).size).toBe(targets.length);
    const covered = new Set<string>();
    for (const [index, t] of sockets.entries()) {
      const label = p.label + ' · ' + (t.id ?? t.jack);
      if (t.id) expect(ports.get(t.id)?.kind, label).toBe(t.kind);
      else expect(t.roles, label).toBeUndefined();
      // Two physical terminals can refer to the same bridge role. A shared
      // jack can also expose two independent channels or different protocols.
      const roles = t.id ? [t.id, ...(t.roles ?? [])] : [];
      expect(new Set(roles).size, label).toBe(roles.length);
      for (const id of roles) {
        expect(ports.has(id), label + ' · ' + id).toBe(true);
        covered.add(id);
      }
      expect(t.w, label).toBeGreaterThan(0);
      expect(t.h, label).toBeGreaterThan(0);
      expect(t.x - t.w / 2, label).toBeGreaterThanOrEqual(0);
      expect(t.y - t.h / 2, label).toBeGreaterThanOrEqual(0);
      expect(t.x + t.w / 2, label).toBeLessThanOrEqual(width);
      expect(t.y + t.h / 2, label).toBeLessThanOrEqual(height);
      for (const b of sockets.slice(index + 1)) {
        const gap = Math.max(Math.abs(t.x - b.x) - (t.w + b.w) / 2, Math.abs(t.y - b.y) - (t.h + b.h) / 2);
        expect(gap, label + ' vs ' + (b.id ?? b.jack)).toBeGreaterThanOrEqual(-0.001);
      }
    }
    expect(covered, p.label).toEqual(new Set(ports.keys()));
  }
});

function unitFor(brand: string, model: string) {
  const [profile] = profiles({ brand, model, name: '', sku: '', category: '' });
  return { ...profile, id: model, name: model, sourceKey: model };
}

it('keeps revision-specific panel differences visible', () => {
  const face = (brand: string, model: string) => terminalLayout(unitFor(brand, model))!;
  for (const model of ['A1842', 'A2169', 'A2843']) {
    const { sockets } = face('Apple', model);
    const hdmi = sockets.find(s => s.id === 'hdmi-out-1')!;
    const network = sockets.find(s => s.jack === 'rj45')!;
    expect(hdmi.x > network.x, model).toBe(model === 'A2843');
  }
  const v1 = face('Q-SYS', 'Core 110f').sockets;
  const v2 = face('Q-SYS', 'Core 110f v2').sockets;
  for (const id of ['front-usb-1', 'gpio-in-1', 'gpio-out-16']) {
    expect(v1.some(s => s.id === id)).toBe(true);
    expect(v2.some(s => s.id === id)).toBe(false);
  }
  expect(face('Global Caché', 'IP2IR').name).toMatch(/^Connector guide/);
  expect(face('Xfinity', 'X1 TV Box').name).toMatch(/^Connector guide/);
});

it('keeps paired speaker channels and different bridge wiring on their physical sockets', () => {
  const ka = terminalLayout(unitFor('K-Array', 'Kommander-KA14'))!;
  expect(ka.sockets.filter(s => s.jack === 'speakon').map(s => [s.id, ...(s.roles ?? [])]))
    .toEqual([['out1', 'out2'], ['out3', 'out4']]);
  const crown = terminalLayout(unitFor('Crown', 'XLS 1502'))!;
  expect(crown.sockets.filter(s => s.roles?.includes('bridge')).map(s => s.id).sort())
    .toEqual(['nl4-1', 'out1', 'out2']);
});
