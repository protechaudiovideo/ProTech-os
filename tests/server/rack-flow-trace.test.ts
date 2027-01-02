import { expect, it } from 'vitest';
import type { Cable, Layer, WiringPlan } from '@shared/project-flow/model';
import { trace } from '@shared/project-flow/trace';
import { routePredecessors } from '@shared/signal-routing';
import type { SignalPlan } from '@shared/signal-types';
import { videoProfiles } from '@shared/signal-video';

function wire(id:string, from:string, to:string, layer:Layer, ...upstream:string[]):Cable {
  return {id, from:{device:from,port:'Output'}, to:{device:to,port:'Input'}, layer, type:layer, paths:[],
    state:'suggested', rackId:'main', upstream};
}
function project(...cables:Cable[]):WiringPlan {
  const ids = new Set(cables.flatMap(c=>[c.from.device,c.to.device]));
  return {racks:[],cables,devices:[...ids].map(id=>({id,name:id,role:'other',room:'',model:''}))};
}

it('follows a chosen source across racks and extenders without selecting other inputs or sibling displays',()=>{
  const plan = project(
    {...wire('video','rx','display','video','cat'),rackId:'barn'},
    wire('cat','tx','rx','video','output'),
    wire('output','matrix','tx','video','input'),
    wire('otherRoom','matrix','tv','video','input'),
    wire('otherSource','console','matrix','video'),
    wire('input','player','matrix','video'),
    wire('audio','display','soundbar','audio'),
    wire('ac','strip','matrix','power'),
  );
  const path = {devices:['player','matrix','tx','rx','display'],cables:['input','output','cat','video']};
  expect(trace(plan,'display').cables).toContain('audio');
  for (const id of ['rx','cat','video','output','tx']) expect(trace(plan,id)).toEqual(path);
  expect(trace(plan,'player').cables.sort()).toEqual(['cat','input','otherRoom','output','video']);
  expect(trace(plan,'console').cables).toEqual(['otherSource']);
  expect(trace(plan,'matrix').cables.sort()).toEqual(['ac','cat','input','otherRoom','otherSource','output','video']);
  plan.cables[1].state='open';
  expect(trace(plan,'video').cables).toEqual(['video']);
  expect(trace(plan,'cat').cables).toEqual(['cat']);
});

it('isolates a client on shared switch and UPS feeds, including daisy chains',()=>{
  const plan = project(
    wire('audio','source','amp','audio'),
    wire('speaker','amp','left','speaker'),
    wire('lan','router','core','network'),
    wire('trunk','core','downstairs','network','lan'),
    wire('camera','downstairs','door','network','trunk'),
    wire('patch','downstairs','amp','network','trunk'),
    wire('sonos','amp','secondAmp','network','patch'),
    wire('power','ups','strip','power'),
    wire('switchPower','strip','downstairs','power','power'),
    wire('ampPower','strip','amp','power','power'),
  );
  expect(trace(plan,'secondAmp')).toEqual({
    devices:['router','core','downstairs','amp','secondAmp'],cables:['lan','trunk','patch','sonos'],
  });
  expect(trace(plan,'door').cables).toEqual(['lan','trunk','camera']);
  expect(trace(plan,'switchPower').cables).toEqual(['power','switchPower']);
  expect(trace(plan,'amp').cables.sort()).toEqual(['ampPower','audio','lan','patch','power','sonos','speaker','trunk']);
  expect(trace(plan,'left').cables).toEqual(['speaker']);
  expect(trace(plan,'trunk').cables.sort()).toEqual(['camera','lan','patch','sonos','trunk']);
});

it('includes every drop on a speaker circuit and no other amplifier output',()=>{
  const plan = project(
    {...wire('drop1','amp','speaker1','speaker'),circuit:'S01'},
    {...wire('drop2','amp','speaker2','speaker'),circuit:'S01'},
    {...wire('zone2','amp','speaker3','speaker'),circuit:'S02'},
    {...wire('remote','amp2','speaker4','speaker'),circuit:'S01'},
  );
  expect(trace(plan,'drop1').devices).toEqual(['amp','speaker1','speaker2']);
  expect(trace(plan,'speaker2').cables.sort()).toEqual(['drop1','drop2']);
});

it('stops at missing and inconsistent upstream references and terminates in a cycle',()=>{
  const plan = project(
    wire('a','one','two','network','b','missing','x','ac'),
    wire('b','two','one','network','a','a'),
    wire('x','three','four','network'),
    wire('ac','strip','one','power'),
  );
  expect(trace(plan,'a')).toEqual({devices:['one','two'],cables:['a','b']});
  expect(trace(plan,'missing')).toEqual({devices:[],cables:[]});
  plan.devices.push({id:'unwired',role:'other',room:'',name:'Player',model:''});
  expect(trace(plan,'unwired')).toEqual({devices:['unwired'],cables:[]});
});

it('uses only the actual extender pass-throughs known to the rack routing engine',()=>{
  function unit(id:string,brand:string,model:string,index=0) {
    const profile = videoProfiles({brand,model,name:model,sku:model,category:''})[index];
    return {...profile,id,name:id,sourceKey:id};
  }
  const plan:SignalPlan={
    units:[unit('source','Apple','MN893LL/A'),unit('tx','Binary','B-540-EXT-70-SLIM'),
      unit('rx','Binary','B-540-EXT-70-SLIM',1),unit('tv','LG','OLED65C4PUA')],
    links:[
      {from:{unit:'source',port:'hdmi-out-1'},to:{unit:'tx',port:'hdmi-in-1'}},
      {from:{unit:'tx',port:'cat-out-1'},to:{unit:'rx',port:'cat-in-1'}},
      {from:{unit:'rx',port:'hdmi-out-1'},to:{unit:'tv',port:'hdmi-in-1'}},
    ],
  };
  const [source,cat,tv]=plan.links;
  const prev=routePredecessors(plan);
  expect(prev.get(cat)).toBe(source);
  expect(prev.get(tv)).toBe(cat);
  cat.inspection={state:'review',at:'2027-01-01',by:'installer'};
  expect(routePredecessors(plan).size).toBe(0);
});
