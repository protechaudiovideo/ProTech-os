import { it, expect } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { addInstallationMaterials } from '../../server/proposals/consultations/installation-materials';
import { cleanTranscript, type Requirement } from '../../server/proposals/consultations/design';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';
import { prewireAllowance, routeDemand } from '../../server/proposals/consultations/prewire';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';

function line(sku: string, name: string, maker = 'Acme'): DraftLine {
  return {
    name, sku, key:sku, productId:sku, source:'pricelist', quantity:1, room:'Utility Room',
    manufacturer:maker, model:sku, category:'', system:'', note:'', imageUrl:'',
    taxable:true, costCents:10000, priceCents:20000, msrpCents:null, laborHoursPerUnit:0,
  };
}
const stock = [
  line('NST-CAT6-1000-BLU', 'Acme Cat 6 Cable (1,000 ft)'),
  line('SP-142-500-WHT', 'Acme 14/2 Speaker Cable (White, 500 ft)'),
];
const data = 'Please include three full thousand foot boxes of blue Acme Cat6.';
const audio = 'Under Utility Room, add two full five hundred foot spools of white Acme 14/2 speaker cable.';
const ap = { ...line('AN-520-AP-I', 'Araknis Access Point','Araknis'), room:'Studio',laborHoursPerUnit:.5 };
const tested = 'Installer: The existing Cat6 line in the studio has passed testing.';
const route: PrewireRoute & {cites:number[]} = {
  room:'Studio', endpoint:'ap', status:'reuse', locations:1, cablesPerLocation:1, path:'',
  access:'unknown', transition:false, cuts:false, evidence:'[2]', cites:[2],
};

function verify(text:string[], rows: (PrewireRoute & {cites:number[]})[] = [], lines:DraftLine[] = [], model = '') {
  const transcript=text.join('\n');
  const qs=new Set<string>(), clean=cleanTranscript(transcript);
  const requirements: Requirement[] = model ? [
    {role:'dataWire',room:'Utility Room',state:'include',quantity:3,cites:[1],anchor:'blue Acme Cat6',model},
  ] : [];
  const verified=verifyPrewire(rows,clean,/private/,qs,requirements);
  const prewire=completeRoutes(verified,clean,qs);
  const plan:DraftPlan={title:'',scope:'',summary:'',rooms:['Utility Room'],lines:structuredClone(lines),labor:[],
    assumptions:[],prewire,openQuestions:[...qs],finished:true};
  const evidence:{lineKey:string,quote:string}[]=[];
  addInstallationMaterials(plan,stock,transcript,evidence,requirements);
  const tasks=estimateLabor(plan,{eligible:0,matches:[],adjustments:[],accessories:[],notes:[]},transcript);
  return { prewire, tasks, evidence, plan, quantities:plan.lines.map(l=>[l.sku,l.quantity]) };
}

it('resolves a numbered wiring source through the verbatim checks without charging for new cable', () => {
  const transcript=['Install one access point in the Studio.',tested];
  const result=verify(transcript,[route],[ap]);
  const literal=verify(transcript,[{ ...route, evidence:tested }],[ap]);
  expect(result).toEqual(literal);
  expect(result.prewire[0]).toMatchObject({status:'reuse', evidence:tested});
  expect(result.tasks.some(t=>t.newRuns)).toBe(false);
  expect(result.quantities).toEqual([[ap.sku,1]]);
});

it.each([
  ['[2]',[1],tested],
  ['[3]',[3],tested],
  ['[1]',[1],'private'],
  ['[2]',[2],'private '+tested],
  ['[2]',[2],tested+' '+ 'A'.repeat(400)],
] as const)('does not apply missing, private or unsupported references (%#)', (evidence,cites,quote)=>{
  const result=verify(['private',quote],[{ ...route, evidence, cites:[...cites] }]);
  expect(result.prewire.some(r=>r.status==='reuse'||r.status==='new')).toBe(false);
  expect(result.plan.openQuestions.length).toBeGreaterThan(0);
});

it('uses separately ordered whole boxes and reels once without inventing labor from stock quantities', ()=>{
  const result=verify([data,audio],[],[], 'Acme Cat6 Blue');
  expect(result.quantities).toEqual([[stock[0].sku,3],[stock[1].sku,2]]);
  expect(result.evidence.map(e=>e.quote)).toEqual([data,audio]);
  expect(result.tasks.some(t=>t.newRuns || t.hours)).toBe(false);
});

it.each([
  [data.replace('blue','red'),''],
  [data.replace('Acme','Unknown'),''],
  [data.replace('thousand','five hundred'),''],
  [data.replace('include','maybe include'),''],
  [data + ' Cancel those.',''],
  [data,'Acme Cat6A'],
  [data,'Acme Cat6 white'],
  [data,'Acme Cat6 X500'],
  [audio.replace('white','yellow'),''],
  [audio.replace('Acme','Unknown'),''],
  [audio.replace('add','do not add'),''],
])('holds unsupported or cancelled whole stock orders (%#)',(text,model)=>{
  expect(verify([text],[],[],model).quantities).toEqual([]);
});

const run = { ...route, status:'new', locations:3, cablesPerLocation:3, endpoint:'display',
  room:'Gym', path:'all together', evidence:'[1]', cites:[1] } as const;
const mixed='Please pull one Cat6 and two RG6 cables together to each of three future display locations in the Gym.';

it('counts all conductors at each outlet, reserving Ethernet stock and termination credits for data only',()=>{
  const result=verify([mixed],[{...run,cites:[1]}]);
  expect(result.prewire).toMatchObject([{status:'new', locations:3, cablesPerLocation:3, path:''}]);
  expect(routeDemand(result.prewire).networkRuns).toBe(3);
  const allowance=prewireAllowance(result.plan,{eligible:0,matches:[],adjustments:[],accessories:[],notes:[]},mixed,[],()=>{});
  expect([...allowance.dataFinishes.values()]).toEqual([0.75]);
  expect(result.tasks.some(t=>t.basis.includes('9 runs across 3 locations'))).toBe(true);
});

it.each([
  ['Fish three data lines to each of four workstations in Workshop.', 'data',4,3,12],
  ['Run two ethernet wires for each of the five outlets in Workshop.', 'data',5,2,10],
  ['Pull one black 16/2 speaker line to each of five future speaker positions in the Workshop.', 'speaker',5,1,0],
] as const)('respects individually counted cable families (%#)',(text,endpoint,locations,cablesPerLocation,runs)=>{
  const result=verify([text],[{ ...run, room:'Workshop', endpoint, locations,cablesPerLocation,cites:[1] }]);
  expect(result.prewire).toMatchObject([{status:'new',locations,cablesPerLocation,path:''}]);
  expect(routeDemand(result.prewire).networkRuns).toBe(runs);
});

it.each([
  [mixed, {locations:4}],
  [mixed, {cablesPerLocation:2}],
  [mixed, {room:'Garage'}],
  [mixed, {endpoint:'ap'}],
  [mixed + ' Cancel those cables.', {}],
  [mixed + ' The electrician will pull them.', {}],
  ['Maybe '+mixed, {}],
  [mixed.replace('Gym.', 'Gym?'), {}],
] as const)('keeps conditional, cancelled, reassigned or mismatched outlet counts on hold (%#)',(text,change)=>{
  const result=verify([text],[{ ...run, ...change,cites:[1] }]);
  expect(result.prewire.some(r=>r.status==='new')).toBe(false);
});
