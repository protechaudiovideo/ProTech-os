import { schematicSelection } from '@shared/schematic-search';
import { expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { PDFParse } from 'pdf-parse';
import { networkCable, panelCable, signalCable } from '@shared/wiring-cables';
import { networkConnectors } from '@shared/network-connectors';
import type { NetworkEnd } from '@shared/network-ports';
import type { WiringPanel, WiringPlan, WiringSocket } from '@shared/rack-wiring';
import type { SignalPlan, SignalPort } from '@shared/signal-types';
import { videoProfiles } from '@shared/signal-video';
import { drawWiring, wiringLabels } from '../../server/rackbuilder/lib/wiring-print';

const end = (unit:string,port:string) => ({unit,port});

function signal(kind:SignalPort['kind'], src:Partial<SignalPort>={}, dst:Partial<SignalPort>={}):SignalPlan {
  return { units:['a','b'].map((id,i)=>({
    name:i?'Family room':'Rack',label:'Model',sourceKey:id,id,
    ports:[{id:'jack',kind,label:'Jack',direction:i?'in':'out',...(i?dst:src)}],
  })), links:[{from:end('a','jack'),to:end('b','jack'),label:'Custom run A'}] };
}

const signalType=(plan:SignalPlan)=>signalCable(plan,plan.links[0]);

it('keeps the physical speaker run across multiple drops, and checks removed terminals',()=>{
  const plan=signal('speaker');
  plan.units.push({...plan.units[1],id:'c'});
  plan.links[0].circuit={mode:'parallel',drops:[{terminal:end('b','jack')},{terminal:end('c','jack')}]};
  expect(signalType(plan)).toBe('Choose Speaker Cable');
  plan.speakerWires=['16/2'];
  expect(signalType(plan)).toBe('16/2 Speaker Cable');
  plan.speakerWires.push('14/2');
  expect(signalType(plan)).toBe('Choose Speaker Cable');
  plan.links[0].speakerWire='14/4';
  expect(signalType(plan)).toBe('14/4 Speaker Cable');
  plan.units.pop();
  expect(signalType(plan)).toBe('Verify cable');
  const distributed=signal('distributed');
  distributed.links[0].circuit={mode:'70V',drops:[{terminal:end('b','jack')}]};
  distributed.links[0].speakerWire='14/2';
  expect(signalType(distributed)).toBe('14/2 Speaker Cable · 70V');
});

it('reports return audio only where both HDMI ports support it',()=>{
  expect(signalType(signal('hdmi',{arc:'earc'}))).toBe('HDMI cable');
  expect(signalType(signal('hdmi',{arc:'earc'},{arc:'earc'}))).toBe('HDMI cable · eARC');
  expect(signalType(signal('hdmi',{arc:'arc',protocol:'return-only'},{arc:'earc'}))).toBe('HDMI cable · ARC');
  expect(signalType(signal('hdmi',{arc:'arc',protocol:'return-only'}))).toBe('Verify cable');
  expect(signalType(signal('hdmi',{},{kind:'speaker'}))).toBe('Verify cable');
});

it('distinguishes HDBaseT, proprietary extender runs and logical streams without matching display names',()=>{
  for (const [brand,model,type] of [
    ['Binary','B-540-EXT-70-SLIM','Category cable · HDBaseT'],
    ['Binary','B-360-1CAT-30','Category cable · HDMI extender'],
    ['AVPro Edge','AC-AEX-KIT','Category cable · audio extender'],
  ]) {
    const [tx,rx]=videoProfiles({brand,model,name:model,sku:model,category:''});
    const out=tx.ports.find(p=>p.id==='cat-out-1')!, input=rx.ports.find(p=>p.id==='cat-in-1')!;
    expect(signalType(signal(out.kind,{...out,id:'jack',label:'Camera'},{...input,id:'jack',label:'TV'}))).toBe(type);
  }
  expect(signalType(signal('avip',{protocol:'maxcolor'},{protocol:'maxcolor'}))).toBe('AV stream · no direct cable');
  expect(signalType(signal('hdmiCat',{protocol:'one'},{protocol:'two'}))).toBe('Verify cable');
});

it('does not claim an RCA or XLR lead if the connectors differ',()=>{
  expect(signalType(signal('analog',{connector:'RCA L/R'},{connector:'Stereo RCA'}))).toBe('Stereo RCA cable');
  expect(signalType(signal('analog',{connector:'RCA L/R'},{connector:'3.5 mm via USB-C'}))).toBe('Analog audio cable · check ends');
  expect(signalType(signal('sub',{connector:'RCA'},{connector:'RCA'}))).toBe('RCA subwoofer cable');
  expect(signalType(signal('other',{protocol:'dmx512'},{protocol:'dmx512'}))).toBe('DMX cable');
  expect(signalType(signal('other',{protocol:'unknown'},{protocol:'unknown'}))).toBe('Verify cable');
});

const panel=(sourceKey:string,socket:WiringSocket):WiringPanel=>({
  sourceKey,deviceId:sourceKey,name:'U12 · Switch',kind:'network',layout:'linear',
  budgetW:90,usedW:0,sockets:socket.medium?[]:[socket],sfpSockets:socket.medium?[socket]:[],
});
function network():WiringPlan {
  const devices=[['amp','Sonos','Amp'],['player','Sonos','Amp'],['pdu','WattBox','WB-800-IPVM-12'],
    ['ups','WattBox','WB-OVRC-UPS-1100-1'],['face','WattBox','WB-800-FP']].map(([key,manufacturer,model])=>({
      key,name:key,profile:networkConnectors({model,manufacturer})!,
    }));
  return {panels:[],warnings:[],network:{devices,links:[]}};
}

it('uses the actual SFP peer and distinguishes injector paths from ordinary PoE capability',()=>{
  const plan=network();
  const a=panel('a',{number:1,label:'Uplink',sourceKey:'b',medium:'sfp+'});
  const b=panel('b',{number:1,label:'Uplink',sourceKey:'a',medium:'sfp+'});
  const first=end('a','socket-1'), second=end('b','socket-1');
  plan.panels=[a,b];
  plan.network!.links=[{a:first,b:second}];
  expect(panelCable(plan,a,a.sfpSockets![0])).toBe('Fiber or direct attach cable · SFP+');
  plan.panels.pop();
  expect(networkCable(plan,first,second)).toBe('Verify cable');
  plan.panels.push(panel('b',{number:1,label:'Parent',sourceKey:'a'}));
  expect(networkCable(plan,second,first)).toBe('Cat6 · check SFP+ module');
  const c=panel('c',{number:1,label:'Custom port',poeMaxW:30});
  expect(panelCable(plan,c,c.sockets[0])).toBe('');
  const socket={...c.sockets[0],sourceKey:'camera'};
  expect(panelCable(plan,c,socket)).toBe('Cat6');
  expect(panelCable(plan,c,{...socket,poeRequired:true})).toBe('Cat6');
  expect(panelCable(plan,c,{...socket,path:{injector:'Desk'}})).toBe('Cat6 · PoE injector');
  expect(panelCable(plan,{...c,kind:'power'},socket)).toBe('Power cord');
});

it('lists one direct sticker per cable and keeps WattBox control and UPS leads off Ethernet',()=>{
  const plan=network();
  const links:[NetworkEnd,NetworkEnd,string][]=[
    [end('amp','network-2'),end('player','network-1'),'Cat6'],
    [end('pdu','ups-1'),end('ups','interface-1'),'UPS link cable'],
    [end('pdu','accessory-1'),end('face','pdu-1'),'Faceplate control cable'],
  ];
  plan.panels=[{...panel('pdu',{number:1,label:'Spare'}),kind:'power',faceplate:'Display'}];
  for (const [a,b,kind] of links) {
    plan.network!.links.push({a,b});
    expect(networkCable(plan,a,b)).toBe(kind);
    expect(networkCable(plan,b,a)).toBe(kind);
  }
  expect(networkCable(plan,end('pdu','ups-1'),end('face','pdu-1'))).toBe('Verify cable');
  expect(wiringLabels(plan).map(l=>l.title)).toEqual(links.map(l=>l[2]));
});

it('prints the cable alongside long custom names, with a type for both signal and direct links',async()=>{
  const plan=network();
  plan.network!.links=[{a:end('pdu','ups-1'),b:end('ups','interface-1')}];
  plan.signals=signal('hdmi');
  plan.panels=[panel('sw',{number:1,label:'W'.repeat(112)+' End cap',sourceKey:'meter',autoLabel:'Meter'})];
  const pdf=await PDFDocument.create();
  const regular=await pdf.embedFont(StandardFonts.Helvetica),bold=await pdf.embedFont(StandardFonts.HelveticaBold);
  drawWiring(pdf,plan,{regular,bold,header:()=>660,footer:()=>{}});
  const parse=new PDFParse({data:await pdf.save()});
  try {
    const text=(await parse.getText()).text;
    expect(text).toContain('End Cap');
    expect(text).toContain('Cat6');
    expect(text).toContain('UPS link cable');
    expect(text).toContain('HDMI cable');
    expect(text).toContain('Custom Run A');
    expect(text.replace(/\s/g,'')).toContain('W'.repeat(112)+'EndCap');
  } finally {await parse.destroy();}
});

it('filters individual branches, not upstream rack locations, and colors by device role',()=>{
  const plan=network();
  const sw=panel('switch',{number:1,label:'Access Point – Basement 1',sourceKey:'ap'});
  sw.sockets.push({number:4,label:'Back Door',autoLabel:'Camera – Front Yard',sourceKey:'camera'},
    {number:25,label:'Uplink · Router – Basement',sourceKey:'router',interconnect:'gateway'});
  plan.panels=[sw];
  plan.networkClients=[{sourceKey:'camera',label:'Camera',camera:true},{sourceKey:'ap',label:'AP',accessPoint:true}];
  plan.signals=signal('speaker');
  plan.signals.units[0].name='U7 · Sonos Amp Multi – Basement';
  plan.signals.units[1].name='Origin Acoustics Director D85 – Dining room 1';
  plan.signals.speakerWires=['16/2'];
  const search=(q:string)=>schematicSelection(plan,q);
  expect(search(' basement ').panels[0].sockets.map(s=>s.number)).toEqual([1,25]);
  expect(search('basement').selected).toHaveLength(0);
  expect(search('dining 16/2').selected).toHaveLength(1);
  expect(search('in-ceiling').selected).toHaveLength(1);
  expect(search('Cat6').panels[0].sockets).toHaveLength(3);
  plan.cat6Colors={camera:'Green',accessPoint:'Blue'};
  expect(wiringLabels(plan)[0].lines).toContain('Cat6 · Blue');
  expect(search('blue cat6').panels[0].sockets.map(s=>s.number)).toEqual([1]);
  expect(search('green').panels[0].sockets.map(s=>s.number)).toEqual([4]);
  expect(search('cat6 yellow').panels).toEqual([]);
});
