// D-Tools move-out (D-43, docs/features/dtools-move.md DTM-xxx): everything useful out of D-Tools into ProTech OS,
// read-only on D-Tools, re-runnable, continuing across short calls, and the cut over. A fake D-Tools answers every
// call (tests/server/fixtures/dtools-move.ts); nothing reaches the real API.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq, sql } from 'drizzle-orm';
import {
  apiTokens, auditLog, customers, dtoolsMoveRecords, dtoolsMoveRuns, inboxItems, invoiceMilestones, matchReviews, products, projects as coreProjects, purchaseRequests,
} from '@shared/schema';
import { dtoolsDiffReports, dtoolsImportSettings, items as materialItems, projects as materialLists } from '@shared/schema/projects';
import { DToolsError, setDToolsGet } from '../../server/integrations/dtools';
import { resetEnvCache } from '../../server/env';
import { sha256 } from '../../server/lib/crypto';
import { runJob } from '../../server/platform/jobs';
import { runDToolsSync } from '../../server/crm/dtools-sync';
import { setProposalsContext } from '../../server/proposals';
import { onProposalAccepted } from '../../server/proposals/os/accepted';
import { os } from '../../server/proposals/os/context';
import { NOT_IN_CATALOG } from '../../server/proposals/os/dtools-revise';
import { refreshAllShortages } from '../../server/purchasing/watch';
import { loadJobs } from '../../server/purchasing/context';
import { buildImportedQuote, detectLaborUnit, importedQuoteStatus } from '../../server/datamove/dtools/quote-content';
import { quoteDetail } from '../../server/datamove/dtools/shapes';
import { opportunityStage, startMove, tickMove } from '../../server/datamove/dtools/move';
import { isDToolsCutOver } from '../../server/datamove/dtools/cutover';
import { logDToolsQuoteCheck, refreshStaleQuotes } from '../../server/datamove/dtools/build-check';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import * as F from './fixtures/dtools-move';

type Agent = Awaited<ReturnType<typeof loggedIn>>;
let ben: Agent;
let benId: string;
let accepted = 0;
onProposalAccepted(() => {
  accepted++;
});

beforeAll(() => {
  process.env.DTOOLS_API_KEY = 'test-key';
  process.env.DTOOLS_BASIC_AUTH = 'Basic dGVzdA==';
  resetEnvCache();
});
afterAll(() => {
  delete process.env.DTOOLS_API_KEY;
  delete process.env.DTOOLS_BASIC_AUTH;
  resetEnvCache();
});
beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
  setDToolsGet(F.fakeDTools());
  F.calls.length = 0;
  accepted = 0;
  benId = (await createUser({ email: 'ben@example.com', name: 'Ben', role: 'admin' })).id;
  ben = await loggedIn('ben@example.com');
});

/** Starts an import through the page and keeps ticking (as the page or the job would) until it is done. */
async function importAll(budgetMs = 60_000) {
  const start = await ben.post('/api/admin/datamove/dtools/start').send({ mode: 'import' });
  expect(start.status).toBe(201);
  for (let i = 0; i < 500; i++) {
    const [run] = await db.select().from(dtoolsMoveRuns).where(eq(dtoolsMoveRuns.id, start.body.run.id));
    if (run!.status !== 'running') return run!;
    await tickMove(db, { budgetMs });
  }
  throw new Error('import did not finish');
}

const quoteRows = async () => {
  const { ctx, tenantId } = await os();
  return ctx.db.prepare("SELECT id, number, version, status, source, dtools_id, content, total_cents, opportunity_id FROM quotes WHERE tenant_id = ? ORDER BY number").all(tenantId) as Promise<Array<Record<string, any>>>;
};
const oppRows = async () => {
  const { ctx, tenantId } = await os();
  return ctx.db.prepare('SELECT o.*, c.customer_id FROM opportunities o JOIN clients c ON c.id = o.client_id WHERE o.tenant_id = ? ORDER BY o.name').all(tenantId) as Promise<Array<Record<string, any>>>;
};
const ws = async (a: Agent) => (await a.get('/api/proposals/workspace')).body;

describe('DTM-010..DTM-024 the import', () => {
  it('brings customers, catalog, jobs, equipment lists, opportunities and quotes over, read-only on D-Tools', async () => {
    const run = await importAll();
    expect(run.status).toBe('done');
    // Only GET calls to the known read endpoints.
    expect(F.calls.every((c) => /^\/(Clients|Products|Projects|ChangeOrders|Opportunities|Quotes)\/Get/.test(c))).toBe(true);

    // Customers and jobs (the hourly sync's own code).
    expect((await db.select().from(customers)).map((c) => c.displayName).sort()).toEqual(['Acme Dental', 'Smith Residence']);
    const jobs = await db.select().from(coreProjects);
    expect(jobs).toHaveLength(2);

    // DTM-040: the one catalog has every product, including one only seen on lines (added switched off), with labor hours.
    const cat = await db.select().from(products);
    expect(cat.find((p) => p.dtoolsId === 'p-tv')).toMatchObject({ laborHours: 1, unitCostCents: 150_000, msrpCents: 249_900, isActive: true });
    expect(cat.find((p) => p.dtoolsId === 'p-gone')).toMatchObject({ name: 'Old mount', brand: 'Chief', isActive: false, unitPriceCents: 15_000 });

    // DTM-011/012: every job's equipment list, flagged and not reconciled; history keeps its status; change orders applied.
    const lists = await db.select().from(materialLists);
    const open = lists.find((l) => l.dtoolsProjectId === 'o-won')!;
    const done = lists.find((l) => l.dtoolsProjectId === 'j-done')!;
    expect(open).toMatchObject({ status: 'Active', notes: expect.stringMatching(/Imported from D-Tools — not reconciled/), projectDate: '2027-01-10' });
    expect(done).toMatchObject({ status: 'Complete', projectDate: '2025-06-01' });
    expect(open.coreProjectId).toBe(jobs.find((j) => j.dtoolsId === 'o-won')!.id);
    const openItems = await db.select().from(materialItems).where(eq(materialItems.projectId, open.id));
    expect(openItems.find((i) => i.itemName === 'Sony XR75')!.qtyRequired).toBe(1); // 2 minus the accepted change order's 1
    expect(openItems.some((i) => i.itemName === 'Install labor')).toBe(false); // labor is not equipment
    const reports = await db.select().from(dtoolsDiffReports);
    expect(reports).toHaveLength(2);
    expect(reports.every((r) => r.trigger === 'dtools_move' && r.reconciledAt === null)).toBe(true);

    // DTM-013/014: opportunities for the CRM customer, stages mapped, the won one linked to its job.
    const opps = await oppRows();
    expect(opps.map((o) => [o.name, o.stage, o.source])).toEqual([
      ['Kitchen audio', 'proposal', 'dtools'], ['Theater', 'won', 'dtools'], ['Waiting room TV', 'lost', 'dtools'],
    ]);
    const smith = (await db.select().from(customers).where(eq(customers.dtoolsId, 'dt-c1')))[0]!;
    expect(opps.find((o) => o.name === 'Kitchen audio')!.customer_id).toBe(smith.id);
    expect(opps.find((o) => o.name === 'Theater')!.core_project_id).toBe(jobs.find((j) => j.dtoolsId === 'o-won')!.id);
    expect(opps.find((o) => o.name === 'Kitchen audio')!.notes).toMatch(/Stage in D-Tools: Sales \/ Proposal sent/);
    // The unknown client went to the CRM review list; the opportunity waits for Ben.
    const [review] = await db.select().from(matchReviews).where(eq(matchReviews.source, 'import:dtools-move'));
    expect(review).toMatchObject({ status: 'pending', label: expect.stringMatching(/Nobody Known/) });
    const [orphan] = await db.select().from(dtoolsMoveRecords).where(and(eq(dtoolsMoveRecords.kind, 'opportunity'), eq(dtoolsMoveRecords.dtoolsId, 'o-orphan')));
    expect(orphan).toMatchObject({ status: 'needs_review', localId: null });
    // Unknown D-Tools fields are kept in the raw copy.
    const [openRec] = await db.select().from(dtoolsMoveRecords).where(and(eq(dtoolsMoveRecords.kind, 'opportunity'), eq(dtoolsMoveRecords.dtoolsId, 'o-open')));
    expect(openRec!.raw).toMatchObject({ someNewField: 'kept raw' });

    // DTM-020..023: quotes as read-only proposals with rooms, labor, totals and the catalog ids kept.
    const quotes = await quoteRows();
    expect(quotes.map((q) => [q.number, q.status, q.source, q.total_cents])).toEqual([
      ['DT-1043', 'accepted', 'dtools', 242_400], ['DT-1050', 'presented', 'dtools', F.Q_OPEN_TOTAL_CENTS],
    ]);
    const kitchen = JSON.parse(quotes[1]!.content);
    expect(kitchen.lines.map((l: any) => [l.name, l.location, l.kind, l.optional, l.selected, l.dtoolsCatalogId])).toEqual([
      ['Sonos Arc', 'Kitchen', 'equipment', false, true, 'p-arc'],
      ['Custom bracket', 'Kitchen', 'equipment', false, true, null],
      ['Old mount', 'Kitchen', 'equipment', false, true, 'p-gone'],
      ['Sonos Arc (option)', 'Kitchen', 'equipment', true, false, 'p-arc'],
      ['Programming', '', 'labor', false, true, null],
    ]);
    expect(kitchen.lines[0]).toMatchObject({ laborHours: 1, laborRateCents: 12_500, costCents: 60_000, priceCents: 89_900 });
    expect(kitchen.paymentSchedule.map((m: any) => m.basisPoints)).toEqual([5000, 4000, 1000]);
    expect(kitchen.supportPlans).toEqual([expect.objectContaining({ name: 'Priority', monthlyCents: 16_900, selected: true })]);
    // Things that need Ben: the custom line on the kitchen quote.
    const [kRec] = await db.select().from(dtoolsMoveRecords).where(and(eq(dtoolsMoveRecords.kind, 'quote'), eq(dtoolsMoveRecords.dtoolsId, 'q-open')));
    expect(kRec).toMatchObject({ status: 'needs_review', review: expect.objectContaining({ noProductLines: [{ name: 'Custom bracket', quantity: 1 }] }) });
    // The customer timeline shows the D-Tools proposals.
    const tl = (await db.execute(sql`select title from core.timeline_events where module = 'proposals' order by title`)).rows.map((r) => r.title);
    expect(tl).toEqual(['Proposal DT-1043 accepted in D-Tools', 'Proposal DT-1050 made in D-Tools']);

    // Counts per kind for the page.
    expect(run.counts).toMatchObject({
      customers: { read: 2, created: 2 }, products: { read: 2, created: 3 }, projects: { read: 2, created: 2 }, equipment: { read: 2, created: 2 },
      opportunities: { read: 4, created: 3, needsReview: 1 }, quotes: { read: 2, created: 1, needsReview: 1 },
    });
    // The page shows the same, and the audit log has the run.
    const page = await ben.get('/api/admin/datamove/dtools');
    expect(page.body).toMatchObject({ configured: true, cutover: { active: false }, lastImport: { status: 'done' }, review: { customersToPick: 1 } });
    expect(page.body.review.items.map((i: any) => i.kind).sort()).toEqual(['opportunity', 'quote']);
    const actions = (await db.select().from(auditLog)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['dtools_move.import_started', 'dtools_move.import_finished']));
  });

  it('DTM-002 running it again duplicates nothing and only reads what changed', async () => {
    await importAll();
    const before = { quotes: await quoteRows(), opps: await oppRows(), lists: await db.select().from(materialLists), items: await db.select().from(materialItems) };
    const again = await importAll();
    expect(again.counts.opportunities).toMatchObject({ created: 0, skipped: 3, needsReview: 1 });
    expect(again.counts.quotes).toMatchObject({ created: 0, skipped: 2 });
    expect(again.counts.equipment).toMatchObject({ created: 0, skipped: 2 });
    expect(await quoteRows()).toHaveLength(before.quotes.length);
    expect((await quoteRows()).map((q) => q.id)).toEqual(before.quotes.map((q) => q.id));
    expect(await oppRows()).toHaveLength(before.opps.length);
    expect(await db.select().from(materialLists)).toHaveLength(before.lists.length);
    expect(await db.select().from(materialItems)).toHaveLength(before.items.length);
    expect(await db.select().from(products)).toHaveLength(3);
    // Unchanged quotes were not read again.
    expect(F.calls.filter((c) => c.startsWith('/Quotes/GetQuote?')).length).toBe(2);

    // Ben picks the customer for the unknown client: the next run brings that opportunity over.
    const [review] = await db.select().from(matchReviews).where(eq(matchReviews.source, 'import:dtools-move'));
    const smith = (await db.select().from(customers).where(eq(customers.dtoolsId, 'dt-c1')))[0]!;
    expect((await ben.post(`/api/crm/reviews/${review!.id}/resolve`).send({ customerId: smith.id })).status).toBe(200);
    await importAll();
    expect((await oppRows()).map((o) => o.name)).toContain('Mystery job');
    const [orphan] = await db.select().from(dtoolsMoveRecords).where(and(eq(dtoolsMoveRecords.kind, 'opportunity'), eq(dtoolsMoveRecords.dtoolsId, 'o-orphan')));
    expect(orphan!.status).toBe('created');
  });

  it('DTM-004 continues across calls when the time budget runs out, and pauses when D-Tools says slow down', async () => {
    let limited = 0;
    // D-Tools sending one record per page (fewer than asked) must not end a list early: its total decides.
    setDToolsGet(F.fakeDTools({ pageSize: 1, fail: (path) => (path === '/Quotes/GetQuote' && limited++ === 0 ? new DToolsError(429, 'D-Tools answered 429.') : undefined) }));
    const run = await startMove(db, 'import', { id: benId, name: 'Ben' });
    let ticks = 0;
    let slowedDown = false;
    for (;;) {
      const r = await tickMove(db, { budgetMs: 0 });
      ticks++;
      if (/slow down/.test(r.message)) slowedDown = true;
      if (r.run?.status !== 'running') break;
      if (ticks > 200) throw new Error('did not finish');
    }
    expect(slowedDown).toBe(true);
    expect(ticks).toBeGreaterThan(6);
    const [done] = await db.select().from(dtoolsMoveRuns).where(eq(dtoolsMoveRuns.id, run.id));
    expect(done).toMatchObject({ status: 'done', step: null });
    expect(done!.ticks).toBe(ticks);
    expect(await quoteRows()).toHaveLength(2);
    expect(await db.select().from(materialLists)).toHaveLength(2);
    expect(await db.select().from(customers)).toHaveLength(2);
    expect((await oppRows()).length).toBe(3);
    expect(F.calls.filter((c) => c.startsWith('/Opportunities/GetOpportunities')).length).toBe(4);
  });

  it('DTM-003 a dry run reads a little of everything, reports shapes and writes nothing', async () => {
    const res = await ben.post('/api/admin/datamove/dtools/start').send({ mode: 'dry_run' });
    expect(res.status).toBe(201);
    const [run] = await db.select().from(dtoolsMoveRuns);
    expect(run).toMatchObject({ mode: 'dry_run', status: 'done' });
    expect(run!.report).toMatchObject({ totals: { customers: 2, products: 2, projects: 2, opportunities: 4 }, alreadyHere: { customers: 0, quotes: 0 } });
    expect(run!.report!.fields.quote).toEqual(expect.arrayContaining(['items', 'laborTypes', 'paymentTerms']));
    expect(run!.report!.unknownFields.opportunity).toEqual(['someNewField']);
    expect(run!.report!.notes.join(' ')).toMatch(/Labor times are seconds/);
    for (const t of [customers, products, coreProjects, materialLists, dtoolsMoveRecords]) expect(await db.select().from(t)).toHaveLength(0);
    expect(await quoteRows()).toHaveLength(0);
  });

  it('refuses to start without the D-Tools key, or while a run is going', async () => {
    await startMove(db, 'import', { id: benId, name: 'Ben' });
    expect((await ben.post('/api/admin/datamove/dtools/start').send({ mode: 'import' })).status).toBe(409);
    delete process.env.DTOOLS_API_KEY;
    resetEnvCache();
    try {
      expect((await ben.post('/api/admin/datamove/dtools/start').send({ mode: 'dry_run' })).body.code).toBe('not_configured');
    } finally {
      process.env.DTOOLS_API_KEY = 'test-key';
      resetEnvCache();
    }
  });
});

describe('DTM-012/021/025 imported history fires nothing and stays read-only', () => {
  it('no purchase requests, shortages, inbox items, milestones, projects or acceptance for imported history', async () => {
    await importAll();
    expect(await refreshAllShortages(db)).toBe(0);
    expect(await db.select().from(purchaseRequests)).toHaveLength(0);
    const jobs = await loadJobs(db);
    // The completed list is not an active job at all; the open one waits to be reconciled.
    expect(jobs.map((j) => [j.name, j.importedNotReconciled, j.reconciled])).toEqual([['Theater', true, false]]);
    expect(await db.select().from(inboxItems)).toHaveLength(0);
    expect(await db.select().from(invoiceMilestones)).toHaveLength(0);
    const { ctx, tenantId } = await os();
    expect((await ctx.db.prepare('SELECT COUNT(*) AS n FROM projects WHERE tenant_id = ?').get(tenantId) as { n: number }).n).toBe(0);
    expect((await ctx.db.prepare('SELECT COUNT(*) AS n FROM job_handoffs WHERE tenant_id = ?').get(tenantId) as { n: number }).n).toBe(0);
    expect(accepted).toBe(0);

    // Once a person reconciles the open list, the normal purchasing flow decides.
    const open = (await db.select().from(materialLists).where(eq(materialLists.dtoolsProjectId, 'o-won')))[0]!;
    await db.update(dtoolsDiffReports).set({ reconciledAt: new Date(), reconciledByName: 'Ben' }).where(eq(dtoolsDiffReports.projectId, open.id));
    expect((await loadJobs(db))[0]!.importedNotReconciled).toBe(false);
  });

  it('an imported proposal cannot be edited, reopened, shared, won or given a job; Revise makes an editable version on catalog products', async () => {
    await importAll();
    const w = await ws(ben);
    const kitchen = w.quotes.find((q: any) => q.number === 'DT-1050');
    const theater = w.quotes.find((q: any) => q.number === 'DT-1043');
    expect(kitchen.importedFrom).toBe('dtools');
    expect(w.opportunities.find((o: any) => o.name === 'Kitchen audio').importedFrom).toBe('dtools');
    const cmd = (command: object) => ben.post('/api/proposals/workspace').send({ command, revision: w.revision });
    expect((await cmd({ type: 'quote.save', quoteId: kitchen.id, patch: { title: 'Changed' } })).status).toBe(409);
    const reopen = await cmd({ type: 'quote.transition', quoteId: kitchen.id, to: 'open' });
    expect(reopen.status).toBe(409);
    expect(JSON.stringify(reopen.body)).toMatch(/imported from D-Tools/);
    expect((await cmd({ type: 'opportunity.win', quoteId: theater.id })).status).toBe(409);
    expect((await ben.post(`/api/proposals/os/quotes/${kitchen.id}/share`).send({})).status).toBe(409);
    expect((await ben.post(`/api/proposals/os/quotes/${theater.id}/job`).send({})).status).toBe(409);
    expect(JSON.parse((await quoteRows()).find((q) => q.number === 'DT-1050')!.content).title).toBe('Kitchen audio');

    // A won D-Tools opportunity is changed with a change order, not a new version.
    expect((await ben.post(`/api/proposals/os/quotes/${theater.id}/revise`).send({})).status).toBe(409);
    const revised = await ben.post(`/api/proposals/os/quotes/${kitchen.id}/revise`).send({});
    expect(revised.status).toBe(201);
    expect(revised.body).toMatchObject({ version: 2, custom: 1, linked: 3 }); // Arc, its option and the old mount; labor is not a product
    const after = await ws(ben);
    const v2 = after.quotes.find((q: any) => q.id === revised.body.quoteId);
    expect(v2).toMatchObject({ status: 'open', parentQuoteId: kitchen.id, revisionNote: expect.stringMatching(/Revised from D-Tools quote DT-1050/) });
    expect(v2.importedFrom).toBeUndefined();
    const arc = v2.lines.find((l: any) => l.name === 'Sonos Arc');
    expect(arc.productId).toBeTruthy();
    expect(arc.dtoolsCatalogId).toBeUndefined();
    const bracket = v2.lines.find((l: any) => l.name === 'Custom bracket');
    expect(bracket).toMatchObject({ productId: null, description: expect.stringContaining(NOT_IN_CATALOG) });
    // The Proposals catalog product is linked to the one ProTech OS catalog (made once, reused).
    const { ctx, tenantId } = await os();
    const linkedProducts = await ctx.db.prepare('SELECT core_product_id FROM products WHERE tenant_id = ? AND core_product_id IS NOT NULL').all(tenantId);
    expect(linkedProducts).toHaveLength(2); // Sonos Arc (used twice) and the old mount
    // The new version is editable.
    const save = await ben.post('/api/proposals/workspace').send({ command: { type: 'quote.save', quoteId: v2.id, patch: { title: 'Kitchen audio, revised' } }, revision: after.revision });
    expect(save.status).toBe(200);
    // "New version" from the editor on an imported proposal does the same mapping.
    const dup = await ben.post('/api/proposals/workspace').send({ command: { type: 'quote.duplicate', quoteId: kitchen.id }, revision: (await ws(ben)).revision });
    expect(dup.status).toBe(200);
    const v3 = (await ws(ben)).quotes.find((q: any) => q.version === 3 && q.opportunityId === kitchen.opportunityId);
    expect(v3.lines.find((l: any) => l.name === 'Sonos Arc').productId).toBe(arc.productId);
  });
});

describe('DTM-020 quote content (pure)', () => {
  const base = quoteDetail.parse(F.quoteDetails['q-won']);
  it('reads D-Tools labor times as seconds or minutes from the quote\'s own totals', () => {
    expect(detectLaborUnit(base)).toMatchObject({ perHour: 3600 });
    const minutes = quoteDetail.parse({ ...(F.quoteDetails['q-won'] as object), items: [{ ...(base.items[0] as object), unitLaborTime: 60 }] });
    expect(detectLaborUnit(minutes)).toMatchObject({ perHour: 60 });
    expect(buildImportedQuote(minutes, { opportunityName: 'x' }).content.lines[0]!.laborHours).toBe(1);
  });
  it('maps quote states and reports a total that does not match D-Tools', () => {
    expect(importedQuoteStatus({ state: 'Accepted', systemState: null, acceptedDate: null })).toBe('accepted');
    expect(importedQuoteStatus({ state: 'Declined', systemState: null, acceptedDate: null })).toBe('declined');
    // D-Tools' own words (read from the real account, Dec 13): Draft and In Progress (system "Open") were never sent.
    expect(importedQuoteStatus({ state: 'Draft', systemState: 'Open', acceptedDate: null })).toBe('open');
    expect(importedQuoteStatus({ state: 'In Progress', systemState: 'Open', acceptedDate: null })).toBe('open');
    expect(importedQuoteStatus({ state: 'Sent', systemState: 'Presented', acceptedDate: null })).toBe('presented');
    const off = buildImportedQuote(quoteDetail.parse({ ...(F.quoteDetails['q-won'] as object), price: 9999 }), { opportunityName: 'x' });
    expect(off.notes.join(' ')).toMatch(/D-Tools total \$9,999.00, rebuilt here \$2,424.00/);
    expect(off.notes.join(' ')).toMatch(/equipment \$2,299.00, labor \$125.00 for 1 h/);
    expect(off.reading).toBeNull();
  });
  it('reads D-Tools totals the way D-Tools adds them up (options, ignored item labor, discounts, non-billable)', () => {
    const won = F.quoteDetails['q-won'] as { items: object[] };
    const tv = won.items[0]!;
    const q = (price: number, extra: object = {}, items: object[] = []) => quoteDetail.parse({ ...won, price, ...extra, items: [tv, ...items] });
    const total = (b: ReturnType<typeof buildImportedQuote>) => b.totals.totalCents / 100;
    // A recommended option D-Tools leaves out of its price: TV 2299 + labor 125 = 2424.
    const opt = { id: 102, catalogId: 'p-tv', type: 'Product', name: 'Second TV', quantity: 1, unitPrice: 1000, isOptional: true, isOptionalRecommended: true };
    const optOut = buildImportedQuote(q(2424, {}, [opt]), { opportunityName: 'x' });
    expect(total(optOut)).toBe(2424);
    expect(optOut.reading).toMatch(/optional items left out/);
    expect(optOut.content.lines.find((l) => l.name === 'Second TV')).toMatchObject({ optional: true, selected: false });
    // ...and one it counts.
    expect(total(buildImportedQuote(q(3424, {}, [opt]), { opportunityName: 'x' }))).toBe(3424);
    // A quote set to ignore item labor uses only its labor lines: 2299 + 3 h × 250 = 3049.
    const labor = { id: 103, type: 'Labor', name: 'Install', quantity: 3, unitPrice: 250 };
    const ignored = buildImportedQuote(q(3049, { isIgnoreItemLaborItems: true }, [labor]), { opportunityName: 'x' });
    expect(total(ignored)).toBe(3049);
    expect(ignored.content.lines[0]!.laborHours).toBe(0);
    // A 10 (percent) discount on the TV: 2299 − 229.90 + 125 = 2194.10.
    const pct = buildImportedQuote(quoteDetail.parse({ ...won, price: 2194.1, items: [{ ...tv, discount: 10 }] }), { opportunityName: 'x' });
    expect(total(pct)).toBeCloseTo(2194.1, 2);
    expect(pct.reading).toMatch(/percent/);
    // A discount from the quote's discount list (5%): 2299 − 114.95 + 125 = 2309.05.
    const listed = buildImportedQuote(quoteDetail.parse({ ...won, price: 2309.05, discounts: [{ id: 7, name: 'Loyalty', isPercent: true, percent: 5 }], items: [{ ...tv, discountId: 7 }] }), { opportunityName: 'x' });
    expect(total(listed)).toBeCloseTo(2309.05, 2);
    // Non-billable and client-supplied items add no price but keep their labor: 2424 + 125 + 125 = 2674.
    const free = [
      { id: 104, catalogId: 'p-tv', type: 'Product', name: 'Loaner', quantity: 1, unitPrice: 500, unitLaborTime: 3600, unitLaborPrice: 125, laborTypeId: 1, isBillable: false },
      { id: 105, catalogId: 'p-tv', type: 'Product', name: 'Client TV', quantity: 1, unitPrice: 900, unitLaborTime: 3600, unitLaborPrice: 125, laborTypeId: 1, isClientSupplied: true },
    ];
    // A 2% adjustment on product and labor, stored as a fraction with no amount, and 8% tax on product
    // (as on the Dec 12 preview quotes): 2424 + 48.48 + 8% of 2299 = 2656.40.
    const twoPct = buildImportedQuote(quoteDetail.parse({ ...won, price: 2656.4, taxes: [{ id: 1, name: 'Sales', rate: 0.08 }], taxSettings: { isItemLevelTax: false, taxId: 1, laborTaxId: null },
      adjustments: [{ name: 'Fee', isPercent: true, percent: 0.02, amount: null, isTaxable: false, applyTo: 'Product and Labor' }] }), { opportunityName: 'x' });
    expect(twoPct.totals.totalCents).toBe(265_640);
    expect(twoPct.content.adjustments.find((a) => a.id === 'adj_dt1')).toMatchObject({ amountCents: 4848, label: 'Fee (2%)' });
    expect(twoPct.reading).not.toBeNull();
    const nb = buildImportedQuote(q(2674, {}, free), { opportunityName: 'x' });
    expect(total(nb)).toBe(2674);
    expect(nb.reading).not.toBeNull();
    // Per-unit discounts from the discount list, taxed after the discount (Dec 12 preview, Q-125): equipment
    // 2299 + 3 × 15 − 3 × 10 = 2314, 8% tax 185.12, labor 125 untaxed: 2624.12.
    const disc = buildImportedQuote(quoteDetail.parse({ ...won, price: 2624.12, taxes: [{ id: 1, rate: 0.08 }], taxSettings: { isItemLevelTax: false, taxId: 1, laborTaxId: null },
      discounts: [{ id: 9, isPercent: false, amount: 10 }],
      items: [tv, { id: 107, catalogId: 'p-tv', type: 'Product', name: 'Cable', quantity: 3, unitPrice: 15, discount: 10, discountId: 9, isTaxable: true }] }), { opportunityName: 'x' });
    expect(disc.reading).toMatch(/per unit/);
    expect(disc.totals.totalCents).toBe(262_412);
    expect(disc.totals.equipmentTaxBaseCents).toBe(231_400);
    // A credit line (negative price), as on Q-191: 2299 + 125 − 2 × 100 = 2224; the line shows $0, a credit carries it.
    const credit = buildImportedQuote(q(2224, {}, [{ id: 108, catalogId: 'p-tv', type: 'Product', name: 'Trade-in', quantity: 2, unitPrice: -100 }]), { opportunityName: 'x' });
    expect(total(credit)).toBe(2224);
    expect(credit.content.adjustments.find((a) => a.id === 'adj_dt_credit1')).toMatchObject({ amountCents: -20_000, label: 'Credit: Trade-in' });
    // A credit quote (Q-191): credits outweigh the items and D-Tools also credits the tax. 1334 − 2022.12 = −688.12,
    // + 2% = −701.88, tax 8% of −688.12 = −55.05: −756.93. The proposal shows no negative tax but is not flagged.
    const neg = buildImportedQuote(quoteDetail.parse({ ...won, price: -756.93, isIgnoreItemLaborItems: true, taxes: [{ id: 1, rate: 0.08 }], taxSettings: { isItemLevelTax: false, taxId: 1, laborTaxId: null },
      adjustments: [{ name: 'Fee', isPercent: true, percent: 0.02, amount: null, isTaxable: false, applyTo: 'Product and Labor' }],
      items: [{ id: 1, catalogId: 'p-a', type: 'Product', name: 'Amp', quantity: 2, unitPrice: 667 }, { id: 2, catalogId: 'p-b', type: 'Product', name: 'Return', quantity: 2, unitPrice: -1011.06 }] }), { opportunityName: 'x' });
    expect(neg.totals.netCents).toBe(-70_188);
    expect(neg.reading).not.toBeNull();
    // Payment terms mixing a percentage and an amount: 50% and $1,212 of a $2,424 quote.
    const mixed = buildImportedQuote(quoteDetail.parse({ ...won, paymentTerms: [{ paymentTerm: 'Deposit', isPercent: true, percent: 0.5 }, { paymentTerm: 'Final', isPercent: false, amount: 1212 }] }), { opportunityName: 'x' });
    expect(mixed.content.paymentSchedule.map((m) => m.basisPoints)).toEqual([5000, 5000]);
    expect(mixed.notes.join(' ')).not.toMatch(/mix percentages/);
    // A labor line of 8 hours for $1,200 (D-Tools sends time and price per unit): 8 h × $150.
    const lab = buildImportedQuote(q(3624, {}, [{ id: 106, type: 'Labor', name: 'Programming', quantity: 1, unitLaborTime: 28800, unitLaborPrice: 1200, laborTypeId: 1 }]), { opportunityName: 'x' });
    expect(lab.content.lines.find((l) => l.name === 'Programming')).toMatchObject({ kind: 'labor', quantity: 8, priceCents: 15000 });
    expect(total(lab)).toBe(3624);
  });
  it('maps opportunity stages', () => {
    const s = (stage: string, extra: object = {}) => opportunityStage({ stage, stageGroup: null, systemState: null, isArchived: false, actualCloseDate: null, ...extra });
    expect([s('Won'), s('Lost'), s('On hold'), s('Proposal sent'), s('Design'), s('Site visit'), s('New'), s('New', { isArchived: true })])
      .toEqual(['won', 'lost', 'on_hold', 'proposal', 'estimating', 'discovery', 'new', 'lost']);
    // Ben's D-Tools stages: Quoting (group In Progress), Proposals Sent, Revisions, On Hold, Won, Lost.
    expect([s('Quoting', { stageGroup: 'In Progress', systemState: 'Open' }), s('Proposals Sent', { systemState: 'Open' }), s('Revisions', { systemState: 'Open' }),
      s('On Hold', { systemState: 'On Hold' }), s('Won', { stageGroup: 'Completed', systemState: 'Won' }), s('Lost', { stageGroup: 'Completed', systemState: 'Lost' })])
      .toEqual(['estimating', 'proposal', 'revisions', 'on_hold', 'won', 'lost']);
  });
});

describe('DTM-041 the catalog is editable in ProTech OS; field roles never see costs', () => {
  it('managers add and edit products; the D-Tools sync never overwrites an edited product; technicians see no cost', async () => {
    await createUser({ email: 'tech@example.com', name: 'Terry', role: 'technician' });
    const tech = await loggedIn('tech@example.com');
    const created = await ben.post('/api/catalog/products').send({ name: 'Keystone jack', brand: 'Leviton', model: '61110', unitCostCents: 250, unitPriceCents: 900, laborHours: 0.25 });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: 'Keystone jack', unitCostCents: 250, laborHours: 0.25, dtoolsId: null });
    expect((await tech.post('/api/catalog/products').send({ name: 'Nope' })).status).toBe(403);
    expect((await tech.patch(`/api/catalog/products/${created.body.id}`).send({ unitCostCents: 1 })).status).toBe(403);
    const techList = await tech.get('/api/crm/products');
    expect(techList.body.canEdit).toBe(false);
    expect(techList.body.items.every((i: any) => i.unitCostCents === null)).toBe(true);
    expect(JSON.stringify((await tech.get(`/api/catalog/products/${created.body.id}`)).body)).not.toMatch(/unitCost|"250"/);
    expect((await ben.get('/api/crm/products')).body.items[0].unitCostCents).toBe(250);
    // Technicians cannot reach the move-out at all.
    expect((await tech.get('/api/admin/datamove/dtools')).status).toBe(403);

    // A D-Tools product edited here stays as edited when D-Tools syncs again.
    await runDToolsSync(db, { trigger: 'manual' });
    const [tv] = await db.select().from(products).where(eq(products.dtoolsId, 'p-tv'));
    expect((await ben.patch(`/api/catalog/products/${tv!.id}`).send({ unitPriceCents: 199_900, name: 'Sony 75" TV (ProTech price)' })).status).toBe(200);
    await db.update(products).set({ dtoolsModifiedAt: new Date('2000-01-01') }).where(eq(products.id, tv!.id));
    await runDToolsSync(db, { trigger: 'manual' });
    const [kept] = await db.select().from(products).where(eq(products.id, tv!.id));
    expect(kept).toMatchObject({ unitPriceCents: 199_900, name: 'Sony 75" TV (ProTech price)' });
    expect((await db.select().from(auditLog)).map((a) => a.action)).toEqual(expect.arrayContaining(['product.created', 'product.updated']));
  });
});

describe('DTM-030..033 cut over', () => {
  it('switches off the hourly sync, the Projects auto-import and the move-out; undo restores them; nothing is deleted', async () => {
    await importAll();
    const counts = { customers: (await db.select().from(customers)).length, quotes: (await quoteRows()).length };
    expect((await ben.post('/api/admin/datamove/dtools/cut-over').send({})).status).toBe(400); // needs the typed confirmation
    const cut = await ben.post('/api/admin/datamove/dtools/cut-over').send({ confirm: 'CUT OVER' });
    expect(cut.status).toBe(200);
    expect(cut.body.cutover).toMatchObject({ active: true, cutByName: 'Ben' });
    expect(await isDToolsCutOver(db)).toBe(true);
    const [setting] = await db.select().from(dtoolsImportSettings).where(eq(dtoolsImportSettings.id, 'dtools-auto-import'));
    expect(setting!.enabled).toBe(false);
    expect((await runJob(db, 'dtools-sync')).detail).toMatch(/cut over/);
    expect((await runJob(db, 'projects-dtools-import')).detail).toMatch(/switched off|cut over/);
    expect((await ben.post('/api/crm/dtools/sync').send({})).status).toBe(409);
    expect((await ben.post('/api/admin/datamove/dtools/start').send({ mode: 'import' })).body.code).toBe('cut_over');
    expect((await ben.get('/api/crm/dtools/status')).body.cutOver).toMatchObject({ by: 'Ben' });
    expect((await ben.post('/api/admin/datamove/dtools/cut-over').send({ confirm: 'CUT OVER' })).status).toBe(409);
    // Nothing deleted.
    expect((await db.select().from(customers)).length).toBe(counts.customers);
    expect((await quoteRows()).length).toBe(counts.quotes);

    const undo = await ben.post('/api/admin/datamove/dtools/undo-cut-over').send({});
    expect(undo.body.cutover).toMatchObject({ active: false, undoneByName: 'Ben' });
    const [restored] = await db.select().from(dtoolsImportSettings).where(eq(dtoolsImportSettings.id, 'dtools-auto-import'));
    expect(restored!.enabled).toBe(true);
    expect((await runJob(db, 'dtools-sync')).detail).not.toMatch(/cut over/);
    expect((await db.select().from(auditLog)).map((a) => a.action)).toEqual(expect.arrayContaining(['dtools.cut_over', 'dtools.cut_over_undone']));
  });

  it('a running move-out stops when D-Tools is cut over', async () => {
    await startMove(db, 'import', { id: benId, name: 'Ben' });
    await ben.post('/api/admin/datamove/dtools/cut-over').send({ confirm: 'CUT OVER' });
    const r = await tickMove(db, { budgetMs: 10_000 });
    expect(r.run).toMatchObject({ status: 'failed', error: expect.stringMatching(/cut over/) });
  });
});

describe('DTM-026 the rehearsal build prints flagged quotes\' numbers', () => {
  it('logs D-Tools\' numbers for each flagged quote and which readings match, without names or descriptions', async () => {
    await importAll();
    await db.update(dtoolsMoveRecords).set({ status: 'needs_review', note: 'D-Tools total $1.00, rebuilt here $2.00.' })
      .where(and(eq(dtoolsMoveRecords.kind, 'quote'), eq(dtoolsMoveRecords.dtoolsId, 'q-open')));
    const lines: string[] = [];
    await logDToolsQuoteCheck(db, { log: (m) => lines.push(m) });
    const text = lines.join('\n');
    expect(text).toMatch(/1 quote\(s\) flagged/);
    expect(text).toMatch(/== quote 1050 v1 .*price=2648/);
    expect(text).toMatch(/201 Product 2 899/);
    expect(text).toMatch(/204 Product 1 899 .*opt/);
    expect(text).toMatch(/readings that match D-Tools .*\d+× \[/);
    expect(text).not.toMatch(/Kitchen speakers|Sonos Arc|Kitchen audio/);
  });
  it('imports again by itself when the quote rebuild changed since the last import', async () => {
    expect(await refreshStaleQuotes(db, { log: () => {} })).toBe('skipped'); // nobody has imported yet
    await importAll();
    expect(await refreshStaleQuotes(db, { log: () => {} })).toBe('up to date');
    await db.execute(sql`update datamove.dtools_records set raw = jsonb_set(raw, '{builder}', '1') where kind = 'quote'`);
    expect(await refreshStaleQuotes(db, { log: () => {} })).toBe('done');
    const rows = await db.execute<{ b: number }>(sql`select (raw->>'builder')::int as b from datamove.dtools_records where kind = 'quote' and local_id is not null`);
    expect(rows.rows.every((r) => Number(r.b) > 1)).toBe(true);
  });
});

describe('DTM-060 bots read the status', () => {
  it('dtools_move_status needs crm:read and shows counts, never prices', async () => {
    await importAll();
    const token = `ptos_${crypto.randomUUID().replaceAll('-', '')}${crypto.randomUUID().replaceAll('-', '')}`;
    await db.insert(apiTokens).values({ name: 'GrokBot', tokenHash: sha256(token), tokenPrefix: token.slice(0, 12), userId: benId, scopes: ['crm:read'] });
    const res = await request(app).post('/api/agent/tools/dtools_move_status').set('Authorization', `Bearer ${token}`).send({});
    expect(res.status).toBe(200);
    const body = res.body.result ?? res.body;
    expect(body).toMatchObject({ cutOver: false, run: { mode: 'import', status: 'done' }, needsReview: { customersToPick: 1 } });
    expect(JSON.stringify(body)).not.toMatch(/Cents|price/i);
    const none = `ptos_${crypto.randomUUID().replaceAll('-', '')}${crypto.randomUUID().replaceAll('-', '')}`;
    await db.insert(apiTokens).values({ name: 'Other', tokenHash: sha256(none), tokenPrefix: none.slice(0, 12), userId: benId, scopes: ['proposals:read'] });
    expect((await request(app).post('/api/agent/tools/dtools_move_status').set('Authorization', `Bearer ${none}`).send({})).status).toBe(403);
    // A bot token cannot use the admin page's routes.
    expect((await request(app).get('/api/admin/datamove/dtools').set('Authorization', `Bearer ${token}`)).status).toBe(403);
  });
  it('dtools_move_quote_check (admins only) shows D-Tools\' numbers next to each rebuild, without descriptions', async () => {
    await importAll();
    const token = `ptos_${crypto.randomUUID().replaceAll('-', '')}${crypto.randomUUID().replaceAll('-', '')}`;
    await db.insert(apiTokens).values({ name: 'Lead', tokenHash: sha256(token), tokenPrefix: token.slice(0, 12), userId: benId, scopes: ['crm:read'] });
    const res = await request(app).post('/api/agent/tools/dtools_move_quote_check').set('Authorization', `Bearer ${token}`).send({ dtoolsQuoteIds: ['q-open'] });
    expect(res.status).toBe(200);
    const body = res.body.result ?? res.body;
    const q = body.quotes[0];
    expect(q.dtools).toMatchObject({ id: 'q-open', price: 2648 });
    expect(q.dtools.items.find((i: any) => i.id === 201)).toMatchObject({ unitPrice: 899, quantity: 2 });
    expect(JSON.stringify(q.dtools)).not.toMatch(/scopeOfWork|Kitchen speakers/);
    expect(q.rebuilt).toHaveLength(12);
    expect(q.rebuilt.some((r: any) => r.totalCents === F.Q_OPEN_TOTAL_CENTS)).toBe(true);
    // Not for someone who is not an admin.
    const mgr = await createUser({ email: 'mgr@example.com', name: 'Morgan', role: 'project_manager' });
    const other = `ptos_${crypto.randomUUID().replaceAll('-', '')}${crypto.randomUUID().replaceAll('-', '')}`;
    await db.insert(apiTokens).values({ name: 'Mgr', tokenHash: sha256(other), tokenPrefix: other.slice(0, 12), userId: mgr.id, scopes: ['crm:read'] });
    expect((await request(app).post('/api/agent/tools/dtools_move_quote_check').set('Authorization', `Bearer ${other}`).send({})).status).toBe(403);
  });
});
