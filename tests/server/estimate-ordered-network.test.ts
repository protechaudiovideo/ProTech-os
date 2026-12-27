import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';

function part(sku: string, name: string, manufacturer = 'UniFi'): DraftLine {
  return { sku, name, manufacturer, category:sku.startsWith('U7-')?'Wireless Access Points':'Network', key:sku, productId:sku,
    model:sku, source:'pricelist', priceCents:100, costCents:50, msrpCents:null, laborHoursPerUnit:1,
    room:'', system:'', taxable:true, note:'', imageUrl:'', quantity:1 };
}
const stock = [
  part('UDM-Pro','UniFi Dream Machine Pro'), part('UDM-Pro-Max','UniFi Dream Machine Pro Max'),
  part('UDM-SE','UniFi Dream Machine Special Edition'), part('USW-Pro-24-PoE','UniFi Switch Pro 24 PoE'),
  part('USW-Pro-Max-24-PoE','UniFi Switch Pro Max 24 PoE'), part('UNVR','UniFi Network Video Recorder'),
  part('UACC-HDD-E-8TB','UniFi Enterprise Hard Drive (8 TB)'), part('UACC-HDD-E-16TB','UniFi Enterprise Hard Drive (16 TB)'),
  part('U7-Pro-Wall','UniFi U7 Pro Wall'), part('U7-Outdoor','UniFi U7 Outdoor'), part('U7-PRO','UniFi U7 Pro'),
  part('UPS 2U','UniFi Rack Battery Backup (2U, 1.44 kVA)'),
  part('WB-250-IPW-2','WattBox 250 Series Two-Outlet Surge Protector','WattBox'),
  part('WB-800-IPVM-6','WattBox 800 Series Six-Outlet Surge Protector','WattBox'),
  part('SW16','Contoso 120 Series 16-Port Gigabit Switch','Contoso Networks'),
];
const row = (role: Requirement['role'], cites: number[], state: Requirement['state']='include', room='Loft'): Requirement =>
  ({role,cites,room,state,quantity:1,model:''});
function design(lines:string[], requirements:Requirement[], catalog=stock) {
  const draft:DraftPlan = {title:'',summary:'',scope:'',lines:[],labor:[],rooms:[],openQuestions:[],assumptions:[],finished:false};
  const proof:{lineKey:string;quote:string}[]=[];
  compileDesign(draft,requirements,catalog,lines.join('\n'),proof,[]);
  return { parts:draft.lines.map(p=>p.sku), proof:proof.map(p=>p.quote), review:draft.openQuestions.join(' ') };
}

it('uses the counted buyer order for each named rack device and separates a rejected variant',()=>{
  const offer = "Installer: I'd use a Dream Machine Pro and a Switch Pro 24 PoE.";
  const decline = "Customer: Let's drop the Pro Max.";
  const order = 'Provide one UniFi Switch Pro 24 PoE and one UniFi Dream Machine Pro in the Loft.';
  const lines = ['Customer: I considered the Dream Machine Pro Max.',offer,decline+' '+order];
  const rows = [row('router',[2,4]),row('router',[1,3],'exclude'),row('switch',[2,4])];
  const result = design(lines,rows);
  expect(result.parts).toEqual(['UDM-Pro','USW-Pro-24-PoE']);
  expect(result.proof).toEqual([order,order]);
  const later = [offer, 'Customer: '+order, 'Skip the Dream Machine Pro Max.'];
  expect(design(later,[row('router',[1,2]),row('router',[3],'exclude'),row('switch',[1,2])]).parts)
    .toEqual(['UDM-Pro','USW-Pro-24-PoE']);
  expect(design([...lines.slice(0,2),'Only if it costs $300.',lines[2]],rows).parts).toEqual([]);
  for (const change of ['Cancel the gateway.', 'Skip the router for $350.', 'I will purchase the gateway.'])
    expect(design([...lines,change],rows).parts,change).not.toContain('UDM-Pro');
  for (const change of ['Cancel the switch.', 'We will supply the switch.', 'Skip the switch.'])
    expect(design([...lines,change],rows).parts,change).not.toContain('USW-Pro-24-PoE');
  for (const instruction of [
    decline.replace('Pro Max','Pro')+' '+order, 'Customer: Skip all routers. '+order,
    decline+' '+order.replace('one UniFi Dream','two UniFi Dream'), decline+' '+order.replace('Loft','Lobby'),
    decline+' '+order.replace('Pro in','Pro Max in'), decline+' '+order.replace('Loft.', 'Loft if available.'),
    decline.replace('Customer','Installer')+' '+order,
  ]) expect(design([...lines.slice(0,2),instruction],rows).parts, instruction).not.toContain('UDM-Pro');
});

it('keeps an explicit gateway disk order separate from a rejected recorder and verifies storage independently',()=>{
  const buy = 'Owner: Give us one UniFi Enterprise Hard Drive, eight terabytes, inside the Dream Machine in the Loft.';
  const lines = ['Owner: Order one UniFi Dream Machine Pro in the Loft.',
    'Tech: A single drive works if you accept the risk of loss.',buy,'No separate video recorder.'];
  const rows = [row('router',[1]),row('drive',[2,3]),row('recorder',[3,4],'exclude')];
  const result = design(lines,rows);
  expect(result.parts).toEqual(['UDM-Pro','UACC-HDD-E-8TB']);
  expect(result.proof).toContain(buy);
  expect(result.review).toMatch(/retention/);
  for (const change of ['Cancel the disk.', 'I will supply that drive.', 'I bought the disk.'])
    expect(design([...lines,change],rows).parts,change).toEqual(['UDM-Pro']);
  for (const text of [buy.replace('one','two'),buy.replace('eight','six'),buy.replace('Loft.', 'Loft if needed.'),
    buy.replace('eight terabytes','eight or sixteen terabytes'),buy.replace('Give us','We already own'),
    buy.replace('Loft','Lobby'),buy.replace('Dream Machine','Dream Machine Pro Max')])
    expect(design([...lines.slice(0,2),text,lines[3]],rows).parts,text).toEqual(['UDM-Pro']);
  expect(design(lines,rows,stock.map(p=>p.sku==='UACC-HDD-E-8TB'?{...p,name:'Different Drive',manufacturer:'Other'}:p)).parts)
    .toEqual(['UDM-Pro']);
  expect(design(lines,rows,stock.map(p=>p.sku==='UDM-Pro'?{...p,name:p.name+' with HDD'}:p)).parts).toEqual(['UDM-Pro']);
});

it('requires the same cited rack backup, height, rating and customer instruction',()=>{
  const rack = 'Owner: Keep the rack and the power strips in the Loft.';
  const name = "Tech: There's the UniFi rack UPS.";
  const detail = 'The two rack unit model rated at 1440 VA.';
  const reply = 'Owner: I like it. Please order one of those UniFi rack battery backups for the Loft.';
  const rows = [row('rack',[1],'existing'),row('power',[1],'existing'),row('power',[2,3,4,5])];
  const lines = [rack,name,detail,reply];
  const result = design(lines,rows);
  expect(result.parts).toEqual(['UPS 2U']);
  expect(result.review).toMatch(/runtime/);
  for (const change of [[name,detail.replace('1440','1200'),reply], [name,detail.replace('two','four'),reply],
    [name.replace('UniFi','Other'),detail,reply], [name,detail,reply.replace('Loft','Lobby')],
    [name,detail,reply.replace('Owner','Tech')],[name,detail,'Owner: I like it.'],[name,detail,reply,'Remove the UPS.'],
    [name,detail,reply,'I will buy the battery backup.']])
    expect(design([rack,...change],rows).parts,change.join(' ')).toEqual([]);
  expect(design(lines.slice(1),[row('power',[1,2,3,4])]).parts).toEqual([]);
});

it('requires explicit acceptance of the matching radio style and location after a survey',()=>{
  const wall = 'Tech: One UniFi U7 Pro Wall in the Loft would face the desks.';
  const answer = "Manager: Let's do that wall unit.";
  const outside = "Tech: I'd cover the Terrace with one UniFi U7 Outdoor.";
  const order = "Manager: That's right. Include that outdoor unit on the Terrace.";
  const a = row('ap',[1,2]), b = row('outdoorAP',[3,4,5],'include','Terrace');
  expect(design([wall,answer,outside,order],[a,b]).parts).toEqual(['U7-Pro-Wall','U7-Outdoor']);
  for (const text of [answer.replace('wall','outdoor'),answer.replace('Manager','Tech'), 'Manager: I like it.',
    answer.replace('unit.', 'unit if it fits.'),answer+' Cancel that.',answer+' I will provide the wall unit.'])
    expect(design([wall,text],[a]).parts,text).toEqual([]);
  expect(design([wall,answer],[{...a,cites:[1]}]).parts).toEqual([]);
  expect(design([wall,answer],[{...a,model:'U7-PRO'}]).parts).toEqual([]);
});

it('matches port count with series in the reply without authorizing an unpowered switch for PoE loads',()=>{
  const offer = "Tech: I'd use a Contoso 120 Series sixteen port gigabit switch on the shelf here in the Loft.";
  const answer = 'Client: Include that one sixteen port Contoso 120.';
  const network = row('switch',[1,2]);
  expect(design([offer,answer],[network]).parts).toEqual(['SW16']);
  for (const text of [answer.replace('120','130'),answer.replace('sixteen','eight'),answer.replace('one','two'),
    'Client: Add a mount for the switch.',answer+' Cancel the switch.',answer+' I will supply the switch.'])
    expect(design([offer,text],[network]).parts,text).toEqual([]);
  expect(design([offer,answer,'Add one access point in the Loft.'],[network,row('ap',[3])]).parts).not.toContain('SW16');
});

it('separates retained battery power from a confirmed local surge protector',()=>{
  const request = 'Manager: Can you supply a two outlet protector for the desk in the Loft?';
  const named = 'Installer: One WattBox 250 Series two outlet surge protector for that desk.';
  const yes = "Manager: That's the one.";
  const kept = 'Manager: Keep our existing battery unit.';
  const rows = [row('power',[1],'existing'),row('power',[2,3,4])];
  expect(design([kept,request,named,yes],rows).parts).toEqual(['WB-250-IPW-2']);
  for (const change of [[request.replace('two','four'),named,yes],[request.replace('desk','shelf'),named,yes],
    [request.replace('Loft','Lobby'),named,yes],[request,named,'Manager: Maybe.'],[request,named,yes.replace('Manager','Installer')],
    [request,named,yes,'Cancel the protector.'],[request,named,yes,'We will buy the WattBox.']])
    expect(design([kept,...change],rows).parts,change.join(' ')).toEqual([]);
  expect(design([kept.replace('battery unit','protector'),request,named,yes],rows).parts).toEqual([]);
});

it('checks later ownership even if the reader cited only the initial equipment order', () => {
  const order = ['Installer: We can serve the Loft with one UniFi U7 Outdoor.',
    'Owner: Please add the outdoor access point for the Loft.'];
  for (const cites of [[1,2],[1,2,3]]) {
    const test = (reply:string) => design([...order, 'Owner: '+reply], [row('outdoorAP', cites)]).parts;
    for (const reply of [
      'I already own the outdoor access point and the wall bracket.',
      'I already own the outdoor access point.', 'Our contractor is providing the access point.',
      'My builder is supplying the outdoor access point for the Loft.', 'The access point is already here.',
      'Just quote labor for the access point.', 'Actually, only if my landlord agrees.',
      'That was for a different site.', 'No new equipment.', 'We only need labor.', 'We will provide all the equipment.',
    ]) expect(test(reply), reply).not.toContain('U7-Outdoor');
    for (const reply of [
      'I get a strong signal near the access point.', 'I have a free port on the outdoor access point.',
      'I get about 75 feet including the mount and the access point.',
      'I already own the garage access point.', 'Our electrician will supply the upstairs access point.',
      'I already own the outdoor access point for the Garage.', 'Our contractor is providing the mounting bracket.',
      'My builder is supplying the outdoor access point bracket.', 'The ladder is already here.',
      'We will provide all the equipment for the Garage.', 'We worked with that electrician on another job.',
    ]) expect(test(reply), reply).toContain('U7-Outdoor');
  }
});

it('only transfers the named device on a multi-device order', () => {
  const first = ["Installer: I'd use a Dream Machine Pro and a Switch Pro 24 PoE.",
    'Customer: Please supply a UniFi Dream Machine Pro and a UniFi Switch Pro 24 PoE for the Loft.'];
  for (const change of ['Just quote labor for the router.', 'Our contractor is providing the gateway.']) {
    const result = design([...first,'Client: '+change], [row('router',[1,2]), row('switch',[1,2])]);
    expect(result.parts,change).toEqual(['USW-Pro-24-PoE']);
  }
});

it('keeps the host when the drive is for another project or supplied by others', () => {
  const build = (end:string) => design(['Client: Please add a UniFi Dream Machine Pro in the Loft.',
    'Installer: One disk works if you understand the risk of losing footage.',
    'Client: Install one UniFi hard drive, 8 TB, in the Dream Machine '+end],
  [row('router',[1]), row('drive',[2,3])]).parts;
  expect(build('in the Loft.')).toEqual(['UDM-Pro','UACC-HDD-E-8TB']);
  for (const stop of ['for another property.', 'for a different customer.', 'at another site.',
    'in the Loft. Our electrician is providing the hard drive.', 'in the Loft. I got the disk myself.',
    'in the Loft. Just quote labor for the hard drive.']) expect(build(stop),stop).toEqual(['UDM-Pro']);
});
