import { describe, expect, it } from 'vitest';
import { networkConnectors, networkModel, networkTerminalProfile } from '@shared/network-connectors';
import { connectNetwork, editNetwork, networkChoices, networkPeer, networkReservations, type NetworkEnd } from '@shared/network-ports';
import { panelSockets, planWiring, type WiringPlan } from '@shared/rack-wiring';
import type { DeviceSpec, RackDoc } from '@shared/rackbuilder-rules';
import { traceSocket } from '@shared/wiring-paths';

const models = [
  ['router','Araknis','AN-220-RT'], ['switch','Araknis','AN-220-SW-R-24-POE'],
  ...['a','b','c','d','e'].map(id => [id,'Sonos','Amp']),
  ['multi','Sonos','Amp Multi'], ['port','Sonos','Port'], ['connect','Sonos','Connect:Amp'],
  ['processor','Control4','CORE 3'], ['power','WattBox','WB-800-IPVM-12'],
];
const rack: RackDoc = { version:1, rack:{name:'Studio',heightU:42,type:'floor',id:'rack',depthIn:24},
  devices:models.map(([id,brand,model],i)=>({id,sourceKey:id,name:brand+' '+model,modelId:id,uBottom:42-2*i})) };
const specs = new Map<string, DeviceSpec>(models.map(([id,manufacturer,model])=>[id,{
  id, manufacturer, model, category:null,ru:1,width:'full',depthIn:15,weightLb:3,watts:10,
  btuOverride:null,poeDrawW:null,poeBudgetW:null,networkPorts:null,outletCount:null,
}]));
const jack = (unit:string,n=1) => ({unit, port:'network-'+n});
const sw = (n:number) => ({unit:'switch',port:'socket-'+n});
function rebuild(previous?: WiringPlan) {
  const plan = planWiring(rack,specs,[],previous,networkReservations(previous));
  connectNetwork(plan,rack,specs,[],previous);
  return plan;
}
function change(plan:WiringPlan, network:NetworkEnd, target:NetworkEnd|null) {
  const result = editNetwork(plan,{network,target});
  expect(result).toBeTruthy();
  const after = rebuild(rebuild(JSON.parse(JSON.stringify(result))));
  expect(networkPeer(after,network)).toEqual(target??undefined);
  if (target) expect(networkPeer(after,target)).toEqual(network);
  return after;
}
const patched = (plan:WiringPlan, key:string) =>
  plan.panels.filter(p=>p.kind==='network').flatMap(panelSockets).filter(s=>s.sourceKey===key);

describe('Sonos Amp Ethernet',()=>{
  it.each(['multi','port','connect','b'])('retains the upstream and traces the exact spare Amp jack to %s', unit=>{
    let plan = rebuild();
    const upstream = networkPeer(plan,jack('a'));
    const power = plan.panels.find(p=>p.kind==='power')!;
    const [panel] = plan.panels;
    const [socket] = patched(plan,'a');
    const before = traceSocket(plan,panel,socket);
    expect(editNetwork(plan,{network:jack('a',2),target:jack(unit)})).toBeNull();
    plan=change(plan,jack(unit),null);
    expect(networkChoices(plan,jack('a',2)).map(o=>o.end)).toContainEqual(jack(unit));
    plan=change(plan,jack('a',2),jack(unit));
    expect(networkPeer(plan,jack('a'))).toEqual(upstream);
    expect(patched(plan,'a')).toHaveLength(1);
    expect(patched(plan,unit)).toHaveLength(0);
    expect(plan.panels.find(p=>p.kind==='power')).toEqual(power);
    const result = traceSocket(plan,plan.panels[0],patched(plan,'a')[0]);
    expect(result.steps.slice(0,-2)).toEqual(before.steps);
    expect(result.steps.at(-2)).toContain('Sonos Amp · Ethernet 2');
    expect(result.steps.at(-1)).toContain('Sonos '+specs.get(unit)!.model);
    expect(result.warnings).toEqual([]);
    expect(plan.panels[0].usedW).toBe(panel.usedW);
    plan=change(plan,jack(unit), null);
    expect(networkPeer(plan,jack('a'))).toEqual(upstream);
    expect(networkPeer(plan,jack('a',2))).toBeUndefined();
  });

  it('allows either input jack, restores a missing feed and never creates a second upstream',()=>{
    let plan = change(rebuild(),jack('a'),null);
    plan = change(plan,jack('a',2),sw(22));
    plan = change(plan,jack('multi'),jack('a'));
    expect(networkPeer(plan,jack('a',2))).toEqual(sw(22));
    expect(editNetwork(plan,{network:sw(20),target:jack('a')})).toBeNull();
    plan = change(plan,jack('a',2),null);
    expect(plan.warnings.join(' ')).toContain('no wired uplink');
    expect(networkPeer(plan,jack('a'))).toEqual(jack('multi'));
    plan = change(plan,jack('a',2),sw(21));
    expect(plan.warnings.join(' ')).not.toContain('no wired uplink');
    expect(networkPeer(plan,jack('multi'))).toEqual(jack('a'));
    expect(patched(plan,'a')).toHaveLength(1);
  });

  it('rejects duplicate feeds, Ethernet loops, unsupported models, PoE loads and a fifth player',()=>{
    let plan = rebuild();
    for (const target of [sw(20),jack('b',2),jack('a'),jack('power'),jack('processor')])
      expect(editNetwork(plan,{network:jack('a',2),target})).toBeNull();
    plan = change(plan,jack('multi'),null);
    expect(editNetwork(plan,{network:jack('port',2),target:jack('multi')})).toBeNull();
    expect(editNetwork(plan,{network:jack('multi',2),target:jack('a',2)})).toBeNull();
    plan.networkClients!.find(c=>c.sourceKey==='multi')!.poeRequired=true;
    expect(editNetwork(plan,{network:jack('a',2),target:jack('multi')})).toBeNull();
    plan = rebuild(plan);
    for (const [feed,player] of [['a','b'],['b','c'],['c','d']])
      plan = change(plan,jack(player),jack(feed,2));
    expect(plan.network?.links.filter(l=>l.sonosFeed)).toHaveLength(3);
    expect(traceSocket(plan,plan.panels[0],patched(plan,'a')[0]).steps.at(-1)).toContain('Sonos Amp · Ethernet 1');
    expect(editNetwork(plan,{network:jack('e'),target:jack('d',2)})).toBeNull();
    expect(editNetwork(plan,{network:jack('a'),target:jack('d',2)})).toBeNull();
    expect(editNetwork(plan,{network:jack('d',2),target:sw(21)})).toBeNull();
    expect(editNetwork(plan,{network:jack('d',2),target:jack('multi')})).toBeNull();
  });
});

describe('Supplemental wired terminal profiles', () => {
  it('recognizes only matching hardware and resolves the terminal drawing for each network profile',()=>{
    for (const model of ['CORE Lite','CP4','A1842','TV 4K 128 GB (Wi-Fi and Ethernet)','Port','Connect:Amp','UNVR-G2','A2169','Core 110f v2']) {
      expect(networkTerminalProfile(model)?.ports.length,model).toBeGreaterThan(0);
      expect(networkConnectors(networkModel(model)!)?.model).toEqual(model);
    }
    const apple = { manufacturer:'Apple',model:'A2169' };
    expect(networkConnectors(apple)?.ports).toMatchObject([{id:'network-1',speed:1000}]);
    expect(networkConnectors({manufacturer:'Q-SYS',model:'Core 110f v2'})?.ports.map(p=>[p.label,p.speed]))
      .toEqual([['LAN A',1000],['LAN B',1000]]);
    for (const item of [{...apple,manufacturer:'Other'}, {model:'A2169'}, {...apple,sku:'A2737'},
      {...apple,model:'A2737'}, {...apple,name:'Replacement cable'}, {manufacturer:'Q-SYS',model:'Core 110f v2 kit'}])
      expect(networkConnectors(item)).toBeUndefined();
  });
});
