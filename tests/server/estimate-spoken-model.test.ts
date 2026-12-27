import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { cleanTranscript, compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { namedRadioOrder } from '../../server/proposals/consultations/design-named-network';

function request(cites:number[], quantity=1, room='Atrium'):Requirement {
  return {role:'ap',room,quantity,cites,state:'include',model:''};
}
function selected(raw:string, req:Requirement) {
  return namedRadioOrder(req,cleanTranscript(raw),raw)?.sku;
}

it.each([
  ['two U7 Pros','U7-Pro'],['two U7 Pro Walls','U7-Pro-Wall'],['two U7 Pro XGS','U7-Pro-XGS'],
  ['two U7 Pro XG','U7-Pro-XG'],['two E7s','E7'],['two U6 Pluses', undefined],
  ['two U7 Pro XGS switches',undefined],['two U7 Pro XGS Max',undefined],['two U7 Pro covers',undefined],
])('resolves the longest spoken model or holds an unsupported suffix in %s',(phrase,sku)=>{
  expect(selected('Install '+phrase+' in the Atrium.',request([1],2))).toBe(sku);
});

const offer = "Installer: Let's give the Atrium its own UniFi E7.";
const approval = 'Owner: Order that.';
it('grounds an approved model at an independently named location, preserving downstream ownership',()=>{
  expect(selected(offer+' '+approval,request([1,2]))).toBe('E7');
  expect(selected(offer+' This will improve coverage. '+approval,request([1,3]))).toBe('E7');
  expect(selected(offer+' '+approval+' Is there Ethernet to those access points?',request([1,2]))).toBe('E7');
  for (const raw of [
    offer, offer+' Installer: Order that.', offer+' Owner: Maybe add it.',offer+' Owner: Great.',
    offer+' '+approval+' No, never mind.', offer+' '+approval+' Do not install any access points.',
    offer+' '+approval+' I will buy the E7.',offer+' '+approval+' Only if it fits.',
    offer+' '+approval+' Skip the E7 in the Atrium.',offer+' '+approval+' We have our own radio.',
    offer+' '+approval+' We have the access points and a cable for each access point.',
    offer+' A television works. '+approval, offer+' Add a TV for coverage. '+approval,
    offer+' Or a U7 Lite. '+approval, offer+' I can add a camera. '+approval,
    offer+' Only if approved. '+approval, offer+' What about a switch? '+approval,
    offer.replace('E7','E7 bracket')+' '+approval,offer.replace('E7','E7 Max')+' '+approval,
    offer.replace('E7','U7 Outdoor')+' '+approval,offer.replace('Atrium','Shop')+' '+approval,
  ]) expect(selected(raw,request(cleanTranscript(raw).map((_,i)=>i+1))),raw).toBeUndefined();
  expect(selected(offer+' '+approval,request([1]))).toBeUndefined();
  expect(selected(offer+' '+approval,request([1,2],2))).toBeUndefined();
});

it('pairs a recommendation with a counted destination on the very next sentence',()=>{
  const intro = 'We are in the Atrium. A U6 Pro is sufficient here. ';
  expect(selected(intro+'Install one in the Atrium.',request([2,3]))).toBe('U6-Pro');
  for (const phrase of [
    'Install one in the lobby.', 'Install one bracket in the Atrium.', 'Install two in the Atrium.',
    'We already have one in the Atrium.', 'Leave the Atrium alone.', 'Install one in the Atrium if it fits.',
    'Install one in the Atrium. Cancel that.', 'Install one in the Atrium. The owner will supply the U6 Pro.',
  ]) expect(selected(intro+phrase,request([2,3])),phrase).toBeUndefined();
  expect(selected(intro+'Install one in the Atrium.',request([2]))).toBeUndefined();
  expect(selected(intro+'I need a cable. Install one in the Atrium.',request([2,4]))).toBeUndefined();
});

it('separates a new counted purchase from other equipment and a different old device in that room',()=>{
  const start='In the Atrium put a U7 Lite on this side and a U7 Lite above the entrance. ';
  const old='We could move our UniFi U6 Long-Range to the Atrium. ';
  const sale='Install two new U7 Lites and three cameras.';
  const inventory={...request([2,3]),state:'exclude' as const,anchor:'our UniFi U6 Long-Range'};
  const stock:DraftLine[]=['U7-Lite','U6-LR-US'].map(sku=>({
    sku,key:'',productId:sku,source:'pricelist',name:sku==='U7-Lite'?'UniFi U7 Lite':'UniFi U6 Long-Range',
    category:'Networking > Wireless Access Points',model:sku,manufacturer:'UniFi',quantity:1,priceCents:5000,costCents:3000,
    taxable:true,msrpCents:null,laborHoursPerUnit:0.5,imageUrl:'',room:'',system:'',note:'',
  }));
  function build(raw:string,held:Requirement=inventory) {
    const plan:DraftPlan={title:'',scope:'',summary:'',rooms:[],lines:[],assumptions:[],openQuestions:[],labor:[],finished:false};
    compileDesign(plan,[request([1,3],2),held],stock,raw,[],[]);
    return plan.lines.map(l=>[l.sku,l.quantity,l.room]);
  }
  expect(build(start+old+sale)).toEqual([['U7-Lite',2,'Atrium']]);
  expect(build(start+old.replace('U6 Long-Range','U7 Lite')+sale,{...inventory,anchor:'our UniFi U7 Lite'})).toEqual([]);
  expect(build(start+old+sale,{...inventory,anchor:'our old gear'})).toEqual([]);
  for (const raw of [
    start.replace('U7 Lite','U7 Pro')+old+sale, start+old+sale.replace('two','three'),
    start+old+sale.replace('.','?'),start+old+sale.replace('.',' only if approved.'),
    start+old.replace('could move','will supply')+sale,start+old+sale.replace('two new','two old'),start+old+sale.replace('U7 Lites','U7 Lite mounts'),
    start+old+sale+' Do not buy the access points.',start+old+sale+' We already bought the U7 Lites.',
  ]) expect(build(raw),raw).toEqual([]);
});

it('keeps separate-room plural references in the normal continuation flow while honoring retractions',()=>{
  const sale='Install two U7 Pro Walls in the Atrium.';
  const extra='We could add another of the same U7 Lites in the Hall.';
  const req=request([1],2);
  expect(selected(sale+' '+extra,req)).toBe('U7-Pro-Wall');
  expect(namedRadioOrder(request([2],1,'Hall'),cleanTranscript(sale+' '+extra),sale+' '+extra)).toBeUndefined();
  expect(selected(sale+' Skip the U7 Pro Walls in the Hall.',req)).toBe('U7-Pro-Wall');
  expect(selected(sale+' Skip the U7 Pro Walls in the Atrium.',req)).toBeUndefined();
  expect(selected(sale+' Cancel all U7 Pro Walls.',req)).toBeUndefined();
  expect(selected(sale+' We already bought the U7 Pro Walls.',req)).toBeUndefined();
});
