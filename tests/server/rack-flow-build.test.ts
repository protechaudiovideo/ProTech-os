import { expect, it } from 'vitest';
import { buildFlow } from '@shared/project-flow/build';
import { trace } from '@shared/project-flow/trace';
import type { FlowRack } from '@shared/project-flow/model';
import type { WiringPanel, WiringSocket } from '@shared/rack-wiring';
import type { SignalUnit } from '@shared/signal-types';
import { videoProfiles } from '@shared/signal-video';
import { networkConnectors } from '@shared/network-connectors';

const rack = (id:string):FlowRack=>({
  id,name:id,version:1,locked:false,endpoints:[],
  doc:{version:1,devices:[],rack:{name:id,id,heightU:20,depthIn:24,type:'floor'}},
  wiring:{panels:[],warnings:[]},
});
const t = (unit:string,port:string)=>({unit,port});
const panel = (sourceKey:string, sockets:WiringSocket[],kind:WiringPanel['kind']='network'):WiringPanel=>({
  sourceKey,deviceId:sourceKey,name:sourceKey,layout:'linear',budgetW:250,usedW:0,kind,sockets,
});
const networkDevice = (key:string,manufacturer:string,model:string)=>({
  key,name:key,profile:networkConnectors({manufacturer,model})!,
});
const video = (id:string,brand:string,model:string,part=0):SignalUnit=>{
  const profile = videoProfiles({brand,model,sku:model,category:'',name:model})[part];
  return {...profile,id,name:profile.label,sourceKey:id};
};

it('joins scoped placements to the owning rack, dedupes projections and traces through both kit halves',()=>{
  const a=rack('Den'), b=rack('Media');
  for (const r of [a,b]) r.doc.devices.push({id:'unit',modelId:'item',name:'Player',uBottom:12});
  const source={...video('source','Apple','MN893LL/A'),sourceKey:'placement:unit',placementId:'unit'};
  const tx={...video('tx','Binary','B-540-EXT-70-SLIM'),sourceKey:'kit'};
  const rx={...video('rx','Binary','B-540-EXT-70-SLIM',1),sourceKey:'kit'};
  const display={...video('end','LG','OLED65C4PUA'),sourceKey:'placement:unit',placementId:'unit'};
  const peer=(r:FlowRack)=>({id:r.id,locked:r.locked,name:r.name});
  const start={from:t('source','hdmi-out-1'),to:t('tx','hdmi-in-1')};
  const mid={from:t('tx','cat-out-1'),to:t('rx','cat-in-1')};
  const end={from:t('rx','hdmi-out-1'),to:t('end','hdmi-in-2')};
  a.wiring.signals={units:[source,tx,rx],links:[start,mid]};
  b.wiring.signals={
    units:[{...tx,peer:peer(a)},{...rx,peer:peer(a)},display],
    links:[{...mid,owner:peer(a)},end],
  };
  b.wiring.panels=[panel('PDU',[{number:1,sourceKey:'placement:unit',label:'Television'}],'power')];
  const original=structuredClone([a,b]);
  const plan=buildFlow([b,a]);
  expect([a,b]).toEqual(original);
  expect(plan).toEqual(buildFlow([a,b]));
  expect(plan.cables).toHaveLength(4);
  expect(plan.devices).toHaveLength(5);
  expect(trace(plan,'H03').cables).toEqual(['H01','H02','H03']);
  expect(plan.cables[1].type).toContain('HDBaseT');
  expect(plan.cables[3].to.device).toBe(plan.cables[2].to.device);
  expect(plan.cables[3].to.device).not.toBe(plan.cables[0].from.device);
  expect(plan.devices.find(d=>d.id===plan.cables[2].to.device)).toMatchObject({rackId:b.id,role:'display'});
  expect(buildFlow([b]).cables.map(c=>c.layer)).toEqual(['power']);
});

it('preserves actual switch uplinks, recorded terminations and Sonos runs without traversing siblings or power',()=>{
  const r=rack('System');
  r.wiring.panels=[
    panel('Child',[
      {number:4,sourceKey:'amp',label:'Amp',path:{patch:'A4',run:'Music',jack:'1'}},
      {number:6,sourceKey:'other',label:'Office'},
      {number:16,sourceKey:'Root',label:'Root',pairedNumber:25,interconnect:'switch',reserved:true},
    ]),
    panel('Root',[
      {number:25,sourceKey:'Child',label:'Child',pairedNumber:16,interconnect:'switch',downstream:true,reserved:true},
      {number:26,sourceKey:'gateway',label:'Router',interconnect:'gateway',reserved:true},
    ]),
    panel('UPS',[{number:1,sourceKey:'WattBox',label:'Power'}],'power'),
    panel('WattBox',[{number:4,sourceKey:'amp',label:'Amp',path:{adapter:'Power supply'}}],'power'),
  ];
  const gateway=networkDevice('gateway','Araknis','AN-220-RT');
  r.wiring.network={
    devices:[...['amp','other','child'].map(k=>networkDevice(k,'Sonos','Amp')),gateway,
      networkDevice('WattBox','WattBox','WB-800-IPVM-12'),networkDevice('face','WattBox','WB-800-FP')],
    links:[
      {a:t('Child','socket-4'),b:t('amp','network-1')},
      {a:t('Child','socket-6'),b:t('other','network-1')},
      {a:t('Root','socket-25'),b:t('Child','socket-16')},
      {a:t('Root','socket-26'),b:t('gateway',gateway.profile.ports.find(p=>p.role==='lan')!.id)},
      {a:t('amp','network-2'),b:t('child','network-1'),manual:true,sonosFeed:true},
      {a:t('face','pdu-1'),b:t('WattBox','accessory-1')},
    ],
  };
  const plan=buildFlow([r]);
  expect(plan.cables).toHaveLength(8);
  expect(trace(plan,'N05').cables).toEqual(['N04','N03','N01','N05']);
  expect(trace(plan,'N01').cables).toEqual(['N04','N03','N01','N05']);
  expect(plan.cables[0].paths).toEqual(['Patch · A4','Run · Music','Jack · 1']);
  expect(trace(plan,'P02').cables).toEqual(['P01','P02']);
  expect(plan.cables.find(c=>c.id==='P02')?.paths).toEqual(['Adapter · Power supply']);
  expect(trace(plan,'C01').cables).toEqual(['C01']);
  expect(plan.cables.find(c=>c.id==='C01')?.type).toBe('Faceplate control cable');
  for (const p of r.wiring.panels) for (const s of p.sockets) delete s.downstream;
  expect(trace(buildFlow([r]),'N01').cables).toEqual(['N01','N05']);
});

it('retains one output circuit, all named destinations, the project wire and field status without private inspector data',()=>{
  const r=rack('Audio');
  r.locked=true;
  const speaker=(n:number):SignalUnit=>({
    sourceKey:'d'+n,id:'d'+n,name:'Origin Acoustics Director D85 – Dining room '+n,
    location:'Dining room',label:'Origin Acoustics Director D85',
    ports:[{id:'in',label:'Speaker input',kind:'speaker',direction:'in'}],
    speaker:{impedance:'8 Ω',low:true,distributed:false,sub:false,taps:[]},
  });
  r.wiring.signals={
    units:[speaker(1),speaker(2),{
      sourceKey:'amp',id:'amp',label:'Sonos Amp Multi',name:'U7 · Sonos Amp Multi',
      source:'verified',ports:[{id:'out1',label:'Output 1',kind:'speaker',direction:'out'}],
    }],
    links:[{from:t('amp','out1'),to:t('d1','in'),
      inspection:{state:'tested',at:'2026-01-01',by:'private',note:'private'},
      circuit:{mode:'parallel',drops:[{terminal:t('d1','in')},{terminal:t('d2','in')}]}}],
    speakerWires:['16/2'],
  };
  const plan=buildFlow([r]);
  expect(trace(plan,'S02').cables.sort()).toEqual(['S01','S02']);
  expect(plan.cables.map(c=>c.label)).toEqual(['In-Ceiling Speaker – Dining Room 1','In-Ceiling Speaker – Dining Room 2']);
  expect(plan.cables[1]).toMatchObject({type:'16/2 Speaker Cable',locked:true,state:'confirmed',status:'Tested'});
  expect(plan.devices.filter(d=>d.role==='speaker').map(d=>d.name)).toEqual(['In-Ceiling Speaker 1','In-Ceiling Speaker 2']);
  expect(JSON.stringify(plan)).not.toContain('private');
});
