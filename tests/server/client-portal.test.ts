// Client portal (docs/features/client-portal.md, CLP-xxx): sending proposals and change orders (held while the
// switches are off), view tracking, optional items and the accepted snapshot, sign → accept → deposit, change orders
// sent, accepted, signed and paid, and the security of the per-job portal link. Invoicing (P1) is faked here with the
// contract's exact signatures; no email, text or payment ever leaves.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import Stripe from 'stripe';
import { randomBytes } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { changeOrders, clientDocuments, clientSends, customers, notifications, projects, properties, signDocuments, smsMessages, timelineEvents, users } from '@shared/schema';
import { setClickSendFetch } from '../../server/autosms/clicksend';
import type { QuoteLine } from '@shared/proposals/schemas';
import { addDays } from '@shared/proposals/dates';
import { setProposalsContext } from '../../server/proposals';
import { resetEnvCache } from '../../server/env';
import { setEmailSender, type EmailMessage } from '../../server/platform/email';
import { recordManualPayment, voidManualPayment } from '../../server/money/payments';
import { runReminders } from '../../server/proposals/portal/reminders';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { PNG } from './sign-fixtures';

// ---- P1's invoicing (server/money/invoices-api.ts), real but watched: each call is recorded by source key, and a
// test can make one call fail to check the fallback to the deposit instructions.
const fake = vi.hoisted(() => ({ invoices: new Map<string, { invoiceId: string; number: string; payUrl: string; input: Record<string, unknown> }>() }));
vi.mock('../../server/money/invoices-api', async () => {
  const real = await vi.importActual<typeof import('../../server/money/invoices-api')>('../../server/money/invoices-api');
  return {
    ...real,
    issueInvoice: vi.fn(async (db: Parameters<typeof real.issueInvoice>[0], input: Parameters<typeof real.issueInvoice>[1]) => {
      const out = await real.issueInvoice(db, input);
      fake.invoices.set(input.sourceKey, { ...out, input: input as unknown as Record<string, unknown> });
      return out;
    }),
    invoicePayUrl: vi.fn(real.invoicePayUrl),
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
  setClickSendFetch(null);
  vi.unstubAllEnvs();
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
    const { customerId, ben, pm, tech } = await setup();
    const quoteId = await proposal(pm, customerId);

    const status0 = (await pm.get(`/api/client-portal/proposals/${quoteId}`)).body;
    expect(status0.document).toBeNull();
    expect(status0.recipients[0]).toMatchObject({ name: 'Jane Smith', email: 'jane@example.com' });
    expect(status0.channels.email.held).toMatch(/switched off/);
    expect(status0.defaultMessage).toMatch(/\{firstName\}/);

    const res = await ben.post(`/api/client-portal/proposals/${quoteId}/send`).send({ emails: ['jane@example.com'], phones: ['2155550100'], message: 'Hi {firstName}, here it is.' });
    expect(res.status).toBe(200);
    expect(res.body.url).toMatch(/^https:\/\/os\.example\.test\/portal\/[A-Za-z0-9_-]{43}\/proposals\/pub_/);
    expect(res.body.sends.map((s: { channel: string; status: string }) => [s.channel, s.status])).toEqual([['email', 'held'], ['sms', 'held']]);
    expect(res.body.sends[0].detail).toMatch(/Client email is switched off/);
    expect(sent).toHaveLength(0);
    expect((await db.execute(sql`select count(*)::int as n from autosms.messages`)).rows[0]).toEqual({ n: 0 });
    expect(res.body.document).toMatchObject({ firstSentAt: null, lastSentAt: null, viewCount: 0 });
    // Presented, and the proposal's job exists (stage Proposal) with its portal.
    expect((await ws(pm)).quotes.find((q: { id: string }) => q.id === quoteId).status).toBe('presented');
    const titles = (await db.select().from(timelineEvents).where(eq(timelineEvents.customerId, customerId))).map((t) => t.title);
    expect(titles.some((t) => /ready to send \(held\)/.test(t))).toBe(true);
    expect(titles.some((t) => /put on the client portal/.test(t))).toBe(true);

    // Copy link: same portal link, recorded, nothing sent.
    const link = await ben.post(`/api/client-portal/proposals/${quoteId}/link`).send({});
    expect(link.status).toBe(200);
    expect(tokenOf(link.body.url)).toBe(tokenOf(res.body.url));
    expect(link.body.document).toMatchObject({ firstSentAt: null, lastSentAt: null });
    const status = (await ben.get(`/api/client-portal/proposals/${quoteId}`)).body;
    expect(status.sends.map((s: { channel: string }) => s.channel)).toEqual(['link', 'sms', 'email']);
    expect(status.link).toBe(link.body.url);
    expect((await pm.get(`/api/client-portal/proposals/${quoteId}`)).body).toMatchObject({ canRelease: false, link: null });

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
    let res = await ben.post(`/api/client-portal/proposals/${quoteId}/send`).send({ emails: ['jane@example.com'] });
    expect(res.body.sends[0]).toMatchObject({ status: 'held', detail: expect.stringMatching(/OUTBOUND_ENABLED/) });
    expect(sent).toHaveLength(0);

    process.env.OUTBOUND_ENABLED = 'true';
    process.env.RESEND_API_KEY = 're_test_not_a_key';
    resetEnvCache();
    res = await ben.post(`/api/client-portal/proposals/${quoteId}/send`).send({ emails: ['jane@example.com'] });
    expect(res.body.sends[0]).toMatchObject({ channel: 'email', status: 'sent', recipient: 'jane@example.com' });
    expect(res.body.document).toMatchObject({ firstSentAt: expect.any(String), lastSentAt: expect.any(String) });
    const copy = await ben.post(`/api/client-portal/proposals/${quoteId}/link`).send({}).expect(200);
    expect(copy.body.document.lastSentAt).toBe(res.body.document.lastSentAt);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ from: 'Ben at ProTech <ben@protech.example>', to: 'jane@example.com' });
    expect(sent[0]!.subject).toMatch(/Smith living room|proposal/i);
    expect(sent[0]!.html).toContain(res.body.url);
    expect(sent[0]!.text).toMatch(/^Hi Jane,/);
    const audits = (await db.execute(sql`select action from core.audit_log where action like 'client_portal.%' order by at`)).rows.map((r) => (r as { action: string }).action);
    expect(audits).toEqual(['client_portal.settings_updated', 'client_portal.proposal_attempted', 'client_portal.proposal_sent', 'client_portal.proposal_link']);
  });
});

describe('CLP-030..033 opens and views', () => {
  it('uses the current shared offer on existing portal links without permitting stale signatures or private edits', async () => {
    const { customerId, ben, pm } = await setup();
    const quoteId = await proposal(pm, customerId);
    const copy = async () => {
      const { body } = await ben.post(`/api/client-portal/proposals/${quoteId}/link`).send({}).expect(200);
      expect(body.sends).toEqual([]);
      return { path: '/api/public' + new URL(body.url).pathname, id: pubOf(body.url) };
    };
    const edit = async (patch: Record<string, unknown>) => {
      for (const command of [{ type: 'quote.transition', quoteId, to: 'open' }, { type: 'quote.save', quoteId, patch }]) {
        await ben.post('/api/proposals/workspace').send({ command, revision: (await ws(ben)).revision }).expect(200);
      }
    };
    const old = await copy();
    const original = (await request(app).get(old.path).expect(200)).body;
    const oldDate = original.document.proposal.expiresOn;
    const expiresOn = addDays(oldDate, 10);
    await edit({ expiresOn });
    const withdrawn = (await request(app).get(old.path).expect(200)).body;
    expect(withdrawn).toMatchObject({ id: old.id, document: { proposal: { expiresOn: oldDate } }, canSign: false, state: 'withdrawn', choices: null });
    expect(withdrawn.reason).not.toMatch(/newer|latest|updating|replaced/i);
    await pm.post(`/api/client-portal/proposals/${quoteId}/link`).send({}).expect(403);
    // A staff-only presentation is a snapshot, not a customer publication.
    const publications = '/api/proposals/proposals';
    const current = (await ben.get(publications + '?quoteId=' + quoteId).expect(200)).body.current;
    const internal = (await ben.post(publications).send({ quoteId, expectedFingerprint: current.fingerprint, action: 'present' }).expect(201)).body.publication;
    const stillPrivate = (await request(app).get(old.path).expect(200)).body;
    expect(stillPrivate.document).toEqual(original.document);
    expect(stillPrivate.canSign).toBe(false);
    expect(stillPrivate.reason).not.toMatch(/newer|latest|updating|replaced/i);
    await request(app).get(old.path.replace(old.id, internal.id)).expect(404);
    const replacement = await copy();
    const refreshed = (await request(app).get(old.path).expect(200)).body;
    expect(refreshed).toMatchObject({ id: replacement.id, state: 'open', canSign: true, reason: null, document: { proposal: { expiresOn } } });
    expect(refreshed).toEqual((await request(app).get(replacement.path).expect(200)).body);
    expect(refreshed).not.toHaveProperty('supersededBy');
    expect(refreshed).not.toHaveProperty('expiryUpdated');
    await request(app).post(old.path + '/price').send({ choices: original.choices.current }).expect(409);
    await request(app).post(old.path + '/accept').send({ signerName: 'Jane Smith' }).expect(409);

    // Restoring an already shared date reuses the original snapshot and URL,
    // even when another publication has a more recent shared_at.
    await edit({ expiresOn: oldDate });
    expect(await copy()).toEqual(old);
    const restored = (await request(app).get(replacement.path).expect(200)).body;
    expect(restored).toEqual(original);
    const home = old.path.split('/proposals/')[0];
    expect((await request(app).get(home).expect(200)).body.proposals).toMatchObject([{ id: old.id, state: 'open' }]);

    // A signature session opened before an edit is never valid against another offer.
    const initial = (await request(app).post(old.path + '/accept').send({ signerName: 'Jane Smith' }).expect(200)).body;
    await edit({ expiresOn: addDays(expiresOn, -2), lines: LINES.map(l => l.id === 'ln_tv' ? { ...l, priceCents: 220_000 } : l) });
    await ben.post(`/api/proposals/os/quotes/${quoteId}/apply-rules`).send({}).expect(200);
    expect((await request(app).get(old.path).expect(200)).body.document).toEqual(original.document);
    const revised = await copy();
    const active = (await request(app).get(revised.path).expect(200)).body;
    expect(active.id).toBe(revised.id);
    expect(active.document.totals.totalCents).toBeGreaterThan(original.document.totals.totalCents);
    expect(active.state).toBe('open');
    for (const link of [old, replacement]) {
      expect((await request(app).get(link.path).expect(200)).body).toEqual(active);
      await request(app).post(link.path + '/price').send({ choices: original.choices.current }).expect(409);
      const blocked = await request(app).post(link.path + '/accept').send({ signerName: 'Jane Smith', choices: original.choices.current }).expect(409);
      expect(blocked.text).not.toMatch(/newer|latest|replaced/i);
    }
    await request(app).get('/api/public/sign/' + initial.signToken).expect(410);
    await request(app).post(revised.path + '/price').send({ choices: active.choices.current }).expect(200);
    expect((await request(app).get(home).expect(200)).body.proposals).toMatchObject([{ id: revised.id, totalCents: active.document.totals.totalCents }]);
    const job = (await db.select().from(clientDocuments).where(eq(clientDocuments.refId, quoteId)))[0]!.jobId;
    await ben.post(`/api/client-portal/jobs/${job}/new-link`).send({}).expect(200);
    for (const link of [old, replacement, revised]) await request(app).get(link.path).expect(404);
    expect(sent).toHaveLength(0);
  });

  it('counts the client’s opens (not ProTech people’s), tells Ben once at the first open and puts it on the timeline', async () => {
    const { customerId, ben, pm } = await setup();
    const quoteId = await proposal(pm, customerId);
    const { url } = (await ben.post(`/api/client-portal/proposals/${quoteId}/link`).send({})).body;
    const token = tokenOf(url), pub = pubOf(url);
    const detail = await request(app).get(`/api/public/portal/${token}/proposals/${pub}`);
    expect(detail.status).toBe(200);
    expect(detail.headers['x-robots-tag']).toMatch(/noindex/);
    expect(detail.headers['cache-control']).toBe('no-store');
    expect(detail.body).toMatchObject({ id: pub, state: 'open', canSign: true, reason: null });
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
    const { url } = (await ben.post(`/api/client-portal/proposals/${quoteId}/send`).send({ emails: ['jane@example.com'] })).body;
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
    expect(old).toMatchObject({ id: accept.body.publicationId, state: 'signing', reason: null });
    expect(old.document.totals.totalCents).toBe(priced.body.totals.totalCents);
    await signInline(accept.body.signToken);

    const quote = (await ws(pm)).quotes.find((q: { id: string }) => q.id === quoteId);
    expect(quote.status).toBe('accepted');
    expect(quote.acceptanceSnapshot).toMatchObject({ method: 'e_signature', publicationId: accept.body.publicationId, approverName: 'Jane Q. Smith' });
    const done = (await request(app).get(`/api/public/portal/${token}/proposals/${accept.body.publicationId}`)).body;
    expect(done).toMatchObject({ id: accept.body.publicationId, state: 'accepted', canSign: false, reason: null });
    expect((await request(app).get(`/api/public/portal/${token}/proposals/${pub}`).expect(200)).body).toEqual(done);
    await request(app).post(`/api/public/portal/${token}/proposals/${pub}/deposit`).send({}).expect(409);
    expect(done.document.proposal.expiresOn).toBe(detail.document.proposal.expiresOn);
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

    // Another document on the job cannot inherit this proposal's deposit.
    const [other] = await db.insert(clientDocuments).values({ jobId: project.core_project_id, customerId,
      kind: 'proposal', title: 'Earlier version', refId: 'unrelated', acceptedAt: new Date(), signedAt: new Date(),
      invoiceId: deposit.invoiceId }).returning();
    const full = Number(ms[0]!.amount_cents);
    const page = `/api/public/portal/${token}/proposals/${accept.body.publicationId}`;
    await recordManualPayment(db, { invoiceId: deposit.invoiceId, amountCents: 1_000, method: 'check', userId: benUser!.id });
    expect((await request(app).get(page)).body.payment).toMatchObject({ paid: false, state: 'partial', paidCents: 1_000, balanceCents: full - 1_000 });
    expect((await db.select().from(notifications).where(eq(notifications.kind, 'client_paid')))).toHaveLength(0);
    const last = await recordManualPayment(db, { invoiceId: deposit.invoiceId, amountCents: full - 1_000, method: 'ach', userId: benUser!.id });
    await request(app).post(page + '/deposit').send({}).expect(409);
    expect((await db.select().from(clientDocuments).where(eq(clientDocuments.id, other!.id)))[0]!.paidAt).toBeNull();
    const after = (await request(app).get(`/api/public/portal/${token}`)).body;
    expect(after.invoices[0]).toMatchObject({ balanceCents: 0, payUrl: null });
    expect(after.payments).toEqual(expect.arrayContaining([
      expect.objectContaining({ amountCents: full - 1_000, method: 'ach', invoiceNumber: deposit.number }),
      expect.objectContaining({ amountCents: 1_000, method: 'check', invoiceNumber: deposit.number }),
    ]));
    expect((await db.select().from(notifications).where(and(eq(notifications.userId, benUser!.id), eq(notifications.kind, 'client_paid')))).length).toBe(1);
    // Paid is money: Ben sees it, the project manager does not.
    expect((await ben.get(`/api/client-portal/proposals/${quoteId}`)).body.document.paidAt).toEqual(expect.any(String));
    expect((await pm.get(`/api/client-portal/proposals/${quoteId}`)).body.document.paidAt).toBeNull();
    await voidManualPayment(db, last.id, benUser!.id, 'Returned');
    expect((await request(app).get(page)).body.payment).toMatchObject({ state: 'partial', paidAt: null, balanceCents: full - 1_000 });
    expect((await ben.get(`/api/client-portal/proposals/${quoteId}`)).body.document.paidAt).toBeNull();
  });

  it('accepting without changes signs the presented copy; a deposit with invoicing not built yet falls back to the instructions', async () => {
    const { customerId, ben, pm } = await setup();
    const quoteId = await proposal(pm, customerId);
    const { url } = (await ben.post(`/api/client-portal/proposals/${quoteId}/link`).send({})).body;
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


describe('CLP-014 receipt history and safe resends', () => {
  async function ready() {
    const { ben, pm, customerId, tech } = await setup();
    const quoteId = await proposal(ben, customerId);
    const path = '/api/client-portal/proposals/' + quoteId;
    await ben.post(path + '/link').send({}).expect(200);
    await ben.put('/api/client-portal/settings').send({ emailEnabled: true, smsEnabled: true, fromEmail: 'test@example.test', remindAfterDays: 1 }).expect(200);
    vi.stubEnv('OUTBOUND_ENABLED', 'true');
    vi.stubEnv('RESEND_API_KEY', 're_test_not_a_key');
    vi.stubEnv('CLICKSEND_USERNAME', 'fake');
    vi.stubEnv('CLICKSEND_API_KEY', 'fake');
    vi.stubEnv('CLICKSEND_FROM', '+12155550198');
    resetEnvCache();
    const who = (await db.select().from(users).where(eq(users.email, 'ben@example.com')))[0]!;
    const token = (await ben.post('/api/admin/tokens').send({ name: 'Fixture', userId: who.id, scopes: ['proposals:write','crm:read','projects:read'] }).expect(201)).body.token;
    const agent = (endpoint: string, body: object) => request(app).post(endpoint).set('Authorization', 'Bearer ' + token).send(body);
    return { ben, pm, customerId, tech, quoteId, path, agent };
  }

  it('reserves the email before dispatch and requires a fresh reviewed attempt for every deliberate resend', async () => {
    const { ben, path } = await ready();
    const keys: string[] = [];
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const provider = new Promise<void>(resolve => { started = resolve; });
    setEmailSender({
      async send(_payload, key) { keys.push(key); started(); await wait; return { ok: true, status: 200, id: 'fixture-' + keys.length }; },
      async status() { throw new Error('No receipt lookup required'); },
    });
    const send = (reviewed?: string[]) => ben.post(path + '/send').send({ emails: ['jane@example.com'], reviewed });
    const first = send().then(r => r);
    await provider;
    try {
      expect((await ben.get(path)).body.reviews).toMatchObject([{ blocked: true, status: 'sending' }]);
      await send().expect(409);
    } finally { release(); }
    const result = await first;
    expect(result.status).toBe(200);
    const id = result.body.sends[0].id;
    expect(keys).toEqual(['client-portal-' + id]);
    await send().expect(409);
    const double = await Promise.all([send([id]), send([id])]);
    expect(double.map(r => r.status).sort()).toEqual([200,409]);
    expect(new Set(keys).size).toBe(2);
    await send([id]).expect(409);
    expect(keys).toHaveLength(2);
    const history = await db.select().from(clientSends).where(eq(clientSends.channel,'email'));
    expect(history.map(h => h.retryOf)).toEqual([null,id]);
    expect(history.every(h => h.status === 'sent')).toBe(true);
    expect((await ben.get(path)).body.document.firstSentAt).toBe(result.body.document.firstSentAt);
  });

  it('checks the exact provider reference, keeps failed lookups held and gives agents a private readback only', async () => {
    const { ben, pm, path, quoteId, agent } = await ready();
    const sentTo: string[] = [];
    const lookups: string[] = [];
    let verified = false;
    setEmailSender({
      async send(m) {
        sentTo.push(m.to);
        return sentTo.length === 1 ? { ok: false, status: 503, id: 'ambiguous-reference' }
          : { ok: true, status: 202, id: 'accepted-' + sentTo.length };
      },
      async status(id) {
        lookups.push(id);
        if (!verified) throw new Error('Provider unavailable');
        return { ok: true, lastEvent: 'delivered' };
      },
    });
    const address = 'jane@example.com';
    const result = (await ben.post(path + '/send').send({ emails: [address] }).expect(200)).body;
    const attemptId = result.sends[0].id;
    const endpoint = path + '/check-delivery';
    await pm.post(endpoint).send({ attemptId }).expect(403);
    await agent(endpoint, { attemptId }).expect(403);
    await ben.post(endpoint).send({ attemptId, providerId: 'wrong' }).expect(400);
    await ben.post(endpoint).send({ attemptId }).expect(409);
    await ben.post(path + '/send').send({ emails: ['other@example.test', address], reviewed:[attemptId] }).expect(409);
    expect(sentTo).toEqual([address]);
    const state = (await agent('/api/agent/tools/proposals_sharing_status', { quoteId }).expect(200)).body.result;
    expect(state.delivery).toEqual([{channel:'email',status:'uncertain',heldForVerification:true}]);
    expect(JSON.stringify(state)).not.toMatch(/ambiguous-reference|jane@|portal\/|attemptId/i);
    expect(lookups).toEqual(['ambiguous-reference']);
    await ben.post(path + '/send').send({ emails: ['other@example.test'] }).expect(200);
    verified = true;
    await ben.post(endpoint).send({ attemptId }).expect(200);
    expect(lookups).toEqual(['ambiguous-reference','ambiguous-reference']);
    expect(sentTo).toEqual([address,'other@example.test']);
    await ben.post(path + '/send').send({ emails: [address] }).expect(409);
    await ben.post(path + '/send').send({ emails: [address], reviewed:[attemptId] }).expect(200);
    expect(sentTo).toEqual([address,'other@example.test',address]);
    await Promise.all([runReminders(db, new Date(Date.now()+2*86400_000)), runReminders(db, new Date(Date.now()+2*86400_000))]);
    expect(sentTo).toHaveLength(3);
    expect(await db.select().from(clientSends).where(eq(clientSends.reminder,true))).toMatchObject([{ status:'held' }]);
  });

  it('keeps a missing SMS reference held by normalized destination and never silently approves a queued text', async () => {
    const { ben, path } = await ready();
    await ben.patch('/api/autosms/settings').send({ globalSendEnabled:true, sendMode:'auto' }).expect(200);
    let calls = 0;
    setClickSendFetch(async () => {
      calls++;
      return new Response(JSON.stringify({ response_code:'SUCCESS', data:{ messages:[{}] } }), {status:200});
    });
    const sms = (phone: string) => ben.post(path + '/send').send({ phones:[phone] });
    const results = await Promise.all([sms('2155550100'),sms('+1 (215) 555-0100')]);
    expect(results.map(r => r.status).sort()).toEqual([200,409]);
    const unknown = results.find(r=>r.status===200)!.body.sends[0];
    expect(unknown.status).toBe('uncertain');
    await ben.post(path + '/check-delivery').send({attemptId:unknown.id}).expect(409);
    await sms('215.555.0100').expect(409);
    await ben.patch('/api/autosms/settings').send({ sendMode:'manual_approval' }).expect(200);
    const queued = (await sms('2155550101').expect(200)).body.sends[0];
    expect(queued.status).toBe('queued');
    await sms('2155550101').expect(409);
    await ben.patch('/api/autosms/settings').send({ sendMode:'auto' }).expect(200);
    await sms('2155550101').expect(409);
    await ben.post(path + '/check-delivery').send({attemptId:queued.id}).expect(409);
    const messages = await db.select().from(smsMessages);
    expect(messages).toHaveLength(2);
    const text = messages.find(m=>m.dedupeKey==='client-portal:'+queued.id)!;
    await db.update(smsMessages).set({status:'sent',providerMessageId:'fixture-sms',body:'changed'}).where(eq(smsMessages.id,text.id));
    await ben.post(path + '/check-delivery').send({attemptId:queued.id}).expect(409);
    await db.update(smsMessages).set({body:text.body}).where(eq(smsMessages.id,text.id));
    await ben.post(path + '/check-delivery').send({attemptId:queued.id}).expect(200);
    expect((await ben.get(path)).body.document.lastSentAt).toEqual(expect.any(String));
    await sms('2155550101').expect(409);
    expect(calls).toBe(1);
  });

  it('retains unresolved historical reminders and abandoned sends across edits and copied links', async () => {
    const { ben, path } = await ready();
    const [doc] = await db.select().from(clientDocuments);
    for (const [index,status] of ['sending','failed','uncertain'].entries()) {
      const recipient = 'fixture' + index + '@example.test';
      await db.insert(clientSends).values({documentId:doc!.id,jobId:doc!.jobId,channel:'email',recipient,status,
        reminder:index===2,createdAt:new Date(0)});
      await ben.post(path + '/link').send({}).expect(200);
      await ben.post(path + '/send').send({emails:[recipient]}).expect(409);
    }
    expect(sent).toHaveLength(0);
  });

  it('requires a new review after a clear rejection and discards a lookup if its reference changes', async () => {
    const { ben, path } = await ready();
    let calls = 0;
    setEmailSender({
      async send() {
        return ++calls === 1 ? {ok:false,status:400} : {ok:false,status:503,id:'initial-id'};
      },
      async status() {
        await db.update(clientSends).set({providerId:'new-id'}).where(eq(clientSends.providerId,'initial-id'));
        return {ok:true,lastEvent:'delivered'};
      },
    });
    const send = (reviewed?: string[]) => ben.post(path + '/send').send({emails:['jane@example.com'],reviewed});
    const rejected = (await send().expect(200)).body.sends[0];
    expect(rejected.status).toBe('failed');
    await send().expect(409);
    const pending = (await send([rejected.id]).expect(200)).body.sends[0];
    expect(pending.status).toBe('uncertain');
    await ben.post(path + '/check-delivery').send({attemptId:pending.id}).expect(409);
    await send([pending.id]).expect(409);
    const state = (await ben.get(path)).body;
    expect(state.document.firstSentAt).toBeNull();
    expect(state.reviews).toMatchObject([{id:pending.id,blocked:true,status:'uncertain'}]);
    expect(calls).toBe(2);
  });
});


describe('CLP-050..058 change orders through the portal', () => {
  async function jobWithChangeOrder(ben: Agent, customerId: string, priceCents = 1_000_000) {
    const [job] = await db.insert(projects).values({ customerId, name: 'Smith theater', number: 'P-1', status: 'active', priceCents }).returning();
    const add = (body: Record<string, unknown>) => ben.post(`/api/lifecycle/jobs/${job!.id}/change-orders/items`).send({ review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, ...body });
    expect((await add({ kind: 'equipment', description: 'Second subwoofer', quantity: 1, unitPriceCents: 150_000 })).status).toBe(201);
    expect((await add({ kind: 'labor', description: 'Run wire to the sub', technicians: 2, hours: 1.5 })).status).toBe(201);
    const [co] = await db.select().from(changeOrders).where(eq(changeOrders.jobId, job!.id));
    return { jobId: job!.id, coId: co!.id };
  }

  it('keeps a change-order send without a provider ID on hold across retries, even long after a copied link', async () => {
    const { customerId, ben, pm } = await setup();
    const { coId } = await jobWithChangeOrder(ben, customerId);
    const path = '/api/client-portal/change-orders/' + coId;
    const copy = (await ben.post(path + '/link').send({}).expect(200)).body;
    expect(copy.document).toMatchObject({ firstSentAt: null, lastSentAt: null });
    const lifecycle = async () => (await db.select().from(changeOrders).where(eq(changeOrders.id, coId)))[0]!;
    expect(await lifecycle()).toMatchObject({ status: 'sent', sentAt: null, sentById: null });
    await ben.put('/api/client-portal/settings').send({ emailEnabled: true, fromEmail: 'test@example.test' }).expect(200);
    process.env.OUTBOUND_ENABLED = 'true';
    process.env.RESEND_API_KEY = 're_test_not_a_key';
    resetEnvCache();
    let count = 0;
    setEmailSender({
      async send() { return { ok: true, status: 200, id: ++count === 1 ? undefined : 'fixture-id' }; },
      async status() { throw new Error('Unexpected request'); },
    });
    const send = async () => (await pm.post(path + '/send').send({ emails: ['jane@example.com'] }).expect(200)).body;
    const unknown = await send();
    expect(unknown).toMatchObject({ sends: [{ status: 'uncertain' }], document: { firstSentAt: null, lastSentAt: null } });
    expect((await lifecycle()).sentAt).toBeNull();
    const attemptId = unknown.sends[0].id;
    await db.update(clientSends).set({ createdAt: new Date(0) }).where(eq(clientSends.id, attemptId));
    await pm.post(path + '/send').send({ emails: [' JANE@example.com '], message: 'A changed subject' }).expect(409);
    await pm.post(path + '/check-delivery').send({ attemptId }).expect(409);
    await ben.post(path + '/send').send({ emails: ['jane@example.com'], reviewed: [attemptId] }).expect(409);
    expect((await ben.post(path + '/link').send({}).expect(200)).body.document.lastSentAt).toBeNull();
    expect((await lifecycle()).sentAt).toBeNull();
    expect(count).toBe(1);
  });

  it('applies a verified change receipt once, reports it privately and never replays the original request', async () => {
    const { customerId, ben, pm, tech } = await setup();
    const { coId, jobId } = await jobWithChangeOrder(ben, customerId);
    const path = '/api/client-portal/change-orders/' + coId;
    await ben.post(path + '/link').send({}).expect(200);
    await ben.put('/api/client-portal/settings').send({ emailEnabled: true, fromEmail: 'test@example.test' }).expect(200);
    vi.stubEnv('OUTBOUND_ENABLED', 'true');
    vi.stubEnv('RESEND_API_KEY', 're_test_not_a_key');
    resetEnvCache();
    let count = 0;
    setEmailSender({
      async send() { return ++count === 1 ? { ok: false, status: 503, id: 'job-ambiguous' } : { ok: true, status: 200, id: 'reviewed-resend' }; },
      async status(id) { return { ok: id === 'job-ambiguous', lastEvent: 'sent' }; },
    });
    const send = (reviewed?: string[]) => pm.post(path + '/send').send({ emails:['jane@example.com'], reviewed });
    const double = await Promise.all([send(),send()]);
    expect(double.map(r=>r.status).sort()).toEqual([200,409]);
    const attemptId = double.find(r=>r.status===200)!.body.sends[0].id;
    const who = (await db.select().from(users).where(eq(users.email,'ben@example.com')))[0]!;
    for (const scopes of [['crm:read'],['crm:read','projects:read','proposals:read']]) {
      const token = (await ben.post('/api/admin/tokens').send({ name:'Fixture', userId:who.id, scopes }).expect(201)).body.token;
      const auth = 'Bearer ' + token;
      const orders = (await request(app).post('/api/agent/tools/change_order_list').set('Authorization',auth).send({jobId}).expect(200)).body.result.changeOrders;
      if (scopes.length === 1) expect(orders[0]).not.toHaveProperty('delivery');
      else expect(orders[0].delivery).toEqual([{channel:'email',status:'uncertain',heldForVerification:true}]);
      expect(JSON.stringify(orders)).not.toMatch(/job-ambiguous|jane@|portal\//i);
      await request(app).post(path + '/check-delivery').set('Authorization',auth).send({attemptId}).expect(403);
    }
    await tech.post(path + '/check-delivery').send({attemptId}).expect(403);
    await pm.post(path + '/check-delivery').send({attemptId}).expect(200);
    expect(count).toBe(1);
    const verified = (await pm.get(path)).body.document;
    expect(verified).toMatchObject({firstSentAt: expect.any(String),lastSentAt: expect.any(String)});
    const [co] = await db.select().from(changeOrders).where(eq(changeOrders.id,coId));
    expect(co!.sentAt?.toISOString()).toBe(verified.firstSentAt);
    expect((await ben.post(path + '/link').send({}).expect(200)).body.document.lastSentAt).toBe(verified.lastSentAt);
    await send().expect(409);
    const resent = (await send([attemptId]).expect(200)).body;
    expect(resent.sends[0].status).toBe('sent');
    expect(resent.document.firstSentAt).toBe(verified.firstSentAt);
    expect(count).toBe(2);
  });

  it('sends (Ben approves in the same step), the client sees the price difference and new contract, accepts, signs and pays', async () => {
    const { customerId, ben, pm, tech } = await setup();
    const { jobId, coId } = await jobWithChangeOrder(ben, customerId);
    // A project manager cannot send a draft Ben has not approved; a technician sees nothing.
    expect((await pm.post(`/api/client-portal/change-orders/${coId}/send`).send({ emails: ['jane@example.com'] })).status).toBe(403);
    expect((await tech.get(`/api/client-portal/change-orders/${coId}`)).status).toBe(403);
    const res = await ben.post(`/api/client-portal/change-orders/${coId}/send`).send({ emails: ['jane@example.com'], phones: ['2155550100'] });
    expect(res.status).toBe(200);
    expect(res.body.sends.map((s: { status: string }) => s.status)).toEqual(['held', 'held']);
    expect(res.body.document).toMatchObject({ firstSentAt: null, lastSentAt: null });
    const [co] = await db.select().from(changeOrders).where(eq(changeOrders.id, coId));
    expect(co).toMatchObject({ status: 'sent', sentAt: null, sentById: null });
    expect(res.body.url).toMatch(new RegExp(`/portal/[A-Za-z0-9_-]{43}/change-orders/${coId}$`));

    const token = tokenOf(res.body.url);
    const view = (await request(app).get(`/api/public/portal/${token}/change-orders/${coId}`)).body;
    const total = 150_000 + 2 * 1.5 * 12_500;
    expect(view.lines[1].detail).toBe('1.5 hr, 2 on site, 2 billed at $125.00/hr each');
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
    await recordManualPayment(db, { invoiceId: inv.invoiceId, amountCents: total, method: 'card', userId: null });
    expect((await request(app).get(`/api/public/portal/${token}/change-orders/${coId}`)).body.payment.paid).toBe(true);
  });

  it.each([false, true])('preserves a client decline and requires the signed change to reach the project before billing (broken link %s)', async broken => {
    const { customerId, ben, pm } = await setup();
    // A job made from an accepted ProTech OS proposal.
    const quoteId = await proposal(pm, customerId);
    const { url } = (await ben.post(`/api/client-portal/proposals/${quoteId}/link`).send({})).body;
    const token = tokenOf(url), pub = pubOf(url);
    const a = await request(app).post(`/api/public/portal/${token}/proposals/${pub}/accept`).send({ signerName: 'Jane Smith' });
    await signInline(a.body.signToken);
    const project = (await db.execute(sql`select id, contract_cents, core_project_id from proposals.projects where quote_id = ${quoteId}`)).rows[0] as { id: string; contract_cents: string; core_project_id: string };
    const jobId = project.core_project_id;
    const contract = Number(project.contract_cents);

    // Change order 1: declined with a reason.
    await ben.post(`/api/lifecycle/jobs/${jobId}/change-orders/items`).send({ review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, kind: 'equipment', description: 'Outdoor speakers', quantity: 2, unitPriceCents: 40_000 });
    const [co1] = await db.select().from(changeOrders).where(eq(changeOrders.jobId, jobId));
    const copy = await ben.post(`/api/client-portal/change-orders/${co1!.id}/link`).send({}).expect(200);
    expect(copy.body.document).toMatchObject({ firstSentAt: null, lastSentAt: null });
    expect((await request(app).post(`/api/public/portal/${token}/change-orders/${co1!.id}/decline`).send({ reason: '' })).status).toBe(400);
    const declined = await request(app).post(`/api/public/portal/${token}/change-orders/${co1!.id}/decline`).send({ reason: 'Too much for now, maybe next spring.' });
    expect(declined.status).toBe(200);
    const v1 = (await request(app).get(`/api/public/portal/${token}/change-orders/${co1!.id}`)).body;
    expect(v1).toMatchObject({ state: 'declined', declineReason: 'Too much for now, maybe next spring.', contractBeforeCents: contract });
    expect((await request(app).post(`/api/public/portal/${token}/change-orders/${co1!.id}/accept`).send({ signerName: 'Jane Smith' })).status).toBe(409);
    const [benUser] = await db.select().from(users).where(eq(users.email, 'ben@example.com'));
    expect((await db.select().from(notifications).where(and(eq(notifications.userId, benUser!.id), eq(notifications.kind, 'client_declined')))).length).toBe(1);

    // Change order 2 (approved by Ben first, sent by the project manager): accepted → applied to the project.
    await ben.post(`/api/lifecycle/jobs/${jobId}/change-orders/items`).send({ review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, kind: 'equipment', description: 'Wall mount', quantity: 1, unitPriceCents: 25_000 });
    const [co2] = (await db.select().from(changeOrders).where(eq(changeOrders.jobId, jobId))).filter((c) => c.id !== co1!.id);
    expect((await ben.post(`/api/lifecycle/change-orders/${co2!.id}/send`)).status).toBe(200);
    expect((await ben.post(`/api/lifecycle/change-orders/${co2!.id}/approve`).send({})).status).toBe(200);
    const sent2 = await pm.post(`/api/client-portal/change-orders/${co2!.id}/send`).send({ emails: ['jane@example.com'] });
    expect(sent2.status).toBe(200);
    const acc = await request(app).post(`/api/public/portal/${token}/change-orders/${co2!.id}/accept`).send({ signerName: 'Jane Smith' });
    if (broken) {
      // Simulate a link pointing to an unresolvable project change. Sign
      // succeeds independently, but neither invoice path may claim an update.
      await db.execute(sql`insert into proposals.change_order_links
        (lifecycle_change_order_id, tenant_id, core_project_id, kind, ref_id, created_at)
        values (${co2!.id}, 'protech', ${jobId}, 'change_order', 'missing', now()::text)`);
    }
    await signInline(acc.body.signToken);
    const after = (await db.execute(sql`select contract_cents from proposals.projects where id = ${project.id}`)).rows[0] as { contract_cents: string };
    if (broken) {
      expect(Number(after.contract_cents)).toBe(contract);
      const path = `/api/public/portal/${token}/change-orders/${co2!.id}`;
      expect((await request(app).get(path).expect(200)).body).toMatchObject({
        state: 'accepted', signedBy: 'Jane Smith', newContractCents: null, payment: null,
      });
      await request(app).post(path + '/pay').send({}).expect(409);
      expect(fake.invoices.has('change-order:' + co2!.id)).toBe(false);
      expect((await db.select().from(projects).where(eq(projects.id, jobId)))[0]?.priceCents).toBe(contract);
      const [doc] = await db.select().from(clientDocuments).where(eq(clientDocuments.changeOrderId, co2!.id));
      expect(doc).toMatchObject({ signedAt: expect.any(Date), acceptedTotalCents: 25_000, invoiceId: null });
      return;
    }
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
    const { url } = (await ben.post(`/api/client-portal/proposals/${quoteId}/link`).send({})).body;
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
    await ben.post(`/api/lifecycle/jobs/${other!.id}/change-orders/items`).send({ review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, kind: 'equipment', description: 'Rack fan', quantity: 1, unitPriceCents: 9_000 });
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

    // A reassigned job cannot reuse its original bearer link or show the previous client's documents.
    const [unrelated] = await db.insert(customers).values({ displayName:'Other customer',email:'another@example.test' }).returning();
    const [wrongSite] = await db.insert(properties).values({customerId:unrelated.id,address1:'Another site'}).returning();
    await db.update(projects).set({propertyId:wrongSite.id}).where(eq(projects.id,other.id));
    await request(app).get(`/api/public/portal/${otherToken}`).expect(404);
    await pm.post(`/api/client-portal/jobs/${other.id}/new-link`).send({}).expect(409);
    await db.update(projects).set({customerId:unrelated.id}).where(eq(projects.id,other.id));
    await request(app).get(`/api/public/portal/${otherToken}`).expect(404);
    expect((await pm.get(`/api/client-portal/jobs/${other.id}`)).body.link).toBeNull();
    const replacement = (await pm.post(`/api/client-portal/jobs/${other.id}/new-link`).send({}).expect(200)).body.link;
    const freshPortal = '/api/public/portal/'+tokenOf(replacement);
    expect((await request(app).get(freshPortal).expect(200)).body).toMatchObject({customerName:'Other customer',changeOrders:[],signed:[]});
    await request(app).get(freshPortal+'/change-orders/'+co!.id).expect(404);

    // The active sales proposal requires Ben even through general-purpose job links.
    const jobId = (await db.select().from(clientDocuments).where(eq(clientDocuments.refId, quoteId)))[0]!.jobId;
    expect((await pm.get(`/api/client-portal/jobs/${jobId}`)).body.link).toBeNull();
    await pm.post(`/api/client-portal/jobs/${jobId}/new-link`).send({}).expect(403);
    await request(app).get(`/api/public/portal/${token}`).expect(200);
    await ben.post(`/api/client-portal/jobs/${jobId}/new-link`).send({}).expect(200);
    expect((await request(app).get(`/api/public/portal/${token}`)).status).toBe(404);

    // Rate limit: 120 a minute per address.
    const fresh = tokenOf((await ben.get(`/api/client-portal/jobs/${jobId}`)).body.link);
    let last = 200;
    for (let i = 0; i < 125 && last !== 429; i++) last = (await request(app).get(`/api/public/portal/${fresh}`)).status;
    expect(last).toBe(429);
  });
});

describe('CLP-015 reminders', () => {
  // Simulate a prior provider receipt locally. A held attempt alone starts no follow-up clock.
  async function priorSend(quoteId: string) {
    await db.execute(sql`update core.client_documents set first_sent_at=now(), last_sent_at=now() where kind='proposal' and ref_id=${quoteId}`);
    await db.execute(sql`update core.client_sends set status='sent' where channel='email' and document_id in (
      select id from core.client_documents where kind='proposal' and ref_id=${quoteId})`);
  }
  it('records a single private review across workers and stops checking after client contact', async () => {
    const { customerId, ben, pm } = await setup();
    const quoteId = await proposal(pm, customerId);
    await ben.post('/api/client-portal/proposals/' + quoteId + '/send')
      .send({ emails: ['jane@example.com'], phones: ['2155550100'] }).expect(200);
    await ben.put('/api/client-portal/settings').send({ emailEnabled:true, smsEnabled:true, remindAfterDays: 1, remindMax: 3 }).expect(200);
    const then = new Date(Date.now() + 3 * 86_400_000);
    expect((await runReminders(db, then)).reminded).toBe(0);
    await priorSend(quoteId);
    const workers = await Promise.all([runReminders(db, then),runReminders(db, then)]);
    expect(workers.reduce((total, worker)=>total+worker.reminded,0)).toBe(1);
    const page = (await ben.get('/api/client-portal/proposals/' + quoteId)).body;
    expect(page.document.remindersSent).toBe(1);
    expect(page.sends.filter((s:{reminder:boolean})=>s.reminder)).toMatchObject([{status:'held',recipient:null}]);
    const [row] = (await ben.get('/api/today/conversations').expect(200)).body;
    expect(row.quoteId).toBe(quoteId);
    await ben.post('/api/today/conversations').send({quoteId,revision:row.revision,version:0,action:'replied'}).expect(200);
    expect((await runReminders(db,new Date(Date.now()+7*86_400_000))).reminded).toBe(0);
    expect(sent).toHaveLength(0);
    expect((await db.execute(sql`select count(*)::int as n from autosms.messages`)).rows[0]).toEqual({ n: 0 });
  });

  it('are off by default; with "remind after N days" a waiting proposal gets one reminder per period (held while sending is off)', async () => {
    const { customerId, ben, pm } = await setup();
    const quoteId = await proposal(pm, customerId);
    await ben.post(`/api/client-portal/proposals/${quoteId}/send`).send({ emails: ['jane@example.com'] });
    const later = new Date(Date.now() + 5 * 86_400_000);
    expect(await runReminders(db, later)).toMatchObject({ off: true });
    await priorSend(quoteId);
    await ben.put('/api/client-portal/settings').send({ remindAfterDays: 3, remindMax: 2 });
    expect(await runReminders(db, later)).toEqual({ reminded: 1, skipped: 0 });
    expect(await runReminders(db, later)).toEqual({ reminded: 0, skipped: 0 });
    const status = (await pm.get(`/api/client-portal/proposals/${quoteId}`)).body;
    expect(status.document.remindersSent).toBe(1);
    expect(status.sends[0]).toMatchObject({ channel: 'email', reminder: true, status: 'held' });
    expect(sent).toHaveLength(0);
  });
});

import { monitoringPlans, servicePlansForTotal } from '@shared/proposals/service-plans';
import { setPayGateway } from '../../server/money/stripe';
import { createFakeStripe } from '../../server/money/stripe-fake';
import { issueServiceAccess } from '../../server/service/enrollment';

describe('Service agreement acceptance and payer choice', () => {
  beforeEach(() => { process.env.SERVICE_ENROLLMENT_ENABLED='true'; });
  afterEach(() => { delete process.env.SERVICE_ENROLLMENT_ENABLED; setPayGateway(null); });

  it('uses exact boundaries, higher alternatives and direct staff overrides',()=>{
    expect([999999,1000000,4999999,5000000].map(total=>servicePlansForTotal(total)[0].tier)).toEqual(['essentials_plus','priority','priority','proactive']);
    expect(servicePlansForTotal(0).map(p=>p.annualCents)).toEqual([74520,182520,268920,528120]);
    expect(servicePlansForTotal(1000000).map(p=>p.tier)).toEqual(['priority','proactive','signature']);
    expect(servicePlansForTotal(5000000,'signature').map(p=>p.tier)).toEqual(['signature']);
  });

  it('locks plan definitions and client consent while allowing a recommendation and separate monitoring', async () => {
    const { pm, customerId } = await setup();
    const quoteId = await proposal(pm, customerId);
    const save = async (patch: object, status = 200) => {
      const { revision } = await ws(pm);
      await pm.post('/api/proposals/workspace').send({ command: { type: 'quote.save', quoteId, patch }, revision }).expect(status);
    };
    const plans = [...servicePlansForTotal(0, 'priority'), ...monitoringPlans()];
    await save({ supportPlans: plans });
    for (const patch of [{ name: 'Edited' }, { monthlyCents: 10 }, { annualCents: 20 }, { description: 'New' },
      { terms: 'Edited' }, { clientChoice: true }, { catalog: undefined, tier: undefined }]) {
      await save({ supportPlans: [{ ...plans[0], ...patch }, ...plans.slice(1)] }, 422);
    }
    await save({ supportPlans: [] }, 422);
    await save({ lines: [line({ id: 'ln_tv', name: 'TV', priceCents: 6_000_000 })] });
    const offers = async () => (await ws(pm)).quotes.find((q: {id: string}) => q.id === quoteId).supportPlans;
    expect(await offers()).toEqual(plans);
    await save({ supportPlans: [...servicePlansForTotal(0), ...monitoringPlans()] });
    expect(await offers()).toEqual([...servicePlansForTotal(6_000_000), ...monitoringPlans()]);
  });

  async function sign(pick:boolean,noDeposit=false,fire=true) {
    const {pm,ben,customerId}=await setup();
    const quoteId=await proposal(pm,customerId);
    const plans=[...servicePlansForTotal(3200000),...monitoringPlans()];
    plans[0]!.policy={cancellation:'Send a written request through your portal.',noticeDays:14,
      hours:'Monday through Friday',responseMinutes:90,tripFee:'Reviewed before dispatch',reviewsPerYear:2};
    await pm.post('/api/proposals/workspace').send({command:{type:'quote.save',quoteId,patch:{supportPlans:plans,...(noDeposit?{paymentSchedule:[{id:'completion',label:'Completion',due:'Substantial completion',basisPoints:10000}]}:{})}},revision:(await ws(pm)).revision}).expect(200);
    const {url}=(await ben.post('/api/client-portal/proposals/'+quoteId+'/link').send({}).expect(200)).body;
    const token=tokenOf(url), pub=pubOf(url);
    const path='/api/public/portal/'+token+'/proposals/'+pub;
    const detail=(await request(app).get(path).expect(200)).body;
    expect(detail.choices.current).toMatchObject({plan:null,monitoring:null});
    expect(detail.choices.plans[0].terms).toContain('Cancellation notice in days · 14');
    const choices={...detail.choices.current,...(pick?{plan:'p0',monitoring:fire?'p4':'p3'}:{})};
    const accept=await request(app).post(path+'/accept').send({choices,signerName:'Jane Smith'}).expect(200);
    await signInline(accept.body.signToken);
    const states=(await db.execute(sql`select result from core.service_choices`)).rows;
    expect(states).toEqual([{result:pick?'linked':'declined'}]);
    if(noDeposit){
      expect(detail.deposit).toBeNull();
      expect(fake.invoices.size).toEqual(0);
      await request(app).post('/api/public/portal/'+token+'/proposals/'+accept.body.publicationId+'/deposit').send({}).expect(409);
      return '';
    }
    const deposit=[...fake.invoices.values()].find(i=>i.input.kind==='deposit')!;
    expect(deposit.input.amountCents).toEqual(detail.document.paymentSchedule[0].amountCents);
    return '/api/public/pay/'+deposit.payUrl.split('/pay/')[1];
  }

  it('declining both agreements leaves the project payment intact',async()=>{
    const stripe=createFakeStripe();setPayGateway(stripe);
    const path=await sign(false);
    expect((await request(app).get(path).expect(200)).body.serviceOffers).toEqual([]);
    expect((await db.execute(sql`select id from core.service_contracts`)).rowCount).toBe(0);
    const {intentId}=(await request(app).post(path+'/intent').send({method:'card'}).expect(200)).body;
    expect(stripe.intents.get(intentId)?.setup_future_usage).toBeUndefined();
  });

  it('never treats completion as a deposit when there is no acceptance milestone', async()=>{
    await sign(true,true);
    expect((await db.execute(sql`select "authorization" from core.service_contracts`)).rows).toEqual([{authorization:'missing'},{authorization:'missing'}]);
  });

  it('lets a payer pay without authorizing a signed service or saving their card', async()=>{
    const stripe=createFakeStripe();setPayGateway(stripe);
    const path=await sign(true);
    const {intentId}=(await request(app).post(path+'/intent').send({method:'card'}).expect(200)).body;
    const intent=stripe.intents.get(intentId)!;
    expect(intent.setup_future_usage).toBeUndefined();
    expect(intent.customer).toBeFalsy();
    stripe.confirm(intentId,'succeeded');
    await request(app).post(path+'/refresh').send({intentId}).expect(200);
    expect((await db.execute(sql`select "authorization" from core.service_contracts`)).rows).toEqual([{authorization:'missing'},{authorization:'missing'}]);
    expect((await db.execute(sql`select * from core.service_authorizations`)).rowCount).toBe(0);
    expect((await db.execute(sql`select * from core.service_payers`)).rowCount).toBe(0);
  });

  it.each(['ach','card'])('charges the deposit only, saves just the authorized method after %s clears',async method=>{
    const stripe=createFakeStripe();setPayGateway(stripe);
    const path=await sign(true);
    const {serviceOffers,pay}=(await request(app).get(path).expect(200)).body;
    expect(serviceOffers).toHaveLength(2);
    expect(serviceOffers[0].terms).toContain('$1,825.20');
    expect(serviceOffers[0].terms).toContain('Send a written request through your portal. Give 14 days of notice.');
    const [version]=(await db.execute(sql`select snapshot from core.service_versions v
      join core.service_contracts c on v.contract_id=c.id where c.family='support'`)).rows;
    expect(version.snapshot).toMatchObject({terms:{noticeDays:14,hours:'Monday through Friday',responseMinutes:90,tripFee:'Reviewed before dispatch',reviewsPerYear:2}});
    expect(serviceOffers[1].terms).toContain('$60.00');
    const consent={payer:'Second Payer',email:'second@example.test',offers:[serviceOffers[0].key]};
    await request(app).post(path+'/intent').send({method,consent:{...consent,offers:['0'.repeat(64)]}}).expect(409);
    const {intentId}=(await request(app).post(path+'/intent').send({method,consent}).expect(200)).body;
    expect(stripe.intents.size).toBe(1);
    expect(stripe.intents.get(intentId)).toMatchObject({amount:pay.amountCents,setup_future_usage:'off_session'});
    const read=async()=>(await db.execute(sql`select c.authorization,c.amount_cents,c.fire,c.stripe_subscription,c.milestone_id from core.service_contracts c order by number`)).rows;
    expect((await read())[0].milestone_id).toBeTruthy();
    expect((await read()).map(c=>c.authorization)).toEqual(['missing','missing']);
    const refresh=()=>request(app).post(path+'/refresh').send({intentId}).expect(200);
    stripe.confirm(intentId,method==='ach'?'processing':'succeeded');
    if(method==='ach'){
      await refresh();
      expect((await read())[0].authorization).toBe('missing');
      stripe.settle(intentId);
    }
    await Promise.all([refresh(),refresh()]);
    expect(await read()).toMatchObject([{authorization:'valid',amount_cents:182520,fire:false,stripe_subscription:null},{authorization:'missing',amount_cents:6000,fire:true,stripe_subscription:null}]);
    expect((await db.execute(sql`select payer,method_type from core.service_authorizations where verified_at is not null`)).rows).toEqual([{payer:'Second Payer',method_type:method==='card'?'card':'us_bank_account'}]);
    const [payment]=(await db.execute(sql`select id from core.payments where provider_ref=${intentId}`)).rows;
    const receipt=await request(app).get(path+'/receipt/'+payment.id).expect(200);
    expect(receipt.body.authorizations).toEqual([{terms:serviceOffers[0].terms,verified_at:expect.any(String),revoked_at:null}]);
    expect((await db.execute(sql`select * from core.service_ledger`)).rowCount).toBe(0);
    await expect(db.execute(sql`update core.service_authorizations set terms='replaced'`)).rejects.toThrow();
    expect(stripe.intents.size).toBe(1);
  });

  it.each(['card', 'ach'])('authorizes both services separately on one %s deposit', async method => {
    const stripe = createFakeStripe();
    setPayGateway(stripe);
    const fire = method === 'card';
    const path = await sign(true, false, fire);
    const { serviceOffers, pay } = (await request(app).get(path).expect(200)).body;
    expect(serviceOffers).toHaveLength(2);
    expect(serviceOffers[1].terms).toContain(fire ? '$60.00' : '$50.00');
    const consent = { payer: 'Alex Lee', email: 'alex@example.test', offers: serviceOffers.map((o: {key:string}) => o.key) };
    const { intentId } = (await request(app).post(path+'/intent').send({method, consent}).expect(200)).body;
    expect(stripe.intents.get(intentId)?.amount).toBe(pay.amountCents);
    const refresh = () => request(app).post(path+'/refresh').send({intentId}).expect(200);
    const verified = async () => (await db.execute(sql`select amount_cents, fire, stripe_subscription from core.service_contracts
      where "authorization"='valid' order by number`)).rows;
    stripe.confirm(intentId, method === 'ach' ? 'processing' : 'succeeded');
    if (method === 'ach') {
      await refresh();
      expect(await verified()).toEqual([]);
      stripe.settle(intentId);
    }
    await Promise.all([refresh(), refresh()]);
    expect(await verified()).toEqual([
      { amount_cents: 182520, fire: false, stripe_subscription: null },
      { amount_cents: fire ? 6000 : 5000, fire, stripe_subscription: null },
    ]);
    expect(stripe.intents.size).toBe(1);
    expect((await db.execute(sql`select * from core.service_ledger`)).rowCount).toBe(0);
  });

  it('accepts a setup-only agreement without a debit, verifies method ownership and requires an active reusable bank mandate',async()=>{
    await sign(true,true);
    const [{id}]=(await db.execute<{id:string}>(sql`select id from core.service_contracts where family='support'`)).rows;
    await db.execute(sql`update core.service_contracts set job_id=null, milestone_id=null, starts=current_date+30,
      acceptance='pending',collection='hold' where id=${id}`);
    const [actor]=await db.select().from(users).where(eq(users.email,'ben@example.com'));
    const email='jane@example.com';
    const url='/api'+new URL((await issueServiceAccess(db,id,actor.id,email)).url).pathname;
    const view=(await request(app).get(url).expect(200)).body;
    const body={payer:'Jane Smith',email,key:view.offer.key,consent:true,accept:true};
    await request(app).post(url+'/setup').send({...body,accept:false}).expect(409);
    await request(app).post(url+'/setup').send({...body,consent:false}).expect(400);
    const customer='cus_service',intent='seti_private',method='pm_bank';
    const setup={id:intent,object:'setup_intent',customer,livemode:false,usage:'off_session',client_secret:'test_secret',status:'requires_payment_method'};
    const sdk=new Stripe('sk_test_inprocess');
    try{
      vi.stubEnv('STRIPE_SECRET_KEY','sk_test_inprocess');
      vi.stubEnv('STRIPE_PUBLISHABLE_KEY','pk_test_inprocess');
      vi.stubEnv('STRIPE_WEBHOOK_SECRET','whsec_inprocess');
      vi.stubEnv('STRIPE_SERVICE_ACCOUNT_ID','acct_inprocess');
      resetEnvCache();
      vi.spyOn(Object.getPrototypeOf(sdk.accounts),'retrieveCurrent').mockResolvedValue({id:'acct_inprocess'});
      const destination = {url:'https://os.example.test/api/webhooks/stripe',status:'enabled',livemode:false,enabled_events:['*']};
      const endpoints=vi.spyOn(Object.getPrototypeOf(sdk.webhookEndpoints),'list').mockResolvedValue({data:[]});
      const createCustomer=vi.spyOn(Object.getPrototypeOf(sdk.customers),'create').mockResolvedValue({id:customer});
      const create=vi.spyOn(Object.getPrototypeOf(sdk.setupIntents),'create').mockResolvedValue(setup);
      const payment=vi.spyOn(Object.getPrototypeOf(sdk.paymentIntents),'create').mockRejectedValue(new Error('unexpected charge'));
      const pm={id:method,customer:'cus_other',type:'us_bank_account',livemode:false,us_bank_account:{bank_name:'Test Bank',last4:'6789'}};
      vi.spyOn(Object.getPrototypeOf(sdk.setupIntents),'retrieve').mockResolvedValue({...setup,status:'succeeded',payment_method:pm,mandate:'mandate_test'});
      const mandate={id:'mandate_test',payment_method:method,type:'multi_use',status:'inactive',livemode:false};
      vi.spyOn(Object.getPrototypeOf(sdk.mandates),'retrieve').mockResolvedValue(mandate);
      await request(app).post(url+'/setup').send(body).expect(409);
      expect(createCustomer).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      endpoints.mockResolvedValue({data:[destination]});
      await request(app).post(url+'/setup').send(body).expect(200);
      expect(create).toHaveBeenCalledWith(expect.objectContaining({customer,usage:'off_session',allowed_payment_method_types:['card','us_bank_account']}),expect.anything());
      const refresh=async()=>{
        await request(app).post(url+'/refresh').send({id:intent}).expect(200);
        return (await request(app).get(url).expect(200)).body;
      };
      expect((await refresh()).authorization).toBe('missing');
      pm.customer=customer;
      expect((await refresh()).authorization).toBe('missing');
      mandate.status='active';
      expect(await refresh()).toMatchObject({acceptance:'accepted',authorization:'valid',method:'Test Bank •6789',proof:{terms:view.offer.terms}});
      expect((await db.execute(sql`select collection from core.service_contracts where id=${id}`)).rows[0].collection).toBe('hold');
      expect((await db.execute(sql`select * from core.service_ledger`)).rowCount).toBe(0);
      expect(payment).not.toHaveBeenCalled();
    } finally {vi.restoreAllMocks();vi.unstubAllEnvs();resetEnvCache();}
  });

  it('rotates private links, limits the portal to one contract and keeps customer requests idempotent',async()=>{
    await sign(true);
    const [{id}]=(await db.execute<{id:string}>(sql`select id from core.service_contracts where family='support'`)).rows;
    const [actor]=await db.select().from(users).where(eq(users.email,'ben@example.com'));
    const issue=async()=>'/api'+new URL((await issueServiceAccess(db,id,actor.id,'jane@example.com')).url).pathname;
    await expect(issueServiceAccess(db,id,actor.id,'stranger@example.com')).rejects.toThrow();
    const old=await issue(),url=await issue();
    await request(app).get(old).expect(404);
    const view=(await request(app).get(url).expect(200)).body;
    expect(view).toMatchObject({name:'Priority',amount:182520,tickets:[],noticeDays:14,coverageDetails:{reviewsPerYear:2,responseMinutes:90}});
    await request(app).post(url+'/setup').send({payer:'Another',email:'stranger@example.com',key:view.offer.key,accept:true,consent:true}).expect(409);
    const body={kind:'cancel',requestId:crypto.randomUUID(),message:'Please cancel when my paid period ends.'};
    for(let i=0;i<2;i++)await request(app).post(url+'/request').send(body).expect(200);
    const tickets=(await request(app).get(url).expect(200)).body.tickets;
    expect(tickets).toHaveLength(1);
    expect((await db.execute(sql`select state,reason from core.service_billing_work where contract_id=${id}`)).rows)
      .toEqual([{state:'review',reason:expect.stringContaining('Urgent cancellation request')}]);
    expect((await db.execute(sql`select id from core.service_actions where contract_id=${id} and action='request_cancel'`)).rowCount).toBe(1);
    await request(app).post(url+'/request').send({...body,kind:'support'}).expect(409);
    await request(app).post(url+'/request').send({...body,replyTo:tickets[0].number}).expect(400);
    const followUp={kind:'support',requestId:crypto.randomUUID(),replyTo:tickets[0].number,message:'What is my last covered day?'};
    await request(app).post(url+'/request').send({...followUp,replyTo:followUp.replyTo+1}).expect(404);
    for(let i=0;i<2;i++)await request(app).post(url+'/request').send(followUp).expect(200);
    expect((await request(app).get(url).expect(200)).body.tickets[0].updates).toHaveLength(2);
    await db.execute(sql`update core.service_access set expires_at=now() - interval '1 second'`);
    await request(app).get(url).expect(404);
  });
});
