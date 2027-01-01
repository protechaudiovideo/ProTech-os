import { describe, expect, it } from 'vitest';
import { wiringPathSchema } from '../../server/rackbuilder/lib/path-schema';
import { editWiringPath, pathProblem, traceSocket } from '@shared/wiring-paths';
import { planWiring, swapWiring, type RackEndpoint, type WiringPanel, type WiringPlan } from '@shared/rack-wiring';
import type { DeviceSpec, RackDoc } from '@shared/rackbuilder-rules';

const rack = (models: string[], endpoints: RackEndpoint[], previous?: WiringPlan) => {
  const specs = new Map<string,DeviceSpec>();
  const doc: RackDoc = { version:1, rack:{ id:'rack', name:'Closet', type:'floor', heightU:24, depthIn:20 },
    devices:models.map((model,i) => {
      specs.set(model,{ id:model, model, manufacturer:null, category:null, ru:1, depthIn:12, width:'full', weightLb:null,
        watts:20, btuOverride:null, poeDrawW:null, poeBudgetW:null, networkPorts:null, outletCount:null });
      return { id:model, name:model, modelId:model, uBottom:24-i, sourceKey:model };
    }) };
  return planWiring(doc,specs,endpoints,previous);
};
const sw='AN-220-SW-R-16-POE', pdu='WB-800-IPVM-12', nvr='LUM-221-NVR-8CH-4T', router='AN-220-RT';
const camera = (sourceKey:string, area:string): RackEndpoint => ({ name:'IP camera', model:'IP Camera',
  location:area, sourceKey, manufacturer:null, poeDrawW:8, category:null });
const west = camera('west','West side'), east = camera('east','Driveway');
const find = (p:WiringPanel,key:string) => p.sockets.find(s=>s.sourceKey===key)!;
const path = { patch:'Closet A 12', run:'West side CAT6', jack:'West wall 2' };
const input = {deviceId:sw, number:1, path};

describe('Wiring routes', () => {
  it('keeps the run on the camera through a field move and rebuild without duplicating the PoE draw', () => {
    const before = rack([sw,router,pdu],[west,east]);
    const edited = editWiringPath(before,input)!;
    expect(before.panels[0].sockets[0].path).toBeUndefined();
    const moved = swapWiring(edited,{deviceId:sw,from:1,to:4})!;
    const after = rack([pdu,sw,router],[east,west],moved);
    const panel = after.panels.find(p=>p.deviceId===sw)!;
    expect(find(panel,'west')).toMatchObject({number:4,path});
    expect(panel.sockets[0].path).toBeUndefined();
    expect(panel.usedW).toBe(16);
    const result = traceSocket(after,panel,find(panel,'west'));
    expect(result.steps).toEqual(['Uplink · Router – Closet · LAN',panel.name+' · SFP 17',panel.name+' · Port 4',
      'Patch · Closet A 12','Run · West side CAT6','Jack · West wall 2','Camera – West side']);
    expect(result.warnings).toEqual([]);
    const removed = rack([sw], [camera('new','West side')], after);
    expect(removed.panels[0].sockets.some(s=>s.path)).toBe(false);
    expect(removed.warnings.join(' ')).toContain('previous route');
  });
  it('lists the user-entered feed ahead of the uplink and never claims a feed outlet twice', () => {
    const prev=rack([sw,router,pdu,'WB-800-IPVM-6'],[west]);
    const edit={...input,path:{...path,feed:'Router · LAN 1'}};
    const saved=editWiringPath(prev,edit)!;
    const uplink=saved.panels[0].sfpSockets!.find(s=>s.reserved)!;
    expect(traceSocket(saved,saved.panels[0],find(saved.panels[0],'west')).steps.slice(0,3))
      .toEqual(['Feed · Router · LAN 1',saved.panels[0].name+' · SFP 17',saved.panels[0].name+' · Port 1']);
    expect(traceSocket(saved,saved.panels[0],uplink).steps).toEqual(['Feed · Router · LAN 1',saved.panels[0].name+' · SFP 17']);
    const powered=editWiringPath(saved,{deviceId:pdu,number:1,path:{feed:'UPS · Outlet 1'}})!;
    const other=powered.panels[2];
    other.sockets[0].sourceKey='other';
    expect(pathProblem(powered,{deviceId:other.deviceId,number:1,path:{feed:'ups · OUTLET 1'}})).toContain('feed is already');
  });
  it('traces a camera through its NVR and a switch, showing the recorder AC source independently', () => {
    const before=rack([sw,nvr,router,pdu],[west]);
    const ac=before.panels.find(p=>p.deviceId===pdu)!;
    const edit={deviceId:pdu,number:find(ac,nvr).number,path:{feed:'UPS A · Outlet 4',adapter:'Recorder brick'}};
    const saved=editWiringPath(before,edit)!;
    const rec=saved.panels.find(p=>p.deviceId===nvr)!;
    const result=traceSocket(saved,rec,find(rec,'west'));
    expect(result.steps.join(' → ')).toMatch(/Uplink.*AN-220-SW.*LUM-221.*Camera – West side/);
    expect(result.powerSteps).toEqual(['Feed · UPS A · Outlet 4',ac.name+' · Outlet '+edit.number,'Adapter · Recorder brick','NVR – Closet']);
    expect(saved.panels.find(p=>p.deviceId===sw)?.usedW).toBe(0);
    expect(rec.usedW).toBe(8);
    const moved=rack([pdu,sw,nvr,router],[west],saved);
    const power=moved.panels[0];
    expect(power.feed).toBe('UPS A · Outlet 4');
    expect(find(power,nvr).path?.adapter).toBe('Recorder brick');
    const cleared=editWiringPath(moved,{...edit,path:null})!;
    expect(cleared.panels[0].feed).toBe(power.feed);
    expect(find(cleared.panels[0],nvr).path).toBeUndefined();
    expect(editWiringPath(cleared,{...edit,path:{feed:null}})?.panels[0].feed).toBeUndefined();
  });
  it('rejects spare ports, wrong route types, conflicting terminations and malformed requests', () => {
    const initial=rack([sw,pdu],[west,east]);
    expect(editWiringPath(initial,{...input,number:12})).toBeNull();
    expect(editWiringPath(initial,{...input,deviceId:pdu})).toBeNull();
    expect(editWiringPath(initial,{...input,path:{adapter:'Supply'}})).toBeNull();
    const done=editWiringPath(initial,input)!;
    for(const [key,value] of Object.entries(path)){
      expect(pathProblem(done,{...input,number:2,path:{[key]:'  '+value.toUpperCase().replace(' ','   ')}})).toMatch(/already on.*Port 1/);
    }
    expect(wiringPathSchema.safeParse(input).success).toBe(true);
    for(const bad of [{patch:'  '},{run:'x'.repeat(121)},{jack:'A\nB'},{wattage:0},{feed:'\0'}])
      expect(wiringPathSchema.safeParse({...input,path:bad}).success).toBe(false);
  });
  it('uses the accepted router and intermediate switch ports even when rack order differs', () => {
    const edge='USW-16-POE';
    const unit=(key:string): RackEndpoint=>({ sourceKey:key,name:key,model:key,manufacturer:null,location:'Closet',category:null,poeDrawW:null });
    const plan=rack([edge,sw,router],[
      {...unit(router),networkClients:[{number:1,sourceKey:sw,label:'Switch',watts:0}]},
      {...unit(sw),networkUplink:14,assignedNetwork:true,networkClients:[{number:11,sourceKey:edge,label:'Edge switch',watts:0}]},
      {...unit(edge),networkUplink:15,assignedNetwork:true,networkClients:[{number:3,sourceKey:'west',label:'West camera',watts:8}]},
      {...west,assignedNetwork:true}
    ]);
    const panel=plan.panels[0];
    expect(plan.warnings.join(' ')).not.toMatch(/planned port|gateway|uplink/i);
    expect(traceSocket(plan,panel,find(panel,'west')).steps).toEqual([
      'Uplink · Router – Closet · LAN 1', plan.panels[1].name+' · Port 14',plan.panels[1].name+' · Port 11',
      panel.name+' · Port 15',panel.name+' · Port 3','West camera',
    ]);
  });
  it('does not guess a gateway or a parent when multiple feeds exist, and stops on a loop', () => {
    const plan=rack([sw,router,'Second Router'],[west]);
    const panel=plan.panels[0];
    expect(panel.sockets.find(s=>s.reserved)?.sourceKey).toBeUndefined();
    expect(plan.warnings.join(' ')).toContain('Multiple gateways');
    const parent = (id:string): WiringPanel => ({...panel,sourceKey:id,deviceId:id,name:id,
      sockets:[{number:1,label:panel.name,sourceKey:sw}]});
    const parents=[parent('a'),parent('b')];
    const both={...plan,panels:[panel,...parents]};
    expect(traceSocket(both,panel,find(panel,'west')).warnings.join(' ')).toContain('Multiple upstream');
    const loop={...plan,panels:[panel,parent(sw)]};
    expect(traceSocket(loop,panel,find(panel,'west')).warnings.join(' ')).toContain('Loop');
  });
  it('preserves limits and flags unknowns even with an injector annotation', () => {
    const before=rack([sw],[{...west,poeDrawW:null}]);
    const saved=editWiringPath(before,{...input,path:{injector:'Closet injector'}})!;
    const panel=saved.panels[0];
    expect(panel.usedW).toBe(15);
    const s=find(panel,'west');
    const trace=traceSocket(saved,{...panel,budgetW:12},{...s,poeMaxW:10});
    expect(trace.steps).toContain('Injector · Closet injector');
    expect(trace.warnings.join(' ')).toMatch(/actual PoE load.*injector.*port limit.*budget exceeded/);
  });
});
