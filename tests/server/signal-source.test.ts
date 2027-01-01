import { describe, expect, it } from 'vitest';
import { sourceProfiles } from '@shared/signal-source';
import { blocked, incompatible, mates } from '@shared/signal-wiring';
import type { SignalUnit } from '@shared/signal-types';

const profiles = (brand: string, model: string, sku = '') =>
  sourceProfiles({ brand, model, sku, category: '', name: '' });

describe('rack sources and recorders', () => {
  it('keeps the port key stable for descriptive catalog titles, a bare model and a mounted receiver', () => {
    const nvr = profiles('Luma Surveillance','221 Series 8-Channel NVR - 4TB HDD','LUM-221-NVR-8CH-4T');
    expect(nvr).toEqual(profiles('Luma','LUM-221-NVR-8CH-4T'));
    expect(nvr[0].ports.filter(p => p.kind === 'contact')).toHaveLength(8);
    expect(nvr[0].ports.filter(p => p.kind === 'usb').map(p => p.face)).toEqual(['rear', 'rear']);
    expect(nvr[0].ports.filter(p => p.kind === 'relay')).toHaveLength(4);
    const eg = profiles('IC Realtime', 'NVR-EG08POE-1U4K1')[0];
    const mx = profiles('IC Realtime', 'NVR-MX08POE-1U16MP1-10TB')[0];
    expect(eg.ports.some(p => p.kind === 'contact')).toBe(false);
    expect(mx.ports.filter(p => p.kind === 'contact')).toHaveLength(4);
    expect(mx.ports.filter(p => p.kind === 'usb').map(p => p.face)).toEqual(['front','rear']);
    expect(mx.ports.filter(p => p.kind === 'serial')).toHaveLength(3);
    expect(mates(mx.ports.find(p => p.id === 'rs485-full')!,mx.ports.find(p => p.id === 'rs232')!)).toBe(false);
  });

  it('does not extend a verified physical layout to other revisions or generic computers', () => {
    for (const model of ['UNVR-G2','UNVR-Instant']) expect(profiles('UniFi', model)[0].ports[0].kind).toBe('hdmi');
    for (const model of ['UNVR','UNVR-Pro','UNVR-G2 mount']) expect(profiles('UniFi', model)).toEqual([]);
    expect(profiles('Generic','Mini PC')).toEqual([]);
    expect(profiles('Other','G5S')).toEqual([]);
    expect(profiles('Denon','HEOS Link','DEN-HEOS-LINK')).toEqual([]);
    expect(profiles('Autonomic','AU-AMB-1')[0].ports).toHaveLength(0);
    expect(profiles('Verizon','IPC4100')[0].ports.some(p => p.kind === 'optical')).toBe(false);
    expect(profiles('Verizon','VMS4100')[0].ports.some(p => p.id === 'component')).toBe(false);
    expect(profiles('Verizon','VMS4100')[0].ports.find(p => p.id === 'coax-in')?.kind).toBe('other');
    expect(profiles('Xfinity','X1 TV Box')[0].ports.map(p => p.kind)).toEqual(['hdmi']);
    expect(profiles('Roku','Ultra','ROKU-ULTRA-3')[0].ports.map(p => p.kind)).toEqual(['hdmi']);
  });

  it('reserves both uses of a USB-C jack and keeps the other jack free', () => {
    const unit: SignalUnit = { ...profiles('ASUS','Intel NUC 13 Pro','NUC13ANHi5')[0], id:'pc', sourceKey:'pc', name:'NUC' };
    const plan = { units:[unit], links:[{from:{unit:'pc',port:'tb-1'},to:{unit:'peripheral',port:'usb'}}] };
    expect(blocked(plan,unit,unit.ports.find(p => p.id === 'dp-1')!)).toContain('In use');
    expect(blocked(plan,unit,unit.ports.find(p => p.id === 'dp-2')!)).toBeUndefined();
    expect(profiles('GMKtec','G5S')[0].ports.filter(p => p.kind === 'usb')).toHaveLength(3);
  });

  it('distinguishes Shure kit variants and only exposes external antenna jacks where supplied', () => {
    for (const [model, channels] of [
      ['SLXD24D+/B58-G57',2],['SLXD24D/SM58',2],['SLXD14D-H55',2],['SLXD24/B58-H55',1],
      ['BLX24R/SM58-H10',1],['BLX14/SM31-H11',1],
    ] as const) {
      const r = profiles('Shure',model)[0];
      expect(r.ports.filter(p => p.kind === 'antenna')).toHaveLength(model.startsWith('BLX14/') ? 0 : 2);
      expect(r.ports.filter(p => p.connector === 'XLR')).toHaveLength(channels);
      expect(r.source?.includes('slxd4plus')).toBe(model.includes('+'));
    }
    expect(profiles('Shure','SLXD24D/B58-G57')).toEqual([]);
    const antenna = profiles('Shure','UA874US')[0].ports[0];
    expect(mates(antenna, profiles('Shure','SLXD4D')[0].ports.find(p => p.kind === 'antenna')!)).toBe(true);
  });

  it('follows the B100S terminal markings and flags an old trigger output cable for review', () => {
    const unit: SignalUnit = { ...profiles('Bluesound Professional', 'B100S')[0], id:'player', name:'Player', sourceKey:'player' };
    const m3: SignalUnit = { ...profiles('Autonomic', 'AU-M3')[0], id:'m3', name:'M3', sourceKey:'m3' };
    expect(unit.ports.find(p => p.kind === 'ir')).toMatchObject({id:'ir-in', direction:'in'});
    const trigger = unit.ports.find(p => p.kind === 'trigger')!;
    expect(trigger).toMatchObject({id:'trigger-in', direction:'in'});
    expect(mates(trigger, m3.ports.find(p => p.id === 'trigger-1')!)).toBe(true);
    expect(mates(trigger, m3.ports.find(p => p.id === 'preset-1')!)).toBe(false);
    const legacy = {from:{unit:'player', port:'trigger'}, to:{unit:'m3', port:'preset-1'}};
    expect(incompatible({units:[unit, m3], links:[]}, legacy)).toBe('Device or terminal removed');
  });

  it('retains separate assignable stream outputs, source references and unique keys', () => {
    const m3 = profiles('Autonomic','M3 Music Server','AU-M3')[0];
    expect(m3.ports.filter(p => p.kind === 'optical')).toHaveLength(3);
    expect(m3.ports.filter(p => p.kind === 'trigger' && p.direction === 'out').map(p => p.id))
      .toEqual(['trigger-1','trigger-2','trigger-3']);
    expect(m3.ports.filter(p => p.kind === 'trigger' && p.direction === 'in').map(p => p.id))
      .toEqual(['preset-1','preset-2','preset-3','preset-4']);
    for (const [brand,model] of [['Autonomic','AU-M3'],['Autonomic','AU-MMS-1E'],['Denon','HEOS Link HS2'],
      ['Bluesound Professional','B100S'],['Shure','SM58S'],['ASUS','NUC13ANHi5'],['Luma','LUM-221-NVR-8CH-0T']]) {
      const profile = profiles(brand, model)[0];
      expect(profile.source).toMatch(/^https:\/\//);
      expect(new Set(profile.ports.map(p => p.id)).size).toBe(profile.ports.length);
    }
  });
});
