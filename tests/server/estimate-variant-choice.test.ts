import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { cleanTranscript, compileDesign, type Requirement } from '../../server/proposals/consultations/design';

const black = 'UVC-G6-Bullet-B', white = 'UVC-G6-DOME-W';
const stock = [black, white, 'UVC-G6-Bullet-W', 'UVC-G6-Pro-Bullet-B', 'UVC-G6-Pro-Dome-W',
  'UVC-G6-Mini-Dome-W', 'UVC-G6-Turret-W', 'UACC-Camera-JB-W'].map((sku): DraftLine => ({
  sku, name:sku, model:sku, manufacturer:'UniFi', productId:sku, key:sku, source:'pricelist',
  room:'', category:'Surveillance', quantity:1, system:'', priceCents:21000, costCents:11000,
  msrpCents:null, taxable:true, laborHoursPerUnit:1, note:'', imageUrl:'',
}));
function build(speech:string[], room:string, count:number, omit:number[] = [], catalog=stock) {
  const raw = speech.join('\n');
  const plan:DraftPlan = { title:'', rooms:[], lines:[], labor:[], assumptions:[], openQuestions:[],
    scope:'', summary:'', finished:false };
  const proof:{lineKey:string;quote:string}[] = [];
  const words = cleanTranscript(raw);
  const row:Requirement = {room,role:'camera',state:'include',quantity:count,model:'',
    cites:words.map((_,i)=>i+1).filter(i=>!omit.includes(i))};
  compileDesign(plan,[row],catalog,raw,proof,[]);
  expect(proof.every(p=>words.includes(p.quote))).toBe(true);
  return plan.lines.map(l=>[l.sku,l.room,l.quantity]);
}

const restated = [
  'Owner: The loading area is a concern.',
  'Installer: Three black UniFi G6 Bullets. The Pro Bullet offers a longer view if you need it.',
  'Owner: The awning has enough height. Just the three standard black G6 Bullets.',
];
it('matches a counted buyer restatement to its own device after a comparison', () => {
  expect(build(restated,'Loading Area',3,[3])).toEqual([[black,'Loading Area',3]]);
  const other = restated.map(s=>s.replaceAll('black','white').replaceAll('Bullet','Dome'));
  expect(build(other,'Loading Area',3,[3])).toEqual([[white,'Loading Area',3]]);
  for (const change of [
    ['Owner: The awning','Installer: The awning'], ['Owner: The awning','Electrician: The awning'],
    ['three standard','four standard'], ['standard black','standard white'], ['Three black','Four black'],
    ['three standard black G6 Bullets.', 'three standard black G6 Bullets for the courtyard.'],
    ['three standard black G6 Bullets.', 'three standard black G6 Bullets if the cost works.'],
    ['three standard black G6 Bullets.', 'three standard black G6 Bullets?'],
    ['The awning has enough height.', 'We already own all three.'],
    ['The awning has enough height.', 'Cancel those for $900.'],
    ['the three standard black G6 Bullets.', 'the three black G6 Pro Bullets.'],
    ['the three standard black G6 Bullets.', 'the three black G6 Bullet brackets.'],
  ]) expect(build(restated.map(s=>s.replace(change[0],change[1])),'Loading Area',3,[3]),change.join(' / ')).toEqual([]);
  expect(build(restated,'Office',3,[3])).toEqual([]);
  expect(build(restated,'Loading Area',3,[3,5])).toEqual([]);
  expect(build(restated,'Loading Area',3,[3],stock.filter(x=>x.sku!==black))).toEqual([]);
});

const offered = [
  'Client: There is a display by the reception desk.',
  'Installer: We could put a white G6 Dome above this door. It is the regular dome.',
  'Client: Yes. One of those at the reception desk.',
];
it('requires count, room and approval when the installer offers a camera at a physical position', () => {
  expect(build(offered,'Reception Desk',1)).toEqual([[white,'Reception Desk',1]]);
  for(const change of [
    ['Client: Yes.','Designer: Yes.'],['Client: Yes.','Client: No.'],['Client: Yes.', 'Client: Conditional.'],
    ['One of those','Two of those'],['One of those','One of ours'], ['One of those','One of those covers'],
    ['One of those at the reception desk.', 'One of those at the reception desk if possible.'],
    ['One of those at the reception desk.', 'One of those at the side entrance.'],
    ['It is the regular dome.', 'It is a Mini Dome.'],['It is the regular dome.', 'We might also add one outside.'],
    ['above this door', 'above this door if we have time'], ['a white','a black'],
    ['a white G6 Dome','a white G6 Dome bracket'], ['a white G6 Dome','your white G6 Dome'],
  ]) expect(build(offered.map(s=>s.replace(change[0],change[1])),'Reception Desk',1),change.join(' / ')).toEqual([]);
  for(const veto of ['Cancel that.', 'Change it to black.', 'We will buy the cameras.',
    'Remove the dome for $900.', 'Replace that with a Pro Dome.'])
    expect(build([...offered, veto],'Reception Desk',1,[6]),veto).toEqual([]);
  expect(build(offered,'Reception Desk',1,[4])).toEqual([]);
  expect(build(offered,'Reception Desk',1,[5])).toEqual([]);
});

it('retains a separate order while discussing the aim of a different camera', () => {
  const setup = 'Customer: Please order the players for the gallery.';
  const proposal = 'Designer: I can use a black G6 Bullet by that entrance, we can keep the lens away from the window and still see the door.';
  const acceptance = 'Customer: Agreed. One of them in the gallery and the player.';
  const run = (change:string) => build([setup, change, acceptance], 'Gallery',1);
  expect(run(proposal)).toEqual([[black,'Gallery',1]]);
  expect(build([...restated, setup, proposal, acceptance], 'Loading Area',3,[3,6,7,8,9])).toEqual([[black,'Loading Area',3]]);
  for (const change of [
    proposal.replace('the window','the quote'),proposal.replace('the window','the estimate'),
    proposal.replace('black','white or black'),proposal.replace('by that entrance','by that entrance instead'),
    proposal.replace('the door.', 'the door if you approve.'),proposal.replace('the door.', 'the door but use your existing camera.'),
    proposal.replace('the door.', 'the door and skip the camera.'),proposal.replace('black','owner-supplied black'),
  ]) expect(run(change),change).toEqual([]);
  expect(build([proposal, acceptance],'Gallery',1)).toEqual([]);
  expect(build([setup,proposal,acceptance.replace('player','storefront')],'Gallery',1)).toEqual([]);
});

it('keeps ownership, unapproved alternatives and hidden refusals ahead of a counted reply', () => {
  for (const change of [
    'The Pro Bullet offers a longer view if we have the cameras already.',
    'The Pro Bullet offers a longer view but the owner will supply the equipment.',
    'The Pro Bullet offers a longer view if we buy the cameras ourselves.',
    'The Pro Bullet is the only model available.',
    'The Pro Bullet offers a better view but these are unavailable.',
    'Please cancel everything on the quote.',
    'Electrician: Those are already here.',
  ]) expect(build([restated[0],'Installer: Three black UniFi G6 Bullets. '+change,restated[2]],
    'Loading Area',3,[3]),change).toEqual([]);
});
