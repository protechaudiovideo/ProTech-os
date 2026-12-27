import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { cleanTranscript, compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { namedRadioOrder, rackBackupOrder } from '../../server/proposals/consultations/design-named-network';

const stock: DraftLine[] = ['U7-PRO', 'U7-PRO-WALL', 'U7-PRO-XGS', 'U7-Lite', 'U6-LR-US', 'E7', 'U7-Outdoor', 'UPS 2U', 'WB-800-IPVM-6'].map(sku => ({
  key: '', productId: sku, source: 'pricelist', sku, name: sku === 'UPS 2U' ? 'UniFi Rack UPS Battery Backup' : 'UniFi Access Point ' + sku,
  category: 'Network', model: sku, manufacturer: 'UniFi', quantity: 1, priceCents: 5000, costCents: 3000,
  taxable: true, msrpCents:null, laborHoursPerUnit: 0.5, imageUrl: '', room: '', system:'', note: '',
}));
const req = (role: Requirement['role'], cites: number[], quantity = 1, room = 'Studio'): Requirement =>
  ({ role, room, quantity, cites, state:'include', model:'' });
function build(raw:string, rows: Requirement[], catalog = stock) {
  const draft: DraftPlan = { title:'',scope:'',summary:'',rooms:[],lines:[],assumptions:[],openQuestions:[],labor:[],finished:false };
  compileDesign(draft, rows, catalog, raw, [], []);
  return draft.lines.map(l=>[l.sku,l.quantity,l.room]);
}
it('uses the verified radio profile, including longer models, in a spoken order with no generic noun',()=>{
  for (const [model,sku] of [
    ['U7 Pro','U7-PRO'],['U7 Pro Wall','U7-PRO-WALL'],['U7 Pro XGS','U7-PRO-XGS'],
    ['U6-LR','U6-LR-US'],['U7-Lite','U7-Lite'],['E7','E7'],
  ]) {
    const raw = 'Install two ' + model + ' in the Studio.';
    expect(build(raw,[req('ap',[1],2)]),raw).toEqual([[sku,2,'Studio']]);
  }
  const raw = 'This is the Studio. One ceiling U7 Lite in here and two speakers.';
  expect(build(raw,[req('ap',[1,2])])).toEqual([['U7-Lite',1,'Studio']]);
});
it('ties a distributed order to a confirmed number of positions, including time-stamped speakers',()=>{
  const first = '[00:00:11] Speaker 1: In the studio we have new drops.\n[00:00:12] Speaker 2: Three, one per bay.\n';
  const last = '[00:00:16] Speaker 2: Put a U7 Lite at each one.';
  const row = req('ap',[1,2,3],3);
  expect(build(first+last,[row])).toEqual([['U7-Lite',3,'Studio']]);
  for (const raw of [
    first.replace('Three,','Two,')+last, first.replace('Three,','Three lights,')+last,
    first+'The other version is $400.\n'+last, first+last+' We will supply one.',
  ]) expect(build(raw,[row]),raw).toEqual([]);
});
it('does not bill a named radio using a room, rating, old option, accessory, or another count',()=>{
  for (const raw of [
    'This is the Studio. Install one U7 Pro in the Hall.',
    'This is the Studio. Put one U7 Pro Max XLT in here.',
    'This is the Studio. Order a U7 Pro mounting bracket.',
    'This is the Studio. Put two U7 Pro in here.',
    'This is the Studio. One U7 Pro is mine.',
    'This is the Studio. Maybe one U7 Pro in here.',
    'This is the Studio. Install a U7 Pro or one U7 Lite.',
    'This is the Studio. Order one U7 Pro and two U7 Lite.',
    'This is the Studio. Owner will buy one U7 Pro.',
    'This is the Studio. Order one U7 Pro. Do not include that.',
    'This is the Studio. Install a U7 Pro. I changed my mind. Cancel all access points.',
    'This is the Studio. Install a U7 Outdoor.',
  ]) expect(build(raw,[req('ap',[1,2])]), raw).toEqual([]);
  const raw = 'Install two U7 Pro Wall in the Studio.';
  const row = req('ap',[1],2);
  expect(build(raw,[row],stock.filter(p=>p.sku==='U7-PRO'))).toEqual([]);
  expect(build(raw,[{...row, model:'U7-PRO'}])).toEqual([]);
  expect(namedRadioOrder(row,[raw],raw + ' ' + raw)).toBeNull();
});
const rack = 'We already have the equipment rack in the Studio.';
const battery = 'Order one UniFi 2U rack battery backup in the Studio.';
const rows = [{...req('rack',[1]),state:'existing' as const},req('power',[2])];
it('prices a specified rack battery separately from managed power and verifies rack ownership',()=>{
  expect(build(rack+' '+battery, rows)).toEqual([['UPS 2U',1,'Studio']]);
  expect(build(battery,[req('power',[1])])).toEqual([]);
  const raw = rack+' Order a UniFi switch. One of their two rack unit battery backups, too. Keep the system in the Studio.';
  expect(build(raw,[rows[0],req('power',[3,4])])).toEqual([['UPS 2U',1,'Studio']]);
});
it('rejects other manufacturers, changed subjects, unrelated capacity, existing equipment and canceled orders',()=>{
  for (const q of [
    'Order a rack battery backup in the Studio.',
    'Order an APC 2U rack battery backup in the Studio.',
    'Order one UniFi UPS battery pack in the Studio.',
    'Order a UniFi 2U tower UPS in the Studio.',
    'Order a UniFi 2U UPS in the Office.',
    'Order two UniFi 2U UPS in the Studio.',
    'Order a UniFi UPS in the Studio if there are two rack spaces.',
    'We have a UniFi 2U UPS in the Studio.',
    'Order one of their 2U rack battery backups in the Studio.',
    'Order one 2U UPS in the Studio and support the UniFi rack.',
    'Order one spare UniFi battery backup 2U in the Studio.',
    battery + ' Cancel that.', battery + ' The electrician is supplying the UPS.',
  ]) {
    const raw = rack+' '+q, row = req('power',[1,2]);
    expect(rackBackupOrder(row,cleanTranscript(raw),raw), q).toBeNull();
    expect(build(raw,[rows[0],row]),q).toEqual([]);
  }
});
