import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { db, resetDb } from './helpers';
import { customers } from '@shared/schema';
import { dtools } from '../../server/integrations/dtools';
import { checkMeetingArchive } from '../../server/proposals/meeting-archive';
import { setProposalsContext } from '../../server/proposals';
import { newProposalForCustomer } from '../../server/proposals/os/actions';
import { os } from '../../server/proposals/os/context';
import { DRAFTER_PRINCIPAL } from '../../server/proposals/consultations/materialize';
import { getQuote } from '../../server/proposals/services/repo';

beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
});
afterEach(() => vi.restoreAllMocks());
it('uses only the linked opportunity and current complete quote, leaving history untouched', async () => {
  const [customer] = await db
    .insert(customers)
    .values({ displayName: 'Studio', dtoolsId: 'client-x' })
    .returning();
  const { quoteId } = await newProposalForCustomer(db, DRAFTER_PRINCIPAL, {
    customerId: customer!.id,
    name: 'Studio',
  });
  const { ctx, tenantId } = await os();
  const id = (await getQuote(ctx.db, tenantId, quoteId))!.opportunityId;
  await ctx.db.prepare("update opportunities set source='dtools',dtools_id='opp-x' where id=?").run(id);
  await ctx.db.prepare("update quotes set source='dtools',dtools_id='quote-x' where id=?").run(quoteId);
  const original = await getQuote(ctx.db, tenantId, quoteId);
  const source = {
    id: 'quote-x',
    version: 2,
    opportunityId: 'opp-x',
    number: 'Q-444',
    state: 'Draft',
    price: 400,
  };
  const opportunity = vi
    .spyOn(dtools, 'opportunity')
    .mockResolvedValue({ id: 'opp-x', clientId: 'client-x', stage: 'Proposal' });
  const list = vi.spyOn(dtools, 'quotes').mockResolvedValue([source]);
  const detail = vi
    .spyOn(dtools, 'quote')
    .mockResolvedValue({
      ...source,
      items: [
        {
          id: 111,
          quantity: 1,
          type: 'Product',
          name: 'Studio speaker',
          unitPrice: 400,
          unitCost: 160,
          location: 'Studio',
        },
      ],
    });
  const result = await checkMeetingArchive(db, quoteId);
  expect(result).toMatchObject({
    ok: true,
    source: {
      sourceTotalCents: 40000,
      status: 'open',
      content: { lines: [{ name: 'Studio speaker', priceCents: 40000 }] },
    },
  });
  expect(detail).toHaveBeenCalledWith('quote-x');
  expect(await getQuote(ctx.db, tenantId, quoteId)).toEqual(original);
  detail.mockResolvedValueOnce({ ...source, items: [] });
  expect((await checkMeetingArchive(db, quoteId)).ok).toBe(false);
  detail.mockResolvedValueOnce({ ...source, opportunityId: 'opp-other' });
  expect((await checkMeetingArchive(db, quoteId)).ok).toBe(false);
  list.mockResolvedValueOnce([source, { ...source, id: 'quote-z', state: 'Accepted' }]);
  expect((await checkMeetingArchive(db, quoteId)).ok).toBe(false);
  list.mockResolvedValueOnce([source, { ...source, id: 'newer', version: 3 }]);
  expect((await checkMeetingArchive(db, quoteId)).ok).toBe(false);
  opportunity.mockResolvedValueOnce({ id: 'opp-x', stage: 'Won', clientId: 'client-x' });
  expect((await checkMeetingArchive(db, quoteId)).ok).toBe(false);
  opportunity.mockResolvedValueOnce({ id: 'opp-x', clientId: 'different' });
  expect((await checkMeetingArchive(db, quoteId)).ok).toBe(false);
  expect(detail).toHaveBeenCalledTimes(3);
});
