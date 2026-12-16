import { describe, expect, it } from 'vitest';
import { executeCommand } from '../../../server/proposals/services/workspace';
import { workspaceCommandSchema } from '@shared/proposals/commands';
import { addProduct, api, makeEnv, makeOwner, run, scaffoldQuote, ws, type TestEnv, type TestOwner , appRequest } from './helpers';

async function setup() {
  const env = await makeEnv();
  const owner = await makeOwner(env);
  const productId = await addProduct(env, owner, { name: 'TEST Amp', priceCents: 100_000, costCents: 60_000, laborHours: 2 });
  const ids = await scaffoldQuote(env, owner);
  await run(env, owner, {
    type: 'quote.save',
    quoteId: ids.quoteId,
    patch: { lines: [{ id: 'l1', productId, name: 'TEST Amp', quantity: 1, priceCents: 100_000, costCents: 60_000, laborHours: 2, location: 'Den' }] },
  });
  return { env, owner, productId, ...ids };
}

async function present(env: TestEnv, owner: TestOwner, quoteId: string) {
  const list = await api(env, owner, 'GET', `/api/proposals?quoteId=${quoteId}`);
  const fp = list.body.current.fingerprint as string;
  const res = await api(env, owner, 'POST', '/api/proposals', { quoteId, expectedFingerprint: fp, action: 'present' });
  return { fp, res };
}

async function accept(env: TestEnv, owner: TestOwner, quoteId: string) {
  const { fp, res } = await present(env, owner, quoteId);
  const acc = await api(env, owner, 'POST', `/api/proposals/${res.body.publication.id}/accept`, {
    expectedFingerprint: fp,
    approverName: 'Pat Example',
    note: 'TEST approval by phone',
    acknowledgeOffline: true,
  });
  return { fp, pubId: res.body.publication.id as string, acc };
}

describe('quote state machine', () => {
  it('switches between direct selling price and markup, including zero, across partial saves', async () => {
    const { env, owner, quoteId } = await setup();
    const save = async (patch: Record<string, number | boolean>) => {
      await run(env, owner, { type: 'quote.save', quoteId, patch: { lines: [{ id: 'l1', ...patch }] } });
      return (await ws(env, owner)).quotes.find((q) => q.id === quoteId)!.lines[0]!;
    };
    expect((await save({ markupBps: 1_250, priceCents: 67_500 })).markupBps).toBe(1_250);
    const custom = await save({ priceOverride: true, priceCents: 60_003 });
    expect(custom.markupBps).toBeUndefined();
    expect(custom.priceOverride).toBe(true);
    expect((await save({ quantity: 2 })).priceOverride).toBe(true);
    const atCost = await save({ markupBps: 0, priceCents: 60_000 });
    expect(atCost.priceOverride).toBeUndefined();
    expect(atCost.markupBps).toBe(0);
    expect((await save({ costCents: 0 })).markupBps).toBeUndefined();
  });

  it('cannot accept straight from Open, and generic commands cannot set Presented/Accepted', async () => {
    const { env, owner, quoteId } = await setup();
    const list = await api(env, owner, 'GET', `/api/proposals?quoteId=${quoteId}`);
    const cap = await api(env, owner, 'POST', '/api/proposals', { quoteId, expectedFingerprint: list.body.current.fingerprint, action: 'capture' });
    expect(cap.status).toBe(201);
    const acc = await api(env, owner, 'POST', `/api/proposals/${cap.body.publication.id}/accept`, {
      expectedFingerprint: list.body.current.fingerprint,
      approverName: 'X',
      note: 'n',
      acknowledgeOffline: true,
    });
    expect(acc.status).toBe(409);
    expect(acc.body.error.code).toBe('quote_not_presented');
    const bypass = await api(env, owner, 'POST', '/api/workspace', { command: { type: 'quote.transition', quoteId, to: 'accepted' }, revision: (await ws(env, owner)).revision });
    expect(bypass.status).toBe(422);
  });

  it('rejects presenting an empty or expired proposal', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const { quoteId } = await scaffoldQuote(env, owner);
    const { res } = await present(env, owner, quoteId);
    expect(res.status).toBe(422);
    await run(env, owner, { type: 'quote.save', quoteId, patch: { lines: [{ id: 'a', name: 'Thing', quantity: 1, priceCents: 100 }], expiresOn: '2026-11-17' } });
    const r2 = await present(env, owner, quoteId);
    expect(r2.res.status).toBe(422);
    expect(r2.res.body.error.message).toMatch(/expired/);
  });

  it('locks commercial content once presented; reopen restores editing; declined → open', async () => {
    const { env, owner, quoteId } = await setup();
    await present(env, owner, quoteId);
    await expect(run(env, owner, { type: 'quote.save', quoteId, patch: { discountBps: 500 } })).rejects.toThrow(/Only Open/);
    await run(env, owner, { type: 'quote.transition', quoteId, to: 'declined' });
    expect((await ws(env, owner)).quotes[0].status).toBe('declined');
    await run(env, owner, { type: 'quote.transition', quoteId, to: 'open' });
    await run(env, owner, { type: 'quote.save', quoteId, patch: { discountBps: 500 } });
    expect((await ws(env, owner)).quotes[0].discountBps).toBe(500);
  });

  it('moves the opportunity to Estimating on quote creation and Proposal on presenting; Won only via conversion', async () => {
    const { env, owner, quoteId, opportunityId } = await setup();
    expect((await ws(env, owner)).opportunities[0].stage).toBe('estimating');
    await present(env, owner, quoteId);
    expect((await ws(env, owner)).opportunities[0].stage).toBe('proposal');
    await expect(run(env, owner, { type: 'opportunity.stage', opportunityId, stage: 'won' })).rejects.toThrow(/converting/);
  });
});

describe('publications and offline approval', () => {
  it('captures idempotently by fingerprint and rejects changed content', async () => {
    const { env, owner, quoteId } = await setup();
    const list = await api(env, owner, 'GET', `/api/proposals?quoteId=${quoteId}`);
    const fp = list.body.current.fingerprint;
    const a = await api(env, owner, 'POST', '/api/proposals', { quoteId, expectedFingerprint: fp, action: 'capture' });
    const b = await api(env, owner, 'POST', '/api/proposals', { quoteId, expectedFingerprint: fp, action: 'capture' });
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.body.publication.id).toBe(a.body.publication.id);
    const rev = (await ws(env, owner)).revision;
    await run(env, owner, { type: 'quote.save', quoteId, patch: { summary: 'changed' } });
    const stale = await api(env, owner, 'POST', '/api/proposals', { quoteId, expectedFingerprint: fp, action: 'present' });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('content_changed');
    // No status change or orphan snapshot was written.
    expect((await ws(env, owner)).quotes[0].status).toBe('open');
    expect((await ws(env, owner)).revision).toBe(rev + 1);
    const after = await api(env, owner, 'GET', `/api/proposals?quoteId=${quoteId}`);
    expect(after.body.publications).toHaveLength(1);
  });

  it('keeps historic snapshots immutable after company, client and catalog edits; stale snapshot cannot approve', async () => {
    const { env, owner, quoteId, clientId } = await setup();
    const { fp, res } = await present(env, owner, quoteId);
    const pubId = res.body.publication.id;
    const before = await api(env, owner, 'GET', `/api/proposals/${pubId}`);
    await run(env, owner, { type: 'company.save', company: { ...(await ws(env, owner)).company, name: 'Renamed TEST Co' } });
    await run(env, owner, { type: 'client.save', client: { id: clientId, name: 'Renamed Client' } });
    const after = await api(env, owner, 'GET', `/api/proposals/${pubId}`);
    expect(after.body.document).toEqual(before.body.document);
    expect(after.body.matchesCurrent).toBe(false);
    const acc = await api(env, owner, 'POST', `/api/proposals/${pubId}/accept`, { expectedFingerprint: fp, approverName: 'Pat', note: 'n', acknowledgeOffline: true });
    expect(acc.status).toBe(409);
    expect(acc.body.error.code).toBe('snapshot_stale');
    expect((await ws(env, owner)).quotes[0].status).toBe('presented');
    const events = await api(env, owner, 'GET', `/api/proposals/${pubId}`);
    expect(events.body.events.filter((e: { kind: string }) => e.kind === 'offline_acceptance')).toHaveLength(0);
  });

  it('records exactly one offline approval, retries safely, and requires acknowledgment', async () => {
    const { env, owner, quoteId } = await setup();
    const { fp, res } = await present(env, owner, quoteId);
    const pubId = res.body.publication.id;
    const noAck = await api(env, owner, 'POST', `/api/proposals/${pubId}/accept`, { expectedFingerprint: fp, approverName: 'Pat', note: 'n' });
    expect(noAck.status).toBe(422);
    const ok = await api(env, owner, 'POST', `/api/proposals/${pubId}/accept`, { expectedFingerprint: fp, approverName: 'Pat', note: 'Phone', acknowledgeOffline: true });
    expect(ok.status).toBe(200);
    const retry = await api(env, owner, 'POST', `/api/proposals/${pubId}/accept`, { expectedFingerprint: fp, approverName: 'Pat', note: 'Phone', acknowledgeOffline: true });
    expect(retry.status).toBe(200);
    expect(retry.body.replayed).toBe(true);
    const detail = await api(env, owner, 'GET', `/api/proposals/${pubId}`);
    expect(detail.body.events.filter((e: { kind: string }) => e.kind === 'offline_acceptance')).toHaveLength(1);
    const q = (await ws(env, owner)).quotes[0];
    expect(q.status).toBe('accepted');
    expect(q.acceptanceSnapshot?.approverName).toBe('Pat');
    expect(q.acceptanceSnapshot?.method).toBe('offline_acceptance');
    const receipt = await api(env, owner, 'GET', `/api/proposals/${pubId}/receipt`);
    expect(receipt.body.statement).toMatch(/No online signature/);
    expect(receipt.body.fingerprint.value).toBe(fp);
    // Accepted quotes are immutable.
    await expect(run(env, owner, { type: 'quote.save', quoteId, patch: { summary: 'x' } })).rejects.toThrow();
  });
});

describe('projects', () => {
  it('converts exactly once, freezes snapshots, and blocks completion with open tasks', async () => {
    const { env, owner, quoteId, clientId, productId } = await setup();
    await accept(env, owner, quoteId);
    const projectId = (await run(env, owner, { type: 'opportunity.win', quoteId })).selectedId!;
    await expect(run(env, owner, { type: 'opportunity.win', quoteId })).rejects.toThrow(/already/);
    // Catalog and client edits do not touch the project snapshot.
    await run(env, owner, { type: 'product.save', product: { id: productId, name: 'Renamed', sku: 'X1', priceCents: 1 } });
    await run(env, owner, { type: 'client.save', client: { id: clientId, name: 'New name' } });
    let p = (await ws(env, owner)).projects[0];
    expect(p.bom[0].name).toBe('TEST Amp');
    expect(p.accepted.client.name).toBe('TEST Client Family');
    expect(p.tasks.map((t) => t.title)).toEqual(['Confirm scope and schedule', 'Order equipment', 'Install and commission', 'Client handover']);
    await expect(run(env, owner, { type: 'project.status', projectId, status: 'complete' })).rejects.toThrow(/Finish 4 remaining/);
    for (const t of p.tasks) await run(env, owner, { type: 'task.toggle', projectId, taskId: t.id });
    await run(env, owner, { type: 'project.status', projectId, status: 'complete' });
    await expect(run(env, owner, { type: 'task.create', projectId, title: 'Late task' })).rejects.toThrow(/Complete/);
    await expect(run(env, owner, { type: 'task.toggle', projectId, taskId: p.tasks[0].id })).rejects.toThrow(/Complete/);
    await run(env, owner, { type: 'project.status', projectId, status: 'in_progress' });
    await run(env, owner, { type: 'task.create', projectId, title: 'Punch list', dueDate: '2026-12-01' });
    p = (await ws(env, owner)).projects[0];
    expect(p.tasks).toHaveLength(5);
    await expect(run(env, owner, { type: 'quote.create', opportunityId: p.opportunityId })).rejects.toThrow(/change order/);
  });

  it('applies change orders once, rejects stale ones, and preserves the original payment obligations', async () => {
    const { env, owner, quoteId } = await setup();
    await accept(env, owner, quoteId);
    const projectId = (await run(env, owner, { type: 'opportunity.win', quoteId })).selectedId!;
    const base = (await ws(env, owner)).projects[0];
    const co1 = (await run(env, owner, { type: 'changeOrder.create', projectId, title: 'Add speaker', reason: 'Client request' })).selectedId!;
    const co2 = (await run(env, owner, { type: 'changeOrder.create', projectId, title: 'Competing change' })).selectedId!;
    const lines = [...base.contractQuote.lines, { id: 'extra', name: 'Extra speaker', quantity: 1, priceCents: 20_000, costCents: 10_000, laborHours: 0 }];
    await run(env, owner, { type: 'changeOrder.save', changeOrderId: co1, patch: { lines } });
    expect((await ws(env, owner)).changeOrders.find((c) => c.id === co1)?.deltaCents).toBe(20_000);
    await expect(run(env, owner, { type: 'changeOrder.apply', changeOrderId: co1 })).rejects.toThrow(/Accepted/);
    await run(env, owner, { type: 'changeOrder.transition', changeOrderId: co1, to: 'presented' });
    await run(env, owner, { type: 'changeOrder.transition', changeOrderId: co1, to: 'accepted' });
    await run(env, owner, { type: 'changeOrder.apply', changeOrderId: co1 });
    await expect(run(env, owner, { type: 'changeOrder.apply', changeOrderId: co1 })).rejects.toThrow(/already applied/);
    const p = (await ws(env, owner)).projects[0];
    expect(p.contractCents).toBe(base.contractCents + 20_000);
    expect(p.baseContractCents).toBe(base.baseContractCents);
    expect(p.paymentSchedule).toEqual(base.paymentSchedule);
    expect(p.changeOrderRevision).toBe(1);
    expect(p.appliedChangeOrderIds).toEqual([co1]);
    expect(p.bom.map((l) => l.id)).toContain('extra');
    // The competing change order was drafted against revision 0.
    await expect(run(env, owner, { type: 'changeOrder.transition', changeOrderId: co2, to: 'presented' })).rejects.toThrow(/earlier contract scope/);
  });
});

describe('templates, versions and snapshot independence', () => {
  it('new versions and templates are independent copies; catalog edits never reprice saved quotes', async () => {
    const { env, owner, quoteId, opportunityId, productId } = await setup();
    const v2 = (await run(env, owner, { type: 'quote.duplicate', quoteId, revisionNote: 'Added rack' })).selectedId!;
    const tpl = (await run(env, owner, { type: 'template.save', quoteId, name: 'TEST Den package' })).selectedId!;
    await run(env, owner, { type: 'product.save', product: { id: productId, name: 'TEST Amp', sku: 'Z', priceCents: 1 } });
    const w = await ws(env, owner);
    const q1 = w.quotes.find((q) => q.id === quoteId)!;
    const q2 = w.quotes.find((q) => q.id === v2)!;
    expect(q2.version).toBe(2);
    expect(q2.parentQuoteId).toBe(quoteId);
    expect(q2.sourceTranscriptId).toBeNull();
    expect(q2.number).not.toBe(q1.number);
    expect(q1.lines[0].priceCents).toBe(100_000);
    expect(q2.lines[0].priceCents).toBe(100_000);
    const fromTpl = (await run(env, owner, { type: 'quote.createFromTemplate', opportunityId, templateId: tpl })).selectedId!;
    const q3 = (await ws(env, owner)).quotes.find((q) => q.id === fromTpl)!;
    expect(q3.lines[0].id).not.toBe('l1');
    expect(q3.lines[0].priceCents).toBe(100_000);
    expect(q3.acceptanceSnapshot).toBeNull();
    expect(w.templates[0].content).not.toHaveProperty('opportunityId');
  });
});

describe('concurrency, idempotency and isolation', () => {
  it('rejects stale aggregate edits but not unrelated ones', async () => {
    const { env, owner, quoteId } = await setup();
    const rev = (await ws(env, owner)).revision;
    await run(env, owner, { type: 'quote.save', quoteId, patch: { summary: 'Agent edit' } }, { revision: rev });
    await expect(run(env, owner, { type: 'quote.save', quoteId, patch: { summary: 'Stale tab' } }, { revision: rev })).rejects.toThrow(/changed since/);
    // Unrelated record with the same stale revision is fine.
    expect((await run(env, owner, { type: 'client.save', client: { name: 'Another TEST client' } }, { revision: rev })).selectedId).toBeTruthy();
  });

  it('replays identical requestIds and conflicts on different arguments', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const a = await run(env, owner, { type: 'client.save', client: { name: 'Idem TEST' } }, { requestId: 'req-12345678' });
    const b = await run(env, owner, { type: 'client.save', client: { name: 'Idem TEST' } }, { requestId: 'req-12345678', revision: 0 });
    expect(b.replayed).toBe(true);
    expect(b.selectedId).toBe(a.selectedId);
    expect((await ws(env, owner)).clients).toHaveLength(1);
    await expect(run(env, owner, { type: 'client.save', client: { name: 'Different' } }, { requestId: 'req-12345678' })).rejects.toThrow(/different operation/);
  });

  it('isolates tenants: IDs from another workspace are not found', async () => {
    const { env, owner, quoteId, clientId } = await setup();
    const other = await makeOwner(env, 'Other Owner');
    await expect(run(env, other, { type: 'quote.save', quoteId, patch: { summary: 'x' } })).rejects.toThrow(/not found/);
    await expect(run(env, other, { type: 'opportunity.create', clientId, name: 'Hijack' })).rejects.toThrow(/not found/);
    const pubs = await api(env, other, 'GET', `/api/proposals?quoteId=${quoteId}`);
    expect(pubs.status).toBe(404);
    expect((await ws(env, other)).quotes).toHaveLength(0);
    const search = await api(env, other, 'GET', '/api/search?q=TEST');
    expect(JSON.stringify(search.body)).not.toContain(quoteId);
  });

  it('validates linked records, dates and limits server-side', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    await expect(run(env, owner, { type: 'opportunity.create', clientId: 'cl_missing', name: 'X' })).rejects.toThrow(/not found/);
    const clientId = (await run(env, owner, { type: 'client.save', client: { name: 'C' } })).selectedId!;
    expect(() => workspaceCommandSchema.parse({ type: 'opportunity.create', clientId, name: 'X', targetDate: '2026-02-30' })).toThrow();
    const bad = await api(env, owner, 'POST', '/api/workspace', { command: { type: 'client.save', client: { name: 'x'.repeat(181) } }, revision: 1 });
    expect(bad.status).toBe(422);
    const wrongType = await api(env, owner, 'POST', '/api/workspace', 'client', { 'content-type': 'text/plain' });
    expect(wrongType.status).toBe(415);
  });

  it('prevents changing the client after a proposal is presented', async () => {
    const { env, owner, quoteId, opportunityId } = await setup();
    const other = (await run(env, owner, { type: 'client.save', client: { name: 'Other TEST client' } })).selectedId!;
    await present(env, owner, quoteId);
    await expect(run(env, owner, { type: 'opportunity.update', opportunityId, clientId: other })).rejects.toThrow(/cannot change/);
  });

  it('exports the workspace including the full catalog and no secrets', async () => {
    const { env, owner } = await setup();
    const res = await api(env, owner, 'GET', '/api/export/workspace');
    expect(res.status).toBe(200);
    expect(res.body.counts.catalog).toBe(1);
    expect(res.headers.get('content-disposition')).toMatch(/fieldline-.*-export-/);
    expect(JSON.stringify(res.body)).not.toMatch(/password|token_hash|flk_/);
  });

  it('agent-scoped tokens cannot use owner endpoints', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const res = await appRequest(env, '/api/workspace', { headers: { authorization: `Bearer ${owner.agentToken}` } });
    expect(res.status).toBe(403);
    void executeCommand;
  });
});
