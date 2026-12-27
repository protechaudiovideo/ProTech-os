import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, designSkus, type Requirement } from '../../server/proposals/consultations/design';
import { networkWork } from '../../server/proposals/consultations/estimate-labor';

const ring = 'Wired Doorbell Pro';
const protect = 'UVC-G6-Entry';
const catalog = designSkus.map((sku): DraftLine => ({
  sku, productId:sku, name:sku, model:sku, manufacturer:'Sample', key:'', source:'pricelist',
  category:'Equipment', priceCents:34900, costCents:20000, msrpCents:null, quantity:1,
  taxable:true, laborHoursPerUnit:0.5, system:'', room:'', note:'', imageUrl:'',
}));
const old:Requirement = {role:'doorbell',room:'Side Door',state:'existing',model:'',quantity:1,cites:[1,2,3]};
const order:Requirement = {...old,state:'include',cites:[1,4,5]};
const elsewhere:Requirement = {...old,state:'exclude',room:'Whole House',quantity:null,cites:[6,7]};
const inputs = [old,order,elsewhere];
const conversation = [
  'What about the doorbell at the side door?',
  'We have a Ring there now.',
  "It doesn't work.",
  'Do you want a new wired one here?',
  'Yes, please.',
  'Do you need a doorbell at any other doors?',
  'No.',
];
function quote(lines=conversation, roles=inputs, products=catalog) {
  const plan:DraftPlan = {title:'',scope:'',summary:'',assumptions:[],lines:[],labor:[],rooms:[],openQuestions:[],finished:false};
  const proof:{lineKey:string;quote:string}[] = [];
  compileDesign(plan,roles,products,lines.join('\n'),proof,[]);
  const bells = plan.lines.filter(l => [ring,protect].includes(l.sku));
  return {bells,proof,questions:plan.openQuestions.join(' '),plan};
}
describe('replacement doorbells',()=>{
  it('holds one agreed standalone replacement at the existing entrance, for power verification',()=>{
    const {bells,proof,questions}=quote();
    expect(bells).toMatchObject([{sku:ring,room:'Side Door',quantity:1,priceCents:34900}]);
    expect(networkWork(bells).runs).toBe(0);
    expect(proof.find(p=>p.lineKey===bells[0].key)?.quote).toBe(conversation[4]);
    expect(questions).toMatch(/transformer/);
    expect(questions).not.toMatch(/existing or separately supplied doorbell/);
  });
  it('accepts an unambiguous direct replacement at the same entrance',()=>{
    const speech = ['We have a video doorbell at the side door.','Replace the side door doorbell with a wired video doorbell.'];
    expect(quote(speech,[{...old,cites:[1]},{...order,cites:[2]}]).bells).toMatchObject([{sku:ring,quantity:1}]);
  });
  it.each([
    [1,'Do you have a wall switch at the side door?'],
    [2,'There is a smart lock on the front door.'],
    [3,'It still works.'],
    [4,'Do you want a wireless one?'],
    [4,'Do you need to run a wire for a doorbell?'],
    [4,'Do you want to fix the doorbell?'],
    [4,'Do you want a wired video doorbell or a wireless one?'],
    [5,'Maybe.'],
    [5,'Only if wiring is ready.'],
    [5,'No thanks.'],
    [5,'Yes, I will buy it.'],
    [6,'Do you want to keep the side door doorbell?'],
    [6,'Should I supply the new doorbell?'],
  ] as const)('keeps competing evidence out of the replacement decision %i %s',(n,line)=>{
    const speech=[...conversation];
    speech[n-1]=line;
    expect(quote(speech).bells).toEqual([]);
  });
  it.each(['Keep my old doorbell.', 'Skip the doorbell.', 'I will buy the replacement doorbell.', 'Cancel that doorbell.'])(
    'respects later uncited instructions such as %s',v=>{
      expect(quote([...conversation,v]).bells).toEqual([]);
    });
  it.each(["It's broken.", "The doorbell stopped working.", "Yeah, it doesn't work."])(
    'uses direct adjacent evidence even when the existing-device citation stops before %s', (failure) => {
      const speech = [...conversation];
      speech[2] = failure;
      expect(quote(speech, [{ ...old, cites:[1,2] }, order, elsewhere]).bells)
        .toMatchObject([{ sku:ring, room:'Side Door', quantity:1 }]);
    });
  it.each(["My porch lamp is broken.", "The intercom failed.", "Maybe it's broken.",
    "It failed but now it works.", "Our garage doorbell stopped working.", "It isn't broken."])(
    'does not infer a replacement from an unrelated or uncertain failure %s', (failure) => {
      const speech = [...conversation];
      speech[2] = failure;
      for (const cites of [[1,2], [1,2,3]]) {
        expect(quote(speech, [{ ...old, cites }, order, elsewhere]).bells).toEqual([]);
      }
    });
  it('requires one grounded and available candidate with a matching room',()=>{
    for(const replacement of [{...order,quantity:2},{...order,room:'Garage'},{...order,cites:[1,4]},{...order,model:'Other'}]){
      expect(quote(conversation,[old,replacement,elsewhere]).bells).toEqual([]);
    }
    expect(quote(conversation,[old,order,{...old,state:'others'}]).bells).toEqual([]);
    expect(quote(conversation,inputs,catalog.filter(p=>p.sku!==ring)).bells).toEqual([]);
  });
  it('requires the sale location independently when the existing device is elsewhere',()=>{
    expect(quote(conversation,[old,{...order,room:'Garage'}]).bells).toEqual([]);
    expect(quote(['The old video doorbell is at the side door.','Install a wired doorbell at the garage.'],
      [{...old,cites:[1]},{...order,room:'Garage',cites:[2]}]).bells).toMatchObject([{sku:ring,room:'Garage'}]);
  });
  it('keeps later cancellation at an explicitly different entrance separate',()=>{
    expect(quote([...conversation,'Skip the doorbell at the back door.']).bells).toMatchObject([{sku:ring,room:'Side Door'}]);
  });
  it('does not convert an unanswered question into a sale',()=>{
    expect(quote(['Do you need a doorbell at the garage?'],[{...order,room:'Garage',cites:[1]}]).bells).toEqual([]);
  });
  it('holds a replacement that depends on unresolved work in a separate turn',()=>{
    expect(quote([...conversation.slice(0,5),'Only if we can run a new wire.'],[old,order]).bells).toEqual([]);
  });
  it('does not infer a PoE cable or replace a standalone order when cameras are being installed',()=>{
    const r=quote([...conversation,'Install two UniFi cameras.'],[...inputs,{...order,role:'camera',cites:[8],quantity:2}]);
    expect(r.bells).toEqual([]);
    expect(r.questions).toMatch(/dedicated Ethernet/);
  });
  it.each(['Ring','a video doorbell','doorbell at the entrance'])('requires a decision even if an explanation of app features mentions %s',anchor=>{
    const r=quote(['Install two UniFi cameras.','The side door would be the Ring.',
        'We could do a video doorbell at the entrance.', 'Your video doorbell will appear in the app.'],
      [{...order,role:'camera',cites:[1],quantity:2},{...order,anchor,cites:[2,3,4]}]);
    expect(r.bells).toEqual([]);
    expect(r.questions).toMatch(/recording platform/);
  });
  it('accepts a separately agreed doorbell after a tentative suggestion',()=>{
    const r=quote(['Install two UniFi cameras.','We could add a video doorbell.','Include one video doorbell at the side door.'],
      [{...order,role:'camera',cites:[1],quantity:2},{...order,anchor:'video doorbell',cites:[2,3]}]);
    expect(r.bells).toMatchObject([{sku:protect,quantity:1}]);
  });
  it('does not turn tentative entry equipment into an extra camera or an agreed platform',()=>{
    const r=quote(['Install two UniFi cameras.','We could do a video doorbell at the side door.'],
      [{...order,role:'camera',cites:[1],quantity:2},{...order,anchor:'video doorbell',cites:[2]}]);
    expect(r.bells).toEqual([]);
    expect(r.questions).toMatch(/doorbell/);
    expect(r.plan.lines.filter(l=>l.sku==='UVC-G6-Turret-W')).toMatchObject([{quantity:2}]);
  });
});
