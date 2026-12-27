import { expect, it } from 'vitest';
import type { DraftPlan, DraftLine } from '@shared/schema/consultations';
import { cleanTranscript, compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { acceptedOffer } from '../../server/proposals/consultations/design-agreement';

const part = (sku:string, manufacturer:string, name:string): DraftLine => ({
  sku, name, manufacturer, key:sku, model:sku, productId:sku, source:'pricelist', category:'Network',
  room:'', system:'', quantity:1, priceCents:8900, costCents:4000, msrpCents:null,
  laborHoursPerUnit:0.5, note:'', imageUrl:'', taxable:true,
});
const desk = part('DEMO-G8','Fabrikam','Fabrikam Eight-Port Gigabit Ethernet Switch');
const strip = part('WB-250-IPW-2','WattBox','WattBox 250 Series Two-Outlet Surge Protector');
const radio = part('AN-520-AP-I','Araknis','Araknis 520 Indoor Wi-Fi 6 Access Point');
const tilt = part('SAN-VDLT17-B1','Sanus','Sanus 4D Premium Tilt TV Mount');
const stock = [desk,strip,radio,tilt];
const row = (role: Requirement['role'],cites=[1,2]):Requirement =>
  ({role,room:'Studio',quantity:1,cites,state:'include',model:''});
function quote(text:string, rows:Requirement[], inventory=stock, pendingProducts?:DraftPlan['pendingProducts']) {
  const plan:DraftPlan = { title:'', summary:'', scope:'', lines:[], rooms:[], labor:[], openQuestions:[],
    assumptions:[], finished:false, pendingProducts };
  compileDesign(plan,rows,inventory,text,[],[]);
  return {parts:plan.lines.map(l=>l.sku),pending:plan.pendingProducts,notes:plan.openQuestions};
}

it('requires the customer to order the proposed item itself in the recorded exchange',()=>{
  const seller = 'Installer: I can put a rack in the studio.';
  const approve = 'Owner: Order the shelf and the rack.';
  const request = (answer:string,tail='',cites=[1,2],gap='')=>{
    const raw = seller+'\n'+gap+answer+tail;
    return acceptedOffer(row('rack',cites),[seller,answer],raw,seller,/^the rack$/);
  };
  expect(request(approve)).toBe(approve);
  for (const reply of ['That works.', 'Order the rack if it fits.', 'Order a shelf for the rack.',
    'Order a cable between the shelf and the rack.', 'Order the rack or the shelf.', 'Order the rack later.', 'Order the rack, but only as an option.'])
    expect(request('Owner: '+reply),reply).toBeUndefined();
  expect(request(approve.replace('Owner','Installer'))).toBeUndefined();
  expect(request(approve,'',[1])).toBeUndefined();
  expect(request(approve,'',[1,2],'Only if the electrician approves.\n')).toBeUndefined();
  for (const reversal of ['Skip the rack.', 'Put the rack on hold.', 'Cancel the rack please.',
    'Leave the rack out.', 'I will buy the rack myself.'])
    expect(request(approve,' '+reversal),reversal).toBeUndefined();
  expect(request(approve,' Actually cancel that.')).toBeUndefined();
});

it('takes a single data switch from matching stock only after acceptance, independent of the brand',()=>{
  const seller = 'Designer: We can add a Fabrikam 8-port gigabit switch in the studio.';
  const order = '\nOwner: Please include the switch.';
  const active = [row('switch')];
  const read = (s=seller+order, products=stock,rows=active) => quote(s,rows,products).parts;
  expect(read()).toEqual([desk.sku]);
  for (const from of ['a Fabrikam','8-port','gigabit','in the studio']) {
    const other = from==='a Fabrikam'?'a different':from==='8-port'?'16-port':from==='gigabit'?'gigabit PoE':'in the hall';
    expect(read(seller.replace(from,other)+order),from).not.toContain(desk.sku);
  }
  for (const tail of [' Cancel it.', ' Omit the switch.', ' I will supply the switch.'])
    expect(read(seller+order+tail),tail).not.toContain(desk.sku);
  expect(read(seller+'\nOwner: Please add a cord for the switch.')).not.toContain(desk.sku);
  expect(read(seller+'\nDesigner: Please add the switch.')).not.toContain(desk.sku);
  expect(read(undefined,[{...desk,priceCents:0}])).toEqual([]);
  expect(read(undefined,[desk,{...desk,sku:'other'}])).toEqual([]);
  expect(read(undefined,stock,[...active,row('camera')])).not.toContain(desk.sku);
  expect(read(undefined,stock,[{...active[0],state:'existing'}])).not.toContain(desk.sku);
});

it('keeps the room and catalog descriptors attached to the same power protector',()=>{
  const seller = 'Tech: Can we put a WattBox 250 two-outlet surge protector in the studio?';
  const yes = '\nOwner: Include that protection.';
  const read = (s=seller+yes) => quote(s,[row('power')]).parts;
  expect(read()).toEqual([strip.sku]);
  for (const other of ['four-outlet','six-outlet','two-outlet 800'])
    expect(read(seller.replace('two-outlet',other)+yes)).toEqual([]);
  expect(read(seller.replace('studio','garage')+yes)).toEqual([]);
  expect(read(seller+'\nOwner: Include that switch.')).toEqual([]);
  expect(read(seller+yes+' Cancel the WattBox.')).toEqual([]);
});

it('separates future access from an order deferred to a future date',()=>{
  const offer = "Installer: I'd use a Sanus Premium Tilt 4D so you can reach the jacks later.";
  const yes = '\nOwner: Please supply the Sanus.';
  const read = (text=offer+yes)=>quote(text,[row('tiltMount')]).parts;
  expect(read()).toContain(tilt.sku);
  expect(read(offer.replace('4D','5D')+yes)).not.toContain(tilt.sku);
  expect(read(offer.replace(/so you.+/,'later.')+yes)).not.toContain(tilt.sku);
  expect(read(offer+'\nOwner: Supply a cable for the Sanus.')).not.toContain(tilt.sku);
  expect(read(offer+yes+' Skip the Sanus.')).not.toContain(tilt.sku);
});

it('requires singular components on one turn and a matching group count',()=>{
  const offer = "Installer: I'd give you one indoor Araknis 520 access point in the studio. We can add a PoE injector there.";
  const order = '\nOwner: Please add those two pieces.';
  const read = (raw:string) => {
    const speech=cleanTranscript(raw);
    return acceptedOffer(row('ap',[1,3]),speech,raw,speech[0],/^that radio$/,true);
  };
  expect(read(offer+order)).toBeTruthy();
  expect(read(offer+'\nOwner: Add a cable for those two devices.')).toBeUndefined();
  expect(read(offer+'\nOwner: Add those two pieces to our wish list.')).toBeUndefined();
  expect(read(offer+order.replace('two','three'))).toBeUndefined();
  expect(read(offer.replace('a PoE','your existing PoE')+order)).toBeUndefined();
  expect(read(offer.replace('We can','\nOwner: We can')+order)).toBeUndefined();
  expect(read(offer+order+' Wait.')).toBeUndefined();
  expect(quote(offer+order,[row('ap',[1,3])]).parts).toContain(radio.sku);
  expect(quote(offer+order+' Skip the access point.',[row('ap',[1,3])]).parts).not.toContain(radio.sku);
});

it('keeps a connection endpoint distinct from a device order or a power requirement',()=>{
  const offer = "I'd add a new network switch in the office.";
  const radio = "I'd add a single indoor access point on the wall.";
  const both = 'Please include those.';
  const quoteGroup = (other:string) => {
    const raw = 'Speaker 1: '+offer+' '+other+' '+radio+'\nSpeaker 2: '+both;
    const s = cleanTranscript(raw);
    return acceptedOffer(row('switch',[1,4]),s,raw,offer,/^the switch$/,true);
  };
  expect(quoteGroup("The patch lead goes between the switch and the gateway.")).toBe(both);
  expect(quoteGroup("The wall outlet will not power it.")).toBe(both);
  expect(quoteGroup("That isn't powered for the antenna.")).toBe(both);
  expect(quoteGroup("I won't supply it.")).toBeUndefined();
  expect(quoteGroup("Actually use a larger switch.")).toBeUndefined();
});
