import { expect, it } from 'vitest';
import { draw } from '@shared/project-flow/draw';
import { flowView, sheets } from '@shared/project-flow/view';
import type { WiringPlan } from '@shared/project-flow/model';

const project: WiringPlan = {
  racks:[{id:'head',version:1,name:'Basement',locked:false}],
  devices:[
    {id:'router',name:'Router',role:'router',room:'Basement',rackId:'head',model:'AN-220'},
    {id:'switch',name:'Araknis Switch',role:'switch',room:'Basement',rackId:'head',model:'620'},
    {id:'one',name:'Access Point 1',role:'access-point',model:'AP',room:'Basement'},
    {id:'two',name:'Access Point 2',role:'access-point',model:'AP',room:'Kitchen'},
    {id:'spare',name:'Unlinked',role:'other',model:'Other',room:'Office'},
  ],
  cables:['router','one','two'].map((target,i)=>({
    id:'N0'+(i+1),layer:'network',rackId:'head',paths:[],state:'suggested',type:'Cat6',
    from:{device:i?'switch':'router',port:i?'Port '+i:'LAN'},to:{device:i?target:'switch',port:i?'Ethernet':'SFP+ 25'},
    label:['Router – Basement','Access Point – Basement 1','Access Point – Kitchen 2'][i],
    ...(i && {upstream:['N01']}),
  })),
};

it('searches only direct endpoints but restores upstream stages for tracing',()=>{
  const cables=(s:string)=>flowView(project,'network',s).cables.map(c=>c.id);
  expect(cables('Basement')).toEqual(['N01','N02']);
  expect(cables('Basement 1')).toEqual(['N02']);
  expect(cables('620 Kitchen')).toEqual(['N03']);
  expect(flowView(project,'network','Kitchen','N03').cables.map(c=>c.id)).toEqual(['N01','N03']);
  expect(flowView(project,'unassigned','').devices.map(d=>d.name)).toEqual(['Unlinked']);
  expect(sheets(flowView(project,'all','missing'))).toEqual([]);
});

it('keeps all interactive connections on desktop and folds phone stages without duplicating cables',()=>{
  const view=flowView(project,'network','');
  for (const mobile of [true,false]) {
    const svg=draw(view,{mobile});
    expect(svg.match(/<svg /g)).toHaveLength(mobile?2:1);
    for (const c of view.cables) expect(svg.split('data-cable="'+c.id+'"')).toHaveLength(2);
    expect(svg).not.toMatch(/NaN|Infinity|undefined/);
    expect(svg).toContain('SFP+ 25');
    expect(svg).toContain('Port 1');
  }
});

it('escapes project names, port labels, paths and cable types in drawing text and attributes',()=>{
  const p=structuredClone(project);
  const input='</text><script>alert("x")</script>';
  p.devices[0].name=input;
  p.cables[0].type=input;
  p.cables[0].paths=[input];
  p.cables[0].from.port=input;
  const svg=draw(p);
  expect(svg).not.toContain('<script>');
  expect(svg).toContain('&lt;script&gt;');
  expect(svg).toContain('&quot;x&quot;');
});
