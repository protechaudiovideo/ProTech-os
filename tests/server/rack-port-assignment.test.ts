import { it,expect,describe } from 'vitest';
import { planWiring,panelSockets,swapWiring,editWiringLabel,type WiringPlan } from '@shared/rack-wiring';
import { editWiringPath,traceSocket } from '@shared/wiring-paths';
import type { RackDoc,DeviceSpec } from '@shared/rackbuilder-rules';
import { connectNetwork,networkChoices,networkReservations,networkPeer,editNetwork,type NetworkEnd } from '@shared/network-ports';

const main='AN-620-SW-R-24-POE',edge='AN-110-SW-R-16',gateway='AN-220-RT';
const wb='WB-800-IPVM-12',fp='WB-800-FP',ups='WB-OVRC-UPS-1500-1';
const models=[gateway,main,edge,wb,fp,ups,'S33'];
const rack:RackDoc={version:1,rack:{name:'Media room',heightU:30,type:'floor',id:'A',depthIn:22},
  devices:models.map((model,i)=>({id:model,sourceKey:model,name:model,modelId:model,uBottom:30-3*i}))};
const specs = new Map<string,DeviceSpec>(models.map(model=>[model,{
  model,id:model,manufacturer:model==='S33'?'ARRIS':model.startsWith('WB')?'WattBox':'Araknis',category:null,ru:1,
  depthIn:12,width:'full',weightLb:5,watts:10,btuOverride:null,poeDrawW:null,poeBudgetW:null,networkPorts:null,outletCount:null
}]));
const endpoints=['C4-T5IW8-WH','Lutron RadioRA 3 Processor','Sonos Beam'].map(model=>({
  model,sourceKey:model,name:model,manufacturer:null,category:null,location:'Kitchen',poeDrawW:null
}));
const end = (unit:string,port:string|number='network-1')=>({unit,port:typeof port==='number'?'socket-'+port:port});
function rebuild(previous?:WiringPlan) {
  const plan=planWiring(rack,specs,endpoints,previous,networkReservations(previous));
  connectNetwork(plan,rack,specs,endpoints,previous);
  return plan;
}
function change(plan:WiringPlan,network:NetworkEnd,target:NetworkEnd|null) {
  const edited=editNetwork(plan,{network,target});
  expect(edited).toBeTruthy();
  const next=rebuild(rebuild(JSON.parse(JSON.stringify(edited))));
  expect(networkPeer(next,network)).toEqual(target??undefined);
  if (target) expect(networkPeer(next,target)).toEqual(network);
  return next;
}
describe('two-ended rack patches',()=>{
  it('keeps WattBox dedicated controls off LAN and accepts only the matching faceplate or UPS',()=>{
    const acc=end(wb,'accessory-1'),power=end(wb,'ups-1'),display=end(fp,'pdu-1');
    let plan=rebuild();
    expect(networkPeer(plan,acc)).toEqual(display);
    expect(networkChoices(plan,power).map(o=>o.end)).toEqual([end(ups,'interface-1')]);
    for (const target of [end(main,11),end(fp,'reserved-1'),end(wb),end(ups,'interface-1')])
      expect(editNetwork(plan,{network:acc,target})).toBeNull();
    plan=change(plan,acc,end(fp,'pdu-3'));
    expect(plan.panels.find(p=>p.sourceKey===wb)?.faceplate).toContain('PDU 3');
    plan=change(plan,power,end(ups,'interface-1'));
    plan=change(plan,end(fp,'pdu-3'),null);
    expect(networkPeer(plan,acc)).toBeUndefined();
    expect(plan.panels.find(p=>p.sourceKey===wb)?.faceplate).toBeUndefined();
    expect(networkPeer(plan,power)).toEqual(end(ups,'interface-1'));
  });
  it('rejects occupied, dry, optical and wrong-side jacks for a powered client, retaining watts, run and name on move',()=>{
    const t5=end(endpoints[0].model);
    let plan=rebuild();
    const n=Number(networkPeer(plan,t5)!.port.split('-')[1]);
    const assigned=plan.panels[0].usedW;
    for (const target of [end(edge,12),end(main,25),end(gateway,'wan-1'),end(wb),end('fake','a')])
      expect(editNetwork(plan,{network:t5,target})).toBeNull();
    plan=editWiringLabel(plan,{deviceId:main,number:n,label:'Kitchen wall screen'})!;
    plan=editWiringPath(plan,{deviceId:main,number:n,path:{run:'Kitchen 102'}})!;
    plan=change(plan,t5,end(main,12));
    expect(plan.panels[0].sockets[11]).toMatchObject({label:'Kitchen wall screen',path:{run:'Kitchen 102'},watts:13});
    expect(plan.panels[0].usedW).toBe(assigned);
    plan=rebuild(swapWiring(plan,{deviceId:main,from:12,to:14})!);
    expect(networkPeer(plan,t5)).toEqual(end(main,14));
    expect(plan.panels[0].sockets[13].label).toBe('Kitchen wall screen');
    plan=change(plan,end(main,14),null);
    expect(plan.panels.flatMap(panelSockets).some(s=>s.sourceKey===t5.unit)).toBe(false);
    expect(plan.panels[0].usedW).toBe(assigned-13);
  });
  it('maps a modem only to WAN, redirects the uplink without duplication and rejects loops',()=>{
    const wan=end(gateway,'wan-1'),lan=end(gateway,'lan-1');
    let plan=rebuild();
    expect(networkPeer(plan,lan)).toEqual(end(main,25));
    expect(networkChoices(plan,wan).map(o=>o.end)).toContainEqual(end('S33'));
    expect(editNetwork(plan,{network:end(edge,14),target:end(main,17)})).toBeNull();
    plan=change(plan,wan,end('S33'));
    plan=change(plan,lan,end(main,21));
    expect(networkPeer(plan,end(main,25))).toBeUndefined();
    plan=change(plan,end(edge,16),end(main,22));
    const route=traceSocket(plan,plan.panels[1],plan.panels[1].sockets[15]);
    expect(route.steps.join(' ')).toMatch(/AN-220-RT.*Port 21/);
    expect(networkPeer(plan,wan)).toEqual(end('S33'));
    expect(plan.panels.filter(p=>p.kind==='network').flatMap(panelSockets).filter(s=>s.sourceKey===gateway)).toHaveLength(1);
  });
});
