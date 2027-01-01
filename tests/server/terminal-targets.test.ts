import { expect, it } from 'vitest';
import { profiles } from '../../server/rackbuilder/lib/signals';
import { networkConnectors, type NetworkProfile } from '@shared/network-connectors';
import { rackModels } from '@shared/rack-art';
import type { SignalUnit } from '@shared/signal-types';
import { blocked } from '@shared/signal-wiring';
import { terminalLayout } from '../../client/src/pages/rackbuilder/terminal-layout';
import { terminalTargets } from '../../client/src/pages/rackbuilder/terminal-targets';

// Include standalone project endpoints and all sides of the extender kits.
// These signal drawings exist even without a rack elevation for the model.
const inventory = [
  ...rackModels,
  {manufacturer:'Q-SYS', model:'Core 110f v2'},
  {manufacturer:'Apple', model:'A2169'},
  {manufacturer:'Apple', model:'A2737'},
  ...['B-540-EXT-70-SLIM','B-660-EXT-444-40','B-360-1CAT-30'].map(model => ({manufacturer:'Binary', model})),
];
const drawings = inventory.flatMap(d => profiles({
  brand:d.manufacturer ?? '', model:d.model, name:d.model, category:'category' in d ? d.category ?? '' : '', sku:'',
}).flatMap(profile => {
  const unit = {...profile, id:profile.label, name:profile.label, sourceKey:d.model};
  const layout = terminalLayout(unit);
  return layout ? [{unit, layout, network:networkConnectors(d)}] : [];
}));
function drawing(model: string, part?: string) {
  const d = drawings.find(d => d.unit.sourceKey === model && d.unit.part === part)!;
  return {...d, targets:terminalTargets(d.unit, d.layout, d.network)};
}

it('covers every illustrated connector at its center once, without stealing neighboring taps', () => {
  expect(drawings.length).toBeGreaterThanOrEqual(122);
  const counts = {signal:0, network:0, reference:0, power:0};
  for (const {unit,layout,network} of drawings) {
    const physical = layout.sockets.filter(s => !['knob','dip','fan','vent'].includes(s.jack));
    const targets = terminalTargets(unit, layout, network);
    expect(targets, unit.label).toHaveLength(physical.length);
    expect(new Set(targets.map(t => t.id)).size, unit.label).toBe(targets.length);
    expect(new Set(targets.map(t => t.label)).size, unit.label).toBe(targets.length);
    for (const [i,t] of targets.entries()) {
      const desc = unit.label + ' · ' + t.id;
      const s = physical[i];
      counts[t.kind]++;
      expect(t.label.trim(), desc).toBeTruthy();
      expect([t.x,t.y], desc).toEqual([s.x,s.y]);
      expect(t.w > 0 && t.h > 0 && t.x >= t.w/2 && t.y >= t.h/2 &&
        t.x+t.w/2 <= layout.width && t.y+t.h/2 <= layout.height, desc).toBe(true);
      const other = targets.slice(i+1).find(b =>
        Math.abs(t.x-b.x) < (t.w+b.w)/2 - .001 && Math.abs(t.y-b.y) < (t.h+b.h)/2 - .001);
      expect(other?.id, desc).toBeUndefined();
      if (s.id) expect([t.kind,t.id,t.roles], desc).toEqual(['signal',s.id,s.roles]);
      else if (s.jack === 'rj45' || s.jack === 'sfp') expect(t.kind, desc).toBe('network');
      if (t.kind === 'network') expect(network?.ports.some(p => p.id === t.id), desc).toBe(true);
      if (t.kind === 'reference') expect(t.note, desc).toBeTruthy();
      if (t.kind === 'signal') {
        const all = [t.id, ...t.roles ?? []];
        expect(new Set(all).size, desc).toBe(all.length);
        expect(all.every(id => unit.ports.some(p => p.id === id && !p.manual)), desc).toBe(true);
      }
    }
  }
  expect(counts.network).toBeGreaterThanOrEqual(128);
  expect(counts.signal).toBeGreaterThanOrEqual(1782);
  expect(counts.power).toBeGreaterThanOrEqual(101);
});

it('matches LAN by profile and legend, including shared Sonos jacks and recorder-only PoE banks', () => {
  const ids = (model: string) => drawing(model).targets.filter(t => t.kind === 'network').map(t => t.id);
  expect(ids('CORE 1')).toEqual(['lan-1','network-1']);
  expect(ids('Core 110f v2')).toEqual(['network-1','network-2']);
  expect(ids('QIO-GP8X8')).toEqual(['lan-1','network-1']);
  expect(ids('LEA-CONNECT-168D')).toEqual(['network-1','network-2','network-3']);
  expect(ids('UNVR-G2')).toEqual(['network-1','network-2']);
  expect(ids('A2169')).toEqual(['network-1']);
  expect(ids('A2737')).toEqual([]);
  for (const model of ['Connect:Amp','Port']) {
    const {unit,layout,network} = drawing(model);
    const reversed = terminalTargets(unit, layout, {...network!, ports:[...network!.ports].reverse()});
    expect(reversed.filter(t => t.kind === 'network').sort((a,b) => a.x-b.x).map(t=>t.id))
      .toEqual(['network-1','network-2']);
  }
  for (const model of ['LUM-221-NVR-8CH-4T','NVR-EG08POE-1U4K1']) {
    const {targets} = drawing(model);
    const cameras = targets.filter(t => t.id.startsWith('camera-'));
    expect(cameras.map(t => t.id)).toEqual(Array.from({length:8},(_,i) => 'camera-'+(i+1)));
    expect(cameras[0].x).toBe(cameras[1].x);
    expect(cameras[0].y).toBeLessThan(cameras[1].y);
    expect(ids(model).at(-1)).toBe('network-1');
  }
});

it('keeps missing, stale, ambiguous and mismatched network profiles inspectable without a cable target', () => {
  const {unit,layout,network} = drawing('Core Nano');
  const current = network!;
  const bad: (NetworkProfile | undefined)[] = [undefined, {...current,source:''}, {...current,positionUnknown:true},
    {...current,ports:current.ports.slice(0,1)}, {...current,ports:[current.ports[0],current.ports[0]]},
    {...current,ports:current.ports.map(p=>({...p,reference:true}))}, drawing('Core 110f').network];
  for (const profile of bad) {
    const ts = terminalTargets(unit, layout, profile);
    expect(ts.filter(t => t.kind === 'network')).toHaveLength(0);
    expect(ts.filter(t => t.kind === 'reference' && t.label.startsWith('LAN'))).toHaveLength(2);
  }
  const old = drawing('A1842');
  const latest = drawing('TV 4K 128 GB (Wi-Fi and Ethernet)');
  expect(terminalTargets(old.unit, old.layout, latest.network).some(t => t.kind === 'network')).toBe(false);
  expect(terminalTargets({...old.unit,note:'A2169'},old.layout,old.network).some(t => t.kind === 'network')).toBe(false);
});

it('preserves shared claims and exposes USB positions and GPIO banks only for real named controls', () => {
  const core = drawing('CORE 5');
  expect(core.targets.find(t=>t.id==='ir-1')?.roles).toEqual(['serial-3']);
  expect(core.targets.filter(t=>t.id.startsWith('usb-')).map(t=>t.id)).toEqual(['usb-1','usb-2']);
  const {unit,layout,targets} = drawing('CORE 8 FLEX');
  const named = new Set(targets.filter(t=>t.kind==='signal').flatMap(t=>[t.id,...t.roles??[]]));
  expect(named).toEqual(new Set(unit.ports.map(p=>p.id)));
  expect(targets.find(t=>t.id==='gpio-in-1')?.roles).toHaveLength(7);
  expect(targets.find(t=>t.id==='gpio-out-1')?.roles).toHaveLength(7);
  const stale: SignalUnit = {...unit, ports:unit.ports.map(p=>p.id==='usb-a-2'||p.id==='gpio-out-8'?{...p,manual:true}:p)};
  expect(terminalTargets(stale, layout).some(t=>t.id==='usb-a-2' || t.id==='gpio-out-1')).toBe(false);
  const origin = drawing('PROA250.2');
  const pair = origin.targets.filter(t=>t.roles?.includes('bridge3'));
  expect(pair.map(t=>t.id)).toEqual(['out3','out4']);
  const plan = {units:[origin.unit],links:[{from:{unit:origin.unit.id,port:'bridge3'},to:{unit:'other',port:'in'}}]};
  for (const t of pair) expect(blocked(plan,origin.unit,origin.unit.ports.find(p=>p.id===t.id)!)).toMatch(/In use/);
});

it('separates power supplies from auxiliary outputs, reserved connectors and signal lookalikes', () => {
  const power = (model: string, part?: string) => drawing(model,part).targets.filter(t=>t.kind==='power');
  expect(power('KA18')).toHaveLength(1);
  expect(power('CORE 1')).toHaveLength(1);
  expect(power('AC-MV-41')).toHaveLength(1);
  expect(power('UHD44-EXB400R-K','tx')).toHaveLength(1);
  expect(power('B-660-EXT-444-40','rx')[0].note).toMatch(/kit/);
  const rx = drawing('UHD44-EXB400R-K','rx1').targets;
  expect(rx.some(t=>t.kind==='power'||t.kind==='network')).toBe(false);
  expect(rx.find(t=>t.id==='power-aux')?.note).toMatch(/matrix/);
  const reserved = drawing('Core 110f').targets.filter(t=>t.note?.includes('Reserved'));
  expect(reserved).toHaveLength(5);
  expect(reserved.every(t=>t.kind==='reference')).toBe(true);
});
