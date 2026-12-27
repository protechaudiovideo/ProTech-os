// History brought over by the D-Tools move-out (D-43, docs/features/dtools-move.md DTM-xxx) and what remains after
// D-51 (D-Tools no longer used): imported history stays read-only and fires nothing, Revise makes an editable
// ProTech OS version, the catalog is edited here, and the move-out can no longer be started (410), with its job and
// bot tools gone. The history is written by the move-out's own code against a fake D-Tools
// (tests/server/fixtures/dtools-move.ts), as production's copy was; nothing reaches the real API.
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
import { getQuote } from '../../server/proposals/services/repo';
import { NOT_IN_CATALOG, revisedContentFromImport } from '../../server/proposals/os/dtools-revise';
import { refreshAllShortages } from '../../server/purchasing/watch';
import { jobGates, loadJobs } from '../../server/purchasing/context';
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

/** Writes the history as the move-out left it (its code, run directly; D-51 took away its page and job). */
async function importAll(budgetMs = 60_000) {
  const started = await startMove(db, 'import', { id: benId, name: 'Ben' });
  for (let i = 0; i < 500; i++) {
    const [run] = await db.select().from(dtoolsMoveRuns).where(eq(dtoolsMoveRuns.id, started.id));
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

describe('DTM-012/021/025 imported history fires nothing and stays read-only', () => {
  it('no shortages for finished history, and no inbox items, milestones, projects or acceptance; an open imported job is an ordinary job (D-51)', async () => {
    await importAll();
    // D-51: nothing waits on a D-Tools comparison any more, so the open job's missing lines go on To order like any
    // job's (still behind the deposit gate); the completed list adds nothing.
    expect(await refreshAllShortages(db)).toBe(2);
    const requests = await db.select().from(purchaseRequests);
    const open = (await db.select().from(materialLists).where(eq(materialLists.dtoolsProjectId, 'o-won')))[0]!;
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((r) => r.projectId === open.id)).toBe(true);
    const jobs = await loadJobs(db);
    // The completed list is not an active job at all. D-51: the open one no longer waits on a D-Tools comparison (its
    // difference report stays, not reconciled, as provenance) and its purchasing gates do not ask for one.
    expect(jobs.map((j) => [j.name, j.importedNotReconciled, j.reconciled])).toEqual([['Theater', false, false]]);
    expect(await db.select().from(inboxItems)).toHaveLength(0);
    expect(await db.select().from(invoiceMilestones)).toHaveLength(0);
    const { ctx, tenantId } = await os();
    expect((await ctx.db.prepare('SELECT COUNT(*) AS n FROM projects WHERE tenant_id = ?').get(tenantId) as { n: number }).n).toBe(0);
    expect((await ctx.db.prepare('SELECT COUNT(*) AS n FROM job_handoffs WHERE tenant_id = ?').get(tenantId) as { n: number }).n).toBe(0);
    expect(accepted).toBe(0);
    expect(jobGates(jobs[0]!).find((g) => g.key === 'reconciled')).toMatchObject({ ok: true, label: 'Equipment list in ProTech OS' });
  });

  it('retains an imported image on revision when a linked product has no photo, without rewriting history', async () => {
    await importAll();
    const { ctx, tenantId } = await os();
    const source = (await quoteRows()).find(q => q.number === 'DT-1050')!;
    const quote = (await getQuote(ctx.db, tenantId, source.id))!;
    const arc = quote.lines.find(line => line.name === 'Sonos Arc')!;
    arc.imageUrl = 'https://example.test/imported.jpg';
    const revision = () => revisedContentFromImport(db, ctx, tenantId, quote);
    const first = (await revision()).content.lines.find(line => line.name === 'Sonos Arc')!;
    expect(first.imageUrl).toBe(arc.imageUrl);
    await db.update(products).set({ imageUrl: 'https://example.test/catalog.jpg' }).where(eq(products.dtoolsId, 'p-arc'));
    const second = (await revision()).content.lines.find(line => line.name === 'Sonos Arc')!;
    expect(second.imageUrl).toBe('https://example.test/catalog.jpg');
    expect(second.priceCents).toBe(arc.priceCents);
    expect((await quoteRows()).find(q => q.number === 'DT-1050')!.content).toEqual(source.content);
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
    expect(JSON.stringify(reopen.body)).toMatch(/was imported and is kept as read-only history/);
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
    expect(v2).toMatchObject({ status: 'open', parentQuoteId: kitchen.id, revisionNote: expect.stringMatching(/Revised from imported quote DT-1050/) });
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
  it('managers add and edit products; a copied product edited here keeps the edit; technicians see no cost', async () => {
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
    // Technicians cannot reach the move-out status at all.
    expect((await tech.get('/api/admin/datamove/dtools')).status).toBe(403);

    // A product copied from D-Tools and edited here stays as edited (the CRM sync code, run directly, as before D-51).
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

describe('D-51: D-Tools is no longer used', () => {
  it('the move-out cannot be started, continued or un-cut-over (410); its job and bot tools are gone; nothing is deleted', async () => {
    await importAll();
    const counts = { customers: (await db.select().from(customers)).length, quotes: (await quoteRows()).length };
    for (const path of ['start', 'tick', 'undo-cut-over']) {
      const res = await ben.post(`/api/admin/datamove/dtools/${path}`).send({ mode: 'import' });
      expect(res.status, path).toBe(410);
      expect(res.body.code).toBe('dtools_removed');
    }
    // The CRM's D-Tools import and connection test are gone too; its status stays readable.
    expect((await ben.post('/api/crm/dtools/sync').send({})).status).toBe(410);
    expect((await ben.post('/api/crm/dtools/test').send({})).status).toBe(410);
    expect((await ben.post('/api/crm/dtools/run-job').send({})).status).toBe(410);
    expect((await ben.get('/api/crm/dtools/status')).status).toBe(200);
    expect((await ben.get('/api/admin/datamove/dtools')).status).toBe(200);
    // No scheduled job reads D-Tools any more.
    for (const name of ['dtools-move', 'dtools-sync', 'projects-dtools-import']) await expect(runJob(db, name), name).rejects.toThrow(/Unknown job/);
    // Bots: the move-out tools are gone.
    const token = `ptos_${crypto.randomUUID().replaceAll('-', '')}${crypto.randomUUID().replaceAll('-', '')}`;
    await db.insert(apiTokens).values({ name: 'GrokBot', tokenHash: sha256(token), tokenPrefix: token.slice(0, 12), userId: benId, scopes: ['crm:read'] });
    expect((await request(app).post('/api/agent/tools/dtools_move_status').set('Authorization', `Bearer ${token}`).send({})).status).toBe(404);
    // Nothing deleted.
    expect((await db.select().from(customers)).length).toBe(counts.customers);
    expect((await quoteRows()).length).toBe(counts.quotes);
    expect((await db.select().from(dtoolsMoveRecords)).length).toBeGreaterThan(0);
  });
});
