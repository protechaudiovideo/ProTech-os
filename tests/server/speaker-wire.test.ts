import { expect, it } from 'vitest';
import type { RackEndpoint } from '@shared/rack-wiring';
import { SPEAKER_WIRES, type SignalPlan } from '@shared/signal-types';
import { connect } from '@shared/signal-wiring';
import { changeSignals, planSignals, signalSchema } from '../../server/rackbuilder/lib/signals';
import { ownedSignals, protectConnections } from '../../server/rackbuilder/lib/project-signals';

const speaker = (sourceKey:string): RackEndpoint => ({
  sourceKey, manufacturer:'Origin Acoustics', model:'D85', name:'Ceiling speaker',
  location:'Dining Room', category:'Equipment', poeDrawW:null,
  speaker:{impedance:'8 Ω',low:true,distributed:true,sub:false,taps:['70V 10 W']},
});
const endpoints: RackEndpoint[] = [
  {sourceKey:'amp', manufacturer:'Origin Acoustics', model:'PROA250.2', name:'Rack amp',
    location:'Rack', category:'Equipment', poeDrawW:null},
  speaker('a'), speaker('b'),
];
const empty = planSignals([],new Map(),endpoints);
const [amp,a,b] = empty.units.map(u=>u.id);
const output = {unit:amp,port:'out1'}, input = {unit:a,port:'speaker'}, extra = {unit:b,port:'speaker'};
const cable = {terminal:output,connect:input,label:'Dining Left'};
const wired = changeSignals(empty,{...cable,speakerWire:'16/2'})!;
const rebuild = (plan:SignalPlan) => planSignals([],new Map(),endpoints,ownedSignals('rack',JSON.parse(JSON.stringify(plan))));

it('persists only explicitly selected wire through save and rebuild',()=>{
  const unconfirmed = changeSignals({...empty,speakerWires:['16/2']},cable)!;
  expect(unconfirmed.links[0]).not.toHaveProperty('speakerWire');
  expect(rebuild(unconfirmed).links[0]).not.toHaveProperty('speakerWire');
  for (const speakerWire of SPEAKER_WIRES) {
    const fromSpeaker = signalSchema.parse({...cable,terminal:input,connect:output,speakerWire});
    const saved = rebuild(changeSignals(empty,fromSpeaker)!);
    expect(saved.links[0]).toMatchObject({from:output,to:input,label:cable.label,speakerWire});
  }
  const line = {terminal:{unit:amp,port:'line1'},connect:{unit:a,port:'distributed'}};
  const distributed = changeSignals(empty,{...line,speakerWire:'14/4'})!;
  expect(rebuild(distributed).links[0].speakerWire).toBe('14/4');
  expect(changeSignals(distributed,{terminal:line.connect,speakerWire:'12/2'})!.links[0].speakerWire).toBe('12/2');
});

it('keeps the circuit and manual label, invalidating the field check only on wire changes',()=>{
  const parallel = changeSignals(wired,{terminal:output,circuit:{mode:'parallel',
    drops:[{terminal:input,value:8},{terminal:extra,value:8}]}})!;
  const tested = changeSignals(parallel,{terminal:output,inspection:{state:'tested'}},{id:'tech'})!;
  const renamed = changeSignals(tested,{terminal:input,connect:output,label:'Dining Pair'})!;
  const same = changeSignals(renamed,{terminal:output,speakerWire:'16/2'})!;
  expect(same.links[0]).toMatchObject({speakerWire:'16/2',inspection:{state:'tested'},label:'Dining Pair'});
  const changed = changeSignals(same,signalSchema.parse({terminal:input,speakerWire:'14/4'}))!;
  expect(changed.links[0]).toMatchObject({speakerWire:'14/4',label:'Dining Pair',circuit:tested.links[0].circuit});
  expect(changed.links[0].inspection).toBeUndefined();
  const cleared = changeSignals(tested,signalSchema.parse({terminal:output,speakerWire:null}))!;
  expect(cleared.links[0].speakerWire).toBeUndefined();
  expect(cleared.links[0].inspection).toBeUndefined();
  expect(cleared.links[0].label).toBe(cable.label);
  expect(changeSignals(tested,{terminal:extra,speakerWire:'12/2'})).toBeNull();
  const peer = {id:'rack2',name:'Other rack',locked:true};
  const lockedBranch = {...tested,units:tested.units.map(u=>u.id===b ? {...u,peer} : u)};
  expect(changeSignals(lockedBranch,{terminal:output,speakerWire:'12/2'})).toBeNull();
  const branchConflict = {from:{unit:amp,port:'out2'},to:extra};
  expect(changeSignals({...tested,links:[...tested.links,branchConflict]},{terminal:output,speakerWire:'12/2'})).toBeNull();
  expect(tested.links[0]).toMatchObject({speakerWire:'16/2',inspection:{state:'tested'}});
});

it('never carries the prior gauge to a replacement connection',()=>{
  expect(connect(wired,{terminal:output,connect:extra})!.links[0].speakerWire).toBeUndefined();
  expect(connect(wired,{terminal:output,connect:extra,speakerWire:'12/4'})!.links[0].speakerWire).toBe('12/4');
});

it('rejects unsupported, disconnected, conflicted and non-speaker cable edits',()=>{
  const spec = {terminal:output,speakerWire:'14/2'} as const;
  for (const edit of [{...spec,speakerWire:'Cat6'}, {...spec,connect:null}, {...spec,label:'rename'}])
    expect(signalSchema.safeParse(edit).success).toBe(false);
  expect(changeSignals(empty,spec)).toBeNull();
  expect(changeSignals(wired,{...spec,connect:null})).toBeNull();
  expect(changeSignals({...wired,units:wired.units.slice(1)},spec)).toBeNull();
  const conflict = {from:{unit:amp,port:'out2'},to:input};
  expect(changeSignals({...wired,links:[...wired.links,conflict]},spec)).toBeNull();
  const duplicated = {...wired,links:[...wired.links,{from:output,to:extra}]};
  expect(changeSignals(duplicated,{...spec,terminal:extra})).toBeNull();
  const hdmi: SignalPlan = {...empty, units:empty.units.map(u=>({...u,ports:u.ports.map(p=>({...p,kind:'hdmi'}))}))};
  expect(changeSignals(hdmi,{...cable,...spec})).toBeNull();
  expect(changeSignals(changeSignals(hdmi,cable)!,spec)).toBeNull();
});

it('protects peer-owned and frozen specs, including during a history restore',()=>{
  const owner = {id:'rack2',name:'Other rack',locked:false};
  const spec = {terminal:output,speakerWire:'14/2'} as const;
  expect(changeSignals({...wired,links:[{...wired.links[0],owner}]},spec)).toBeNull();
  const frozen = {...wired,links:[{...wired.links[0],frozenBy:owner.name}]};
  expect(changeSignals(frozen,spec)).toBeNull();
  expect(()=>protectConnections(frozen,{...frozen,links:[{...frozen.links[0],speakerWire:'12/4'}]})).toThrow(/locked/);
  expect(()=>protectConnections(frozen,frozen)).not.toThrow();
});
