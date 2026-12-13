// Client portal (docs/features/client-portal.md, CLP-xxx): sending proposals and change orders (held while the
// switches are off), view tracking, optional items and the accepted snapshot, sign → accept → deposit, change orders
// sent, accepted, signed and paid, and the security of the per-job portal link. Invoicing (P1) is faked here with the
// contract's exact signatures; no email, text or payment ever leaves.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { randomBytes } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { changeOrders, clientDocuments, customers, notifications, projects, properties, signDocuments, timelineEvents, users } from '@shared/schema';
import type { QuoteLine } from '@shared/proposals/schemas';
import { setProposalsContext } from '../../server/proposals';
import { resetEnvCache } from '../../server/env';
import { setEmailSender, type EmailMessage } from '../../server/platform/email';
import { emitPaymentRecorded } from '../../server/money/events';
import { runReminders } from '../../server/proposals/portal/reminders';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { PNG } from './sign-fixtures';

// ---- A fake of P1's invoicing contract (server/money/invoices-api.ts) ----
const fake = vi.hoisted(() => ({ invoices: new Map<string, { invoiceId: string; number: string; payUrl: string; input: Record<string, unknown> }>(), n: 0 }));
vi.mock('../../server/money/invoices-api', async () => {
  const { emitInvoiceIssued } = await import('../../server/money/events');
  return {
    issueInvoice: vi.fn(async (db: never, input: { sourceKey: string; kind: string; jobId: string | null; customerId: string | null; amountCents: number; dueDate?: string | null; milestoneId?: string | null; changeOrderId?: string | null }) => {
      const existing = fake.invoices.get(input.sourceKey);
      if (existing) return { invoiceId: existing.invoiceId, number: existing.number, payUrl: existing.payUrl };
      const n = ++fake.n;
      const row = { invoiceId: `inv_${n}`, number: `INV-${1000 + n}`, payUrl: `https://os.example.test/pay/tok${n}`, input };
      fake.invoices.set(input.sourceKey, row);
      await emitInvoiceIssued(db, { invoiceId: row.invoiceId, number: row.number, kind: input.kind as never, jobId: input.jobId, customerId: input.customerId, amountCents: input.amountCents, dueDate: input.dueDate ?? null, issuedAt: new Date().toISOString(), milestoneId: input.milestoneId ?? null, changeOrderId: input.changeOrderId ?? null });
      return { invoiceId: row.invoiceId, number: row.number, payUrl: row.payUrl };
    }),
    invoicePayUrl: vi.fn(async (_db: never, id: string) => {
      const row = [...fake.invoices.values()].find((r) => r.invoiceId === id);
      if (!row) throw new Error('no such invoice');
      return row.payUrl;
    }),
  };
});

const sent: EmailMessage[] = [];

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
  fake.invoices.clear();
  sent.length = 0;
  setEmailSender({ async send(m) { sent.push(m); return { ok: true, status: 200, id: `em_${sent.length}` }; }, async status() { return { ok: true }; } });
});
afterEach(() => {
  setEmailSender(undefined);
  delete process.env.OUTBOUND_ENABLED;
  delete process.env.RESEND_API_KEY;
  resetEnvCache();
});

const line = (o: Partial<QuoteLine> & Pick<QuoteLine, 'id' | 'name'>): QuoteLine => ({
  productId: null, sku: '', quantity: 1, costCents: 0, priceCents: 0, laborHours: 0, location: '', system: '', phase: '', category: '', taxable: true,
  kind: 'equipment', description: '', optional: false, selected: true, optionGroup: '', laborType: '', laborRateCents: null, laborCostCents: null,
  imageUrl: '', manufacturer: '', model: '', ruleKey: '', msrpCents: null, ...o,
});

const LINES = [
  line({ id: 'ln_tv', name: '75" TV', manufacturer: 'Sony', model: 'XR75', quantity: 1, priceCents: 200_000, costCents: 150_000, laborHours: 2, location: 'Living room', system: 'Video', imageUrl: 'https://img.example.test/tv.png' }),
  line({ id: 'ln_prog', name: 'Programming', kind: 'labor', quantity: 4, priceCents: 12_500 }),
  line({ id: 'ln_arc', name: 'Sonos Arc soundbar', manufacturer: 'Sonos', model: 'ARC', priceCents: 99_900, costCents: 70_000, laborHours: 1, location: 'Living room', system: 'Audio', optional: true, selected: false }),
  line({ id: 'ln_urc', name: 'URC remote', priceCents: 50_000, costCents: 30_000, location: 'Living room', system: 'Control', optional: true, selected: true, optionGroup: 'Remote' }),
  line({ id: 'ln_c4', name: 'Control4 remote', priceCents: 80_000, costCents: 50_000, location: 'Living room', system: 'Control', optional: true, selected: false, optionGroup: 'Remote' }),
];

type Agent = Awaited<ReturnType<typeof loggedIn>>;
const ws = async (a: Agent) => (await a.get('/api/proposals/workspace')).body;

async function setup() {
  await createUser({ email: 'ben@example.com', name: 'Ben', role: 'admin' });
  await createUser({ email: 'pm@example.com', name: 'Mike', role: 'project_manager' });
  await createUser({ email: 'tech@example.com', name: 'Jules', role: 'technician' });
  const [c] = await db.insert(customers).values({ displayName: 'Jane Smith', email: 'jane@example.com', phone: '2155550100', mobile: '2155550100', firstName: 'Jane' }).returning();
  await db.insert(properties).values({ customerId: c!.id, address1: '10 Main St', city: 'Philadelphia', state: 'PA', postalCode: '19103' });
  return { customerId: c!.id, ben: await loggedIn('ben@example.com'), pm: await loggedIn('pm@example.com'), tech: await loggedIn('tech@example.com') };
}

/** A priced, rule-checked proposal with optional items and alternates, ready to send. */
async function proposal(a: Agent, customerId: string) {
  const made = await a.post('/api/proposals/os/proposals').send({ customerId, name: 'Smith living room', crew: 'with_alman', paymentTermsKey: 'standard' });
  expect(made.status).toBe(201);
  const quoteId = made.body.quoteId as string;
  const saved = await a.post('/api/proposals/workspace').send({ command: { type: 'quote.save', quoteId, patch: { lines: LINES } }, revision: (await ws(a)).revision });
  expect(saved.status).toBe(200);
  expect((await a.post(`/api/proposals/os/quotes/${quoteId}/apply-rules`).send({})).status).toBe(200);
  return quoteId;
}

const tokenOf = (url: string) => /\/portal\/([A-Za-z0-9_-]{43})/.exec(url)![1]!;
const pubOf = (url: string) => /\/proposals\/(pub_[A-Za-z0-9_]+)/.exec(url)![1]!;

async function signInline(signToken: string) {
  const view = (await request(app).get(`/api/public/sign/${signToken}`)).body;
  const values: Record<string, string> = {};
  for (const f of view.fields) values[f.id] = f.type === 'signature' ? PNG : 'x';
  const signed = await request(app).post(`/api/public/sign/${signToken}`).send({ consent: true, values, methods: Object.fromEntries(view.fields.filter((f: { type: string }) => f.type === 'signature').map((f: { id: string }) => [f.id, 'typed'])) });
  expect(signed.status).toBe(200);
  expect(signed.body.completed).toBe(true);
}

describe('CLP-010..015 sending a proposal', () => {
  it('holds email and texts while the switches are off, Copy link always works, and everything is on the timeline', async () => {
    const { customerId, pm, tech } = await setup();
    const quoteId = await proposal(pm, customerId);

    const status0 = (await pm.get(`/api/client-portal/proposals/${quoteId}`)).body;
    expect(status0.document).toBeNull();
    expect(status0.recipients[0]).toMatchObject({ name: 'Jane Smith', email: 'jane@example.com' });
    expect(status0.channels.email.held).toMatch(/switched off/);
    expect(status0.defaultMessage).toMatch(/\{firstName\}/);

    const res = await pm.post(`/api/client-portal/proposals/${quoteId}/send`).send({ emails: ['jane@example.com'], phones: ['2155550100'], message: 'Hi {firstName}, here it is.' });
    expect(res.status).toBe(200);
    expect(res.body.url).toMatch(/^https:\/\/os\.example\.test\/portal\/[A-Za-z0-9_-]{43}\/proposals\/pub_/);
    expect(res.body.sends.map((s: { channel: string; status: string }) => [s.channel, s.status])).toEqual([['email', 'held'], ['sms', 'held']]);
    expect(res.body.sends[0].detail).toMatch(/Client email is switched off/);
    expect(sent).toHaveLength(0);
    expect((await db.execute(sql`select count(*)::int as n from autosms.messages`)).rows[0]).toEqual({ n: 0 });
    expect(res.body.document).toMatchObject({ firstSentAt: expect.any(String), viewCount: 0 });
    // Presented, and the proposal's job exists (stage Proposal) with its portal.
    expect((await ws(pm)).quotes.find((q: { id: string }) => q.id === quoteId).status).toBe('presented');
    const titles = (await db.select().from(timelineEvents).where(eq(timelineEvents.customerId, customerId))).map((t) => t.title);
    expect(titles.some((t) => /ready to send \(held\)/.test(t))).toBe(true);
    expect(titles.some((t) => /put on the client portal/.test(t))).toBe(true);

    // Copy link: same portal link, recorded, nothing sent.
    const link = await pm.post(`/api/client-portal/proposals/${quoteId}/link`).send({});
    expect(link.status).toBe(200);
    expect(tokenOf(link.body.url)).toBe(tokenOf(res.body.url));
    const status = (await pm.get(`/api/client-portal/proposals/${quoteId}`)).body;
    expect(status.sends.map((s: { channel: string }) => s.channel)).toEqual(['link', 'sms', 'email']);
    expect(status.link).toBe(link.body.url);

    // Technicians cannot send; bots (tokens) cannot either (session only).
    expect((await tech.post(`/api/client-portal/proposals/${quoteId}/send`).send({ emails: ['jane@example.com'] })).status).toBe(403);
  });

  it('sends the email only with the switch on AND OUTBOUND_ENABLED, from the send-from address, with the link', async () => {
    const { customerId, ben, pm } = await setup();
    const quoteId = await proposal(pm, customerId);
    // Switch on, but OUTBOUND_ENABLED is off: still held.
    expect((await pm.put('/api/client-portal/settings').send({ emailEnabled: true })).status).toBe(403);
    const saved = await ben.put('/api/client-portal/settings').send({ emailEnabled: true, fromEmail: 'ben@protech.example', fromName: 'Ben at ProTech' });
    expect(saved.status).toBe(200);
    expect(saved.body.status.email.held).toMatch(/OUTBOUND_ENABLED/);
    let res = await pm.post(`/api/client-portal/proposals/${quoteId}/send`).send({ emails: ['jane@example.com'] });
    expect(res.body.sends[0]).toMatchObject({ status: 'held', detail: expect.stringMatching(/OUTBOUND_ENABLED/) });
    expect(sent).toHaveLength(0);

    process.env.OUTBOUND_ENABLED = 'true';
    process.env.RESEND_API_KEY = 're_test_not_a_key';
    resetEnvCache();
    res = await pm.post(`/api/client-portal/proposals/${quoteId}/send`).send({ emails: ['jane@example.com'] });
    expect(res.body.sends[0]).toMatchObject({ channel: 'email', status: 'sent', recipient: 'jane@example.com' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ from: 'Ben at ProTech <ben@protech.example>', to: 'jane@example.com' });
    expect(sent[0]!.subject).toMatch(/Smith living room|proposal/i);
    expect(sent[0]!.html).toContain(res.body.url);
    expect(sent[0]!.text).toMatch(/^Hi Jane,/);
    const audits = (await db.execute(sql`select action from core.audit_log where action like 'client_portal.%' order by at`)).rows.map((r) => (r as { action: string }).action);
    expect(audits).toEqual(['client_portal.settings_updated', 'client_portal.proposal_sent', 'client_portal.proposal_sent']);
  });
});

describe('CLP-030..033 opens and views', () => {
  it('counts the client’s opens (not ProTech people’s), tells Ben once at the first open and puts it on the timeline', async () => {
    const { customerId, ben, pm } = await setup();
    const quoteId = await proposal(pm, customerId);
    const { url } = (await pm.post(`/api/client-portal/proposals/${quoteId}/link`).send({})).body;
    const token = tokenOf(url), pub = pubOf(url);
    const detail = await request(app).get(`/api/public/portal/${token}/proposals/${pub}`);
    expect(detail.status).toBe(200);
    expect(detail.headers['x-robots-tag']).toMatch(/noindex/);
    expect(detail.headers['cache-control']).toBe('no-store');
    expect(detail.body).toMatchObject({ state: 'open', canSign: true, supersededBy: null });
    expect(JSON.stringify(detail.body)).not.toMatch(/costCents|marginPercent|ln_tv|ln_arc|tenant/);

    await request(app).post(`/api/public/portal/${token}/proposals/${pub}/view`).send({});
    await request(app).post(`/api/public/portal/${token}/proposals/${pub}/view`).send({});
    await ben.post(`/api/public/portal/${token}/proposals/${pub}/view`).send({}); // Ben checking the link: not counted
    const status = (await pm.get(`/api/client-portal/proposals/${quoteId}`)).body.document;
    expect(status).toMatchObject({ viewCount: 2, firstViewedAt: expect.any(String) });
    const [benUser] = await db.select().from(users).where(eq(users.email, 'ben@example.com'));
    const notes = await db.select().from(notifications).where(and(eq(notifications.userId, benUser!.id), eq(notifications.kind, 'client_viewed')));
    expect(notes).toHaveLength(1);
    const timeline = (await db.select().from(timelineEvents).where(eq(timelineEvents.customerId, customerId))).map((t) => t.title);
    expect(timeline.filter((t) => /The client opened the proposal/.test(t))).toHaveLength(1);
  });
});

describe('CLP-020..028 optional items, accept, sign, deposit', () => {
  it('prices the client’s ticks, records exactly what they accepted, makes the contract follow, and hands the deposit to invoicing', async () => {
    const { customerId, pm, ben } = await setup();
    const quoteId = await proposal(pm, customerId);
    const { url } = (await pm.post(`/api/client-portal/proposals/${quoteId}/send`).send({ emails: ['jane@example.com'] })).body;
    const token = tokenOf(url), pub = pubOf(url);
    const detail = (await request(app).get(`/api/public/portal/${token}/proposals/${pub}`)).body;
    const presentedTotal = detail.document.totals.totalCents as number;
    const opts = detail.choices.options as Array<{ key: string; name: string; group: string; selected: boolean; priceCents: number | null; imageUrl: string }>;
    expect(opts.map((o) => [o.name, o.group, o.selected])).toEqual([['Sonos Arc soundbar', '', false], ['URC remote', 'Remote', true], ['Control4 remote', 'Remote', false]]);
    expect(detail.choices.plans.filter((p: { selected: boolean }) => p.selected)).toHaveLength(1);
    const arc = opts.find((o) => o.name.startsWith('Sonos'))!, urc = opts.find((o) => o.name === 'URC remote')!, c4 = opts.find((o) => o.name === 'Control4 remote')!;
    expect(arc.priceCents).toBe(99_900);

    // Price as the client ticks: the soundbar in, the Control4 remote instead of the URC one, another plan.
    const choices = { options: [arc.key, c4.key], plan: detail.choices.plans[1]?.key ?? null };
    const priced = await request(app).post(`/api/public/portal/${token}/proposals/${pub}/price`).send({ choices });
    expect(priced.status).toBe(200);
    expect(priced.body.totals.totalCents).toBeGreaterThan(presentedTotal + 99_900 + 30_000);
    expect(priced.body.paymentSchedule[0]).toMatchObject({ label: 'Deposit', amountCents: Math.round(priced.body.totals.totalCents / 2) });
    // Two alternates of one group, or a made-up key, are refused.
    expect((await request(app).post(`/api/public/portal/${token}/proposals/${pub}/price`).send({ choices: { options: [urc.key, c4.key], plan: null } })).status).toBe(400);
    expect((await request(app).post(`/api/public/portal/${token}/proposals/${pub}/price`).send({ choices: { options: ['o0'], plan: null } })).status).toBe(400);

    // Accept → a new presented copy with exactly those choices → sign inline with Sign's endpoint.
    const accept = await request(app).post(`/api/public/portal/${token}/proposals/${pub}/accept`).send({ choices, signerName: 'Jane Q. Smith' });
    expect(accept.status).toBe(200);
    expect(accept.body.publicationId).not.toBe(pub);
    expect(accept.body.signToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const old = (await request(app).get(`/api/public/portal/${token}/proposals/${pub}`)).body;
    expect(old).toMatchObject({ state: 'replaced', supersededBy: accept.body.publicationId });
    await signInline(accept.body.signToken);

    const quote = (await ws(pm)).quotes.find((q: { id: string }) => q.id === quoteId);
    expect(quote.status).toBe('accepted');
    expect(quote.acceptanceSnapshot).toMatchObject({ method: 'e_signature', publicationId: accept.body.publicationId, approverName: 'Jane Q. Smith' });
    const done = (await request(app).get(`/api/public/portal/${token}/proposals/${accept.body.publicationId}`)).body;
    expect(done.state).toBe('accepted');
    expect(done.document.totals.totalCents).toBe(priced.body.totals.totalCents);
    const included = done.document.groups.flatMap((g: { items: Array<{ name: string }> }) => g.items.map((i) => i.name));
    expect(included).toEqual(expect.arrayContaining(['Sonos Arc soundbar', 'Control4 remote']));
    expect(included).not.toContain('URC remote');
    expect(done.document.options.map((o: { name: string }) => o.name)).toEqual(['URC remote']);
    // The contract (project and job) and the milestones follow what was accepted.
    const project = (await db.execute(sql`select contract_cents, core_project_id from proposals.projects where quote_id = ${quoteId}`)).rows[0] as { contract_cents: number; core_project_id: string };
    expect(Number(project.contract_cents)).toBe(priced.body.totals.totalCents);
    const ms = (await db.execute(sql`select seq, amount_cents from core.invoice_milestones where job_id = ${project.core_project_id} order by seq`)).rows as Array<{ seq: number; amount_cents: string }>;
    expect(Number(ms[0]!.amount_cents)).toBe(priced.body.paymentSchedule[0].amountCents);

    // Signed → accepted → the deposit invoice is issued once, for the first milestone, with its pay link.
    const deposit = [...fake.invoices.values()].find((i) => i.input.kind === 'deposit')!;
    expect(deposit.input).toMatchObject({ kind: 'deposit', jobId: project.core_project_id, customerId, amountCents: Number(ms[0]!.amount_cents) });
    expect(String(deposit.input.sourceKey)).toMatch(/^milestone:/);
    const pay = await request(app).post(`/api/public/portal/${token}/proposals/${accept.body.publicationId}/deposit`).send({});
    expect(pay.body.payUrl).toBe(deposit.payUrl);
    expect(fake.invoices.size).toBe(1);
    expect(done.payment).toMatchObject({ invoiceId: deposit.invoiceId, paid: false });

    // Ben heard: opened? (no view posted), signed yes. The customer timeline shows the acceptance.
    const [benUser] = await db.select().from(users).where(eq(users.email, 'ben@example.com'));
    expect((await db.select().from(notifications).where(and(eq(notifications.userId, benUser!.id), eq(notifications.kind, 'client_signed')))).length).toBe(1);
    // The signed PDF is on the portal (and only for this job).
    const overview = (await request(app).get(`/api/public/portal/${token}`)).body;
    expect(overview.proposals).toEqual([expect.objectContaining({ id: accept.body.publicationId, state: 'accepted' })]);
    expect(overview.invoices).toEqual([expect.objectContaining({ id: deposit.invoiceId, kind: 'deposit', balanceCents: Number(ms[0]!.amount_cents), payUrl: deposit.payUrl })]);
    expect(overview.signed).toHaveLength(1);
    const pdf = await request(app).get(`/api/public/portal/${token}/signed/${overview.signed[0].id}`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');

    // The client pays (P1 reports it): marked paid, Ben told, listed on the portal.
    await emitPaymentRecorded(db, { paymentId: 'pay_1', invoiceId: deposit.invoiceId, jobId: project.core_project_id, customerId, amountCents: Number(ms[0]!.amount_cents), feeCents: 30, method: 'ach', status: 'succeeded', provider: 'stripe', providerRef: 'pi_test', receivedAt: new Date().toISOString() });
    const after = (await request(app).get(`/api/public/portal/${token}`)).body;
    expect(after.invoices[0]).toMatchObject({ balanceCents: 0, payUrl: null });
    expect(after.payments).toEqual([expect.objectContaining({ amountCents: Number(ms[0]!.amount_cents), method: 'ach', invoiceNumber: deposit.number })]);
    expect((await db.select().from(notifications).where(and(eq(notifications.userId, benUser!.id), eq(notifications.kind, 'client_paid')))).length).toBe(1);
    // Paid is money: Ben sees it, the project manager does not.
    expect((await ben.get(`/api/client-portal/proposals/${quoteId}`)).body.document.paidAt).toEqual(expect.any(String));
    expect((await pm.get(`/api/client-portal/proposals/${quoteId}`)).body.document.paidAt).toBeNull();
  });

  it('accepting without changes signs the presented copy; a deposit with invoicing not built yet falls back to the instructions', async () => {
    const { customerId, pm } = await setup();
    const quoteId = await proposal(pm, customerId);
    const { url } = (await pm.post(`/api/client-portal/proposals/${quoteId}/link`).send({})).body;
    const token = tokenOf(url), pub = pubOf(url);
    const detail = (await request(app).get(`/api/public/portal/${token}/proposals/${pub}`)).body;
    const accept = await request(app).post(`/api/public/portal/${token}/proposals/${pub}/accept`).send({ choices: detail.choices.current, signerName: 'Jane Smith' });
    expect(accept.body.publicationId).toBe(pub);
    const { issueInvoice } = await import('../../server/money/invoices-api');
    vi.mocked(issueInvoice).mockRejectedValueOnce(new Error('Invoicing is not built yet'));
    await signInline(accept.body.signToken);
    const pay = await request(app).post(`/api/public/portal/${token}/proposals/${pub}/deposit`).send({});
    expect(pay.status).toBe(200); // issued now (the mock works again)
    vi.mocked(issueInvoice).mockRejectedValueOnce(new Error('Invoicing is not built yet'));
    const [d] = await db.select().from(clientDocuments);
    await db.update(clientDocuments).set({ invoiceId: null }).where(eq(clientDocuments.id, d!.id));
    fake.invoices.clear();
    const off = await request(app).post(`/api/public/portal/${token}/proposals/${pub}/deposit`).send({});
    expect(off.status).toBe(409);
    expect(off.body.message ?? off.body.error).toMatch(/deposit instructions/);
  });
});

describe('CLP-050..058 change orders through the portal', () => {
  async function jobWithChangeOrder(ben: Agent, customerId: string, priceCents = 1_000_000) {
    const [job] = await db.insert(projects).values({ customerId, name: 'Smith theater', number: 'P-1', status: 'active', priceCents }).returning();
    const add = (body: Record<string, unknown>) => ben.post(`/api/lifecycle/jobs/${job!.id}/change-orders/items`).send(body);
    expect((await add({ kind: 'equipment', description: 'Second subwoofer', quantity: 1, unitPriceCents: 150_000 })).status).toBe(201);
    expect((await add({ kind: 'labor', description: 'Run wire to the sub', technicians: 2, hours: 1.5 })).status).toBe(201);
    const [co] = await db.select().from(changeOrders).where(eq(changeOrders.jobId, job!.id));
    return { jobId: job!.id, coId: co!.id };
  }

  it('sends (Ben approves in the same step), the client sees the price difference and new contract, accepts, signs and pays', async () => {
    const { customerId, ben, pm, tech } = await setup();
    const { jobId, coId } = await jobWithChangeOrder(ben, customerId);
    // A project manager cannot send a draft Ben has not approved; a technician sees nothing.
    expect((await pm.post(`/api/client-portal/change-orders/${coId}/send`).send({ emails: ['jane@example.com'] })).status).toBe(403);
    expect((await tech.get(`/api/client-portal/change-orders/${coId}`)).status).toBe(403);
    const res = await ben.post(`/api/client-portal/change-orders/${coId}/send`).send({ emails: ['jane@example.com'], phones: ['2155550100'] });
    expect(res.status).toBe(200);
    expect(res.body.sends.map((s: { status: string }) => s.status)).toEqual(['held', 'held']);
    const [co] = await db.select().from(changeOrders).where(eq(changeOrders.id, coId));
    expect(co).toMatchObject({ status: 'sent' });
    expect(res.body.url).toMatch(new RegExp(`/portal/[A-Za-z0-9_-]{43}/change-orders/${coId}$`));

    const token = tokenOf(res.body.url);
    const view = (await request(app).get(`/api/public/portal/${token}/change-orders/${coId}`)).body;
    const total = 150_000 + 2 * 1.5 * 12_500;
    expect(view).toMatchObject({ state: 'open', number: 1, totalCents: total, contractBeforeCents: 1_000_000, newContractCents: 1_000_000 + total });
    expect(view.lines.map((l: { description: string; amountCents: number }) => [l.description, l.amountCents])).toEqual([['Second subwoofer', 150_000], ['Run wire to the sub', 37_500]]);
    await request(app).post(`/api/public/portal/${token}/change-orders/${coId}/view`).send({});

    const accept = await request(app).post(`/api/public/portal/${token}/change-orders/${coId}/accept`).send({ signerName: 'Jane Smith' });
    expect(accept.status).toBe(200);
    expect((await request(app).get(`/api/public/portal/${token}/change-orders/${coId}`)).body.state).toBe('signing');
    await signInline(accept.body.signToken);

    const done = (await request(app).get(`/api/public/portal/${token}/change-orders/${coId}`)).body;
    expect(done).toMatchObject({ state: 'accepted', signedBy: 'Jane Smith', totalCents: total, payment: { paid: false } });
    const [doc] = await db.select().from(signDocuments).where(eq(signDocuments.status, 'Completed'));
    expect(doc).toMatchObject({ customerId });
    // The change-order invoice is issued once (kind change_order), and Pay returns its link.
    const inv = [...fake.invoices.values()].find((i) => i.input.kind === 'change_order')!;
    expect(inv.input).toMatchObject({ kind: 'change_order', jobId, changeOrderId: coId, amountCents: total, sourceKey: `change-order:${coId}` });
    expect((await request(app).post(`/api/public/portal/${token}/change-orders/${coId}/pay`).send({})).body.payUrl).toBe(inv.payUrl);
    // Ben was told it was opened and signed; it is on the customer's timeline.
    const [benUser] = await db.select().from(users).where(eq(users.email, 'ben@example.com'));
    const kinds = (await db.select().from(notifications).where(eq(notifications.userId, benUser!.id))).map((n) => n.kind);
    expect(kinds).toEqual(expect.arrayContaining(['client_viewed', 'client_signed']));
    const titles = (await db.select().from(timelineEvents).where(eq(timelineEvents.projectId, jobId))).map((t) => t.title);
    expect(titles).toEqual(expect.arrayContaining([expect.stringMatching(/Change order 1.*accepted and signed/)]));
    // A second change order on the job now starts from the new contract total.
    const overview = (await request(app).get(`/api/public/portal/${token}`)).body;
    expect(overview.changeOrders).toEqual([expect.objectContaining({ id: coId, state: 'accepted' })]);
    expect(overview.signed).toHaveLength(1);
    // Paid.
    await emitPaymentRecorded(db, { paymentId: 'pay_co', invoiceId: inv.invoiceId, jobId, customerId, amountCents: total, feeCents: null, method: 'card', status: 'succeeded', provider: 'stripe', providerRef: 'pi_x', receivedAt: new Date().toISOString() });
    expect((await request(app).get(`/api/public/portal/${token}/change-orders/${coId}`)).body.payment.paid).toBe(true);
  });

  it('the client can decline with a reason (Ben is told); an accepted change order flows into the ProTech OS proposal project', async () => {
    const { customerId, ben, pm } = await setup();
    // A job made from an accepted ProTech OS proposal.
    const quoteId = await proposal(pm, customerId);
    const { url } = (await pm.post(`/api/client-portal/proposals/${quoteId}/link`).send({})).body;
    const token = tokenOf(url), pub = pubOf(url);
    const a = await request(app).post(`/api/public/portal/${token}/proposals/${pub}/accept`).send({ signerName: 'Jane Smith' });
    await signInline(a.body.signToken);
    const project = (await db.execute(sql`select id, contract_cents, core_project_id from proposals.projects where quote_id = ${quoteId}`)).rows[0] as { id: string; contract_cents: string; core_project_id: string };
    const jobId = project.core_project_id;
    const contract = Number(project.contract_cents);

    // Change order 1: declined with a reason.
    await ben.post(`/api/lifecycle/jobs/${jobId}/change-orders/items`).send({ kind: 'equipment', description: 'Outdoor speakers', quantity: 2, unitPriceCents: 40_000 });
    const [co1] = await db.select().from(changeOrders).where(eq(changeOrders.jobId, jobId));
    await ben.post(`/api/client-portal/change-orders/${co1!.id}/link`).send({});
    expect((await request(app).post(`/api/public/portal/${token}/change-orders/${co1!.id}/decline`).send({ reason: '' })).status).toBe(400);
    const declined = await request(app).post(`/api/public/portal/${token}/change-orders/${co1!.id}/decline`).send({ reason: 'Too much for now, maybe next spring.' });
    expect(declined.status).toBe(200);
    const v1 = (await request(app).get(`/api/public/portal/${token}/change-orders/${co1!.id}`)).body;
    expect(v1).toMatchObject({ state: 'declined', declineReason: 'Too much for now, maybe next spring.', contractBeforeCents: contract });
    expect((await request(app).post(`/api/public/portal/${token}/change-orders/${co1!.id}/accept`).send({ signerName: 'Jane Smith' })).status).toBe(409);
    const [benUser] = await db.select().from(users).where(eq(users.email, 'ben@example.com'));
    expect((await db.select().from(notifications).where(and(eq(notifications.userId, benUser!.id), eq(notifications.kind, 'client_declined')))).length).toBe(1);

    // Change order 2 (approved by Ben first, sent by the project manager): accepted → applied to the project.
    await ben.post(`/api/lifecycle/jobs/${jobId}/change-orders/items`).send({ kind: 'equipment', description: 'Wall mount', quantity: 1, unitPriceCents: 25_000 });
    const [co2] = (await db.select().from(changeOrders).where(eq(changeOrders.jobId, jobId))).filter((c) => c.id !== co1!.id);
    expect((await ben.post(`/api/lifecycle/change-orders/${co2!.id}/send`)).status).toBe(200);
    expect((await ben.post(`/api/lifecycle/change-orders/${co2!.id}/approve`).send({})).status).toBe(200);
    const sent2 = await pm.post(`/api/client-portal/change-orders/${co2!.id}/send`).send({ emails: ['jane@example.com'] });
    expect(sent2.status).toBe(200);
    const acc = await request(app).post(`/api/public/portal/${token}/change-orders/${co2!.id}/accept`).send({ signerName: 'Jane Smith' });
    await signInline(acc.body.signToken);
    const after = (await db.execute(sql`select contract_cents from proposals.projects where id = ${project.id}`)).rows[0] as { contract_cents: string };
    expect(Number(after.contract_cents)).toBe(contract + 25_000);
    const applied = (await db.execute(sql`select status, applied_at from proposals.change_orders where project_id = ${project.id}`)).rows as Array<{ status: string; applied_at: string | null }>;
    expect(applied).toEqual([expect.objectContaining({ status: 'accepted', applied_at: expect.any(String) })]);
    const [job] = await db.select().from(projects).where(eq(projects.id, jobId));
    expect(Number(job!.priceCents)).toBe(contract + 25_000);
    const v2 = (await request(app).get(`/api/public/portal/${token}/change-orders/${co2!.id}`)).body;
    expect(v2).toMatchObject({ state: 'accepted', contractBeforeCents: contract, newContractCents: contract + 25_000 });
  });
});

describe('CLP-040..046 the portal link', () => {
  it('is per job, unguessable, never cached or indexed, rate-limited, and only shows that job’s documents', async () => {
    const { customerId, ben, pm } = await setup();
    const quoteId = await proposal(pm, customerId);
    const { url } = (await pm.post(`/api/client-portal/proposals/${quoteId}/link`).send({})).body;
    const token = tokenOf(url), pub = pubOf(url);
    const page = await request(app).get(`/api/public/portal/${token}`);
    expect(page.status).toBe(200);
    expect(page.headers['x-robots-tag']).toMatch(/noindex/);
    expect(page.headers['referrer-policy']).toBe('no-referrer');
    expect(page.body).toMatchObject({ customerName: 'Jane Smith', job: { name: expect.any(String) }, proposals: [expect.objectContaining({ id: pub, state: 'open' })] });
    expect(JSON.stringify(page.body)).not.toMatch(/costCents|tenant_id|sealed|token_hash/);

    expect((await request(app).get(`/api/public/portal/${'x'.repeat(43)}`)).status).toBe(404);
    expect((await request(app).get('/api/public/portal/short')).status).toBe(404);

    // Another job's portal cannot open this proposal or change order.
    const [other] = await db.insert(projects).values({ customerId, name: 'Other job', status: 'active' }).returning();
    await ben.post(`/api/lifecycle/jobs/${other!.id}/change-orders/items`).send({ kind: 'equipment', description: 'Rack fan', quantity: 1, unitPriceCents: 9_000 });
    const [co] = await db.select().from(changeOrders).where(eq(changeOrders.jobId, other!.id));
    const otherLink = (await ben.post(`/api/client-portal/change-orders/${co!.id}/link`).send({})).body.url as string;
    const otherToken = tokenOf(otherLink);
    expect(otherToken).not.toBe(token);
    expect((await request(app).get(`/api/public/portal/${otherToken}/proposals/${pub}`)).status).toBe(404);
    expect((await request(app).get(`/api/public/portal/${token}/change-orders/${co!.id}`)).status).toBe(404);
    expect((await request(app).post(`/api/public/portal/${token}/change-orders/${co!.id}/accept`).send({ signerName: 'Jane Smith' })).status).toBe(404);
    expect((await request(app).get(`/api/public/portal/${token}/signed/${co!.id}`)).status).toBe(404);
    expect((await request(app).post(`/api/public/portal/${token}/invoices/inv_99/pay`).send({})).status).toBe(404);
    // Proposal images are served only when one of this portal's proposals shows them.
    expect((await request(app).get(`/api/public/portal/${token}/assets/as_notshown123`)).status).toBe(404);

    // A new link stops the old one at once (managers only).
    const jobId = (await db.select().from(clientDocuments).where(eq(clientDocuments.refId, quoteId)))[0]!.jobId;
    expect((await pm.post(`/api/client-portal/jobs/${jobId}/new-link`).send({})).status).toBe(200); // a project manager runs the job
    expect((await request(app).get(`/api/public/portal/${token}`)).status).toBe(404);

    // Rate limit: 120 a minute per address.
    const fresh = tokenOf((await ben.get(`/api/client-portal/jobs/${jobId}`)).body.link);
    let last = 200;
    for (let i = 0; i < 125 && last !== 429; i++) last = (await request(app).get(`/api/public/portal/${fresh}`)).status;
    expect(last).toBe(429);
  });
});

describe('CLP-015 reminders', () => {
  it('are off by default; with "remind after N days" a waiting proposal gets one reminder per period (held while sending is off)', async () => {
    const { customerId, ben, pm } = await setup();
    const quoteId = await proposal(pm, customerId);
    await pm.post(`/api/client-portal/proposals/${quoteId}/send`).send({ emails: ['jane@example.com'] });
    const later = new Date(Date.now() + 5 * 86_400_000);
    expect(await runReminders(db, later)).toMatchObject({ off: true });
    await ben.put('/api/client-portal/settings').send({ remindAfterDays: 3, remindMax: 2 });
    expect(await runReminders(db, later)).toEqual({ reminded: 1, skipped: 0 });
    expect(await runReminders(db, later)).toEqual({ reminded: 0, skipped: 0 });
    const status = (await pm.get(`/api/client-portal/proposals/${quoteId}`)).body;
    expect(status.document.remindersSent).toBe(1);
    expect(status.sends[0]).toMatchObject({ channel: 'email', reminder: true, status: 'held' });
    expect(sent).toHaveLength(0);
  });
});
