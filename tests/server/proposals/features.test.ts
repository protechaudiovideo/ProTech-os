// Feature → test map for Proposals (Fieldline): tests for the features in docs/features/fieldline.md that
// Fieldline's own suite (this folder) and tests/server/proposals-module.test.ts did not assert yet.
// Two kinds of test live here: Fieldline-level tests on its Hono app with the helpers in ./helpers (each
// test owner is its own tenant), and ProTech OS-level tests through the real Express app and sign-in
// (tests/server/helpers), for the features ProTech OS changed. No test calls Stripe, an AI provider,
// QuickBooks or any other outside host.
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { LIMITS, QUOTE_DEFAULTS } from '@shared/proposals/constants';
import { compareDocuments } from '@shared/proposals/document';
import { quoteLineSchema } from '@shared/proposals/schemas';
import { getPool } from '../../../server/db';
import { setProposalsContext } from '../../../server/proposals';
import { TABLES } from '../../../server/proposals/db';
import { createLogger } from '../../../server/proposals/log';
import { staticApp } from '../../../server/static';
import { bookedValue, pipeline, presentedAwaiting, quoteTotal, upcomingTasks } from '../../../client/src/pages/proposals/lib/metrics';
import { app as protechApp, createUser, loggedIn, resetDb } from '../helpers';
import { FAKE_TEST_KEYS, FakeStripe } from './payments-fake-stripe';
import { addProduct, api, makeEnv, makeOwner, run, scaffoldQuote, ws, type TestEnv, type TestOwner } from './helpers';

// ---------------------------------------------------------------------------------------------------------
// Shared steps
// ---------------------------------------------------------------------------------------------------------

/** A workspace command over HTTP at the latest revision (so validation errors come back as statuses). */
async function command(env: TestEnv, owner: TestOwner, cmd: object) {
  const revision = (await ws(env, owner)).revision;
  return api(env, owner, 'POST', '/api/workspace', { command: cmd, revision });
}

async function withLine(env: TestEnv, owner: TestOwner, name = 'TEST Residence AV') {
  const productId = await addProduct(env, owner, { name: 'TEST Amp', priceCents: 100_000, costCents: 60_000, laborHours: 2 });
  const ids = await scaffoldQuote(env, owner, name);
  await run(env, owner, {
    type: 'quote.save',
    quoteId: ids.quoteId,
    patch: { lines: [{ id: 'l1', productId, name: 'TEST Amp', quantity: 1, priceCents: 100_000, costCents: 60_000, laborHours: 2, location: 'Den' }] },
  });
  return { productId, ...ids };
}

async function present(env: TestEnv, owner: TestOwner, quoteId: string, action: 'present' | 'capture' = 'present') {
  const list = await api(env, owner, 'GET', `/api/proposals?quoteId=${quoteId}`);
  const fp = list.body.current.fingerprint as string;
  const res = await api(env, owner, 'POST', '/api/proposals', { quoteId, expectedFingerprint: fp, action });
  return { fp, res, pubId: res.body?.publication?.id as string };
}

async function acceptAndWin(env: TestEnv, owner: TestOwner, quoteId: string) {
  const { fp, pubId } = await present(env, owner, quoteId);
  const acc = await api(env, owner, 'POST', `/api/proposals/${pubId}/accept`, { expectedFingerprint: fp, approverName: 'Pat Example', note: 'TEST approval by phone', acknowledgeOffline: true });
  expect(acc.status).toBe(200);
  return (await run(env, owner, { type: 'opportunity.win', quoteId })).selectedId!;
}

// ---------------------------------------------------------------------------------------------------------
// Workspace engine
// ---------------------------------------------------------------------------------------------------------

describe('workspace engine', () => {
  it('FLD-009: the snapshot has every part the screens read, and a command returns its outcome with the new snapshot', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const before = await api(env, owner, 'GET', '/api/workspace');
    expect(before.status).toBe(200);
    for (const key of ['revision', 'company', 'clients', 'opportunities', 'quotes', 'templates', 'projects', 'changeOrders', 'activity', 'catalogCount', 'today', 'timeZone']) {
      expect(before.body).toHaveProperty(key);
    }
    expect(before.body.today).toBe('2026-11-18'); // business "today" from the fixed clock in America/New_York
    const saved = await api(env, owner, 'POST', '/api/workspace', { command: { type: 'client.save', client: { name: 'Snapshot TEST client' } }, revision: before.body.revision });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ revision: before.body.revision + 1, replayed: false });
    expect(saved.body.workspace.clients.map((c: { id: string }) => c.id)).toEqual([saved.body.selectedId]);
    const unknown = await api(env, owner, 'POST', '/api/workspace', { command: { type: 'client.delete', clientId: saved.body.selectedId }, revision: saved.body.revision });
    expect(unknown.status).toBe(422); // only the listed commands exist; clients have no delete
  });

  it('FLD-012: writes are serialized: concurrent conversions make one project, concurrent inserts lose no revision', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const { quoteId } = await withLine(env, owner);
    const { fp, pubId } = await present(env, owner, quoteId);
    await api(env, owner, 'POST', `/api/proposals/${pubId}/accept`, { expectedFingerprint: fp, approverName: 'Pat', note: 'Phone', acknowledgeOffline: true });
    const wins = await Promise.allSettled([run(env, owner, { type: 'opportunity.win', quoteId }), run(env, owner, { type: 'opportunity.win', quoteId })]);
    expect(wins.filter((w) => w.status === 'fulfilled')).toHaveLength(1);
    expect(String((wins.find((w) => w.status === 'rejected') as PromiseRejectedResult).reason)).toMatch(/already/);
    expect((await ws(env, owner)).projects).toHaveLength(1);

    const rev = (await ws(env, owner)).revision;
    await Promise.all([1, 2, 3, 4, 5].map((n) => run(env, owner, { type: 'client.save', client: { name: `Parallel TEST ${n}` } }, { revision: rev })));
    const after = await ws(env, owner);
    expect(after.revision).toBe(rev + 5);
    expect(after.clients.filter((c) => c.name.startsWith('Parallel TEST'))).toHaveLength(5);
  });

  it('FLD-013: writes add short activity lines, newest first, and only the last 100 are kept', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const { opportunityId, quoteId } = await scaffoldQuote(env, owner, 'Activity TEST job');
    const a = (await ws(env, owner)).activity;
    expect(a.map((x) => x.kind)).toEqual(['quote.created', 'opportunity.created', 'client.created']);
    expect(a[0]).toMatchObject({ text: expect.stringMatching(/^Drafted Q-1001 v1 for Activity TEST job$/), refType: 'quote', refId: quoteId });
    expect(a[1]).toMatchObject({ refType: 'opportunity', refId: opportunityId });
    await env.ctx.db
      .prepare("INSERT INTO activity (tenant_id, at, kind, text) SELECT ?::text, ?::text, 'bulk.test', 'Bulk line ' || g FROM generate_series(1, 120) g")
      .run(owner.tenantId, env.clock.now().toISOString());
    await run(env, owner, { type: 'client.save', client: { name: 'Last TEST client' } });
    const rows = (await env.ctx.db.prepare('SELECT COUNT(*) AS n FROM activity WHERE tenant_id = ?').get(owner.tenantId)) as { n: number };
    expect(rows.n).toBe(LIMITS.activity);
    const w = await ws(env, owner);
    expect(w.activity).toHaveLength(100);
    expect(w.activity[0]).toMatchObject({ kind: 'client.created', text: 'Added client Last TEST client' });
  });

  it('FLD-014: record caps (clients, lines, adjustments, milestones, plans, tasks, snapshots)', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const now = env.clock.now().toISOString();
    const { quoteId } = await withLine(env, owner);
    const line = (i: number) => ({ id: `cap${i}`, name: `Line ${i}`, quantity: 1, priceCents: 100 });
    expect((await command(env, owner, { type: 'quote.save', quoteId, patch: { lines: Array.from({ length: 200 }, (_, i) => line(i)) } })).status).toBe(200);
    expect((await command(env, owner, { type: 'quote.save', quoteId, patch: { lines: Array.from({ length: 201 }, (_, i) => line(i)) } })).status).toBe(422);
    const adj = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, label: `Fee ${i}`, amountCents: 100 }));
    expect((await command(env, owner, { type: 'quote.save', quoteId, patch: { adjustments: adj(50) } })).status).toBe(200);
    expect((await command(env, owner, { type: 'quote.save', quoteId, patch: { adjustments: adj(51) } })).status).toBe(422);
    const ms = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, label: `Milestone ${i}`, basisPoints: i === n - 1 ? 10_000 - Math.floor(10_000 / n) * (n - 1) : Math.floor(10_000 / n) }));
    expect((await command(env, owner, { type: 'quote.save', quoteId, patch: { paymentSchedule: ms(24) } })).status).toBe(200);
    expect((await command(env, owner, { type: 'quote.save', quoteId, patch: { paymentSchedule: ms(25) } })).status).toBe(422);
    const plans = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `Plan ${i}`, monthlyCents: 1_000 }));
    expect((await command(env, owner, { type: 'quote.save', quoteId, patch: { supportPlans: plans(8) } })).status).toBe(200);
    expect((await command(env, owner, { type: 'quote.save', quoteId, patch: { supportPlans: plans(9) } })).status).toBe(422);

    // 50 fixed snapshots per proposal (49 stored copies of older documents, then one real capture).
    const live = (await api(env, owner, 'GET', `/api/proposals?quoteId=${quoteId}`)).body.current;
    await env.ctx.db
      .prepare("INSERT INTO publications (id, tenant_id, quote_id, quote_number, quote_version, fingerprint, document, created_at) SELECT 'pubcap_' || ?::text || '_' || g, ?::text, ?::text, 'Q-1001', 1, 'fp-' || g, ?::text, ?::text FROM generate_series(1, 49) g")
      .run(owner.tenantId, owner.tenantId, quoteId, JSON.stringify(live.document), now);
    expect((await present(env, owner, quoteId, 'capture')).res.status).toBe(201);
    await run(env, owner, { type: 'quote.save', quoteId, patch: { summary: 'One more change' } });
    const capped = await present(env, owner, quoteId, 'capture');
    expect(capped.res.status).toBe(422);
    expect(capped.res.body.error.message).toMatch(/already has 50 fixed snapshots/);

    // 200 tasks per project.
    const other = await withLine(env, owner, 'TEST Tasks job');
    const projectId = await acceptAndWin(env, owner, other.quoteId);
    await env.ctx.db
      .prepare("INSERT INTO tasks (id, tenant_id, project_id, title, position, created_at) SELECT 'tkcap_' || ?::text || '_' || g, ?::text, ?::text, 'Bulk task ' || g, 10 + g, ?::text FROM generate_series(1, 196) g")
      .run(owner.tenantId, owner.tenantId, projectId, now);
    await expect(run(env, owner, { type: 'task.create', projectId, title: 'Task 201' })).rejects.toThrow(/at most 200 tasks/);

    // 1,000 clients per workspace.
    await env.ctx.db
      .prepare("INSERT INTO clients (id, tenant_id, name, rev, created_at, updated_at) SELECT 'clcap_' || ?::text || '_' || g, ?::text, 'Bulk client ' || g, 1, ?::text, ?::text FROM generate_series(1, 1000 - (SELECT COUNT(*)::int FROM clients WHERE tenant_id = ?)) g")
      .run(owner.tenantId, owner.tenantId, now, now, owner.tenantId);
    await expect(run(env, owner, { type: 'client.save', client: { name: 'Client 1001' } })).rejects.toThrow(/limit of 1000 clients/);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Opportunities and proposals
// ---------------------------------------------------------------------------------------------------------

describe('opportunities and proposals', () => {
  it('FLD-017: Lost must be reopened before new work; Won cannot move back', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const { opportunityId, quoteId } = await withLine(env, owner);
    await run(env, owner, { type: 'opportunity.stage', opportunityId, stage: 'lost' });
    await expect(run(env, owner, { type: 'quote.create', opportunityId })).rejects.toThrow(/Lost\. Reopen it/);
    await expect(run(env, owner, { type: 'quote.save', quoteId, patch: { summary: 'x' } })).rejects.toThrow(/Lost/);
    expect((await present(env, owner, quoteId)).res.status).toBe(409);
    await run(env, owner, { type: 'opportunity.stage', opportunityId, stage: 'discovery' });
    expect((await ws(env, owner)).activity[0].text).toMatch(/^Reopened .* to Discovery$/);
    await acceptAndWin(env, owner, quoteId);
    expect((await ws(env, owner)).opportunities[0].stage).toBe('won');
    await expect(run(env, owner, { type: 'opportunity.stage', opportunityId, stage: 'proposal' })).rejects.toThrow(/cannot move back/);
  });

  it('FLD-019/FLD-020: a new proposal starts from Fieldline’s defaults (no library entries) and is numbered from 1001 with a version per opportunity', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const { opportunityId, quoteId } = await scaffoldQuote(env, owner);
    const q = (await ws(env, owner)).quotes.find((x) => x.id === quoteId)!;
    expect(q).toMatchObject({
      number: 'Q-1001',
      version: 1,
      status: 'open',
      expiresOn: '2026-12-18', // 30 days after the business "today"
      laborRateCents: 12_500,
      laborCostCents: 6_500,
      laborRateName: '',
      discountBps: 0,
      taxBps: 0,
      laborTaxBps: 0,
      scope: QUOTE_DEFAULTS.scope,
      terms: QUOTE_DEFAULTS.terms,
      presentation: QUOTE_DEFAULTS.presentation,
      supportPlans: [],
    });
    expect(q.paymentSchedule.map((m) => [m.id, m.label, m.basisPoints, m.due])).toEqual([
      ['deposit', 'Deposit', 5_000, 'Due on acceptance'],
      ['installation', 'Installation', 4_000, 'First install day (equipment installed on site)'],
      ['final', 'Final', 1_000, 'Substantial completion'],
    ]);
    const second = (await run(env, owner, { type: 'quote.create', opportunityId })).selectedId!;
    expect((await ws(env, owner)).quotes.find((x) => x.id === second)).toMatchObject({ number: 'Q-1002', version: 2, parentQuoteId: null });
  });

  it('FLD-023: lines may only point at products in this workspace’s catalog', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const other = await makeOwner(env);
    const foreign = await addProduct(env, other);
    const { quoteId } = await scaffoldQuote(env, owner);
    for (const productId of ['pr_missing', foreign]) {
      const r = await command(env, owner, { type: 'quote.save', quoteId, patch: { lines: [{ id: 'x1', productId, name: 'Ghost', quantity: 1, priceCents: 100 }] } });
      expect(r.status).toBe(422);
      expect(r.body.error.message).toMatch(/was not found in your catalog/);
    }
  });

  it('FLD-024: line quantity takes up to 4 decimals and install hours up to 3', () => {
    const ok = (o: object) => quoteLineSchema.safeParse({ id: 'l1', name: 'Cable', ...o }).success;
    expect(ok({ quantity: 1.2345 })).toBe(true);
    expect(ok({ quantity: 1.23456 })).toBe(false);
    expect(ok({ quantity: 0.001 })).toBe(false);
    expect(ok({ quantity: 10_001 })).toBe(false);
    expect(ok({ quantity: 1, laborHours: 1.125 })).toBe(true);
    expect(ok({ quantity: 1, laborHours: 1.1255 })).toBe(false);
    expect(ok({ quantity: 1, imageUrl: 'javascript:alert(1)' })).toBe(false);
    const full = quoteLineSchema.parse({ id: 'l1', name: 'Cable', quantity: 2, location: 'Den', system: 'Audio', phase: 'Trim', category: 'Wire', optionGroup: 'g1', laborType: 'Install', laborRateCents: 15_000, laborCostCents: 7_000, manufacturer: 'Acme', model: 'C-1' });
    expect(full).toMatchObject({ taxable: true, optional: false, selected: true, kind: 'equipment', laborRateCents: 15_000, laborCostCents: 7_000 });
  });

  it('FLD-027: text sections, presentation and cover image reach the customer document', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const { quoteId } = await withLine(env, owner);
    const text = { summary: 'TEST summary', scope: 'TEST scope', terms: 'TEST terms', assumptions: 'TEST assumptions', exclusions: 'TEST exclusions', serviceTerms: 'TEST service terms', revisionNote: 'TEST revision note' };
    await run(env, owner, { type: 'quote.save', quoteId, patch: { ...text, coverImageUrl: 'https://images.example.test/cover.jpg', presentation: { groupBy: 'system', showItemPrices: false, showLaborHours: false } } });
    const doc = (await api(env, owner, 'GET', `/api/proposals?quoteId=${quoteId}`)).body.current.document;
    expect(doc).toMatchObject({ summary: 'TEST summary', scope: 'TEST scope', paymentTerms: 'TEST terms', assumptions: 'TEST assumptions', exclusions: 'TEST exclusions', serviceTerms: 'TEST service terms' });
    expect(doc.proposal).toMatchObject({ revisionNote: 'TEST revision note', coverImageUrl: 'https://images.example.test/cover.jpg' });
    expect(doc.presentation).toEqual({ ...QUOTE_DEFAULTS.presentation, groupBy: 'system' });
    expect(doc.groups.map((g: { label: string }) => g.label)).toEqual(['General']); // the line has no system
    expect(doc.groups[0].items[0]).not.toHaveProperty('unitPriceCents');
    expect(doc).not.toHaveProperty('laborHours');
  });

  it('FLD-029: service plans show separately and never change the total, tax or milestones', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const { quoteId } = await withLine(env, owner);
    await run(env, owner, { type: 'quote.save', quoteId, patch: { taxBps: 600 } });
    const before = (await api(env, owner, 'GET', `/api/proposals?quoteId=${quoteId}`)).body.current.document;
    await run(env, owner, {
      type: 'quote.save',
      quoteId,
      patch: { supportPlans: [{ id: 'sp1', name: 'Priority', monthlyCents: 9_900, annualCents: 99_000, selected: true }, { id: 'sp2', name: 'Essentials', monthlyCents: 4_900, selected: false }] },
    });
    const after = (await api(env, owner, 'GET', `/api/proposals?quoteId=${quoteId}`)).body.current.document;
    expect(after.totals).toEqual(before.totals);
    expect(after.paymentSchedule).toEqual(before.paymentSchedule);
    expect(after.supportMonthlySelectedCents).toBe(9_900);
    expect(after.supportPlans).toEqual([
      { name: 'Priority', description: '', monthlyCents: 9_900, annualCents: 99_000, selected: true, terms: '' },
      { name: 'Essentials', description: '', monthlyCents: 4_900, selected: false, terms: '' },
    ]);
  });

  it('FLD-031: Declined only from Presented; a proposal cannot be reopened once its opportunity is Lost', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const { quoteId, opportunityId } = await withLine(env, owner);
    await expect(run(env, owner, { type: 'quote.transition', quoteId, to: 'declined' })).rejects.toThrow(/Only a Presented proposal can be marked Declined/);
    await present(env, owner, quoteId);
    await run(env, owner, { type: 'opportunity.stage', opportunityId, stage: 'lost' });
    await expect(run(env, owner, { type: 'quote.transition', quoteId, to: 'open' })).rejects.toThrow(/Lost\. Reopen it before reopening this proposal/);
  });

  it('FLD-032: expiry follows the business time zone; an expired Presented proposal cannot be approved', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const { quoteId } = await withLine(env, owner);
    const { fp, pubId } = await present(env, owner, quoteId); // expires 2026-12-18
    env.clock.t = new Date('2026-12-19T03:30:00.000Z'); // 22:30 on 12-18 in New York
    expect((await ws(env, owner)).today).toBe('2026-12-18');
    expect((await api(env, owner, 'GET', `/api/proposals/${pubId}`)).body.canAccept).toBe(true);
    env.clock.t = new Date('2026-12-19T06:00:00.000Z'); // 01:00 on 12-19 in New York
    expect((await api(env, owner, 'GET', `/api/proposals/${pubId}`)).body.canAccept).toBe(false);
    const acc = await api(env, owner, 'POST', `/api/proposals/${pubId}/accept`, { expectedFingerprint: fp, approverName: 'Pat', note: 'Phone', acknowledgeOffline: true });
    expect(acc.status).toBe(422);
    expect(acc.body.error.message).toMatch(/expired on 2026-12-18/);
    expect((await ws(env, owner)).quotes[0].status).toBe('presented');
  });

  it('FLD-039: snapshot history lists every fixed copy, and comparison names the changed sections and total difference', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const { quoteId } = await withLine(env, owner);
    const first = await present(env, owner, quoteId, 'capture');
    await run(env, owner, { type: 'quote.save', quoteId, patch: { summary: 'Added a second zone', discountBps: 1_000 } });
    const second = await present(env, owner, quoteId, 'capture');
    const list = (await api(env, owner, 'GET', `/api/proposals?quoteId=${quoteId}`)).body;
    expect(list.publications.map((p: { id: string }) => p.id).sort()).toEqual([first.pubId, second.pubId].sort());
    expect(list.limit).toBe(50);
    const a = (await api(env, owner, 'GET', `/api/proposals/${first.pubId}`)).body;
    const b = (await api(env, owner, 'GET', `/api/proposals/${second.pubId}`)).body;
    expect(a.matchesCurrent).toBe(false);
    expect(b.matchesCurrent).toBe(true);
    const diff = compareDocuments(a.document, b.document);
    expect(diff.changed).toEqual(expect.arrayContaining(['summary', 'totals']));
    expect(diff.changed).not.toContain('scope');
    expect(diff.totalDeltaCents).toBe(b.document.totals.totalCents - a.document.totals.totalCents);
    expect(diff.totalDeltaCents).toBeLessThan(0);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------------------------------------

describe('catalog', () => {
  it('FLD-046: search pages 60 at a time (at most 200), filters by category and pricing status, and matches products by normalized manufacturer + SKU', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const rows = Array.from({ length: 130 }, (_, i) => ({ name: `Item ${String(i).padStart(3, '0')}`, sku: `SKU-${i}`, manufacturer: 'Acme', category: i < 100 ? 'Audio' : 'Video', ...(i % 10 === 0 ? {} : { priceCents: 1_000 + i }) }));
    expect((await api(env, owner, 'POST', '/api/catalog', { products: rows.slice(0, 100) })).status).toBe(200);
    expect((await api(env, owner, 'POST', '/api/catalog', { products: rows.slice(100) })).status).toBe(200);
    const page1 = (await api(env, owner, 'GET', '/api/catalog')).body;
    expect(page1).toMatchObject({ total: 130, offset: 0, limit: 60, categories: ['Audio', 'Video'] });
    expect(page1.products).toHaveLength(60);
    expect((await api(env, owner, 'GET', '/api/catalog?offset=120')).body.products).toHaveLength(10);
    const big = (await api(env, owner, 'GET', '/api/catalog?limit=500')).body;
    expect(big.limit).toBe(200);
    expect(big.products).toHaveLength(130);
    expect((await api(env, owner, 'GET', '/api/catalog?category=Video')).body.total).toBe(30);
    expect((await api(env, owner, 'GET', '/api/catalog?pricing=needs_price')).body.total).toBe(13);
    expect((await api(env, owner, 'GET', '/api/catalog?pricing=verified&category=Video')).body.total).toBe(27);
    // Same manufacturer + SKU after normalizing case and spaces is the same product.
    const matchInput = { name: 'Item renamed', sku: ' sku-5 ', manufacturer: '  ACME ', priceCents: 5_555 };
    const protectedMatch = await api(env, owner, 'POST', '/api/catalog', { products: [matchInput] });
    expect(protectedMatch.body).toMatchObject({ added: 0, updated: 0, skipped: 1 });
    // Updating verified pricing requires the catalog's reviewed match and version.
    const preview = await api(env, owner, 'POST', '/api/catalog', { products: [matchInput], preview: true, updatePrices: true });
    const match = preview.body.preview[0].match;
    expect(match.name).toBe('Item 005');
    const again = await api(env, owner, 'POST', '/api/catalog', {
      updatePrices: true, products: [{ ...matchInput, id: match.id, expectedUpdatedAt: match.updatedAt }],
    });
    expect(again.body).toMatchObject({ added: 0, updated: 1 });
    expect((await api(env, owner, 'GET', '/api/catalog')).body.total).toBe(130);
  });

  // Was a port bug (fixed): server/proposals/services/catalog.ts:144 recognises a duplicate only by SQLite's
  // "UNIQUE constraint failed: products" message. On Postgres the unique index products_identity raises
  // "duplicate key value violates unique constraint", so editing a product to another product's manufacturer
  // + SKU is a 500 internal_error instead of a 409 duplicate_product. Fix: also match Postgres error code
  // 23505 on products_identity (e.g. `(e as { code?: string }).code === '23505'`).
  it('FLD-046: editing a product to another product’s manufacturer + SKU is refused as a duplicate (409)', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    await addProduct(env, owner, { name: 'Amp one', sku: 'AMP-1', manufacturer: 'Sonos' });
    const b = await addProduct(env, owner, { name: 'Amp two', sku: 'AMP-2', manufacturer: 'Sonos' });
    const r = await command(env, owner, { type: 'product.save', product: { id: b, name: 'Amp two', sku: 'amp-1', manufacturer: 'Sonos', priceCents: 1, pricingStatus: 'verified' } });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('duplicate_product');
  });
});

// ---------------------------------------------------------------------------------------------------------
// Payments (fake Stripe)
// ---------------------------------------------------------------------------------------------------------

describe('payments', () => {
  // Was a port bug (fixed): server/proposals/services/payments/service.ts:521 sends Stripe a return_url of
  // `${baseUrl}/payments?...`, Fieldline's own page. In ProTech OS that page is /proposals/payments, so a
  // payment method that needs a redirect would land on a page ProTech OS does not have. Fix: build the URL as
  // `${baseUrl}/proposals/payments?request=...&session_id={CHECKOUT_SESSION_ID}`.
  it('FLD-062: the checkout return address is the Proposals payments page', async () => {
    const fake = new FakeStripe();
    const env = await makeEnv({ env: FAKE_TEST_KEYS, providers: { stripeFetch: fake.fetch } });
    const owner = await makeOwner(env);
    const productId = await addProduct(env, owner, { priceCents: 100_000, costCents: 1_000, laborHours: 0 });
    const { quoteId } = await scaffoldQuote(env, owner);
    await run(env, owner, { type: 'quote.save', quoteId, patch: { lines: [{ id: 'l1', productId, name: 'TEST Equipment', quantity: 1, priceCents: 100_000, costCents: 1_000, laborHours: 0 }] } });
    const projectId = await acceptAndWin(env, owner, quoteId);
    const req = (await api(env, owner, 'POST', '/api/payments', { projectId, milestone: 'deposit' })).body.request;
    expect((await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {})).status).toBe(200);
    const returnUrl = new URL(fake.createCalls()[0]!.body.get('return_url')!.replace('{CHECKOUT_SESSION_ID}', 'x'));
    expect(returnUrl.pathname).toBe('/proposals/payments');
  });
});

// ---------------------------------------------------------------------------------------------------------
// Dashboard and search
// ---------------------------------------------------------------------------------------------------------

describe('dashboard and search', () => {
  it('FLD-071: the dashboard figures come from saved data (pipeline, presented, booked, upcoming tasks)', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const a = await withLine(env, owner, 'TEST Pipeline A');
    await run(env, owner, { type: 'opportunity.update', opportunityId: a.opportunityId, budgetCents: 1_000_000 });
    await present(env, owner, a.quoteId);
    const clientId = (await ws(env, owner)).clients[0].id;
    const held = (await run(env, owner, { type: 'opportunity.create', clientId, name: 'TEST On hold', budgetCents: 500_000 })).selectedId!;
    await run(env, owner, { type: 'opportunity.stage', opportunityId: held, stage: 'on_hold' });
    const b = await withLine(env, owner, 'TEST Booked job');
    const projectId = await acceptAndWin(env, owner, b.quoteId);
    await run(env, owner, { type: 'task.create', projectId, title: 'Overdue TEST task', dueDate: '2026-11-01' });
    await run(env, owner, { type: 'task.create', projectId, title: 'Later TEST task', dueDate: '2026-12-01' });

    const w = await ws(env, owner);
    const p = pipeline(w);
    expect(p.activeCount).toBe(1); // A is at Proposal; Won and On hold are not active
    expect(p.activeBudgetCents).toBe(1_000_000);
    expect(p.byStage.on_hold).toEqual({ count: 1, budgetCents: 500_000 });
    expect(p.byStage.won.count).toBe(1);
    const presented = presentedAwaiting(w);
    expect(presented.count).toBe(1);
    expect(presented.valueCents).toBe(quoteTotal(w.quotes.find((q) => q.id === a.quoteId)!));
    expect(bookedValue(w)).toBe(w.projects[0].contractCents);
    expect(bookedValue(w)).toBe(125_000);
    const tasks = upcomingTasks(w);
    expect(tasks.slice(0, 2).map((t) => [t.task.title, t.overdue])).toEqual([
      ['Overdue TEST task', true],
      ['Later TEST task', false],
    ]);
    expect(tasks).toHaveLength(6); // four default tasks follow, undated
  });

  it('FLD-072: global search groups proposals, projects, clients, opportunities and catalog products, capped at 30', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    for (let i = 1; i <= 9; i++) {
      const clientId = (await run(env, owner, { type: 'client.save', client: { name: `Zebra Family ${i}` } })).selectedId!;
      const opportunityId = (await run(env, owner, { type: 'opportunity.create', clientId, name: `Zebra job ${i}` })).selectedId!;
      await run(env, owner, { type: 'quote.create', opportunityId });
      if (i === 1) await run(env, owner, { type: 'quote.create', opportunityId });
    }
    await api(env, owner, 'POST', '/api/catalog', { products: Array.from({ length: 9 }, (_, i) => ({ name: `Zebra amp ${i}`, sku: `ZB-${i}`, priceCents: 100 })) });
    const res = await api(env, owner, 'GET', '/api/search?q=zebra');
    expect(res.status).toBe(200);
    const groups = res.body.groups as Array<{ type: string; items: Array<{ href: string }> }>;
    expect(groups.map((g) => g.type)).toEqual(['proposals', 'clients', 'opportunities', 'products']);
    expect(groups.map((g) => g.items.length)).toEqual([10, 8, 8, 4]);
    expect(groups.flatMap((g) => g.items)).toHaveLength(30);
    expect(groups[0].items[0].href).toMatch(/^\/quotes\/qt_/);
    expect(groups[1].items[0].href).toMatch(/^\/clients\?focus=cl_/);
    expect((await api(env, owner, 'GET', '/api/search?q=')).body).toEqual({ query: '', groups: [] });
    expect((await api(env, null, 'GET', '/api/search?q=zebra')).status).toBe(401);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------------------------------------

describe('operations', () => {
  it('FLD-079 (changed: ProTech OS migrations 0006/0007): the proposals schema holds every Fieldline table', async () => {
    const { rows } = await getPool().query<{ table_name: string }>("select table_name from information_schema.tables where table_schema = 'proposals'");
    const have = new Set(rows.map((r) => r.table_name));
    expect(TABLES.filter((t) => !have.has(t))).toEqual([]);
    const applied = await getPool().query<{ n: string }>('select count(*) as n from drizzle.__drizzle_migrations');
    const { readFileSync } = await import('node:fs');
    const journal = JSON.parse(readFileSync('migrations/meta/_journal.json', 'utf8')) as { entries: Array<{ tag: string }> };
    expect(journal.entries.map((e) => e.tag)).toEqual(expect.arrayContaining(['0006_proposals', '0007_proposals_library']));
    expect(Number(applied.rows[0]!.n)).toBe(journal.entries.length);
  });

  it('FLD-081: logs are JSON lines with secrets, tokens and transcript text redacted', () => {
    const lines: string[] = [];
    const log = createLogger('info', (l) => lines.push(l));
    log.debug('hidden.event', { a: 1 });
    log.info('agent.tool', {
      tool: 'proposals_workspace',
      token: 'pt_secret_value',
      nested: { apiKey: 'sk_test_123', authorization: 'Bearer abc', clientSecret: 'cs_x', transcript: 'Customer said the gate code is 1234' },
      long: 'x'.repeat(600),
    });
    expect(lines).toHaveLength(1);
    const row = JSON.parse(lines[0]!);
    expect(row).toMatchObject({ level: 'info', event: 'agent.tool', tool: 'proposals_workspace', token: '[redacted]' });
    expect(row.nested).toEqual({ apiKey: '[redacted]', authorization: '[redacted]', clientSecret: '[redacted]', transcript: '[redacted]' });
    expect(row.long).toMatch(/…\[600 chars\]$/);
    expect(lines[0]).not.toMatch(/pt_secret_value|sk_test_123|gate code/);
  });
});

// ---------------------------------------------------------------------------------------------------------
// ProTech OS: what changed around Fieldline (sign-in, roles, headers, bot tokens, MCP, QuickBooks)
// ---------------------------------------------------------------------------------------------------------

describe('inside ProTech OS', () => {
  beforeEach(async () => {
    await resetDb();
    setProposalsContext(undefined); // the cached tenant row was truncated
  });

  async function quoteWithSnapshot(pm: Awaited<ReturnType<typeof loggedIn>>) {
    const send = async (cmd: object) => {
      const revision = (await pm.get('/api/proposals/workspace')).body.revision;
      const r = await pm.post('/api/proposals/workspace').send({ command: cmd, revision });
      expect(r.status).toBe(200);
      return r.body.selectedId as string;
    };
    const clientId = await send({ type: 'client.save', client: { name: 'Snapshot Family' } });
    const opportunityId = await send({ type: 'opportunity.create', clientId, name: 'Snapshot job' });
    const quoteId = await send({ type: 'quote.create', opportunityId });
    await send({ type: 'quote.save', quoteId, patch: { lines: [{ id: 'l1', kind: 'allowance', name: 'Screen allowance', quantity: 1, priceCents: 50_000 }] } });
    const fp = (await pm.get(`/api/proposals/proposals?quoteId=${quoteId}`)).body.current.fingerprint;
    const owner = await loggedIn((await createUser({ email: 'owner@example.test', role: 'admin' })).email);
    const cap = await owner.post('/api/proposals/proposals').send({ quoteId, expectedFingerprint: fp, action: 'present' });
    expect(cap.status).toBe(201);
    return { quoteId, fp, pubId: cap.body.publication.id as string };
  }

  it('FLD-003 (changed: ProTech OS sessions): signing out of ProTech OS closes Proposals', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const pm = await loggedIn('pm@example.com');
    expect((await pm.get('/api/proposals/workspace')).status).toBe(200);
    expect((await pm.post('/api/auth/logout')).status).toBeLessThan(300);
    expect((await pm.get('/api/proposals/workspace')).status).toBe(401);
  });

  it('FLD-006 (changed: ProTech OS bot tokens): a token needs the proposals scope, and a read token cannot write', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const bot = await createUser({ email: 'grok@example.com', role: 'project_manager', name: 'GrokBot' });
    const admin = await loggedIn('admin@example.com');
    const mint = async (scopes: string[]) => (await admin.post('/api/admin/tokens').send({ name: 'GrokBot', userId: bot.id, scopes })).body.token as string;
    const as = (token: string) => ({
      get: (url: string) => request(protechApp).get(url).set('Authorization', `Bearer ${token}`),
      post: (url: string) => request(protechApp).post(url).set('Authorization', `Bearer ${token}`),
    });
    const none = as(await mint(['core:read']));
    expect((await none.get('/api/proposals/workspace')).status).toBe(403);
    expect((await none.post('/api/agent/tools/proposals_workspace').send({})).status).toBe(403);
    const reader = as(await mint(['proposals:read']));
    const w = await reader.get('/api/proposals/workspace');
    expect(w.status).toBe(200);
    expect((await reader.post('/api/proposals/workspace').send({ command: { type: 'client.save', client: { name: 'Bot' } }, revision: w.body.revision })).status).toBe(403);
    const writer = as(await mint(['proposals:write']));
    expect((await writer.post('/api/proposals/workspace').send({ command: { type: 'client.save', client: { name: 'Bot client' } }, revision: w.body.revision })).status).toBe(200);
  });

  it('FLD-007 (changed: ProTech OS headers): API answers are private and not sniffed, errors use the JSON envelope, pages carry the CSP', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const pm = await loggedIn('pm@example.com');
    const ok = await pm.get('/api/proposals/workspace');
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
    expect(ok.headers['cache-control']).toBe('private, no-store');
    expect(ok.headers['referrer-policy']).toBe('same-origin');
    const missing = await pm.get('/api/proposals/no-such-endpoint');
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: { code: 'not_found', message: 'No such API endpoint.' } });
    const bad = await pm.post('/api/proposals/workspace').send({ command: { type: 'client.save', client: { name: '' } }, revision: 0 });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toMatchObject({ code: 'validation_failed', issues: expect.any(Array) });

    const pages = express().use(staticApp({ indexHtml: '<!doctype html><title>ProTech OS</title>', assets: {} }));
    const page = await request(pages).get('/proposals/overview');
    expect(page.status).toBe(200);
    expect(page.headers['x-frame-options']).toBe('DENY');
    expect(page.headers['content-security-policy']).toMatch(/script-src 'self' https:\/\/js\.stripe\.com/);
    expect(page.headers['content-security-policy']).toMatch(/frame-ancestors 'none'/);
  });

  it('FLD-008 (changed: ProTech OS health check): /api/health is open; the Proposals copy is behind sign-in', async () => {
    await createUser({ email: 'va@example.com', role: 'virtual_assistant' });
    expect((await request(protechApp).get('/api/health')).body).toEqual({ ok: true });
    expect((await request(protechApp).get('/api/proposals/health')).status).toBe(401);
    const va = await loggedIn('va@example.com');
    const h = await va.get('/api/proposals/health');
    expect(h.status).toBe(200);
    expect(h.body).toEqual({ ok: true, time: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });
  });

  it('FLD-042 (changed: ProTech OS roles): the fixed-snapshot page is for signed-in people with Proposals access; viewers cannot approve', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    await createUser({ email: 'va@example.com', role: 'virtual_assistant' });
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const pm = await loggedIn('pm@example.com');
    const { fp, pubId } = await quoteWithSnapshot(pm);
    expect((await request(protechApp).get(`/api/proposals/proposals/${pubId}`)).status).toBe(401);
    expect((await (await loggedIn('tech@example.com')).get(`/api/proposals/proposals/${pubId}`)).status).toBe(403);
    const va = await loggedIn('va@example.com');
    const seen = await va.get(`/api/proposals/proposals/${pubId}`);
    expect(seen.status).toBe(200);
    expect(seen.body).toMatchObject({ id: pubId, quoteStatus: 'presented', canAccept: false });
    expect(seen.body.document.preparedFor.name).toBe('Snapshot Family');
    expect((await va.get(`/api/proposals/proposals/${pubId}/receipt`)).status).toBe(200);
    const vaAccept = await va.post(`/api/proposals/proposals/${pubId}/accept`).send({ expectedFingerprint: fp, approverName: 'X', note: 'n', acknowledgeOffline: true });
    expect(vaAccept.status).toBe(403);
  });

  it('FLD-057 (changed: the one ProTech OS MCP endpoint): proposals_* tools are listed and called over /mcp', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const bot = await createUser({ email: 'grok@example.com', role: 'project_manager', name: 'GrokBot' });
    const admin = await loggedIn('admin@example.com');
    const token = (await admin.post('/api/admin/tokens').send({ name: 'GrokBot', userId: bot.id, scopes: ['proposals:read', 'proposals:write'] })).body.token as string;
    const mcp = (body: object) => request(protechApp).post('/mcp').set('Authorization', `Bearer ${token}`).set('Accept', 'application/json, text/event-stream').send(body);
    const list = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(list.status).toBe(200);
    const names = (list.body.result.tools as Array<{ name: string }>).map((t) => t.name).filter((n) => n.startsWith('proposals_')).sort();
    expect(names).toEqual([
      'proposals_assets', 'proposals_audio_match', 'proposals_catalog', 'proposals_catalog_export',
      'proposals_catalog_import_preview', 'proposals_catalog_imports', 'proposals_catalog_library',
      'proposals_catalog_library_add', 'proposals_catalog_product', 'proposals_change_order_links',
      'proposals_create_client', 'proposals_create_opportunity', 'proposals_design_review', 'proposals_design_standards', 'proposals_draft_proposal',
      'proposals_edit_proposal', 'proposals_equipment_coverage', 'proposals_estimate_result', 'proposals_handoff',
      'proposals_history', 'proposals_import_transcript', 'proposals_labor_plan', 'proposals_list_estimates', 'proposals_measure_route',
      'proposals_network_plan', 'proposals_new_version', 'proposals_payment_schedule', 'proposals_pricing_check',
      'proposals_proposal', 'proposals_quote_stock', 'proposals_recheck_equipment', 'proposals_recording_capacity', 'proposals_service_offers', 'proposals_set_catalog_active', 'proposals_set_catalog_source', 'proposals_sharing_status', 'proposals_snapshot',
      'proposals_transcript', 'proposals_workspace',
    ]);
    const call = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'proposals_workspace', arguments: {} } });
    expect(call.status).toBe(200);
    const result = JSON.parse(call.body.result.content[0].text);
    expect(result.company.name).toBe('ProTech Audio & Video');
    const created = await mcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'proposals_create_client', arguments: { revision: result.revision, requestId: 'mcp-create-client-0001', name: 'MCP Client' } } });
    expect(created.body.result.isError ?? false).toBe(false);
  });

  it('FLD-068 (changed: manage for QuickBooks): everyone with Proposals sees the setup state; only managers may connect', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const pm = await loggedIn('pm@example.com');
    const status = await pm.get('/api/proposals/quickbooks');
    expect(status.status).toBe(200);
    expect(status.body).toMatchObject({ state: 'not_configured', environment: 'sandbox', configured: false });
    expect((await pm.post('/api/proposals/quickbooks/connect').send({})).status).toBe(403);
    const admin = await loggedIn('admin@example.com');
    const c = await admin.post('/api/proposals/quickbooks/connect').send({});
    expect(c.status).toBe(503);
    expect(c.body.error.code).toBe('qbo_not_configured');
  });

  // Was a port bug (fixed): QuickBooks connect cannot finish inside ProTech OS. Proposals tells admins to
  // register `${baseUrl}/api/quickbooks/callback` (server/proposals/services/quickbooks/constants.ts:27,
  // config.ts:39 also requires that exact path), but ProTech OS serves Fieldline only under /api/proposals,
  // so Intuit's redirect gets a 404. Even through /api/proposals/quickbooks/callback, the browser-binding
  // cookie is set for Path=/api/quickbooks (server/proposals/routes/quickbooks.ts:18) so the browser never
  // sends it back, and the callback redirects to /accounting (quickbooks.ts:47,55,57) instead of
  // /proposals/accounting. Fix: QBO_CALLBACK_PATH = '/api/proposals/quickbooks/callback', COOKIE_PATH =
  // '/api/proposals/quickbooks', and redirect to '/proposals/accounting?...'.
  it('FLD-069: the QuickBooks callback address Proposals asks admins to register is served and returns to /proposals/accounting', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const admin = await loggedIn('admin@example.com');
    const status = await admin.get('/api/proposals/quickbooks');
    const callback = new URL(status.body.callbackUri as string);
    const res = await admin.get(`${callback.pathname}?error=access_denied&state=x`);
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/^\/proposals\/accounting\?qbo_error=/);
  });
});
