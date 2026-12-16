import { describe, expect, it } from 'vitest';
import { addProduct, api, makeEnv, makeOwner, run, scaffoldQuote, ws } from './helpers';

describe('core smoke flow', () => {
  it('drafts, presents, accepts offline, converts to a project', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const productId = await addProduct(env, owner, { priceCents: 100_000, costCents: 60_000, laborHours: 2 });
    const { quoteId, opportunityId } = await scaffoldQuote(env, owner);
    await run(env, owner, {
      type: 'quote.save',
      quoteId,
      patch: { lines: [{ id: 'l1', productId, name: 'Amp', quantity: 2, priceCents: 100_000, costCents: 60_000, laborHours: 2, location: 'Living room' }] },
    });
    const list = await api(env, owner, 'GET', `/api/proposals?quoteId=${quoteId}`);
    expect(list.status).toBe(200);
    const fp = list.body.current.fingerprint;
    const presented = await api(env, owner, 'POST', '/api/proposals', { quoteId, expectedFingerprint: fp, action: 'present' });
    expect(presented.status).toBe(201);
    expect((await ws(env, owner)).quotes[0].status).toBe('presented');
    const pubId = presented.body.publication.id;
    const acc = await api(env, owner, 'POST', `/api/proposals/${pubId}/accept`, {
      expectedFingerprint: fp,
      approverName: 'Pat Example',
      note: 'Approved by phone on 11/18 (TEST)',
      acknowledgeOffline: true,
    });
    expect(acc.status).toBe(200);
    expect((await ws(env, owner)).quotes[0].status).toBe('accepted');
    expect((await ws(env, owner)).projects).toHaveLength(0);
    await run(env, owner, { type: 'opportunity.win', quoteId });
    const w = await ws(env, owner);
    expect(w.projects).toHaveLength(1);
    expect(w.opportunities.find((o) => o.id === opportunityId)?.stage).toBe('won');
    // 2 × $1,000 + attached labor 4h × $125 = $2,500
    expect(w.projects[0].contractCents).toBe(250_000);
    expect(w.projects[0].paymentSchedule.map((m) => m.amountCents)).toEqual([125_000, 100_000, 25_000]);
  });

  // Cross-origin writes are refused by ProTech OS before the bridge (tests/server/proposals-module.test.ts).
  it('rejects unauthenticated requests', async () => {
    const env = await makeEnv();
    expect((await api(env, null, 'GET', '/api/workspace')).status).toBe(401);
  });
});
