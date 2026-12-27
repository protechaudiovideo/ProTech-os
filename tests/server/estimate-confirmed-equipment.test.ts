import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { storageVeto } from '../../server/proposals/consultations/retention';

const inventory: DraftLine[] = [
  ['UDM-Pro', 'UniFi Dream Machine Pro'],
  ['UDM-SE', 'UniFi Dream Machine Special Edition'],
  ['USW-Pro-24-POE', 'UniFi Switch Pro 24 PoE'],
  ['UACC-HDD-E-16TB', 'UniFi Enterprise Hard Drive (16 TB)'],
  ['UACC-HDD-E-8TB', 'UniFi Enterprise Hard Drive (8 TB)'],
  ['AN-520-AP-I', 'Araknis 520 indoor wireless access point'],
  ['AN-520-AP-O', 'Araknis 520 outdoor wireless access point'],
  ...['D65', 'D85', 'D89', 'D101', 'D83A'].map(s => [s, 'Origin Acoustics Director Ceiling Speaker']),
].map(([sku, name]) => ({
  sku, name, key: sku, productId: sku, model: sku, manufacturer: sku.startsWith('D') ? 'Origin Acoustics' : name.split(' ')[0],
  source: 'pricelist', category: name, room: '', system: '', note: '', quantity: 1, laborHoursPerUnit: 1,
  priceCents: 25000, costCents: 9000, msrpCents: null, taxable: true, imageUrl: '',
}));
function build(speech: string[], rows: Requirement[], stock = inventory) {
  const plan: DraftPlan = {
    title: '', scope: '', summary: '', rooms: [], lines: [], assumptions: [], openQuestions: [], labor: [], finished: false,
  };
  compileDesign(plan, rows, stock, speech.join('\n'), [], []);
  return plan.lines;
}
const cabinet = 'Library';
const gateway: Requirement = {role:'router', room:cabinet, quantity:1, state:'include', model:'UDM-Pro', cites:[1,3]};
const link: Requirement = {role:'switch', room:cabinet, quantity:1, state:'include', model:'USW-Pro-24-POE', cites:[2,3]};
const network = ['We could use a UniFi Dream Machine Pro.', "I'd add a UniFi Switch Pro 24 PoE.", 'Use both in the library.'];
const find = (s:string[], rows = [gateway,link]) => build(s,rows).find(l => l.sku==='UDM-Pro');
const networkGear = (s:string[],rows = [gateway,link]) => build(s,rows).filter(l => /^(UDM|USW)/.test(l.sku));

it('requires a common decision, exact products and location before treating joint proposals as orders', () => {
  expect(find(network)?.quantity).toBe(1);
  expect(find(network, [gateway,{...link,room:'Office'}])).toBeUndefined();
  expect(find(network, [gateway,{...link,cites:[2]}])).toBeUndefined();
  expect(find(network, [gateway,{...link,quantity:2}])).toBeUndefined();
  expect(find([network[0], "I'd use a second Dream Machine Pro.", network[2]])).toBeUndefined();
  expect(find(network.concat('Leave the router out.'))).toBeUndefined();
  expect(find(network.concat('Cancel that.'))).toBeUndefined();
});
it.each(['Can we use both in the library?', 'Maybe use both in the library.', 'Use both if they fit in the library.',
  'Use both in the closet.', 'Use both in the library next year.', 'Use both in the library for a different project.',
  'Use both in the library as options.', 'Use both in the library after approval.', 'Use both in the library except the router.'])(
  'does not charge a joint suggestion on an incomplete or changed reply %s', reply => {
    expect(networkGear([...network.slice(0,2), reply])).toEqual([]);
  });
it.each(['No disk.', 'No second copy, cancel the drive.', 'I will supply the 16 TB drive.', 'No backup disk.',
  'No second copy if a drive fails. Do not purchase any disk.'])('keeps storage refusals and ownership intact %s', s => {
  expect(storageVeto(s)).toBe(true);
});
it('distinguishes the loss of a backup from a refusal to buy a disk', () => {
  const explanation = 'A single disk means no backup copy if the disk fails.';
  expect(storageVeto(explanation)).toBe(false);
  const d: Requirement={role:'drive', room:cabinet, state:'include', model:'UACC-HDD-E-16TB', quantity:1, cites:[4,5]};
  const order = network.concat('Include one sixteen terabyte surveillance drive in the gateway.', explanation);
  const drive = (s:string[], choice=d) => build(s,[gateway,link,choice]).find(q=>q.sku==='UACC-HDD-E-16TB');
  expect(drive(order)?.quantity).toBe(1);
  expect(drive(order,{...d,model:'UACC-HDD-E-8TB'})).toBeUndefined();
  expect(drive(order.concat('We already own that drive.'))).toBeUndefined();
  expect(drive(order.concat('Cancel the storage.'))).toBeUndefined();
});
it.each(['D65','D89','D101','D83A'])('keeps a named %s order separate from future additions', model=>{
  const lines = ['Install two '+model+' ceiling speakers in the lounge.', 'Save the other two overhead positions for the next phase.'];
  const main:Requirement={role:'ceilingSpeaker',room:'Lounge',state:'include',quantity:2,model:'',cites:[1]};
  const deferred:Requirement={...main,state:'exclude',cites:[2]};
  const orders=(s:string[],rows=[main,deferred],stock=inventory)=>build(s,rows,stock).filter(q=>q.sku.startsWith('D'));
  expect(orders(lines).map(q=>[q.sku,q.quantity])).toEqual([[model,2]]);
  expect(orders(lines,[main,{...deferred,state:'existing'}])).toEqual([]);
  expect(orders([lines[0],'Wait until next year on the ceiling speakers.'])).toEqual([]);
  expect(orders([lines[0],'Cancel both ceiling speakers.'])).toEqual([]);
  expect(orders(['We might order two '+model+' ceiling speakers in the lounge.',lines[1]])).toEqual([]);
  expect(orders([lines[0]],[main],inventory.filter(q=>q.sku!==model))).toEqual([]);
  expect(orders([lines[0]],[main],inventory.concat(inventory.find(q=>q.sku===model)!))).toEqual([]);
});
it('distinguishes a coverage limitation from canceling a separately confirmed outdoor unit', () => {
  const quotes=['The patio outdoor access point will not reach the entire yard.',
    'Install an access point on the patio.', 'Araknis 520 access points in the house.', 'We counted two inside and one outside.'];
  const rows: Requirement[] = [
    {role:'ap', room:'Library',state:'include',quantity:2,cites:[3,4],model:''},
    {role:'outdoorAP', room:'Patio',state:'include',quantity:1,cites:[1,2,4],model:'',anchor:'outdoor access point'},
  ];
  const radio=(s:string[])=>build(s,rows).find(l=>l.sku==='AN-520-AP-O');
  expect(radio(quotes)?.quantity).toBe(1);
  for (const s of ['We measured the distance.', 'We will supply an access point on the patio.', 'Prewire for an access point on the patio.'])
    expect(radio([quotes[0],s,...quotes.slice(2)])).toBeUndefined();
  expect(radio(quotes.concat('Cancel the outdoor access point.'))).toBeUndefined();
  expect(radio(['We already have an outdoor access point on the patio.',...quotes.slice(1)])).toBeUndefined();
  expect(radio(['Do not include the outdoor access point. It will not reach.',...quotes.slice(1)])).toBeUndefined();
});

it.each(['I will supply the router.', 'I already have the switch.', 'Only if they fit.', "I'll buy those.", 'We already have it.', 'Those are mine.', "Those aren't on the order.", 'We will supply both.', 'Hold off on those.', "Don't include either.",
  'We already bought both.', 'Cancel that.', 'Leave the switch out.'])('rechecks both jointly suggested purchases on %s', reply => {
  expect(networkGear(network.concat(reply))).toEqual([]);
});
it('does not mistake another powered device for the second half of a joint order', () => {
  expect(networkGear([network[0], "I'd add a 24 inch PoE camera.", network[2]])).toEqual([]);
  expect(networkGear([network[0],network[1]])).toEqual([]);
  const duplicate=network.slice(0,2).concat('We already have a Dream Machine Pro.',network[2]);
  expect(networkGear(duplicate,[{...gateway,cites:[1,4]},{...link,cites:[2,4]}])).toEqual([]);
});
it.each(['We have two D89s in the lounge.', 'We will supply two D89s in the lounge.', 'Prewire for two D89s in the lounge.',
  'Install two D89s in the lounge if they fit.', 'Install two D89s in the studio.',
  'Install one D89 in the lounge and two in the study.', 'Order one D89 and two subwoofers in the lounge.',
  'Order two subwoofers and one D89 in the lounge.', 'Install two D89s in the north lounge.', 'Install our two D89s in the lounge.', 'Order two D89s in the lounge. Never mind.',
  'Use two D89s in the lounge. I will buy them myself.'])('holds unsupported named speaker order %s', line=>{
  const r:Requirement={role:'ceilingSpeaker',room:'Lounge',state:'include',quantity:2,model:'',cites:[1]};
  expect(build([line],[r]).filter(l=>l.sku.startsWith('D'))).toEqual([]);
});
it.each(['We have a 16 TB surveillance drive in the gateway.', 'The gateway supports a 16 TB surveillance drive.',
  'Install our sixteen terabyte surveillance drive in the gateway.', 'We might add a sixteen terabyte surveillance drive.',
  'Could we use a 16 TB surveillance drive?', 'Order a 16 TB surveillance drive if storage is needed.'])(
  'does not sell a disk from a capacity mention %s', text=>{
    const r:Requirement={role:'drive',room:cabinet,state:'include',quantity:1,model:'UACC-HDD-E-16TB',cites:[2]};
    const sales=build(['Include a UniFi Dream Machine Pro in the library.',text],[{...gateway,cites:[1]},r]);
    expect(sales.some(l=>l.sku==='UACC-HDD-E-16TB')).toBe(false);
  });
it.each(['Skip the camera.', 'We already own the TV.', 'Are both cables in?',
  'Should we get those outside cameras too?', 'We already have that receiver.'])(
  'does not transfer an unrelated decision to a network purchase %s', reply=>{
    expect(networkGear(network.concat(reply)).map(l=>l.sku).sort()).toEqual(['UDM-Pro','USW-Pro-24-POE']);
  });
it('uses the original speaker identity when confirming a group', () => {
  const proposal = network.slice(0,2).map(s=>'Speaker 1: '+s);
  expect(networkGear([...proposal,'Speaker 1: '+network[2]])).toEqual([]);
  expect(networkGear([...proposal,'Speaker 2: '+network[2]])).toHaveLength(2);
  expect(networkGear([...proposal,'Installer: '+network[2]])).toEqual([]);
});
it('requires an actual decision about the proposed drive, including any revised instructions',()=>{
  const speech = ['Include one Dream Machine Pro in the library.', 'Speaker 1: We could add one 8 TB surveillance drive in the gateway.'];
  const disk: Requirement = { role:'drive',room:cabinet,quantity:1,model:'UACC-HDD-E-8TB',state:'include',cites:[2,3]};
  const result = (...reply:string[])=>build([...speech,...reply],[{...gateway,cites:[1]},disk]).filter(l=>l.sku.includes('HDD'));
  expect(result("Speaker 2: I'll take the single eight.").map(l=>l.sku)).toEqual(['UACC-HDD-E-8TB']);
  for (const reply of ["Speaker 1: I'll take the single eight.", "I'll take the single sixteen.", 'I will think about it.', 'Maybe.', 'Only if it fits.'])
    expect(result(reply)).toEqual([]);
  expect(result("Speaker 2: I'll take the single eight.",'I already have it.')).toEqual([]);
});
it.each(['In the den, install two D89 ceiling speakers.', 'Retain the receiver but add two D89s in the den.',
  'In the den we should install two D89s there.'])('accepts either word order for a destination %s',s=>{
  const order:Requirement={role:'ceilingSpeaker',room:'Den',state:'include',quantity:2,model:'D89',cites:[1]};
  expect(build([s],[order]).map(l=>l.sku)).toContain('D89');
  expect(build([s],[{...order,room:'Bedroom'}]).map(l=>l.sku)).not.toContain('D89');
});
