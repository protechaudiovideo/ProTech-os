import { describe, expect, it } from 'vitest';
import { videoProfiles } from '@shared/signal-video';
import type { SignalPlan, SignalProfile } from '@shared/signal-types';
import { choices, connect, mates } from '@shared/signal-wiring';

function profiles(brand: string, sku: string, model = '', name = '') {
  return videoProfiles({ brand, model, sku, name, category: '' });
}
const count = (profile: SignalProfile, kind: string, direction: string) =>
  profile.ports.filter(p => p.kind === kind && p.direction === direction).length;

describe('Video connections', () => {
  it('identifies the product, not the category or a similar name', () => {
    expect(profiles('Apple', 'MN893LL/A')).toEqual(profiles('Apple', '', 'TV 4K Wi‑Fi + Ethernet with 128GB storage'));
    expect(profiles('Total Mount', 'Apple TV', 'A1842')).toEqual([]);
    expect(profiles('Just Add Power', '', 'MC-TX1-RACK bracket')).toEqual([]);
    expect(profiles('Binary', 'B-660-EXT-444-40-A')).toEqual([]);
    expect(profiles('OREI', '', 'OREI 4K HDMI over Ethernet Extender Balun')).toEqual([]);
    expect(profiles('AVPro Edge', 'AC-MX-42', '18Gbps 4x2 Auto Switching HDMI Matrix Switcher')).toHaveLength(1);
  });

  it('wires a player through a matrix and a transmitter/receiver pair to the TV, enforcing physical occupancy', () => {
    const profilesInOrder = [
      ...profiles('Apple', 'MN893LL/A'), ...profiles('AVPro Edge', 'AC-MX-42'),
      ...profiles('Binary', 'B-660-EXT-444-40'), ...profiles('LG Electronics', 'OLED65C6PUA'),
    ];
    let plan: SignalPlan = {
      units: profilesInOrder.map((profile, i) => ({ ...profile, id: String(i), name: profile.label, sourceKey: String(i) })),
      links: [],
    };
    const wire = (a: number, p: string, q: string) => connect(plan, {
      terminal: { unit: String(a), port: p }, connect: { unit: String(a + 1), port: q },
    });
    plan = wire(0, 'hdmi-out-1', 'hdmi-in-4')!;
    plan = wire(1, 'hdmi-out-2', 'hdmi-in-1')!;
    plan = wire(2, 'cat-out-1', 'cat-in-1')!;
    plan = wire(3, 'hdmi-out-1', 'hdmi-in-2')!;
    expect(plan.links).toHaveLength(4);
    expect(wire(1, 'hdmi-out-1', 'hdmi-in-1')).toBeNull();
    expect(choices(plan, { unit: '0', port: 'hdmi-out-1' }).some(c => c.unit.id === '2')).toBe(false);
  });

  it('separates HDMI, point-to-point cable, AV over IP and audio-only extension', () => {
    const kits = [profiles('Binary', 'B-360-1CAT-30'), profiles('Binary', 'B-540-EXT-70-SLIM'),
      profiles('Binary', 'B-660-EXT-444-40'), profiles('OREI', 'UHD-WPE165-K'), profiles('OREI', 'UHD-EXB400R-K'),
      profiles('OREI', 'eARC-EX330-K'), profiles('AVPro Edge', 'AC-AEX-KIT')];
    for (const pair of kits) {
      expect(pair.map(p => p.part)).toEqual(['tx', 'rx']);
      const toRoom = pair[0].ports.find(p => p.id === 'cat-out-1')!;
      for (const other of kits) {
        expect(mates(toRoom, other[1].ports.find(p => p.id === 'cat-in-1')!)).toBe(other === pair);
      }
      expect(mates(toRoom, profiles('Just Add Power', 'MC-RX1')[0].ports.find(p => p.kind === 'avip')!)).toBe(false);
    }
    const [tx] = profiles('Just Add Power', '', 'MC-TX1-RACK');
    expect(count(tx, 'hdmi', 'in')).toBe(3);
    expect(count(tx, 'avip', 'out')).toBe(3);
    expect(count(profiles('Just Add Power', '683615347489')[0], 'hdmi', 'in')).toBe(1);
  });

  it('keeps the OREI single-link kit distinct from the similarly named four-way matrix', () => {
    const kit = profiles('OREI', 'UHD-EXB400R-K');
    expect(kit.map(p => p.part)).toEqual(['tx','rx']);
    expect(kit[0].ports.find(p => p.id === 'hdmi-out-1')?.label).toContain('Local loop');
    expect(kit[1].ports.find(p => p.kind === 'analog')?.connector).toBe('3.5 mm stereo');
    expect(kit.every(p => p.ports.some(q => q.kind === 'serial'))).toBe(true);
    expect(profiles('OREI', 'UHD44-EXB400R-K')).toHaveLength(5);
  });

  it('keeps the four local outputs and the four remote receivers distinct', () => {
    for (const sku of ['UHD44-EXB400R-K', 'UHD48-EX230-K']) {
      const [matrix, ...receivers] = profiles('OREI', sku);
      expect(receivers.map(r => r.part)).toEqual(['rx1','rx2','rx3','rx4']);
      expect(count(matrix, 'hdmi', 'out')).toBe(4);
      expect(count(matrix, 'hdmiCat', 'out')).toBe(4);
      expect(count(receivers[0], 'hdmi', 'out')).toBe(1);
      for (const p of [matrix, ...receivers]) {
        expect(new Set(p.ports.map(x => x.id)).size).toBe(p.ports.length);
        expect(p.source).toMatch(/^https:\/\/www\.orei\.com\//);
      }
    }
    expect(count(profiles('Binary', 'B-660-MTRX-8x8')[0], 'hdmi', 'in')).toBe(8);
    expect(count(profiles('AVPro Edge', 'AC-MV-41')[0], 'hdmi', 'out')).toBe(5);
  });

  it('respects exact TV variants and uses published return-channel numbers only', () => {
    const [frame] = profiles('Samsung', 'QN65LS03FAFXZA');
    const [pro] = profiles('Samsung', 'QN65LS03FWFXZA');
    expect(count(frame, 'hdmi', 'in')).toBe(4);
    expect(count(pro, 'hdmi', 'in')).toBe(5);
    expect(pro.source).toContain('qn65ls03fwfxza');
    expect(profiles('Samsung', 'QN65LS03FWFXZC')).toEqual([]);
    const [tv] = profiles('LG', 'OLED65C6PUA');
    const [extractor] = profiles('OREI', 'DA41');
    const arc = extractor.ports.find(p => p.kind === 'hdmi')!;
    expect(tv.ports.filter(p => mates(p, arc)).map(p => p.id)).toEqual(['hdmi-in-2']);
    expect(frame.ports.some(p => mates(p, arc))).toBe(false);
    expect(count(extractor, 'optical', 'out')).toBe(1);
    expect(count(extractor, 'coax', 'out')).toBe(1);
  });
});
