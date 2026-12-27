import { expect, it } from 'vitest';
import type { DraftLine } from '@shared/schema/consultations';
import type { PendingProduct } from '@shared/estimating';
import type { EstimatePass } from '../../server/proposals/consultations/estimate-ai';
import { compatibleLookup, fulfillsRequest, mentionsTitle, orderedTitle, reconcileRequests, requestKey } from '../../server/proposals/consultations/estimate-requests';
import { purchaseClause } from '../../server/proposals/consultations/installation-ownership';

const request: PendingProduct = { status: 'needs_match', query:'Honeywell Home Resideo ProSeries flood sensor',
  name:'Flood sensor', room:'Utility room', quantity:3, evidence:'Order three flood sensors for the utility room.' };
const line = { room:'Utility Room', name:'Resideo ProSeries Flood Detector', manufacturer:'Resideo',
  model:'Pro Series Wireless Flood Detector', sku:'QC-PROSIXFLOOD', category:'Security',
  priceCents:8300, quantity:3 } as DraftLine;

it('closes an already priced request under equivalent trade names, preserving distinct unresolved work', () => {
  expect(fulfillsRequest(request, line)).toBe(true);
  for (const override of [{room:'Pump room'}, {quantity:1}, {priceCents:0}, {clientSupplied:true},
    {name:'Security Flood Detector Mount', model:'Flood Detector Mount'}])
    expect(fulfillsRequest(request,{...line,...override} as DraftLine)).toBe(false);
  for (const suffix of [' with freeze detection', ' black', ' outdoor', ' cable', ' replacement probes'])
    expect(fulfillsRequest({...request, query:request.query+suffix}, line)).toBe(false);
});

it('scopes ownership only with independent verbs and unrelated equipment', () => {
  expect(purchaseClause('Studio soundbar','Retain the existing receiver and include a new soundbar.')).toBe('include a new soundbar.');
  expect(purchaseClause('Video Projector','Order one new projector but keep the existing amp.')).toBe('Order one new projector');
  for(const s of ['Keep the existing soundbar and add one new soundbar.', 'Keep the subwoofer and soundbar.',
    'Add a new soundbar or keep the receiver.', 'Keep the receiver and maybe add one soundbar.',
    'If we get financing, keep the receiver and add one soundbar.', 'Keep that and add one soundbar.',
    'Retain the existing receiver and quote a new soundbar next year.'])
    expect(purchaseClause('Studio soundbar',s)).toBe(s);
});

it('preserves finish, model punctuation, location and count on looked-up titles', () => {
  const order = { ...request, query:'Reef Beacon A4', room:'East Wing', quantity:2, evidence:'Order two Reef Beacon A4 in the East Wing.' };
  expect(orderedTitle(order)).toBe(true);
  for (const delta of [{room:'West Wing'},{quantity:1},{query:'Reef Beacon'},{query:'Beacon A4'}])
    expect(orderedTitle({...order,...delta})).toBe(false);
  for (const tail of ['+', '-B', '0', '.5', 'x'])
    expect(mentionsTitle({...order,evidence:order.evidence.replace('A4','A4'+tail)})).toBe(false);
  const query = { query: 'Reef Beacon A4', evidence: 'Add one white Reef Beacon A4 in the Library.' };
  const product = { manufacturer: 'Reef', sku:'RA4-WH', name:'Reef Beacon A4' };
  expect(compatibleLookup(query,product)).toBe(true);
  expect(compatibleLookup(query,{...product, sku:'RA4-BLK'})).toBe(false);
  expect(compatibleLookup(query,{...product, name:'Reef Beacon A4 Black'})).toBe(false);
  expect(compatibleLookup({...query,query:'Reef Beacon A4 white'},{...product,sku:'RA4'})).toBe(false);
});

it('only a verified paid line resolves a specific request for physical units sold by the pair', () => {
  const target = {...request,query:'Studio W-73 left and right speakers',quantity:2,room:'Deck'};
  const separate = [{...target, room:'Attic'}, {...target, quantity:4},
    {...target,query:'Studio W73 left and right speakers'}, {...target,query:target.query+' +'}];
  const sold = {...line,key:'s',name:'Studio W-73', room:'Deck', sku:'S-46',quantity:1};
  for (const product of [sold, {...sold,clientSupplied:true}, {...sold,priceCents:0}, undefined]) {
    const current = {plan: {lines:product ? [product] : []},
      evidence:[{lineKey:'s',quote:'Order both.',lookup:requestKey(target)}]} as unknown as EstimatePass;
    reconcileRequests([target,...separate], current);
    expect(current.plan.pendingProducts).toEqual(product===sold ? separate : [target,...separate]);
    expect(current.evidence[0]).not.toHaveProperty('lookup');
  }
});

it('covers only a single priced project-wide small parts allowance', () => {
  const fee = { ...line, sku:'Parts & Materials', quantity:1 };
  const item = { ...request, room:undefined, quantity:1, query:'Installation parts & materials allowance',
    evidence:'Carry one small parts allowance for the whole project.' };
  expect(fulfillsRequest(item,fee)).toBe(true);
  for(const delta of [{room:'Library'}, {quantity:2}, {query:'Cable and parts allowance'}, {query:'Fire alarm parts allowance'},
    {evidence:'Keep a separate small parts allowance for the whole project.'},
    {evidence:'Only include a small parts allowance once if requested.'}])
    expect(fulfillsRequest({...item,...delta},fee)).toBe(false);
  expect(fulfillsRequest(item,{...fee,priceCents:0})).toBe(false);
  expect(fulfillsRequest(item,{...fee,quantity:2})).toBe(false);
});
