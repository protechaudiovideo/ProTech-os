import { expect, it } from 'vitest';
import type { DraftLine } from '@shared/schema/consultations';
import type { PendingProduct } from '@shared/estimating';
import { fulfillsRequest } from '../../server/proposals/consultations/estimate-requests';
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
