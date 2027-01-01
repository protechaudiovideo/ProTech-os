import { expect, it } from 'vitest';
import { terminalLayout } from '../../client/src/pages/rackbuilder/terminal-layout';
import { videoProfiles } from '@shared/signal-video';
import { soundProfiles } from '@shared/signal-sound';
import { avrProfiles } from '@shared/signal-avr';
import { controlProfiles } from '@shared/signal-control';
import type { SignalUnit } from '@shared/signal-types';
import { blocked } from '@shared/signal-wiring';

function units(brand:string, model:string): SignalUnit[] {
  const item = {brand, model, name:'', sku:'', category:''};
  return [videoProfiles, soundProfiles, avrProfiles, controlProfiles].flatMap(get => get(item))
    .map(p => ({...p, id:p.label, name:p.label, sourceKey:model}));
}

const models = [
  ['Binary', 'B-540-EXT-70-SLIM', 'B-660-EXT-444-40', 'B-360-1CAT-30'],
  ['AVPro Edge', 'AC-MX-42'],
  ['Episode', 'EA-MINI-5.1D-200'],
  ['Origin Acoustics', 'A1650', 'SUBA150', 'PROA125.1', 'PROA125.2', 'PROA125.4', 'PROA250.1', 'PROA250.2', 'PROA250.4',
    'PROA1000.1', 'PROA1000.1D', 'PROA1000.2', 'PROA1000.4', 'PROA1200.1', 'PROA1200.2'],
  ['QSC', 'Core Nano', 'Core 8 Flex'],
  ['Control4', 'CORE Lite', 'CORE 1', 'CORE 5'],
  ['Denon', 'AVR-X2800H', 'AVR-S970H', 'AVR-S980H', 'AVR-X3900H', 'AVR-X6800H'],
  ['Marantz', 'STEREO 70s', 'CINEMA 50'],
];

it('renders calibrated port targets within each model without covering a neighbor', () => {
  for (const [brand,...list] of models) {
    for (const model of list) {
      const parts = units(brand,model);
      expect(parts,model).toHaveLength(brand==='Binary' ? 2 : 1);
      for (const unit of parts) {
        const layout = terminalLayout(unit);
        expect(layout,unit.label).toBeDefined();
        const targets = layout!.sockets.filter(s=>s.id);
        expect(new Set(targets.map(t=>t.id)).size).toBe(targets.length);
        for (const [index,t] of targets.entries()) {
          for (const id of t.roles??[]) expect(unit.ports.some(p=>p.id===id)).toBe(true);
          expect(t.x-t.w/2).toBeGreaterThanOrEqual(0);
          expect(t.y-t.h/2).toBeGreaterThanOrEqual(0);
          expect(t.x+t.w/2).toBeLessThanOrEqual(layout!.width);
          expect(t.y+t.h/2).toBeLessThanOrEqual(layout!.height);
          for (const b of targets.slice(index+1)) {
            const gap = Math.max(Math.abs(t.x-b.x)-(t.w+b.w)/2,Math.abs(t.y-b.y)-(t.h+b.h)/2);
            expect(gap,unit.label+' '+t.id+' vs '+b.id).toBeGreaterThanOrEqual(-0.001);
          }
        }
      }
    }
  }
});

it('matches only measured hardware and respects connector type and kit side',()=>{
  for (const [model,connector] of [['B-540-EXT-70-SLIM','3-pin terminal'],['B-660-EXT-444-40','RJ45']]) {
    const [tx,rx] = units('Binary',model);
    expect(tx.ports.find(p=>p.id==='serial')?.connector).toBe(connector);
    expect(rx.ports.find(p=>p.id==='serial')?.connector).toBe(connector);
    expect(terminalLayout(tx)?.sockets.filter(s=>s.id).map(s=>s.id)).toEqual(['cat-out-1','ir-in','ir-out','serial','hdmi-in-1']);
    expect(terminalLayout(rx)?.sockets.filter(s=>s.id).map(s=>s.id)).toEqual(['cat-in-1','ir-in','ir-out','serial','hdmi-out-1']);
    expect(terminalLayout({...tx,part:'rx'})).toBeUndefined();
    expect(terminalLayout({...tx,label:tx.label+' v2'})).toBeUndefined();
    expect(terminalLayout({...tx,ports:tx.ports.filter(p=>p.id!=='serial')})).toBeUndefined();
  }
});

it('reserves shared RCA and balanced terminals on the eight-input Origin rear layout',()=>{
  for(const model of ['PROA125.4','PROA250.4','PROA1000.4']) {
    const [u] = units('Origin Acoustics',model);
    const plan = {units:[u],links:[{from:{unit:'source',port:'out'},to:{unit:u.id,port:'rca7'}}]};
    expect(u.ports.filter(p=>p.kind==='balanced')).toHaveLength(8);
    expect(u.ports.filter(p=>p.kind==='analog')).toHaveLength(4);
    expect(blocked(plan,u,u.ports.find(p=>p.id==='bal6')!)).toBeUndefined();
    for(const id of ['bal7','bal8'])expect(blocked(plan,u,u.ports.find(p=>p.id===id)!)).toMatch(/In use/);
  }
  const [amp] = units('Origin Acoustics','PROA250.2');
  expect(amp.ports.filter(p=>p.kind==='balanced')).toHaveLength(4);
  expect(terminalLayout(amp)?.sockets.filter(t=>t.roles?.includes('line3')).map(t=>t.id)).toEqual(['out3','out4']);
});

it('maps Control4 CORE 5 shared jacks below the dedicated serial numbers',()=>{
  const [unit] = units('Control4','CORE 5');
  const sockets = terminalLayout(unit)!.sockets;
  const first = sockets.find(t=>t.id==='ir-1')!;
  const second = sockets.find(t=>t.id==='ir-2')!;
  expect(first.x).toEqual(second.x);
  expect(first.y).toBeLessThan(second.y);
  expect(first.roles).toEqual(['serial-3']);
  expect(second.roles).toEqual(['serial-4']);
  expect(sockets.filter(t=>t.jack==='db9').map(t=>t.id)).toEqual(['serial-1','serial-2']);
});

it('mirrors the two Origin trigger orientations and the mini receiver speaker order',()=>{
  for (const model of ['A1650','SUBA150']) {
    const [u] = units('Origin Acoustics',model);
    const sockets = terminalLayout(u)!.sockets;
    expect(sockets.find(t=>t.id==='trigger-in')!.y < sockets.find(t=>t.id==='trigger-out')!.y).toBe(model==='A1650');
    if(model==='A1650') expect(sockets.filter(t=>t.roles?.includes('bridge5')).map(t=>t.id)).toEqual(['z5-left','z5-right']);
  }
  const [mini] = units('Episode','EA-MINI-5.1D-200');
  const sockets = terminalLayout(mini)!.sockets;
  expect(sockets.filter(t=>t.kind==='speaker').map(t=>t.text)).toEqual(['FL','FR','C','SL','SR']);
  expect(sockets.find(t=>t.id==='aux')?.roles).toContain('optical');
});

it('places the HDMI zone output and height 3 posts in the printed X6800H order',()=>{
  const [avr] = units('Denon','AVR-X6800H');
  const targets = terminalLayout(avr)!.sockets;
  expect(targets.filter(t=>t.kind==='hdmi').map(t=>t.id).slice(-3)).toEqual(['hdmi-zone-2','hdmi-out-1','hdmi-out-2']);
  const speakers = targets.filter(t=>t.kind==='speaker');
  expect(speakers[0].id).toBe('speaker-front-right');
  expect(speakers[1].id).toBe('speaker-front-left');
  expect(speakers[11].y).toBeLessThan(speakers[9].y);
});
