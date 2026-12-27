// Proposals toward replacing D-Tools (plan 5.9, D-36): the CRM customer as the client, ProTech pricing rules,
// the client's private page with e-signature (ProTech Sign), and acceptance creating the job, its equipment list
// (reconciled from the proposal) and the payment milestones. Feature ids FLD-1xx in docs/features/fieldline.md.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { customers, properties, signDocuments } from '@shared/schema';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { applyPricingRules, checkPricingRules, recommendedTier, scheduleFromTerms } from '@shared/proposals/pricing-rules';
import { buildCustomerDocument, compareDocuments } from '@shared/proposals/document';
import { QUOTE_DEFAULTS } from '@shared/proposals/constants';
import { PROTECH_INTRO, PROTECH_TERMS } from '@shared/proposals/protech-copy';
import { proposalSections, splitQuoteAssumptions, updateCustomerAssumptions } from '@shared/proposals/proposal-text';
import { choicesView, priceChoices } from '@shared/proposals/client-choices';
import { companySchema } from '@shared/proposals/schemas';
import { projectFees } from '@shared/proposals/project-fees';
import { calculateQuote } from '@shared/proposals/calc';
import type { QuoteContent, QuoteLine } from '@shared/proposals/schemas';
import { setProposalsContext } from '../../server/proposals';
import { onProposalAccepted, type ProposalAcceptedEvent } from '../../server/proposals/os/accepted';
import { isProjectReconciled } from '../../server/projects/dtools-merge';
import { loadJob, jobGates } from '../../server/purchasing/context';
import { resetEnvCache } from '../../server/env';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { PNG } from './sign-fixtures';

beforeAll(() => {
  process.env.DATA_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  process.env.APP_URL = 'https://os.example.test';
  resetEnvCache();
});
afterAll(() => {
  delete process.env.DATA_ENCRYPTION_KEY;
  delete process.env.APP_URL;
  resetEnvCache();
});
beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
});

const line = (o: Partial<QuoteLine> & Pick<QuoteLine, 'id' | 'name'>): QuoteLine => ({
  productId: null, sku: '', quantity: 1, costCents: 0, priceCents: 0, laborHours: 0, location: '', system: '', phase: '', category: '', taxable: true,
  kind: 'equipment', description: '', optional: false, selected: true, optionGroup: '', laborType: '', laborRateCents: null, laborCostCents: null,
  imageUrl: '', manufacturer: '', model: '', ruleKey: '', msrpCents: null, ...o,
});

const RULES = DEFAULT_BUSINESS_RULES;
const LINES = [
  line({ id: 'ln_unifi', name: 'UniFi Dream Machine Pro', manufacturer: 'Ubiquiti', model: 'UDM-PRO', quantity: 1, priceCents: 37_900, costCents: 30_000, laborHours: 1, location: 'Rack', system: 'Network' }),
  line({ id: 'ln_tv', name: '75" TV', manufacturer: 'Sony', model: 'XR75', quantity: 2, priceCents: 200_000, costCents: 150_000, laborHours: 2, location: 'Living room', system: 'Video' }),
  line({ id: 'ln_prog', name: 'Programming', kind: 'labor', quantity: 4, priceCents: 12_500, laborType: '' }),
];

async function setup() {
  await createUser({ email: 'ben@example.com', name: 'Ben', role: 'admin' });
  await createUser({ email: 'pm@example.com', name: 'Mike', role: 'project_manager' });
  const [c] = await db.insert(customers).values({ displayName: 'Jane Smith', email: 'jane@example.com', phone: '2155550100', firstName: 'Jane' }).returning();
  await db.insert(properties).values({ customerId: c!.id, address1: '10 Main St', city: 'Philadelphia', state: 'PA', postalCode: '19103' });
  return { customerId: c!.id, ben: await loggedIn('ben@example.com'), pm: await loggedIn('pm@example.com') };
}

type Agent = Awaited<ReturnType<typeof loggedIn>>;
const ws = async (a: Agent) => (await a.get('/api/proposals/workspace')).body;
async function saveLines(a: Agent, quoteId: string) {
  const res = await a.post('/api/proposals/workspace').send({ command: { type: 'quote.save', quoteId, patch: { lines: LINES } }, revision: (await ws(a)).revision });
  expect(res.status).toBe(200);
}

describe('FLD-101..108 pricing rules (pure)', () => {
  const content = (): QuoteContent => ({
    title: 'Test', lines: structuredClone(LINES), discountBps: 0, taxBps: 0, laborTaxBps: 0, laborRateCents: 12_500, laborCostCents: 6_500, laborRateName: '',
    summary: '', scope: '', terms: '', assumptions: '', exclusions: '', serviceTerms: '', revisionNote: '', adjustments: [],
    paymentSchedule: [{ id: 'all', label: 'All', basisPoints: 10_000, due: 'On acceptance' }], presentation: { groupBy: 'location', showItemPrices: true, showLaborHours: true },
    supportPlans: [], coverImageUrl: '', crew: '', paymentTermsKey: '',
  });
  let n = 0;
  const newId = (p: string) => `${p}_${++n}`;

  it('moves only automatic fees to the investment summary, preserves hidden prices and reprices options', () => {
    const input = content();
    input.lines.push(line({ id: 'ln_manual', kind: 'allowance', name: 'Project management', priceCents: 5000 }));
    input.lines.push(line({ id: 'ln_opt', name: 'Wall mount', priceCents: 10_000, laborHours: 1, optional: true, selected: false }));
    const { content: priced } = applyPricingRules(input, RULES, { crew: 'with_alman', newId });
    const document = () => buildCustomerDocument({
      content: priced, company: companySchema.parse({ name: 'ProTech' }), projectName: 'Test', number: 'Q1',
      version: 1, expiresOn: '', client: { name: 'Client', email: '', phone: '', contact: '', address: '' },
    });
    const t = calculateQuote(priced);
    const doc = document();
    expect(doc.groups.flatMap(g => g.items).filter(l => l.kind === 'allowance').map(l => l.name)).toEqual(['Project management']);
    expect(doc.totals.projectFees?.map(f => f.label)).toEqual(['Project Management & Coordination (4%)', 'Project Mobilization, Logistics & Closeout (13%)']);
    expect(doc.totals.projectFeesCents).toBe(t.allowanceCents - 5000);
    expect(doc.totals.totalCents).toBe(t.totalCents);
    const choices = choicesView(priced);
    const updated = priceChoices(priced, { ...choices.current, options: [choices.options[0]!.key] }, RULES);
    expect(updated.totals.projectFeesCents).toBe(doc.totals.projectFeesCents! + 1580 + 3835);
    priced.presentation.showItemPrices = false;
    expect(document().totals.projectFees).toEqual([{ label: 'Project Management & Coordination' }, { label: 'Project Mobilization, Logistics & Closeout' }]);
    // Existing publications retain their previous fingerprint and legacy grouping.
    for (const l of priced.lines) delete l.feePercent;
    expect(document().totals).not.toHaveProperty('projectFees');
    expect(document().groups.flatMap(g => g.items).filter(l => l.kind === 'allowance')).toHaveLength(3);
    expect(projectFees(priced.lines, t, true, true).projectFeesCents).toBe(doc.totals.projectFeesCents);
  });

  it('sets the labor rate by crew, UniFi at cost + 40%, PM 4% and mobilization 13%, the payment terms and one recommended plan', () => {
    const { content: c, changes } = applyPricingRules(content(), RULES, { crew: 'with_alman', paymentTermsKey: 'standard', newId });
    expect(c.laborRateCents).toBe(29_500);
    expect(c.lines.find((l) => l.id === 'ln_prog')!.priceCents).toBe(29_500);
    const unifi = c.lines.find((l) => l.id === 'ln_unifi')!;
    expect(unifi).toMatchObject({ priceCents: 42_000, costCents: 30_000, msrpCents: null, ruleKey: 'unifi_markup' });
    const base = calculateQuote({ ...c, lines: c.lines.filter((l) => !['pm', 'mobilization'].includes(l.ruleKey)) });
    expect(c.lines.find((l) => l.ruleKey === 'pm')!.priceCents).toBe(Math.round((base.equipmentCents + base.laborCents) * 0.04));
    expect(c.lines.find((l) => l.ruleKey === 'mobilization')).toMatchObject({ name: 'Project Mobilization, Logistics & Closeout', feePercent: 13, priceCents: Math.round(base.laborCents * 0.13) });
    expect(c.paymentSchedule.map((m) => [m.id, m.basisPoints])).toEqual([['deposit', 5000], ['equipment', 4000], ['completion', 1000]]);
    expect(c.paymentSchedule[1]!.due).toMatch(/first install day/i);
    expect(c.supportPlans.filter((p) => p.selected)).toHaveLength(1);
    expect(c.supportPlans.some((p) => p.name === 'Signature' && p.selected)).toBe(false);
    expect(changes.length).toBeGreaterThan(3);
    // Applying again changes nothing (no compounding markup, rule lines rebuilt).
    const again = applyPricingRules(c, RULES, { newId });
    expect(calculateQuote(again.content).totalCents).toBe(calculateQuote(c).totalCents);
    expect(again.content.lines.filter((l) => l.ruleKey === 'pm')).toHaveLength(1);
    // Mike and Jules: $250/hr.
    expect(applyPricingRules(c, RULES, { crew: 'standard', newId }).content.laborRateCents).toBe(25_000);
  });

  it('turns a percentage discount into a discount line and merges extra-parts lines into one', () => {
    const c0 = content();
    c0.discountBps = 1_000;
    c0.lines.push(line({ id: 'ln_x1', name: 'Extra parts & materials', kind: 'allowance', priceCents: 10_000 }), line({ id: 'ln_x2', name: 'Extra parts (wire)', kind: 'allowance', priceCents: 5_000 }));
    expect(checkPricingRules(c0, RULES, { today: '2026-12-12', expiresOn: '2027-01-30' }).filter((i) => i.blocking).map((i) => i.key).sort()).toEqual(['discount', 'extra_parts', 'service_plan']);
    const { content: c } = applyPricingRules(c0, RULES, { newId });
    expect(c.discountBps).toBe(0);
    expect(c.adjustments).toEqual([expect.objectContaining({ label: 'Discount', amountCents: expect.any(Number) })]);
    expect(c.adjustments[0]!.amountCents).toBeLessThan(0);
    expect(c.lines.filter((l) => l.ruleKey === 'extra_parts')).toEqual([expect.objectContaining({ name: 'Extra parts & materials', priceCents: 15_000 })]);
    expect(checkPricingRules(c, RULES, { today: '2026-12-12', expiresOn: '2027-01-30' }).filter((i) => i.blocking)).toEqual([]);
    // Validity under 30 days blocks sharing.
    expect(checkPricingRules(c, RULES, { today: '2026-12-12', expiresOn: '2026-12-20' }).map((i) => i.key)).toContain('validity');
  });

  it('recommends a plan by job size, never Signature; whole-home terms are 30/30/30/10', () => {
    expect(RULES.proposalPricing.servicePlans[recommendedTier(RULES, 1_000_000)]!.name).toBe('Priority');
    expect(RULES.proposalPricing.servicePlans[recommendedTier(RULES, 3_000_000)]!.name).toBe('Priority');
    expect(RULES.proposalPricing.servicePlans[recommendedTier(RULES, 90_000_000)]!.name).toBe('Proactive');
    expect(scheduleFromTerms(RULES, 'wholeHome').map((m) => m.basisPoints)).toEqual([3000, 3000, 3000, 1000]);
  });
});

describe('FLD-100 business rules: proposal pricing is a new section (backward compatible)', () => {
  it('defaults when never saved; field roles do not see it', async () => {
    await createUser({ email: 'ben@example.com', role: 'admin' });
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const ben = await loggedIn('ben@example.com');
    const r = await ben.get('/api/business-rules');
    expect(r.body.rules.proposalPricing).toMatchObject({ pmPercent: 4, mobilizationPercent: 13, unifiMarkupPercent: 40, minValidityDays: 30, clientOnlinePayments: false });
    expect(r.body.rules.laborRates.withAlmanCents).toBe(29_500);
    const tech = await loggedIn('tech@example.com');
    expect((await tech.get('/api/business-rules')).body.rules.proposalPricing).toBeUndefined();
    const saved = await ben.put('/api/business-rules/proposalPricing').send({ ...RULES.proposalPricing, pmPercent: 5 });
    expect(saved.status).toBe(200);
    expect((await ben.get('/api/business-rules')).body.rules.proposalPricing.pmPercent).toBe(5);
  });
});

describe('FLD-110..122 a ProTech OS proposal from customer to job', () => {
  it('supplies ProTech copy on editable drafts, keeps internal calculations separate and preserves custom terms', async () => {
    const { customerId, ben } = await setup();
    const { quoteId } = (await ben.post('/api/proposals/os/proposals').send({ customerId, name: 'Focused estimate' }).expect(201)).body;
    const original = (await ws(ben)).quotes.find((q: { id: string }) => q.id === quoteId);
    expect(original).toMatchObject({ companyIntro: PROTECH_INTRO, serviceTerms: PROTECH_TERMS, summary: '', terms: '' });
    expect(original.serviceTerms).toContain('$125 per technician per hour');
    expect(original.serviceTerms).toContain('maximum of 2 technicians at a time, up to $250 per hour total');

    const network = '• Network · 8/16 ports (6 PoE, 1 LAN, 0 extra drops, 1 uplink). Known PoE 91.68 W, 110.02/130 W with 20% allowance.';
    const rack = '• Rack · 7/10U occupied including 3U of vents. 3U empty (30%).';
    const customer = '• Rack · IT contractor supplies rack.\n• Network · Four accessible locations.';
    const assumptions = [network, rack, customer].join('\n');
    expect(splitQuoteAssumptions(assumptions)).toEqual({ engineering: [network, rack], customer });
    expect(updateCustomerAssumptions(assumptions, 'Revised')).toBe([network, rack, 'Revised'].join('\n'));
    expect(updateCustomerAssumptions(assumptions, customer)).toBe(assumptions);

    // Simulate a draft saved by a previous build. Reads do not rewrite it.
    const legacy = { summary: 'Improve service at the pool.', terms: QUOTE_DEFAULTS.terms, serviceTerms: '', assumptions };
    const legacyContent = sql`((content::jsonb - 'companyIntro') || ${JSON.stringify(legacy)}::jsonb)::text`;
    await db.execute(sql`update proposals.quotes set content=${legacyContent} where id=${quoteId}`);
    const read = async () => (await ben.post('/api/proposals/agent').send({ name: 'fieldline_proposal', arguments: { quoteId } }).expect(200)).body.result;
    const { quote, customerDocument } = await read();
    expect(quote).toMatchObject({ companyIntro: PROTECH_INTRO, serviceTerms: PROTECH_TERMS, summary: legacy.summary, assumptions });
    expect(customerDocument).toMatchObject({ companyIntro: PROTECH_INTRO, serviceTerms: PROTECH_TERMS, summary: legacy.summary, assumptions: customer, paymentTerms: '' });
    expect(proposalSections(customerDocument).intro.map(section => section.title)).toEqual(['Philosophy', 'Company Profile & Services', 'Project overview']);
    expect(proposalSections(customerDocument).legal.body).toContain('Additional Disclaimer');
    const stored = async () => (await db.execute(sql`select content::jsonb as content from proposals.quotes where id = ${quoteId}`)).rows[0]!.content;
    expect(await stored()).toMatchObject(legacy);
    const patch = { companyIntro: 'Independent installers', serviceTerms: 'Negotiated terms', terms: 'Custom schedule notes' };
    await ben.post('/api/proposals/workspace').send({ command: { type: 'quote.save', quoteId, patch }, revision: (await ws(ben)).revision }).expect(200);
    expect(await stored()).toMatchObject({ ...patch, assumptions });
    expect((await read()).customerDocument).toMatchObject({ companyIntro: patch.companyIntro, serviceTerms: patch.serviceTerms, paymentTerms: patch.terms });
    expect(compareDocuments(customerDocument, { ...customerDocument, companyIntro: patch.companyIntro }).changed).toEqual(['summary']);

    // Earlier, already presented copies without these fields stay byte-for-byte addressable.
    await db.execute(sql`update proposals.quotes set status = 'presented', content=${legacyContent} where id=${quoteId}`);
    const before = (await read()).customerDocument;
    expect(before).not.toHaveProperty('companyIntro');
    expect(before).toMatchObject({ paymentTerms: legacy.terms, serviceTerms: '', assumptions });
    await db.execute(sql`update proposals.quotes set status = 'open' where id=${quoteId}`);
    expect((await read()).customerDocument).toEqual(before);
  });

  it('defaults fresh CRM and workspace proposals to the configured crew without repricing earlier versions', async () => {
    const { customerId, ben } = await setup();
    const create = async (name: string, crew?: string) =>
      (await ben.post('/api/proposals/os/proposals').send({ customerId, name, crew }).expect(201)).body;
    const original = await create('Earlier project', 'standard');
    const fresh = await create('New project');
    const command = async (command: object) =>
      (await ben.post('/api/proposals/workspace').send({ command, revision: (await ws(ben)).revision }).expect(200)).body.selectedId;
    const copy = await command({ type: 'quote.duplicate', quoteId: original.quoteId });
    const blank = await command({ type: 'quote.create', opportunityId: fresh.opportunityId });
    await ben.put('/api/business-rules/laborRates').send({ ...RULES.laborRates, withAlmanCents: 30_000 }).expect(200);
    const later = await command({ type: 'quote.create', opportunityId: fresh.opportunityId });
    const { quotes } = await ws(ben);
    const quote = (id: string) => quotes.find((q: { id: string }) => q.id === id);
    for (const id of [original.quoteId, copy]) expect(quote(id)).toMatchObject({ crew: 'standard', laborRateCents: 25_000 });
    for (const id of [fresh.quoteId, blank]) expect(quote(id)).toMatchObject({ crew: 'with_alman', laborRateCents: 29_500 });
    const ap = line({ id: 'ln_ap', name: 'Access point', laborHours: 0.5 });
    expect(calculateQuote({ ...quote(blank), lines: [ap] })).toMatchObject({ laborHundredths: 50, laborCents: 14_750 });
    expect(quote(later)).toMatchObject({ crew: 'with_alman', laborRateCents: 30_000 });
  });

  it('creates a proposal for an existing CRM customer, prices it by the rules, shares it, the client signs, and the job is ready for purchasing', async () => {
    const { customerId, ben, pm } = await setup();
    const events: ProposalAcceptedEvent[] = [];
    const off = onProposalAccepted((e) => void events.push(e));

    // FLD-110: pick the CRM customer; the client is a link to it (no second customer).
    const made = await pm.post('/api/proposals/os/proposals').send({ customerId, name: 'Smith theater', crew: 'with_alman', paymentTermsKey: 'standard' });
    expect(made.status).toBe(201);
    const { quoteId, clientId } = made.body;
    const again = await pm.post('/api/proposals/os/proposals').send({ customerId, name: 'Smith office' });
    expect(again.body.clientId).toBe(clientId);
    expect((await db.select().from(customers)).length).toBe(1);
    const linked = (await db.execute(sql`select customer_id from proposals.clients where id = ${clientId}`)).rows[0] as { customer_id: string };
    expect(linked.customer_id).toBe(customerId);

    // FLD-101..107: lines, then the rules.
    await saveLines(pm, quoteId);
    const applied = await pm.post(`/api/proposals/os/quotes/${quoteId}/apply-rules`).send({});
    expect(applied.status).toBe(200);
    expect(applied.body.issues.filter((i: { blocking: boolean }) => i.blocking)).toEqual([]);
    let quote = (await ws(pm)).quotes.find((q: { id: string }) => q.id === quoteId);
    expect(quote).toMatchObject({ laborRateCents: 29_500, crew: 'with_alman', paymentTermsKey: 'standard' });
    expect(quote.lines.map((l: QuoteLine) => l.ruleKey).sort()).toEqual(['', '', 'mobilization', 'pm', 'unifi_markup']);
    expect(quote.expiresOn >= (await ws(pm)).today).toBe(true);
    const rules = await pm.get(`/api/proposals/os/rules?quoteId=${quoteId}`);
    expect(rules.body.crews.map((c: { rateCents: number }) => c.rateCents)).toEqual([25_000, 29_500]);

    // FLD-115: "Design racks" makes a draft job (Proposal stage) the Rack Builder opens.
    const job = await pm.post(`/api/proposals/os/quotes/${quoteId}/job`).send({});
    expect(job.body.created).toBe(true);
    const jobId = job.body.coreProjectId as string;
    expect((await pm.post(`/api/proposals/os/quotes/${quoteId}/job`).send({})).body).toEqual({ coreProjectId: jobId, created: false });
    const summary = (await ben.get(`/api/jobs/${jobId}/summary`)).body;
    expect(summary).toMatchObject({ source: 'protech_os', proposalDrafts: 1, customer: { id: customerId } });
    const life = (await ben.get(`/api/lifecycle/jobs/${jobId}`)).body;
    expect(life.stages.find((s: { key: string }) => s.key === 'proposal').done).toBe(true);

    // FLD-116: share → presented, on the customer's page, link to copy (nothing sent).
    const shared = await ben.post(`/api/proposals/os/quotes/${quoteId}/share`).send({});
    expect(shared.status).toBe(200);
    expect(shared.body.linkUrl).toMatch(/^https:\/\/os\.example\.test\/c\/[A-Za-z0-9_-]{20,}$/);
    const token = String(shared.body.linkUrl).split('/c/')[1]!;
    const pub = shared.body.publicationId as string;
    // The link already works: sharing again does not replace it; a project manager cannot replace it, an admin can.
    expect((await ben.post(`/api/proposals/os/quotes/${quoteId}/share`).send({})).body.linkUrl).toBeNull();
    expect((await pm.post(`/api/proposals/os/quotes/${quoteId}/share`).send({ newLink: true })).status).toBe(403);
    quote = (await ws(pm)).quotes.find((q: { id: string }) => q.id === quoteId);
    expect(quote.status).toBe('presented');

    // FLD-117: the client page shows the fixed copy, with no internal data, and the deposit.
    const page = await request(app).get(`/api/public/customer-link/${token}`);
    expect(page.body.sharedProposals).toEqual([expect.objectContaining({ id: pub, state: 'open' })]);
    const detail = await request(app).get(`/api/public/customer-link/${token}/proposals/${pub}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ state: 'open', canSign: true });
    expect(detail.body.document).toMatchObject({ companyIntro: PROTECH_INTRO, serviceTerms: PROTECH_TERMS });
    expect(JSON.stringify(detail.body)).not.toMatch(/costCents|marginPercent|ln_unifi|tenant/);
    const total = detail.body.document.totals.totalCents as number;
    expect(detail.body.deposit).toMatchObject({ label: 'Deposit', amountCents: Math.round(total / 2), online: false });
    expect(detail.body.deposit.instructions).toMatch(/deposit/i);
    expect((await request(app).get(`/api/public/customer-link/${'x'.repeat(30)}/proposals/${pub}`)).status).toBe(404);

    // FLD-118: accept with an e-signature through Sign.
    const sign = await request(app).post(`/api/public/customer-link/${token}/proposals/${pub}/sign`).send({});
    expect(sign.status).toBe(200);
    expect(sign.body.signUrl).toMatch(/^\/sign\/[A-Za-z0-9_-]{43}$/);
    const signToken = String(sign.body.signUrl).slice('/sign/'.length);
    const view = (await request(app).get(`/api/public/sign/${signToken}`)).body;
    expect(view.fields.map((f: { type: string }) => f.type).sort()).toEqual(['date', 'name', 'signature']);
    expect((await request(app).get(`/api/public/customer-link/${token}/proposals/${pub}`)).body.state).toBe('signing');
    const values: Record<string, string> = {};
    for (const f of view.fields) values[f.id] = f.type === 'signature' ? PNG : 'x';
    const signed = await request(app).post(`/api/public/sign/${signToken}`).send({ consent: true, values, methods: {} });
    expect(signed.status).toBe(200);
    expect(signed.body.completed).toBe(true);
    const [doc] = await db.select().from(signDocuments);
    expect(doc).toMatchObject({ status: 'Completed', customerId });

    // FLD-119: accepted with the signature as proof; project, job and equipment list made.
    quote = (await ws(pm)).quotes.find((q: { id: string }) => q.id === quoteId);
    expect(quote.status).toBe('accepted');
    expect(quote.acceptanceSnapshot).toMatchObject({ method: 'e_signature', signDocumentId: doc!.id, approverName: 'Jane Smith' });
    const snapshotPath = '/api/proposals/proposals/' + pub;
    expect((await ben.get(snapshotPath).expect(200)).body.delivery.onlineSignature).toBe(true);
    expect((await ben.get(snapshotPath + '/receipt').expect(200)).body.statement).toContain('signed this fixed proposal snapshot');
    const project = (await ws(pm)).projects.find((p: { quoteId: string }) => p.quoteId === quoteId);
    expect(project).toBeTruthy();
    const handoff = (await pm.get(`/api/proposals/os/projects/${project.id}/handoff`)).body.handoff;
    expect(handoff).toMatchObject({ coreProjectId: jobId, equipmentLines: 2, equipmentReview: { status: 'incomplete' }, method: 'e_signature', signerName: 'Jane Smith' });
    const items = (await db.execute(sql`select item_name, qty_required, model_part_sku from projects.items where project_id = ${handoff.materialsProjectId} order by item_name`)).rows;
    expect(items).toEqual([
      { item_name: '75" TV', qty_required: 2, model_part_sku: 'XR75' },
      { item_name: 'UniFi Dream Machine Pro', qty_required: 1, model_part_sku: 'UDM-PRO' },
    ]);
    // FLD-120: reconciled because the proposal is the source; Purchasing's gates pass except the deposit.
    expect(await isProjectReconciled(handoff.materialsProjectId)).toBe(true);
    const pj = await loadJob(db, handoff.materialsProjectId);
    expect(jobGates(pj!).map((g) => [g.key, g.ok])).toEqual([['accepted', true], ['deposit', false], ['reconciled', true]]);
    expect(jobGates(pj!).find((g) => g.key === 'reconciled')!.label).toMatch(/accepted proposal/);
    expect((await ben.get(`/api/jobs/${jobId}/summary`)).body).toMatchObject({ source: 'protech_os', equipment: { reconciled: true }, counts: { equipmentLines: 2 } });

    // FLD-121: milestones for the invoicing tracker (hook and API).
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ coreProjectId: jobId, customerId, method: 'e_signature', totalCents: total });
    const schedule = (await pm.get(`/api/proposals/os/jobs/${jobId}/payment-schedule`)).body.schedule;
    expect(schedule.paymentSchedule.map((m: { key: string; dueEvent: string; percent: number }) => [m.key, m.dueEvent, m.percent])).toEqual([
      ['deposit', 'acceptance', 50], ['equipment', 'first_install_day', 40], ['completion', 'substantial_completion', 10],
    ]);
    expect(schedule.paymentSchedule.reduce((t: number, m: { amountCents: number }) => t + m.amountCents, 0)).toBe(total);
    // Wired to the invoicing tracker (MNY-010): the job's milestone schedule comes from the accepted proposal.
    const tracker = (await db.execute(sql`select label, percent, amount_cents, trigger from core.invoice_milestones where job_id = ${jobId} and archived_at is null order by seq`)).rows as Array<{ label: string; percent: number; amount_cents: number; trigger: string }>;
    expect(tracker.map((m) => [m.label, Number(m.percent)])).toEqual([['Deposit', 50], ['Equipment', 40], ['Completion', 10]]);
    expect(tracker.reduce((t, m) => t + Number(m.amount_cents), 0)).toBe(total);

    // The client page now says accepted; signing again changes nothing; online deposit stays off.
    const after = (await request(app).get(`/api/public/customer-link/${token}/proposals/${pub}`)).body;
    expect(after).toMatchObject({ state: 'accepted', signedBy: 'Jane Smith', deposit: { online: false } });
    expect((await request(app).post(`/api/public/customer-link/${token}/proposals/${pub}/sign`).send({})).body).toEqual({ signUrl: null, accepted: true });
    expect((await request(app).post(`/api/public/customer-link/${token}/proposals/${pub}/deposit`).send({})).status).toBe(409);
    expect(events).toHaveLength(1);
    // The admin may make a new link (the old one stops working).
    const relinked = await ben.post(`/api/proposals/os/quotes/${quoteId}/share`).send({ newLink: true });
    expect(relinked.status).toBe(409); // already accepted: nothing to share
    // FLD-126: GrokBot reads the same milestones and the rule check with a proposals:read token.
    const bot = await createUser({ email: 'grok@example.com', role: 'project_manager', name: 'GrokBot' });
    const botToken = (await ben.post('/api/admin/tokens').send({ name: 'GrokBot', userId: bot.id, scopes: ['proposals:read'] })).body.token as string;
    const tool = await request(app).post('/api/agent/tools/proposals_payment_schedule').set('Authorization', `Bearer ${botToken}`).send({ jobId });
    expect(tool.status).toBe(200);
    expect(JSON.stringify(tool.body)).toContain('first_install_day');
    const check = await request(app).post('/api/agent/tools/proposals_pricing_check').set('Authorization', `Bearer ${botToken}`).send({ quoteId });
    expect(check.status).toBe(200);
    off();
  });

  it('FLD-119 offline approval + "Create project" also creates the job and equipment list (once)', async () => {
    const { customerId, pm, ben } = await setup();
    // With the "proposal accepted" automation on (the default), recording approval already makes the project
    // (tests/server/automations.test.ts, AUT-010); switched off, the button does it, as here.
    expect((await ben.put('/api/automations/proposal_accepted').send({ enabled: false })).status).toBe(200);
    const { quoteId } = (await pm.post('/api/proposals/os/proposals').send({ customerId, name: 'Smith theater' })).body;
    await saveLines(pm, quoteId);
    await pm.post(`/api/proposals/os/quotes/${quoteId}/apply-rules`).send({});
    const lists = await pm.get(`/api/proposals/proposals?quoteId=${quoteId}`);
    const present = await ben.post('/api/proposals/proposals').send({ quoteId, expectedFingerprint: lists.body.current.fingerprint, action: 'present' });
    expect(present.status).toBeLessThan(300);
    const pubId = present.body.publication.id;
    const acc = await ben.post(`/api/proposals/proposals/${pubId}/accept`).send({ expectedFingerprint: lists.body.current.fingerprint, approverName: 'Jane Smith', note: 'Signed paper copy', acknowledgeOffline: true });
    expect(acc.status).toBe(200);
    const win = await pm.post('/api/proposals/workspace').send({ command: { type: 'opportunity.win', quoteId }, revision: (await ws(pm)).revision });
    expect(win.status).toBe(200);
    const handoff = (await pm.get(`/api/proposals/os/projects/${win.body.selectedId}/handoff`)).body.handoff;
    expect(handoff).toMatchObject({ equipmentLines: 2, method: 'offline_acceptance' });
    const again = await pm.post(`/api/proposals/os/projects/${win.body.selectedId}/handoff`).send({});
    expect(again.body).toMatchObject({ created: false, coreProjectId: handoff.coreProjectId });
    expect((await db.execute(sql`select count(*)::int as n from projects.projects`)).rows[0]).toEqual({ n: 1 });
    expect((await db.execute(sql`select count(*)::int as n from core.projects`)).rows[0]).toEqual({ n: 1 });

    // The proposals editor sends the entire contract, including old labor and new additions.
    const projectId = win.body.selectedId;
    const base: QuoteContent = (await ws(ben)).projects[0].contractQuote;
    const command = async (command: object) => (await ben.post('/api/proposals/workspace')
      .send({ command, revision: (await ws(ben)).revision }).expect(200)).body.selectedId;
    const changeOrderId = await command({ type: 'changeOrder.create', projectId, title: 'Add audio', reason: 'Client request' });
    const lines = [...base.lines,
      line({ id: 'added', name: 'Additional labor', kind: 'labor', quantity: 1.5, priceCents: base.laborRateCents, changeOrderTechnicians: 1 }),
      line({ id: 'speaker', name: 'Speaker', laborHours: 0.25, changeOrderTechnicians: 3, laborRateCents: 99_999,
        deviceLabor: { installMinutes: 10, programmingMinutes: 5, catalogVersion: 2 } }),
      line({ id: 'override', name: 'Special labor', kind: 'labor', priceCents: 11_000, priceOverride: true, changeOrderTechnicians: 2 }),
    ];
    const missing = [...base.lines, line({ id: 'no_count', name: 'Unknown crew', kind: 'labor', priceOverride: true })];
    await ben.post('/api/proposals/workspace').send({ command: { type: 'changeOrder.save', changeOrderId,
      patch: { lines: missing } }, revision: (await ws(ben)).revision }).expect(422);
    await command({ type: 'changeOrder.save', changeOrderId, patch: { lines } });
    const proposed: QuoteContent = (await ws(ben)).changeOrders[0].proposed;
    expect(proposed.laborRateCents).toBe(base.laborRateCents);
    expect(proposed.lines.slice(0, base.lines.length)).toEqual(base.lines);
    const totals = calculateQuote(proposed);
    expect(totals.lines.added?.laborCents).toBe(18_750);
    expect(totals.lines.speaker).toMatchObject({ installMinutes: 10, programmingMinutes: 5, laborCents: 6_250 });
    expect(totals.lines.override?.laborCents).toBe(25_000);
    expect(totals.laborCents - calculateQuote(base).laborCents).toBe(50_000);
    expect(proposed.lines.find(l => l.id === 'speaker')).toMatchObject({ changeOrderTechnicians: 3, changeOrderCrewRateCents: 25_000 });
    const revised = proposed.lines.map(l => l.id === 'added'
      ? { ...l, changeOrderTechnicians: 20, changeOrderCrewRateCents: 99_999, priceCents: 99_999 } : l);
    await command({ type: 'changeOrder.save', changeOrderId, patch: { lines: revised } });
    const updated: QuoteContent = (await ws(ben)).changeOrders[0].proposed;
    expect(updated.lines.find(l => l.id === 'added')).toMatchObject({ changeOrderTechnicians: 20, changeOrderCrewRateCents: 25_000, priceCents: 25_000 });
    expect(calculateQuote(updated).lines.added?.laborCents).toBe(37_500);
  });

  it('FLD-123 a lifecycle change order becomes a change-order proposal on the same job', async () => {
    const { customerId, ben } = await setup();
    // A D-Tools-style job with no ProTech OS project: a small proposal of its own, linked to the job.
    const [j] = (await db.execute(sql`insert into core.projects (customer_id, name, dtools_id) values (${customerId}, 'Smith house', 'dt-1') returning id`)).rows as Array<{ id: string }>;
    const add = (body: object) => ben.post(`/api/lifecycle/jobs/${j!.id}/change-orders/items`).send({ review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, ...body });
    expect((await add({ kind: 'equipment', description: 'Sonos Arc', quantity: 1, unitPriceCents: 89_900 })).status).toBeLessThan(300);
    expect((await add({ kind: 'labor', description: 'Mount soundbar', technicians: 3, hours: 1.5 })).status).toBeLessThan(300);
    const cos = (await ben.get(`/api/lifecycle/jobs/${j!.id}/change-orders`)).body;
    const coId = (cos.changeOrders ?? cos)[0].id as string;
    await ben.post(`/api/proposals/os/change-orders/${coId}/proposal`).send({}).expect(409);
    await ben.post(`/api/lifecycle/change-orders/${coId}/send`).send({}).expect(200);
    await ben.post(`/api/lifecycle/change-orders/${coId}/approve`).send({}).expect(200);
    const made = await ben.post(`/api/proposals/os/change-orders/${coId}/proposal`).send({});
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({ kind: 'quote', created: true });
    await ben.post(`/api/client-portal/change-orders/${coId}/link`).send({}).expect(409);
    const q = (await ws(ben)).quotes.find((x: { id: string }) => x.id === made.body.refId);
    expect(q).toMatchObject({ crew: '', laborRateCents: 12_500, laborRateName: 'Change-order labor (per technician, maximum two)' });
    expect(q.lines.map((l: QuoteLine) => [l.kind, l.quantity, l.priceCents])).toEqual([['equipment', 1, 89_900], ['labor', 1.5, 25_000]]);
    expect(q.lines[1]).toMatchObject({ changeOrderTechnicians: 3, changeOrderCrewRateCents: 25_000, changeOrderStaffingLocked: true,
      description: '1.5 hr, 3 on site, 2 billed at $125.00/hr each' });
    expect(calculateQuote(q).standaloneLaborCents).toBe(37_500);
    await ben.post('/api/proposals/workspace').send({ command: { type: 'quote.save', quoteId: q.id,
      patch: { lines: [q.lines[0], { ...q.lines[1], priceCents: 75_000 }] } }, revision: (await ws(ben)).revision }).expect(422);
    expect((await ben.post(`/api/proposals/os/change-orders/${coId}/proposal`).send({})).body).toMatchObject({ created: false, refId: made.body.refId });
    expect((await ben.get(`/api/jobs/${j!.id}/summary`)).body.source).toBe('dtools');
    expect((await ben.get(`/api/proposals/os/jobs/${j!.id}/change-order-proposals`)).body.links).toHaveLength(1);
  });

  it('FLD-124 only Proposals users reach these routes; viewers cannot change; technicians never', async () => {
    const { customerId } = await setup();
    await createUser({ email: 'va@example.com', role: 'virtual_assistant' });
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const va = await loggedIn('va@example.com');
    const tech = await loggedIn('tech@example.com');
    expect((await tech.get('/api/proposals/os/rules')).status).toBe(403);
    expect((await tech.get('/api/proposals/os/customers?q=jane')).status).toBe(403);
    expect((await va.get('/api/proposals/os/customers?q=jane')).body.customers).toEqual([expect.objectContaining({ id: customerId, name: 'Jane Smith' })]);
    expect((await va.post('/api/proposals/os/proposals').send({ customerId, name: 'X' })).status).toBe(403);
  });

  it('FLD-125 existing clients link to CRM customers with the matcher (no duplicates)', async () => {
    const { customerId, ben } = await setup();
    const save = await ben.post('/api/proposals/workspace').send({ command: { type: 'client.save', client: { name: 'Jane Smith', email: 'jane@example.com' } }, revision: (await ws(ben)).revision });
    expect(save.status).toBe(200);
    const r = await ben.post('/api/proposals/os/clients/link-all').send({});
    expect(r.body).toMatchObject({ total: 1, linked: 1, waiting: 0 });
    expect((await db.select().from(customers).where(eq(customers.id, customerId))).length).toBe(1);
    expect((await db.select().from(customers)).length).toBe(1);
  });
});
