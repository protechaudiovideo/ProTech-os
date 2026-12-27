import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';

const core = 'AN-220-SW-R-24-POE', branch = 'AN-220-SW-R-16-POE';
const catalog: DraftLine[] = [core,branch,'AN-530-AP-I'].map(sku => ({
  sku, name:sku, key:sku, productId:sku, model:sku, quantity:1, source:'pricelist',
  manufacturer:'Araknis', category:'Networking', room:'', system:'', note:'', imageUrl:'',
  laborHoursPerUnit:0.5, priceCents:10000, costCents:5000, msrpCents:null, taxable:true,
}));
const order=(room:string,...cites:number[]): Requirement => ({room,cites,state:'include',quantity:1,model:'',role:'switch'});
const office = 'We can get your new switch.';
const proposal = 'The rack will include the gateway and a power strip.';
const first = 'A brand new Araknis 24-port PoE switch.';
const second = 'Install one 16-port PoE switch in the workshop.';
const visit = ['We have a switch.',office,proposal,first,'Label this rack the office.',second];
const inventory:Requirement = {...order('Office',1),state:'existing'};
const rows = [inventory,{...order('Office',2,4,5),anchor:office},order('Workshop',6)];
function quote(words=visit, requests=rows, stock=catalog, owned:DraftLine[]=[]) {
  const plan:DraftPlan={title:'',summary:'',scope:'',rooms:[],lines:[],assumptions:[],openQuestions:[],labor:[],finished:false};
  const evidence:{lineKey:string;quote:string}[]=[];
  compileDesign(plan,requests,stock,words.join('\n'),evidence,[],undefined,owned);
  return {
    sales:plan.lines.filter(l=>l.sku.includes('-SW-')).map(l=>[l.room,l.sku,l.quantity]),
    evidence:evidence.map(e=>e.quote), review:plan.openQuestions.join(' '),
  };
}

const both = [['Office',core,1],['Workshop',branch,1]];
it('checks the later rack list instead of treating an earlier generic offer as a client purchase',()=>{
  const actual=quote();
  expect(actual.sales).toEqual(both);
  expect(actual.evidence).toEqual([first,second]);
  expect(quote(visit,[rows[2],rows[1]]).sales).toEqual(both);
});

it('does not let uncertainty about a different installation cancel a switch',()=>{
  for(const remark of ['Maybe put the access point in that hall.', "We'll add the camera by that gate if needed."]) {
    expect(quote([...visit,remark],rows.slice(1)).sales,remark).toContainEqual(both[1]);
  }
});

it.each(['I will buy the office switch.', 'Keep our switch in the office.', 'Reuse the switch.',
  'Do not replace the existing office switch.', 'We already bought a new office switch.',
  'We have a switch and will keep it.'])('preserves instructions about retained or supplied gear · %s', prior=>{
    expect(quote([prior,...visit.slice(1)]).sales).not.toContainEqual(both[0]);
  });

it.each(['We could get you a 16-port switch.', 'Can you give me a new switch if the old one fails?',
  'I already have a new switch.', 'Maybe we should have two new switches.', 'Get the new switch for the kitchen.',
  'We can get your new switch if you sign.', 'Use the cheaper switch instead.'])(
  'retains conflicts, conditions and other specific requests · %s',earlier=>{
    const request={...rows[1],anchor:earlier};
    expect(quote([visit[0],earlier,...visit.slice(2)],[inventory,request,rows[2]]).sales).not.toContainEqual(both[0]);
  });

it.each(['Only if the camera works.', 'Skip that and install the camera.', 'We will supply that.',
  'Cancel that switch and add a camera.', 'Put an access point there instead.', 'Leave it out.'])(
  'honors a subsequent reversal or a conditional purchase · %s',remark=>{
    expect(quote([...visit,remark],rows.slice(1)).sales).not.toContainEqual(both[1]);
  });

it('preserves ownership, site limits, active prices and the real load per rack',()=>{
  const noOffice = (sales:unknown[]) => expect(sales).not.toContainEqual(both[0]);
  for(const state of ['others','exclude','optional','unknown'] as const)
    noOffice(quote(visit,[{...inventory,state},...rows.slice(1)]).sales);
  noOffice(quote(visit,rows,catalog.filter(p=>p.sku!==core)).sales);
  noOffice(quote(visit,rows,[...catalog,catalog[0]]).sales);
  noOffice(quote(visit,rows,catalog,[{...catalog[0],clientSupplied:true,priceCents:0,room:'Office'}]).sales);
  const overloaded = quote([...visit,'Install one Araknis 530 indoor access point in the workshop.'],
    [...rows,{...order('Workshop',7),role:'ap'}]);
  expect(overloaded.sales).toEqual([both[0]]);
  expect(overloaded.review).toContain('60 W');
});

it('uses the same verified new order with or without earlier general talk',()=>{
  const buy = 'Install one new Araknis 24-port PoE switch in the office.';
  for (const history of ['We have an old switch in the office.','We have a switch.']) {
    expect(quote([history,buy,second],[inventory,order('Office',2),order('Workshop',3)]).sales,history).toEqual(both);
    expect(quote([history,office,buy,second],[inventory,order('Office',2,3),order('Workshop',4)]).sales,history).toEqual(both);
  }
});
it.each(['I can install a new 24-port PoE switch in the office.',
  'We could install a new 24-port PoE switch in the office.',
  'I would install a new Araknis 24-port PoE switch in the office.',
  'Install the new switch if there is a problem.',
  'The owner has a new Araknis 24-port PoE switch in the office.',
  'Install an Araknis 24-port PoE switch in the office.',
  'Please provide the new Araknis 24-port PoE switch at the office next year.',
])('requires a firm new purchase when another switch is installed · %s',discussion=>{
  const selected=quote([visit[0],office,discussion,second],[inventory,order('Office',2,3),order('Workshop',4)]);
  expect(selected.sales).not.toContainEqual(both[0]);
});

it.each(['We already ordered the office switch.','We will reuse all equipment.',
  'Keep it.', 'The switch is still mine.', 'Cancel that purchase.', 'Skip the office switch.'])(
  'checks late scope and ownership even when omitted from the recap · %s',late=>{
    const actual=quote([...visit.slice(0,4),late,...visit.slice(4)],[inventory,order('Office',2,4,6),order('Workshop',7)]);
    expect(actual.sales).not.toContainEqual(both[0]);
  });

it.each(['Skip that camera.', 'Move that speaker instead of the subwoofer.',
  'Maybe add the projector here.', "Let's install the display there if it fits."])(
  'does not use a change concerning only another component to revoke an accepted order · %s',remark=>{
    expect(quote([...visit,remark],rows.slice(1)).sales).toEqual(both);
  });

it.each(['The builder can get your new switch.', 'I will get a new switch.',
  'We will provide a new switch.', 'We could supply a new switch only after approval.',
  'We are keeping the switches.'])('does not drop supplier or scope conditions · %s',proposal=>{
    expect(quote([visit[0],proposal,...visit.slice(2)],[inventory,order('Office',2,4,5),rows[2]]).sales)
      .not.toContainEqual(both[0]);
  });
