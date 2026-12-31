import {expect,it} from 'vitest';
import {planSignals, changeSignals} from '../../server/rackbuilder/lib/signals';
import type {RackEndpoint} from '@shared/rack-wiring';
import {connect, choices, signalRuns} from '@shared/signal-wiring';

function unit(sourceKey:string, manufacturer:string, model:string, name=model): RackEndpoint {
  return {sourceKey, manufacturer,model,name,location:'Family room',category:'Equipment',poeDrawW:null};
}
it('keeps kit legs together, with IR separate and no reassignment when a display changes',()=>{
  const endpoints=[
    unit('a','Apple','A1842'),unit('b','Binary','B-540-EXT-70-SLIM'),unit('c','LG','OLED65C4PUA'),unit('d','Control4','CORE 3'),
  ];
  let plan=planSignals([],new Map(),endpoints);
  const [apple,tx,rx,tv,core]=plan.units.map(u=>u.id);
  const cable=(a:string,p:string,b:string,q:string)=>{
    plan=connect(plan,{terminal:{unit:a,port:p},connect:{unit:b,port:q}})!;
    expect(plan).toBeTruthy();
  };
  cable(core,'ir-1',tx,'ir-in');
  cable(apple,'hdmi-out-1',tx,'hdmi-in-1');
  cable(tx,'cat-out-1',rx,'cat-in-1');
  cable(rx,'hdmi-out-1',tv,'hdmi-in-3');
  expect(signalRuns(plan).map(path=>path.map(l=>l.from.unit))).toEqual([[apple,tx,rx],[core]]);
  const saved=planSignals([],new Map(),endpoints,plan);
  const changed=planSignals([],new Map(),endpoints.map(e=>e.sourceKey==='c'?{...e,model:'OLED65C6PUA'}:e),saved);
  expect(changed.links.filter(l=>l.issue)).toHaveLength(1);
  expect(changed.links[3].description).toContain('OLED65C4PUA');
  expect(connect(changed,{terminal:changed.links[3].from,connect:null})?.links).toHaveLength(3);
});
it('preserves field ports and prevents deleting a connected terminal',()=>{
  const endpoints=[unit('a','Control4','C4-CORE3'),unit('b','Unknown','Screen')];
  const base=planSignals([],new Map(),endpoints);
  const [core,screen]=base.units;
  const added=changeSignals(base,{unit:screen.id,fieldPort:{kind:'relay',direction:'in',face:'side',label:'Down'}})!;
  const port=added.units[1].ports[0].id;
  const wired=changeSignals(added,{terminal:{unit:core.id,port:'relay-1'},connect:{unit:screen.id,port}})!;
  const saved=planSignals([],new Map(),endpoints,wired);
  expect(saved.links[0].description).toContain('Down');
  expect(changeSignals(saved,{unit:screen.id,fieldPort:null,remove:port})).toBeNull();
  expect(changeSignals(saved,{unit:core.id,fieldPort:null,remove:'ir-1'})).toBeNull();
});
it('reserves both channels on a bridged output and protects the same speaker input across modes',()=>{
  const endpoints=[unit('a','Origin Acoustics','PROA250.2'),{
    ...unit('s','Origin Acoustics','speaker'),speaker:{impedance:'8Ω',low:true,distributed:true,sub:false,taps:['70V 10 W']},
  }];
  const plan=planSignals([],new Map(),endpoints);
  const [amp,speaker]=plan.units;
  const changed=connect(plan,{terminal:{unit:amp.id,port:'bridge1'},connect:{unit:speaker.id,port:'speaker'}})!;
  expect(choices(changed,{unit:amp.id,port:'out2'})).toEqual([]);
  expect(choices(changed,{unit:amp.id,port:'line3'})).toEqual([]);
});
