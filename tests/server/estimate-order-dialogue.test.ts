import { expect, it } from 'vitest';
import { cleanTranscript, speakerChanges, type Requirement } from '../../server/proposals/consultations/design';
import { confirmsNetworkModel } from '../../server/proposals/consultations/design-named-network';
import { confirmedDisk } from '../../server/proposals/consultations/retention';
import { adjacentTurns, selfApproval } from '../../server/proposals/consultations/order-veto';
import { separatePurchases } from '../../server/proposals/consultations/separate-purchases';

it('keeps the voices separate from the order, its count, and private details', () => {
  for (const [a,b] of [['[2]','[1]'], ['[A]','[B]'], ['[speaker 2]','[speaker 1]'], ['B:','A:']]) {
    const raw = '11:00 '+a+' Allow one disk.\n11:01 '+b+' Price the other disk separately.\n11:02 '+a+' That costs $380. I understand.';
    const lines = cleanTranscript(raw);
    expect(lines).toEqual(['Allow one disk.', 'Price the other disk separately.', 'I understand.']);
    expect(speakerChanges(raw,lines)).toBe(a.includes('2') ? '1=S2 2=S1 3=S2' : a==='B:' ? '1=SB 2=SA 3=SB' : '1=SA 2=SB 3=SA');
    expect(separatePurchases(lines, raw)).toEqual(new Set([lines[1]]));
    expect(selfApproval(raw, lines[0], lines[1], true)).toBe(false);
    expect(selfApproval(raw, lines[0], lines[2], true)).toBe(true);
    expect(adjacentTurns(raw, lines[1], lines[2])).toBe(false);
    expect(cleanTranscript(a+' Price a $500 disk separately.')).toEqual([]);
  }
  const list = '[2] Mounts\n[1] Display';
  expect(cleanTranscript(list)).toEqual(list.split('\n'));
  expect(speakerChanges(list,cleanTranscript(list))).toBeUndefined();
});

it('only lets the original speaker reverse an anonymous package choice', () => {
  const choice = 'Price the patio package separately.';
  const approve = 'Include the patio package in the base quote.';
  for (const speaker of ['A','B']) {
    const raw = '[A] '+choice+'\n[B] Does that include the TV?\n[A] Yes.\n['+speaker+'] '+approve;
    expect(separatePurchases(cleanTranscript(raw),raw).has(choice)).toBe(speaker==='B');
  }
});

const requirement = (role:Requirement['role'], model='', cites=[1,2]): Requirement =>
  ({role,room:'Studio',quantity:1,state:'include',model,cites});

it('uses the direction of the request to distinguish installer and customer supplied storage', () => {
  const ask = 'Could you supply the 8 TB drive?';
  const order = (a:string,b:string,tail='',gap='',answer='Will do.') => {
    const raw = a+' '+ask+'\n'+gap+b+' '+answer+tail;
    return confirmedDisk(requirement('drive'),cleanTranscript(raw),raw);
  };
  expect(order('Owner:', 'Installer:')).toBeTruthy();
  expect(order('Speaker 2:', 'Speaker 3:')).toBeTruthy();
  expect(order('Installer:','Owner:')).toBeUndefined();
  expect(order('Customer:','Electrician:')).toBeUndefined();
  expect(order('Speaker 2:','Speaker 2:')).toBeUndefined();
  expect(order('Customer:','Installer:','','','If the enclosure fits.')).toBeUndefined();
  expect(order('Customer:','Installer:','','Only if it costs under $450.\n')).toBeUndefined();
  for (const tail of ['Owner: I will supply the drive.', '04:26 [speaker 1] Hold off.', 'Cancel that.',
    'Drop the disk if it costs $120.', 'Please only install it.'])
    expect(order('Owner:','Installer:','\n'+tail),tail).toBeUndefined();
});

it('uses a shortened model name only for a single specific offer in the right room', () => {
  const approved = (reply:string, before='', between='', after='', sku='UDM-Pro') => {
    const raw = before+"Installer: In the studio I'd install the Dream Machine Pro.\n"+between+reply+after;
    const s = cleanTranscript(raw);
    const row = requirement('router',sku,[s.findIndex(x=>x.includes('studio'))+1, s.indexOf(reply)+1]);
    return confirmsNetworkModel(row,[row],s,raw,s[row.cites[0]-1],'UDM-Pro');
  };
  const yes = 'Owner: Get the Pro.';
  expect(approved(yes)).toBe(true);
  expect(approved('Owner: Use the Dream Machine Pro.')).toBe(true);
  for (const reply of ['Owner: Get the Pro switch.', 'Installer: Get the Pro.', 'Builder: Get the Pro.',
    'Owner: Get the Pro Max.', 'Owner: Get two of those.', 'Owner: Get the Pro if it fits.'])
    expect(approved(reply),reply).toBe(false);
  for (const change of ['Owner: Leave the Pro off.', '03:21 [speaker 1] Hold off.', 'Owner: Cancel the router.'])
    expect(approved(yes,'','','\n'+change),change).toBe(false);
  expect(approved(yes,"Installer: We can also supply an Express Pro.\n")).toBe(false);
  expect(approved(yes,'','Installer: We could use another gateway.\n')).toBe(false);
  expect(approved(yes,'','Owner: I would only pay $300.\n')).toBe(false);
  expect(approved(yes,'','','','UDM-Pro-Max')).toBe(false);
  expect(approved(yes,'','','\nInstaller: An outdoor Pro access point would be optional.')).toBe(true);
});

it('never deduces the port count from a switch family alone', () => {
  const sku = 'USW-PRO-MAX-24-POE (400W)';
  const row=requirement('switch',sku);
  const confirm = (proposed:string,answer:string,rows=[row])=>{
    const raw="Installer: I'd add a UniFi "+proposed+' switch in the studio.\nOwner: '+answer;
    const s = cleanTranscript(raw);
    return confirmsNetworkModel(row,rows,s,raw,s[0],sku);
  };
  expect(confirm('Pro Max 24 PoE','Use the Pro Max switch.')).toBe(true);
  expect(confirm('Pro Max 24 PoE','Use the Pro Max router.')).toBe(false);
  expect(confirm('Pro Max','Use the Pro Max switch.')).toBe(false);
  expect(confirm('Pro Max 16 PoE','Use the Pro Max switch.')).toBe(false);
  expect(confirm('Pro Max 24 PoE','Use the Pro Max switch.',[row,{...row,room:'Pool'}])).toBe(false);
});

it('keeps a room qualifier and explicit base exclusion with a separate price request', () => {
  for(const s of ['Price the compact receiver as an option for the media room, keep that off the primary estimate.',
    'Price the antenna separately in the garage.', 'Price these amplifiers as an alternative and leave them out of the base quote.']) {
    expect(cleanTranscript(s)).toEqual([s]);
    expect(separatePurchases([s],s)).toEqual(new Set([s]));
  }
  for(const s of ['Price the amp separately for the wholesale rate.', 'Price the amp as an option for the budget room.',
    'Price the mic as an option for the twenty grand.', 'Price the receiver at $110 as an option for the study.'])
    expect(cleanTranscript(s)).toEqual([]);
});
