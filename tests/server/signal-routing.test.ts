import { expect, it } from 'vitest';
import type { SignalPlan, SignalUnit, SignalLink, Terminal } from '@shared/signal-types';
import { avrProfiles } from '@shared/signal-avr';
import { videoProfiles } from '@shared/signal-video';
import { connect, signalRuns, streamLink } from '@shared/signal-wiring';
import { routeIssue, routeOptions, routeSummary, setRoute } from '@shared/signal-routing';
import { routeSchema } from '../../server/rackbuilder/lib/route-schema';

function device(id:string, brand:string, model:string, part = 0): SignalUnit {
  const item = {brand,model,name:model,sku:model,category:''};
  const profile = videoProfiles(item)[part] ?? avrProfiles(item)[part];
  return {...profile,id,sourceKey:id,name:id+' · '+profile.label};
}
const apple = (id:string) => device(id,'Apple','MN893LL/A');
const tv = (id:string) => device(id,'LG','OLED65C4PUA');
const matrix = (id:string) => device(id,'AVPro Edge','AC-MX-42');
const t = (unit:string,port:string):Terminal=>({unit,port});
const wire = (a:string,p:string,b:string,q:string):SignalLink=>({from:t(a,p),to:t(b,q)});
const output = t('matrix','hdmi-out-2');
const input = t('matrix','hdmi-in-4');
function setup(): SignalPlan {
  return {units:[apple('player'),matrix('matrix'),tv('tv'),apple('spare')],
    links:[wire('matrix','hdmi-out-2','tv','hdmi-in-2'),wire('player','hdmi-out-1','matrix','hdmi-in-4')]};
}

it('stops at a matrix until the connected source is confirmed, independent of physical links',()=>{
  const base = setup();
  expect(signalRuns(base)).toHaveLength(2);
  expect(routeOptions(base,output)?.options.map(o=>o.port.label)).toEqual(['HDMI in 4']);
  const edit = {route:output,input};
  expect(routeSchema.safeParse(edit).success).toBe(true);
  expect(routeSchema.safeParse({...edit,connect:input}).success).toBe(false);
  const routed = setRoute(base,edit)!;
  expect(routed.links).toBe(base.links);
  expect(signalRuns(routed)).toEqual([[base.links[1],base.links[0]]]);
  expect(routeSummary(routed,routed.routes![0])).toContain('HDMI in 4 → HDMI out 2');
  const cleared = setRoute(routed,{route:output,input:null})!;
  expect(cleared.links).toBe(base.links);
  expect(signalRuns(cleared)).toHaveLength(2);
});

it('will not route across devices, missing inputs, untrusted jacks or other racks',()=>{
  const plan = setup();
  for (const invalid of [output,t('matrix','serial'),t('matrix','hdmi-in-3'),t('tv','hdmi-in-2')]) {
    expect(setRoute(plan,{route:output,input:invalid})).toBeNull();
  }
  const owned = {id:'other',name:'Control room',locked:false};
  const peer = setRoute(plan,{route:output,input})!;
  peer.routes![0].owner=owned;
  expect(setRoute({...peer,units:[]},{route:output,input:null})).toBeNull();
  expect(routeOptions(peer,output)?.readOnly).toBeTruthy();
  plan.links[0].owner=owned;
  expect(setRoute(plan,{route:output,input})).toBeNull();
  delete plan.links[0].owner;
  plan.links[1].frozenBy='Control room';
  expect(setRoute(plan,{route:output,input})).toBeNull();
  delete plan.links[1].frozenBy;
  plan.units[1].peer=owned;
  expect(setRoute(plan,{route:output,input})).toBeNull();
  delete plan.units[1].peer;
  plan.units[1].ports.find(p=>p.id===input.port)!.manual=true;
  expect(setRoute(plan,{route:output,input})).toBeNull();
});

it('preserves a route through label changes but breaks the trace after a repatch or inspection issue',()=>{
  const plan = setRoute(setup(),{route:output,input})!;
  const route = plan.routes![0];
  const rename = connect(plan,{terminal:output,connect:route.destination,label:'Living room'})!;
  expect(routeIssue(rename,route)).toBeUndefined();
  const changed = connect(rename,{terminal:input,connect:t('spare','hdmi-out-1')})!;
  expect(routeIssue(changed,route)).toContain('moved');
  expect(signalRuns(changed)).toHaveLength(2);
  const fixed = setRoute(changed,{route:output,input})!;
  expect(signalRuns(fixed)).toHaveLength(1);
  fixed.links[0].inspection={state:'review',at:'2027-01-01',by:'editor'};
  expect(signalRuns(fixed)).toHaveLength(2);
  expect(routeIssue(fixed,fixed.routes![0])).toBeTruthy();
  const removed = {...fixed,units:fixed.units.filter(u=>u.id!=='matrix')};
  expect(routeSummary(removed,fixed.routes![0])).toContain('matrix');
  expect(setRoute(removed,{route:output,input:null})?.routes).toEqual([]);
});

it('uses the confirmed AVR monitor source and treats Zone 2 as a separate selection',()=>{
  const plan = setup();
  plan.units[1]=device('matrix','Denon','AVR-X6800H');
  plan.units.push(tv('room'),tv('zone'));
  plan.links.push(wire('spare','hdmi-out-1','matrix','hdmi-in-5'),
    wire('matrix','hdmi-out-1','room','hdmi-in-2'),wire('matrix','hdmi-zone-2','zone','hdmi-in-2'));
  const routed = setRoute(plan,{route:output,input})!;
  const second = t('matrix','hdmi-in-5');
  expect(setRoute(routed,{route:t('matrix','hdmi-out-1'),input:second})).toBeNull();
  const zone = setRoute(routed,{route:t('matrix','hdmi-zone-2'),input:second})!;
  expect(signalRuns(zone,l=>l.to.unit==='zone').flat().map(l=>l.from.unit)).toEqual(['spare','matrix']);
});

it('keeps OREI mirrored outputs in agreement and searches only the selected branch',()=>{
  const plan=setup();
  plan.units[1]=device('matrix','OREI','UHD44-EXB400R-K');
  plan.units.push(device('rx','OREI','UHD44-EXB400R-K',2),tv('remote'));
  plan.links.push(wire('spare','hdmi-out-1','matrix','hdmi-in-1'),
    wire('matrix','cat-out-2','rx','cat-in-1'),wire('rx','hdmi-out-1','remote','hdmi-in-3'));
  const routed = setRoute(plan,{route:output,input})!;
  const route = t('matrix','cat-out-2');
  expect(setRoute(routed,{route,input:t('matrix','hdmi-in-1')})).toBeNull();
  const both = setRoute(routed,{route,input})!;
  expect(signalRuns(both).flat()).toHaveLength(plan.links.length);
  expect(signalRuns(both,l=>l.to.unit==='remote').flat().map(l=>l.from.unit)).toEqual(['player','matrix','rx']);
  expect(signalRuns(both,l=>l.from.unit==='player').flat()).toHaveLength(4);
});

it('follows the exact MaxColor stream lane without joining a second encoder or suggesting a direct data cable',()=>{
  const plan: SignalPlan = {units:[apple('a'),apple('b'),device('tx','Just Add Power','MC-TX1-RACK'),
    device('rx','Just Add Power','MC-RX1'),tv('room')],links:[
    wire('rx','hdmi-out-1','room','hdmi-in-1'),wire('a','hdmi-out-1','tx','hdmi-in-1'),
    wire('b','hdmi-out-1','tx','hdmi-in-3'),wire('tx','stream-3','rx','stream-1')]};
  expect(signalRuns(plan).map(r=>r.map(l=>l.from.unit))).toEqual([['b','tx','rx'],['a']]);
  expect(signalRuns(plan).flat().filter(l=>streamLink(plan,l))).toEqual([plan.links[3]]);
  plan.links[3].issue='Unverified stream';
  expect(signalRuns(plan)).toHaveLength(4);
});

it('traces fixed loops without inventing a selected source for a multiview screen',()=>{
  const p = setup();
  p.units[1]=device('matrix','AVPro Edge','AC-MV-41');
  p.links[0].from.port = 'hdmi-out-1';
  expect(signalRuns(p)).toHaveLength(2);
  expect(setRoute(p,{route:p.links[0].from,input})).toBeNull();
  p.links[0].from.port = 'loop-4';
  expect(signalRuns(p)).toHaveLength(1);
  p.links[0].from.port = 'loop-1';
  expect(signalRuns(p)).toHaveLength(2);
});

it('tracks the fixed HDMI path through an extractor without claiming its separate audio outputs',()=>{
  const p = setup();
  p.units[1]=device('matrix','Binary','B-260-HDMI-2A');
  p.links[0].from.port = 'hdmi-out-1';
  p.links[1].to.port = 'hdmi-in-1';
  expect(signalRuns(p)).toHaveLength(1);
  const issue = {...p.links[0],issue:'Conflicting assignment'};
  expect(signalRuns({...p,links:[...p.links,issue]})).toEqual([[p.links[1],p.links[0]],[issue]]);
});

it('rejects routing a signal back through its own input',()=>{
  const p:SignalPlan = {units:[matrix('a'),matrix('b')],links:[
    wire('a','hdmi-out-1','b','hdmi-in-1'),wire('b','hdmi-out-2','a','hdmi-in-3')]};
  const first = setRoute(p,{route:p.links[0].from,input:p.links[1].to})!;
  expect(setRoute(first,{route:p.links[1].from,input:p.links[0].to})).toBeNull();
});

it('persists an end-to-end matrix and balun route through the server signal edit and rebuild', async()=>{
  const {changeSignals,planSignals,signalSchema} = await import('../../server/rackbuilder/lib/signals');
  const endpoints = [
    ['Apple','A1842'],['AVPro Edge','AC-MX-42'],['Binary','B-540-EXT-70-SLIM'],['LG','OLED65C4PUA'],
  ].map(([manufacturer,model],i)=>({manufacturer,model,name:model,category:'Equipment',
    location:'Conference room',sourceKey:String(i),poeDrawW:null}));
  let plan = planSignals([],new Map(),endpoints);
  const [source,router,tx,rx,display] = plan.units.map(u=>u.id);
  for (const l of [
    wire(source,'hdmi-out-1',router,'hdmi-in-4'),
    wire(router,'hdmi-out-2',tx,'hdmi-in-1'),
    wire(tx,'cat-out-1',rx,'cat-in-1'),
    wire(rx,'hdmi-out-1',display,'hdmi-in-3'),
  ]) plan = changeSignals(plan,{terminal:l.from,connect:l.to})!;
  expect(signalRuns(plan,l=>l.to.unit===display).flat()).toHaveLength(3);
  const edit = signalSchema.parse({route:t(router,'hdmi-out-2'),input:t(router,'hdmi-in-4')});
  const changed = changeSignals(plan,edit)!;
  const saved = planSignals([],new Map(),endpoints,JSON.parse(JSON.stringify(changed)));
  expect(signalRuns(saved,l=>l.to.unit===display).flat().map(l=>l.from.unit)).toEqual([source,router,tx,rx]);
  expect(saved.routes).toEqual(changed.routes);
  expect(saved.links).toHaveLength(4);
  const unlinked = changeSignals(saved,{terminal:t(router,'hdmi-in-4'),connect:null})!;
  expect(routeIssue(unlinked,unlinked.routes![0])).toContain('missing');
  expect(signalRuns(unlinked).flat()).toHaveLength(3);
});
