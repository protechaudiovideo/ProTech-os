import { describe, expect, it } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { PendingProduct } from '@shared/estimating';
import { calculateQuote } from '@shared/proposals/calc';
import { checkPricingRules } from '@shared/proposals/pricing-rules';
import { quoteContentPatchSchema, type QuoteContentPatch } from '@shared/proposals/schemas';
import { customers } from '@shared/schema';
import { consultations, type DraftPlan } from '@shared/schema/consultations';
import { materializeDraft } from '../../../server/proposals/consultations/materialize';
import { consultationDetail } from '../../../server/proposals/consultations/views';
import { os } from '../../../server/proposals/os/context';
import { getQuote } from '../../../server/proposals/services/repo';
import { db } from '../helpers';
import { addProduct, agentApi, api, makeEnv, makeOwner, run, scaffoldQuote, ws } from './helpers';

const camera: PendingProduct = {
  query: 'Theta', name: 'TEST Camera', sku: 'TH-123', manufacturer: 'TestCo',
  room: 'Driveway', quantity: 2,
  sourceUrl: 'https://example.test/camera', referencePriceCents: 99_999, status: 'needs_price',
};

async function setup() {
  const env = await makeEnv();
  const owner = await makeOwner(env);
  const { quoteId } = await scaffoldQuote(env, owner);
  const save = (patch: QuoteContentPatch) => run(env, owner, { type: 'quote.save', quoteId, patch });
  const read = async () => (await ws(env, owner)).quotes.find(q => q.id === quoteId)!;
  const call = (name: string, args: unknown) => agentApi(env, owner.agentToken, 'POST', '/api/agent', { name, arguments: args });
  await save({ lines: [{ id: 'amp', name: 'Amp', quantity: 1, priceCents: 10_000 }] });
  return { env, owner, quoteId, save, read, call };
}

describe('internal draft equipment awaiting pricing', () => {
  it('saves the sourcing request through pricing rules but keeps transcript excerpts in the consultation', async () => {
    const [customer] = await db.insert(customers).values({ displayName: 'Pending Product Test' }).returning();
    const product = { ...camera, evidence: 'Two cameras by the driveway.' };
    const plan: DraftPlan = {
      title: 'Driveway cameras', summary: 'Install cameras', scope: '', assumptions: [], rooms: ['Driveway'], lines: [],
      labor: [{ key: 'install', description: 'Install cameras', hours: 2, room: 'Driveway', note: '' }],
      pendingProducts: [product], finished: false, openQuestions: ['Review camera price.'],
    };
    const [recording] = await db.insert(consultations).values({
      source: 'zapier', title: plan.title, draft: plan, customerId: customer.id,
    }).returning();
    expect((await consultationDetail(db, recording)).draft).toMatchObject({ pendingProducts: [product], equipmentCents: 0 });
    const input = { consultationId: recording.id, runId: crypto.randomUUID(), customerId: customer.id, plan, previousQuoteId: null, opportunityId: null };
    const first = await materializeDraft(db, input);
    const { ctx, tenantId } = await os();
    const quote = await getQuote(ctx.db, tenantId, first.quoteId);
    expect(quote?.pendingProducts).toEqual([camera]);
    expect(quote?.lines.some(line => line.kind === 'labor')).toBe(true);
    expect(JSON.stringify(quote)).not.toContain(product.evidence);
    const revised = await materializeDraft(db, {
      ...input, runId: crypto.randomUUID(), plan: { ...plan, pendingProducts: [] },
      previousQuoteId: first.quoteId, opportunityId: first.opportunityId,
    });
    expect((await getQuote(ctx.db, tenantId, revised.quoteId))?.pendingProducts).toEqual([]);
    expect((await getQuote(ctx.db, tenantId, first.quoteId))?.pendingProducts).toEqual([camera]);
  });

  it('keeps reference prices out of all totals and carries unresolved products through edits and versions', async () => {
    const { env, owner, quoteId, save, read } = await setup();
    const before = calculateQuote(await read());
    await save({ pendingProducts: [camera] });
    await save({ summary: 'Changed only the summary' });
    const draft = await read();
    expect(draft.pendingProducts).toEqual([camera]);
    expect(calculateQuote(draft)).toEqual(before);
    expect(checkPricingRules(draft, DEFAULT_BUSINESS_RULES, { today: '2026-11-18', expiresOn: draft.expiresOn }))
      .toContainEqual(expect.objectContaining({ key: 'pending_equipment', blocking: true }));
    await expect(run(env, owner, { type: 'template.save', quoteId, name: 'TEST reusable' }))
      .rejects.toMatchObject({ code: 'pending_equipment' });
    const version = await run(env, owner, { type: 'quote.duplicate', quoteId });
    await save({ pendingProducts: [] });
    expect((await read()).pendingProducts).toEqual([]);
    expect((await ws(env, owner)).quotes.find(q => q.id === version.selectedId)?.pendingProducts).toEqual([camera]);
  });

  it('blocks snapshots, presentation and stale approvals when a previously presented proposal is reopened', async () => {
    const { env, owner, quoteId, save } = await setup();
    const preview = () => api(env, owner, 'GET', `/api/proposals?quoteId=${quoteId}`);
    const expectedFingerprint = (await preview()).body.current.fingerprint;
    const publish = (action: string) => api(env, owner, 'POST', '/api/proposals', { quoteId, expectedFingerprint, action });
    const first = await publish('present');
    expect(first.status).toBe(201);
    const snapshot = `/api/proposals/${first.body.publication.id}`;
    await run(env, owner, { type: 'quote.transition', quoteId, to: 'open' });
    await save({ pendingProducts: [camera] });
    expect((await preview()).body).toMatchObject({ current: null, currentError: expect.stringContaining('pending equipment') });
    for (const action of ['capture', 'present']) {
      expect(await publish(action)).toMatchObject({ status: 409, body: { error: { code: 'pending_equipment' } } });
    }
    const old = await api(env, owner, 'GET', snapshot);
    expect(old.body).toMatchObject({ canAccept: false, matchesCurrent: false });
    expect(JSON.stringify(old.body.document)).not.toContain(camera.query);
    const accept = await api(env, owner, 'POST', snapshot + '/accept', {
      expectedFingerprint, approverName: 'Test', note: 'TEST', acknowledgeOffline: true,
    });
    expect(accept.status).toBe(409);
    expect((await preview()).body.publications).toHaveLength(1);
  });

  it('matches only the specified pending item, atomically and once, at a verified catalog price through the shared agent handler', async () => {
    const { env, owner, quoteId, save, read, call } = await setup();
    const pending = await addProduct(env, owner, { name: 'Pending', pricingStatus: 'needs_price', priceCents: 0 });
    const sample = await addProduct(env, owner, { name: 'Sample', pricingStatus: 'sample' });
    const verified = await addProduct(env, owner, { name: 'Verified', priceCents: 48_200 });
    const other = { ...camera, room: 'Garden' };
    await save({ pendingProducts: [camera, other] });
    const { quote, revision, documentError, customerDocument } = (await call('fieldline_proposal', { quoteId })).body.result;
    expect(quote.pendingProducts).toEqual([camera, other]);
    const workspace = (await call('fieldline_workspace', {})).body.result;
    expect(workspace.proposals).toContainEqual(expect.objectContaining({ id: quoteId, pendingProductCount: 2 }));
    // The broader owner API also accepts scoped tokens in ProTech OS. It must not bypass the match.
    await expect(run(env, { ...owner, principal: { ...owner.principal, via: 'token' } }, {
      type: 'quote.save', quoteId, patch: { pendingProducts: [] },
    })).rejects.toMatchObject({ code: 'pending_equipment' });
    expect(documentError).toMatch(/pending equipment/);
    expect(customerDocument).toBeNull();
    const item = (productId: string, pendingIndex = 0) => ({ productId, pendingIndex, location: 'Driveway', quantity: 2, system: 'Cameras' });
    const match = (addItems: ReturnType<typeof item>[], requestId = 'match-camera-0001') =>
      call('fieldline_edit_proposal', { quoteId, addItems, revision, requestId });
    for (const invalid of [[item(pending)], [item(sample)], [item(verified, 2)], [item(verified), item(verified)]]) {
      expect((await match(invalid)).status).toBe(422);
    }
    expect((await read()).lines).toHaveLength(1);
    const result = await match([item(verified)]);
    expect(result.status).toBe(200);
    expect(result.body.result.quote.pendingProducts).toEqual([other]);
    expect((await match([item(verified)])).body.result.replayed).toBe(true);
    expect((await match([item(verified)], 'match-camera-0002')).status).toBe(409);
    expect((await read()).lines).toMatchObject([{ id: 'amp' }, { productId: verified, priceCents: 48_200, quantity: 2, location: 'Driveway' }]);
    expect((await read()).pendingProducts).toEqual([other]);
    const final = await call('fieldline_edit_proposal', {
      quoteId, revision: result.body.result.revision, requestId: 'match-camera-0003',
      addItems: [{ ...item(verified), location: 'Garden' }],
    });
    expect(final.status).toBe(200);
    expect((await read()).pendingProducts).toEqual([]);
    const preview = (await call('fieldline_proposal', { quoteId })).body.result.customerDocument;
    expect(preview).toBeTruthy();
    expect(JSON.stringify(preview)).not.toContain('referencePriceCents');
  });

  it('rejects unsafe evidence links, nonpositive counts and caller-supplied sell prices', () => {
    for (const invalid of [{ sourceUrl: 'javascript:alert(1)' }, { sourceUrl: 'https://user:password@example.test' }, { quantity: 0 }, { priceCents: 1 }]) {
      expect(quoteContentPatchSchema.safeParse({ pendingProducts: [{ ...camera, ...invalid }] }).success).toBe(false);
    }
  });
});
