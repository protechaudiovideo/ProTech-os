import { describe, expect, it } from 'vitest';
import { circuitSchema } from '../../server/rackbuilder/lib/circuit-schema';
import { soundProfiles } from '../../shared/signal-sound';
import { blocked, choices, connect } from '../../shared/signal-wiring';
import {
  assessCircuit, circuitBranches, circuitIssue, circuitModes, circuitSummary,
  nominalLoad, outputRating, setCircuit, tapOptions, type SignalCircuit,
} from '../../shared/signal-circuit';
import type { SignalUnit, SignalPlan, Terminal } from '../../shared/signal-types';

const output = (port = 'out1') => ({unit:'amp',port});
const input = (id:string, port = 'speaker') => ({unit:id,port});
const a = input('a'), b = input('b'), c = input('c');
const tap = (id:string) => input(id,'line');
const drops = (...args: [Terminal,number?][]) => args.map(([terminal,value])=>({terminal,value}));
const parallel = (first=8, second=8): SignalCircuit => ({mode:'parallel',drops:drops([a,first],[b,second])});
const line = (): SignalCircuit => ({mode:'70V',limit:100,drops:drops([tap('a'),50],[tap('b'),25])});
function fixture(model='Amp Multi', port='out1'): SignalPlan {
  const [profile] = soundProfiles({brand:model.startsWith('Amp') ? 'Sonos' : 'Origin Acoustics', model, name:'', sku:'', category:''});
  const amp = {...profile, name:'Amplifier', id:'amp', sourceKey:'amp'};
  const speakers = ['a','b','c'].map((id):SignalUnit=>({
    name:'Ceiling speaker '+id, id, sourceKey:id, label:'Ceiling speaker',
    ports:[
      {id:'speaker',label:'Speaker input',kind:'speaker',direction:'in',claims:['input']},
      {id:'line',label:'Transformer',kind:'distributed',direction:'in',claims:['input']},
    ],
  }));
  const to = port.startsWith('line') ? tap('a') : a;
  return {units:[amp,...speakers],links:[{from:output(port),to,label:'Lounge'}]};
}

describe('Speaker circuits',()=>{
  it('keeps all branch terminals occupied, including alternate roles, until the circuit is cleared',()=>{
    const p=fixture();
    const saved=setCircuit(p,output(),parallel())!;
    expect(circuitSummary(saved,saved.links[0])).toContain('2 speakers · Parallel · 4 Ω');
    expect(circuitIssue(saved,saved.links[0])).toBeUndefined();
    expect(circuitBranches(saved.links[0])).toEqual([b]);
    expect(choices(saved,output('out2')).map(c=>c.unit.id)).toEqual(['c']);
    expect(blocked(saved,p.units[2],p.units[2].ports[1])).toContain('In use');
    expect(connect(saved,{terminal:b,connect:null})).toBeNull();
    expect(connect(saved,{terminal:output('out2'),connect:b})).toBeNull();
    expect(connect(saved,{terminal:a,connect:output(),label:'Patio'})?.links[0].circuit).toEqual(parallel());
    const cleared=setCircuit(saved,output(),null)!;
    expect(cleared).toEqual(p);
    expect(connect(cleared,{terminal:output('out2'),connect:b})).toBeTruthy();
  });
  it('honors a real mode instead of inventing or lowering a model minimum',()=>{
    const p=fixture();
    expect(assessCircuit(p,p.links[0],parallel(4,4)).error).toContain('Below');
    expect(setCircuit(p,output(),parallel(4,4))).toBeNull();
    expect(setCircuit(p,output(),{...parallel(4,4),limit:2})).toBeNull();
    expect(setCircuit(p,output(),{...parallel(),limit:6})).toBeNull();
    expect(setCircuit(p,output(),line())).toBeNull();
    expect(setCircuit(p,output(),parallel(6,16))).toBeTruthy();
    expect(circuitModes({id:'t',label:'70 V 1',direction:'out',kind:'distributed'})).toEqual(['70V']);
    expect(circuitModes({id:'t',label:'70/100 V 1',direction:'out',kind:'distributed'})).toEqual(['70V','100V']);
  });
  it('respects bridged and single-channel restrictions and never borrows a different output limit',()=>{
    const p = fixture('PROA1000.1','bridge1');
    const amp = p.units[0];
    const rating = (id:string)=>outputRating(amp,amp.ports.find(x=>x.id===id)!,'parallel');
    expect(rating('bridge1')).toBe(4);
    expect(rating('out1')).toBe(2);
    expect(setCircuit(p,output('bridge1'),parallel(4,4))).toBeNull();
    const saved=setCircuit(p,output('bridge1'),parallel())!;
    expect(connect(saved,{terminal:output(),connect:c})).toBeNull();
    expect(connect(saved,{terminal:output('line1'),connect:tap('c')})).toBeNull();
  });
  it('distinguishes missing values and missing amp limits from real overloads',()=>{
    const p=fixture();
    p.units[0].source=undefined;
    const q=setCircuit(p,output(),parallel())!;
    expect(circuitIssue(q,q.links[0])).toMatch(/minimum impedance/);
    const pc=setCircuit(p,output(),{mode:'parallel',limit:4,drops:drops([a,8],[b])})!;
    expect(circuitIssue(pc,pc.links[0])).toMatch(/speaker impedance/);
    expect(circuitSummary(pc,pc.links[0])).toMatch(/incomplete/);
    expect(setCircuit(p,output(),{mode:'parallel',limit:4,drops:drops([a,2],[b])})).toBeNull();
  });
  it('snapshots a single exact speaker impedance and flags a changed model fact',()=>{
    const p=fixture();
    const unit=p.units[1];
    unit.speaker={low:true,distributed:false,taps:[],sub:false,impedance:'6 Ω'};
    expect(setCircuit(p,output(),parallel())).toBeNull();
    const saved=setCircuit(p,output(),{mode:'parallel',drops:drops([a])})!;
    expect(saved.links[0].circuit?.drops[0].value).toBe(6);
    unit.speaker.impedance='4 ohms';
    expect(circuitIssue(saved,saved.links[0])).toContain('4 Ω');
    unit.speaker.impedance='4Ω / 8Ω';
    expect(nominalLoad(unit)).toBeUndefined();
  });
  it('compares each tap and the approved budget with the actual line voltage and amplifier rating',()=>{
    const p=fixture('PROA125.1','line1');
    const unit=p.units[1];
    unit.speaker={low:false,distributed:true,taps:['70V 50 W','70V 12.5 W','100V 25 W'],sub:false,impedance:null};
    expect(tapOptions(unit,'70V')).toEqual([12.5,50]);
    const set=(changes:Partial<SignalCircuit>)=>setCircuit(p,output('line1'),{...line(),...changes});
    const saved=set({})!;
    expect(circuitSummary(saved,saved.links[0])).toContain('75 W of 100 W');
    expect(set({mode:'100V'})).toBeNull();
    expect(set({limit:70})).toBeNull();
    expect(set({limit:130})).toBeNull();
    const unfinished=set({limit:undefined})!;
    expect(circuitIssue(unfinished,unfinished.links[0])).toMatch(/after reserve/);
    const missing=set({drops:drops([tap('a'),50],[tap('b')])})!;
    expect(circuitIssue(missing,missing.links[0])).toMatch(/every tap/);
    expect(set({limit:40,drops:drops([tap('a'),50],[tap('b')])})).toBeNull();
    expect(set({mode:'100V',drops:drops([tap('a'),25])})).toBeTruthy();
  });
  it('rejects unavailable, duplicate, incompatible and protected endpoints',()=>{
    const p=fixture();
    const set=(target:Terminal)=>setCircuit(p,output(),{mode:'parallel',drops:drops([a,8],[target,8])});
    for (const bad of [a,tap('b'),output('out2'),input('missing')]) expect(set(bad)).toBeNull();
    expect(setCircuit(p,output(),{mode:'parallel',drops:drops([b])})).toBeNull();
    const remote={id:'other',name:'Garage rack',locked:true};
    p.units[2].peer=remote;
    expect(set(b)).toBeNull();
    p.links[0].owner=remote;
    expect(set(c)).toBeNull();
    delete p.links[0].owner;
    p.links[0].frozenBy='Garage rack';
    expect(set(c)).toBeNull();
  });
  it('accepts unknowns explicitly and rejects invalid payloads',()=>{
    expect(circuitSchema.safeParse({mode:'parallel',drops:[{terminal:a}]}).success).toBe(true);
    for(const bad of [0,-1,null,NaN,Infinity,10001,'8']) {
      expect(circuitSchema.safeParse({mode:'parallel',drops:[{terminal:a,value:bad}]}).success).toBe(false);
    }
    expect(circuitSchema.safeParse({...parallel(),verified:true}).success).toBe(false);
    expect(circuitSchema.safeParse({...parallel(),drops:[]}).success).toBe(false);
    expect(circuitSchema.safeParse({...parallel(),mode:'series'}).success).toBe(false);
  });
});

describe('Playback roles and coupled outputs',()=>{
  it('persists a Sonos stereo pair without changing the physical cable, reporting a missing partner',()=>{
    const p=fixture();
    p.links.push({from:output('out2'),to:b},{from:output('out3'),to:c});
    const side=(terminal:Terminal,role:SignalCircuit['role']):SignalCircuit=>({
      mode:'parallel',drops:drops([terminal,8]),zone:'Kitchen',role,
    });
    const left=setCircuit(p,output(),side(a,'left'))!;
    expect(circuitIssue(left,left.links[0])).toContain('stereo channel');
    expect(left.links[0].label).toBe('Lounge');
    expect(setCircuit(left,output('out2'),side(b,'mono'))).toBeNull();
    expect(setCircuit(left,output('out2'),side(b,'left'))).toBeNull();
    const stereo=setCircuit(left,output('out2'),side(b,'right'))!;
    expect(circuitIssue(stereo,stereo.links[0])).toBeUndefined();
    expect(circuitSummary(stereo,stereo.links[1])).toContain('Kitchen · Right');
    expect(setCircuit(stereo,output('out3'),side(c,'mono'))).toBeNull();
    expect(setCircuit(stereo,output(),{...side(a,'mono'),zone:'Hall'})?.links[0].to).toEqual(a);
  });
  it('counts named Amp Multi zones on one chassis and keeps the Amp physical pair together',()=>{
    const p=fixture();
    for(const [i,zone] of ['Dining','Lounge','Patio','Library'].entries()) {
      p.links.push({from:output('out'+(i+2)),to:input('s'+i),circuit:{mode:'parallel',zone,drops:drops([input('s'+i),8])}});
    }
    const mono:SignalCircuit={mode:'parallel',role:'mono',zone:'Fifth',drops:drops([a,8])};
    expect(setCircuit(p,output(),mono)).toBeNull();
    expect(setCircuit(p,output(),{...mono,zone:'dining'})).toBeTruthy();
    const amp=fixture('Amp','left');
    amp.links.push({from:output('right'),to:b});
    expect(setCircuit(amp,output('left'),{...mono,role:'right'})).toBeNull();
    const one=setCircuit(amp,output('left'),mono)!;
    expect(setCircuit(one,output('right'),{...mono,zone:'different',drops:drops([b,8])})).toBeNull();
    expect(setCircuit(one,output('right'),{...mono,drops:drops([b,8])})).toBeTruthy();
    expect(setCircuit(fixture('PROA250.1'),output(),mono)).toBeNull();
  });
  it('combines the two physical SUBA150 outputs and rejects an underrated dual-sub load',()=>{
    const p=fixture('SUBA150','sub1');
    p.links.push({from:output('sub2'),to:b});
    for(const speaker of p.units.slice(1)) speaker.ports[0].protocol='passive-sub';
    const one=setCircuit(p,output('sub1'),{mode:'parallel',drops:drops([a,8])})!;
    expect(circuitIssue(one,one.links[0])).toContain('impedance');
    expect(setCircuit(one,output('sub2'),{mode:'parallel',drops:drops([b,6])})).toBeNull();
    const two=setCircuit(one,output('sub2'),{mode:'parallel',drops:drops([b,8])})!;
    expect(circuitSummary(two,two.links[0])).toContain('2 speakers · Parallel · 4 Ω');
    expect(circuitSummary(two,two.links[1])).toEqual(circuitSummary(two,two.links[0]));
  });
});
