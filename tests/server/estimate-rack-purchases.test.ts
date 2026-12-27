import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';

function part(sku:string, name:string, manufacturer='UniFi'):DraftLine {
  return { sku,name,manufacturer,model:sku,quantity:1,key:sku,productId:sku,priceCents:100,costCents:70,source:'pricelist',
    category:'Power',laborHoursPerUnit:1,room:'',system:'',msrpCents:null,imageUrl:'',taxable:true,note:'' };
}
const pdu = part('Power Distribution Pro','UniFi Power Distribution Pro');
const ups = part('UPS 2U','UniFi Rack Battery Backup (2U, 1.44 kVA)');
const strip = part('WB-800-IPVM-6','WattBox 800 Series Six-Outlet Surge Protector','WattBox');
const stock = [pdu,ups,strip];
const order = (anchor:string,cites=[2]):Requirement => ({
  role:'power', room:'Stage', quantity:1, state:'include', model:'', anchor, cites,
});
const setup: Requirement = {role:'rack', room:'Stage', quantity:1,state:'existing',model:'',cites:[1]};
const rack = 'Use our existing rack on the Stage.';
const paired = 'Please include one UniFi Power Distribution Pro and a UniFi 2U UPS for the Stage.';
const pair = [order('Power Distribution Pro'),order('2U UPS')];
function draft(words:string[], rows:Requirement[], products=stock) {
  const plan:DraftPlan = {title:'',summary:'',scope:'',assumptions:[],rooms:[],lines:[],labor:[],openQuestions:[],finished:false};
  const evidence:{lineKey:string;quote:string}[] = [];
  compileDesign(plan,rows,products,words.join('\n'),evidence,[]);
  return { skus:plan.lines.map(l=>l.sku).sort(), review:plan.openQuestions.join(' '), evidence:evidence.map(e=>e.quote) };
}

it('keeps separately ordered rack equipment together without adding a default strip',()=>{
  const result = draft([rack,paired],[setup,...pair]);
  expect(result.skus).toEqual([pdu.sku,ups.sku]);
  expect(result.evidence).toEqual([paired,paired]);
  expect(result.review).toContain('runtime');
  expect(result.review).toContain('outlet');
  expect(result.review).not.toMatch(/duplicate power|match the requested power|verify power selection/i);
  const aliases = [part('USP-PDU-Pro',pdu.name),part('UPS-2U-US',ups.name),strip];
  const request = paired.replace('2U UPS','UPS 2U');
  expect(draft([rack,request],[setup,pair[0],order('UPS 2U')],aliases).skus).toEqual(['UPS-2U-US','USP-PDU-Pro']);
  const reverse = 'I need a UniFi two-U rack battery backup, 1440 VA and one Power Distribution Pro.';
  expect(draft([rack,reverse],[setup,order('two-U rack battery backup'),pair[0]]).skus).toEqual([pdu.sku,ups.sku]);
});

it('understands a single unit of each from a cited adjacent confirmation only',()=>{
  const unit = 'Add the Power Distribution Pro and the UniFi two-U rack battery backup, rated at 1.44 kVA.';
  const all = [setup,order('Power Distribution Pro',[2,3]),order('two-U rack battery backup',[2,3])];
  const count = 'One of each.';
  expect(draft([rack,unit,count],all).skus).toEqual([pdu.sku,ups.sku]);
  for(const change of [unit.replace('two-U','one-U'),unit.replace('1.44','1.5'),unit.replace('UniFi','APC'),
    unit.replace('Pro','Pro Max'),unit.replace('the UniFi','two UniFi')])
    expect(draft([rack,change,count],all).skus,change).toEqual([]);
  expect(draft([rack,unit,'Two each.'],all).skus).toEqual([]);
  expect(draft([rack,unit,'They are optional.',count],all).skus).toEqual([]);
  expect(draft([rack,unit,count],all.map(r=>({...r,cites:r.cites.slice(0,1)}))).skus).toEqual([]);
});

it('supports a dedicated distribution unit bought alone or on a separate line from a backup',()=>{
  const distribution = 'Order a UniFi Power Distribution Pro in the Stage.';
  const battery = 'Order a UniFi 2U UPS in the Stage.';
  expect(draft([rack,distribution],[setup,pair[0]]).skus).toEqual([pdu.sku]);
  expect(draft([rack,distribution,battery],[setup,pair[0],order('2U UPS',[3])]).skus).toEqual([pdu.sku,ups.sku]);
  expect(draft([rack,battery,distribution],[setup,pair[1],order('Power Distribution Pro',[3])]).skus).toEqual([pdu.sku,ups.sku]);
});

it('does not let a guessed name, quantity, site, or price authorize an order',()=>{
  const read = (quote:string, rows=[setup,...pair], catalog=stock) => draft([rack,quote],rows,catalog).skus;
  for(const phrase of [paired.replace('one','three'),paired.replace('a UniFi 2U','two UniFi 2U'),paired.replace('Stage','Booth'),
    paired.replace('include','skip'),paired.replace('include','include only if approved'),paired.replace('2U','tower'),
    paired.replace('and','or'),paired.replace('Please include','We already have'),paired+' Cancel the PDU.',
    paired+' I bought the UPS.',paired+' Skip both.',paired+' Only if it fits.',paired+' Two each.'])
    expect(read(phrase),phrase).toEqual([]);
  for (const rows of [pair,[setup,pair[0]],[setup,pair[1],pair[1]],[setup,pair[0],{...pair[1],quantity:2}],
    [setup,pair[0],{...pair[1],model:'UPS-Tower'}],[setup,pair[0],{...pair[1],room:'Lobby'}]])
    expect(read(paired,rows)).toEqual([]);
  for (const catalog of [[strip],[ups,pdu,pdu,strip],[strip,ups,{...pdu,manufacturer:'Other'}]])
    expect(read(paired,[setup,...pair],catalog)).not.toContain(pdu.sku);
});
