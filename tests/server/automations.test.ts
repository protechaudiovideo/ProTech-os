// Automations (docs/features/automations.md, AUT-xxx; Ben, Dec 13): proposal accepted → job set up (project, job,
// payment schedule, deposit invoice to Ben or a missing-info inbox item, lifecycle, notifications), order approved →
// GrokBot push (held unless switched on and OUTBOUND_ENABLED), timing reminders at T-courier / T-recheck / T-1 from
// the business rules, labor-hours warnings at 80% and 100%, the Automations page API and its switches. Every rule is
// idempotent and does nothing while switched off.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import {
  automationFirings, customers, inboxItems, invoiceMilestones, jobLifecycle, notifications, projects as coreProjects, properties,
  purchaseOrderLines, purchaseOrders, purchaseRequests,
} from '@shared/schema';
import * as P from '@shared/schema/projects';
import { projects as tcProjects, timeEntries, users as workers } from '@shared/schema/timeclock';
import type { QuoteLine } from '@shared/proposals/schemas';
import { AUTOMATION_RULE_KEYS } from '@shared/automations';
import { resetEnvCache } from '../../server/env';
import { proposalsTenant, setProposalsContext } from '../../server/proposals';
import { emitQuoteAccepted } from '../../server/proposals/os/accepted';
import { decidePurchaseApproval, submitOrder } from '../../server/purchasing/orders';
import { addDays, localDate } from '../../server/lifecycle/store';
import { runTimingReminders } from '../../server/automations/timing';
import { runLaborWarnings } from '../../server/automations/labor';
import { sendQueuedPushes } from '../../server/automations/grokbot';
import { retryFailedAcceptances } from '../../server/automations/acceptance';
import { setRuleSwitch } from '../../server/automations/store';
import { listJobs, runJob } from '../../server/platform/jobs';
import { readFileSync } from 'node:fs';
import { createUser, db, loggedIn, resetDb } from './helpers';

type Agent = Awaited<ReturnType<typeof loggedIn>>;

let webhook: Server;
let webhookUrl = '';
let captures: Array<{ authorization: string | undefined; body: Record<string, unknown> }> = [];
let replyStatus = 200;

beforeAll(async () => {
  process.env.DATA_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  process.env.APP_URL = 'https://os.example.test';
  webhook = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    captures.push({ authorization: req.headers.authorization, body: JSON.parse(body) });
    res.writeHead(replyStatus).end();
  }).listen(0, '127.0.0.1');
  await once(webhook, 'listening');
  const address = webhook.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed');
  webhookUrl = `http://127.0.0.1:${address.port}/grok`;
  resetEnvCache();
});
afterAll(async () => {
  for (const k of ['DATA_ENCRYPTION_KEY', 'APP_URL']) delete process.env[k];
  resetEnvCache();
  await new Promise<void>((resolve, reject) => webhook.close((err) => (err ? reject(err) : resolve())));
});
beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
  captures = [];
  replyStatus = 200;
});
afterEach(() => {
  for (const k of ['OUTBOUND_ENABLED', 'GROK_WEBHOOK_URL', 'GROK_WEBHOOK_KEY']) delete process.env[k];
  resetEnvCache();
});

async function people() {
  const ben = await createUser({ email: 'ben@example.com', name: 'Ben', role: 'admin' });
  const mike = await createUser({ email: 'mike@example.com', name: 'Mike', role: 'project_manager' });
  const jules = await createUser({ email: 'jules@example.com', name: 'Jules', role: 'technician' });
  return { ben, mike, jules, asBen: await loggedIn('ben@example.com'), asMike: await loggedIn('mike@example.com'), asJules: await loggedIn('jules@example.com') };
}

/** What a rule did (switch changes left out). */
const firings = async (rule: string) => (await db.select().from(automationFirings).where(eq(automationFirings.rule, rule))).filter((f) => f.status !== 'switched');
const notesFor = async (userId: string, kind: string) => db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.kind, kind)));
const count = async (q: ReturnType<typeof sql>) => Number(((await db.execute(q)).rows[0] as { n: number }).n);

// ---------- Proposal accepted ----------

const line = (o: Partial<QuoteLine> & Pick<QuoteLine, 'id' | 'name'>): QuoteLine => ({
  productId: null, sku: '', quantity: 1, costCents: 0, priceCents: 0, laborHours: 0, location: '', system: '', phase: '', category: '', taxable: true,
  kind: 'equipment', description: '', optional: false, selected: true, optionGroup: '', laborType: '', laborRateCents: null, laborCostCents: null,
  imageUrl: '', manufacturer: '', model: '', ruleKey: '', msrpCents: null, ...o,
});
const LINES = [
  line({ id: 'ln_tv', name: '75" TV', manufacturer: 'Sony', model: 'XR75', quantity: 2, priceCents: 200_000, costCents: 150_000, laborHours: 2, location: 'Living room', system: 'Video' }),
  line({ id: 'ln_prog', name: 'Programming', kind: 'labor', quantity: 4, priceCents: 12_500 }),
];

const ws = async (a: Agent) => (await a.get('/api/proposals/workspace')).body;

/** A proposal for the customer, presented, ready for approval to be recorded. */
async function presentedProposal(a: Agent, customerId: string) {
  const { quoteId } = (await a.post('/api/proposals/os/proposals').send({ customerId, name: 'Smith theater' })).body;
  expect((await a.post('/api/proposals/workspace').send({ command: { type: 'quote.save', quoteId, patch: { lines: LINES } }, revision: (await ws(a)).revision })).status).toBe(200);
  await a.post(`/api/proposals/os/quotes/${quoteId}/apply-rules`).send({});
  const lists = await a.get(`/api/proposals/proposals?quoteId=${quoteId}`);
  const owner = await loggedIn('ben@example.com');
  const present = await owner.post('/api/proposals/proposals').send({ quoteId, expectedFingerprint: lists.body.current.fingerprint, action: 'present' });
  expect(present.status).toBeLessThan(300);
  const accept = () => owner.post(`/api/proposals/proposals/${present.body.publication.id}/accept`)
    .send({ expectedFingerprint: lists.body.current.fingerprint, approverName: 'Jane Smith', note: 'Signed paper copy', acknowledgeOffline: true });
  return { quoteId: quoteId as string, accept };
}

async function customer(opts: { email?: string; firstName?: string | null } = {}) {
  const [c] = await db.insert(customers).values({ displayName: 'Jane Smith', email: opts.email ?? 'jane@example.com', phone: '2155550100', firstName: opts.firstName === undefined ? 'Jane' : opts.firstName }).returning();
  await db.insert(properties).values({ customerId: c!.id, address1: '10 Main St', city: 'Philadelphia', state: 'PA', postalCode: '19103' });
  return c!;
}

describe('AUT-010..016 proposal accepted → job set up', () => {
  it('recording approval creates the project, job, schedule, deposit approval and notifications, once', async () => {
    const { ben, mike, jules, asMike } = await people();
    const c = await customer();
    const { quoteId, accept } = await presentedProposal(asMike, c.id);
    const res = await accept();
    expect(res.status).toBe(200);

    // The project (same command as "Create project"), the job for the customer, its equipment list.
    const project = (await ws(asMike)).projects.find((p: { quoteId: string }) => p.quoteId === quoteId);
    expect(project).toBeTruthy();
    const [job] = (await db.execute(sql`select id, customer_id from core.projects`)).rows as Array<{ id: string; customer_id: string }>;
    expect(job!.customer_id).toBe(c.id);
    expect(await count(sql`select count(*)::int as n from projects.items i join projects.projects p on p.id = i.project_id where p.core_project_id = ${job!.id}`)).toBe(1);

    // The payment schedule from the proposal, the deposit sent to Ben for approval (his inbox), nothing to the client.
    const ms = await db.select().from(invoiceMilestones).where(eq(invoiceMilestones.jobId, job!.id)).orderBy(invoiceMilestones.seq);
    expect(ms.map((m) => [m.label, Number(m.percent), m.trigger])).toEqual([['Deposit', 50, 'acceptance'], ['Equipment', 40, 'first_install_day'], ['Completion', 10, 'substantial_completion']]);
    expect(ms[0]!.approvalStatus).toBe('pending');
    expect(ms.slice(1).every((m) => m.approvalStatus === 'none' && !m.invoicedAt)).toBe(true);
    const items = await db.select().from(inboxItems);
    expect(items.map((i) => [i.type, i.dedupeKey])).toEqual([['invoice_send', `invoice:${ms[0]!.id}`]]);

    // Lifecycle: Accepted, confirmed with the date; the kickoff checklist is next.
    const [life] = await db.select().from(jobLifecycle).where(eq(jobLifecycle.jobId, job!.id));
    expect(life!.stageConfirmations.accepted).toMatchObject({ byName: 'Automation' });
    const view = (await (await loggedIn('ben@example.com')).get(`/api/lifecycle/jobs/${job!.id}`)).body;
    expect(view.stages.find((s: { key: string }) => s.key === 'accepted').done).toBe(true);
    expect(view.kickoff.every((k: { done: boolean }) => !k.done)).toBe(true);

    // Ben and the project managers are told (no amounts); the technician is not.
    for (const u of [ben, mike]) {
      const n = await notesFor(u.id, 'automation_proposal_accepted');
      expect(n).toHaveLength(1);
      expect(n[0]!.body).toMatch(/deposit invoice (sent to Ben for approval|already waiting for Ben)/);
      expect(n[0]!.body).not.toMatch(/\$/);
    }
    expect(await notesFor(jules.id, 'automation_proposal_accepted')).toHaveLength(0);
    const [f] = await firings('proposal_accepted');
    expect(f).toMatchObject({ status: 'done', jobId: job!.id });

    // Again: recording the same approval, the event, or a scheduled retry does nothing new.
    expect((await accept()).body.replayed).toBe(true);
    await emitQuoteAccepted({ quoteId, method: 'offline_acceptance', actorName: 'Mike' });
    expect(await retryFailedAcceptances(db)).toBe(0);
    expect(await firings('proposal_accepted')).toHaveLength(1);
    expect(await count(sql`select count(*)::int as n from proposals.projects`)).toBe(1);
    expect(await count(sql`select count(*)::int as n from core.projects`)).toBe(1);
    expect(await count(sql`select count(*)::int as n from core.invoice_milestones where archived_at is null`)).toBe(3);
    expect(await db.select().from(inboxItems)).toHaveLength(1);
    expect(await notesFor(ben.id, 'automation_proposal_accepted')).toHaveLength(1);
    // "Create project" is no longer needed: the project exists.
    expect((await asMike.post('/api/proposals/workspace').send({ command: { type: 'opportunity.win', quoteId }, revision: (await ws(asMike)).revision })).status).toBe(409);
  });

  it('a deposit that fails the pre-send check becomes one inbox item saying what is missing', async () => {
    const { asMike } = await people();
    const c = await customer({ email: '', firstName: null });
    const { accept } = await presentedProposal(asMike, c.id);
    expect((await accept()).status).toBe(200);
    const [deposit] = await db.select().from(invoiceMilestones).where(eq(invoiceMilestones.trigger, 'acceptance'));
    expect(deposit!.approvalStatus).toBe('none');
    const items = await db.select().from(inboxItems);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: 'action_item', dedupeKey: `automation:deposit-check:${deposit!.id}`, source: 'automations', evidenceUrl: expect.stringContaining('tab=invoices') });
    expect(items[0]!.body).toMatch(/email/i);
    const [f] = await firings('proposal_accepted');
    expect(f!.summary).toMatch(/deposit invoice needs/);
  });

  it.each(['settled', 'submitted'])('retires only the original deposit check once %s', async (reason) => {
    const { asBen, asMike } = await people();
    const c = await customer({ email: '', firstName: null });
    const { accept } = await presentedProposal(asMike, c.id);
    expect((await accept()).status).toBe(200);
    const [deposit] = await db.select().from(invoiceMilestones).where(eq(invoiceMilestones.trigger, 'acceptance'));
    const path = `/api/money/milestones/${deposit!.id}`;
    const key = `automation:deposit-check:${deposit!.id}`;
    const original = () => db.select().from(inboxItems).where(eq(inboxItems.dedupeKey, key)).then(r => r[0]!);
    const item = await original();
    expect(item.status).toBe('open');
    await asBen.post(path + '/request-approval').send({}).expect(409);
    expect((await original()).status).toBe('open');
    await db.insert(inboxItems).values({ type: 'action_item', dedupeKey: key + ':other', source: item.source,
      coreProjectId: item.coreProjectId, customerId: c.id, data: item.data, title: 'Unrelated follow-up', body: 'Keep this.' });
    if (reason === 'settled') {
      await asBen.post(path + '/paid').send({ method: 'ach', amountCents: 1 }).expect(200);
      expect((await original()).status).toBe('open');
      await asBen.post(path + '/paid').send({ method: 'ach' }).expect(200);
      await asBen.post(path + '/paid').send({ method: 'ach' }).expect(409);
    } else {
      await db.update(customers).set({ firstName: 'Emil', email: 'client@example.com' }).where(eq(customers.id, c.id));
      await asBen.post(path + '/request-approval').send({}).expect(200);
      expect((await db.select().from(inboxItems).where(eq(inboxItems.dedupeKey, `invoice:${deposit!.id}`)))[0]!.status).toBe('open');
    }
    expect(await original()).toMatchObject({ id: item.id, status: 'expired', answeredByLabel: 'ProTech OS', remindAt: null });
    const settled = await asBen.post('/api/agent/tools/inbox_list').send({ status: 'settled', type: 'action_item' }).expect(200);
    expect(settled.body.result.items).toMatchObject([{ id: item.id, status: 'expired' }]);
    expect((await db.select().from(inboxItems).where(eq(inboxItems.dedupeKey, key + ':other')))[0]!.status).toBe('open');
  });

  it('switched off: recording approval does only what it did before (no project, nothing else)', async () => {
    const { ben, asBen, asMike } = await people();
    expect((await asBen.put('/api/automations/proposal_accepted').send({ enabled: false })).status).toBe(200);
    const c = await customer();
    const { quoteId, accept } = await presentedProposal(asMike, c.id);
    expect((await accept()).status).toBe(200);
    expect((await ws(asMike)).projects.find((p: { quoteId: string }) => p.quoteId === quoteId)).toBeFalsy();
    expect(await count(sql`select count(*)::int as n from core.invoice_milestones`)).toBe(0);
    expect(await db.select().from(inboxItems)).toHaveLength(0);
    expect(await notesFor(ben.id, 'automation_proposal_accepted')).toHaveLength(0);
    expect(await firings('proposal_accepted')).toEqual([]);
    expect((await db.select().from(automationFirings)).map((f) => f.status)).toEqual(['switched']);
  });

  it('a failure is recorded and never blocks the acceptance; the scheduled run retries it', async () => {
    const { asMike } = await people();
    const c = await customer();
    const { quoteId, accept } = await presentedProposal(asMike, c.id);
    // Break the job set-up for one run: the handoff table refuses inserts.
    await db.execute(sql`create or replace function test_refuse() returns trigger as $$ begin raise exception 'test refusal'; end $$ language plpgsql`);
    await db.execute(sql`create trigger test_refuse before insert on proposals.job_handoffs for each row execute function test_refuse()`);
    try {
      expect((await accept()).status).toBe(200);
    } finally {
      await db.execute(sql`drop trigger if exists test_refuse on proposals.job_handoffs`);
    }
    const quote = (await ws(asMike)).quotes.find((q: { id: string }) => q.id === quoteId);
    expect(quote.status).toBe('accepted');
    let [f] = await firings('proposal_accepted');
    expect(f).toMatchObject({ status: 'error' });
    expect(f!.summary).toMatch(/test refusal/);
    expect(await retryFailedAcceptances(db)).toBe(1);
    [f] = await firings('proposal_accepted');
    expect(f).toMatchObject({ status: 'done', attempts: 2 });
    expect(await count(sql`select count(*)::int as n from core.invoice_milestones where archived_at is null`)).toBe(3);
  });
});

// ---------- Order approved → GrokBot ----------

async function orderNeedingBen(name = 'Smith') {
  const [job] = await db.insert(coreProjects).values({ name: `${name} theater`, dtoolsStage:'Deposit Paid' }).returning();
  const [list]=await db.insert(P.projects).values({name:name+' list',coreProjectId:job!.id,projectDate:'2027-01-15'}).returning();
  const [o] = await db.insert(purchaseOrders).values({
    projectId:list!.id, coreProjectId: job!.id, jobName: `${name} theater`, customerName: `${name} Residence`, vendor: 'Snap One Partner Store', poName: name,
    shipToLabel: 'NextFab', status: 'needs_approval', installDate: '2027-01-15', orderBy: '2027-01-01', approvedTotalCents: 120_000, approvalReasons: ['Substitution'],
  }).returning();
  for(const line of [{itemName:'Araknis switch',quantity:2,unitCostCents:30_000},{itemName:'UniFi U7 Pro',quantity:3,unitCostCents:20_000}]) {
    const [request]=await db.insert(purchaseRequests).values({...line,source:'manual',status:'on_order',orderId:o!.id,
      projectId:list!.id,coreProjectId:job!.id,vendor:o!.vendor,requestedByRole:'project_manager'}).returning();
    await db.insert(purchaseOrderLines).values({...line,orderId:o!.id,requestId:request!.id});
  }
  return { job: job!, order: o! };
}
const benActor = (userId: string) => ({ name: 'Ben', kind: 'person' as const, userId });
const grokOn = () => {
  process.env.GROK_WEBHOOK_URL = webhookUrl;
  process.env.GROK_WEBHOOK_KEY = 'test-webhook-only';
  resetEnvCache();
};

describe('AUT-020..024 order approved → GrokBot push', () => {
  it('is off by default: the push is recorded and held, nothing is sent', async () => {
    const { ben } = await people();
    grokOn();
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    const { order } = await orderNeedingBen();
    await decidePurchaseApproval(db, order.id, 'approve', benActor(ben.id));
    const [f] = await firings('order_approved_grokbot');
    expect(f).toMatchObject({ status: 'held', jobName: 'Smith theater' });
    expect(f!.summary).toMatch(/GrokBot switch is off/);
    expect(f!.payload).toMatchObject({ order_id: order.id, vendor: 'Snap One Partner Store', po_name: 'Smith', line_count: 2, needed_by: '2027-01-15', claim_with: { list: 'purchasing_orders_ready', claim: 'purchasing_order_claim' } });
    expect(JSON.stringify(f!.payload)).not.toMatch(/Cents|120000|30000/);
    expect((await sendQueuedPushes(db)).waiting).toBe(1);
    expect(captures).toHaveLength(0);
  });

  it('switched on but OUTBOUND_ENABLED off: held; once both are on, the outbox sends it once', async () => {
    const { ben } = await people();
    grokOn();
    await setRuleSwitch(db, 'order_approved_grokbot', true, { id: ben.id, name: 'Ben' });
    const { order } = await orderNeedingBen();
    await decidePurchaseApproval(db, order.id, 'approve', benActor(ben.id));
    expect((await firings('order_approved_grokbot'))[0]!.summary).toMatch(/OUTBOUND_ENABLED/);
    expect(captures).toHaveLength(0);
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    expect(await sendQueuedPushes(db)).toEqual({ sent: 1, waiting: 0, dropped: 0 });
    expect(await sendQueuedPushes(db)).toEqual({ sent: 0, waiting: 0, dropped: 0 });
    expect(captures).toHaveLength(1);
    expect(captures[0]!.authorization).toBe('Bearer test-webhook-only');
    expect(captures[0]!.body).toMatchObject({ type: 'order_approved', order_id: order.id, job_name: 'Smith theater', line_count: 2 });
    expect((await firings('order_approved_grokbot'))[0]).toMatchObject({ status: 'sent' });
  });

  it('switched on with sending on: pushed right away, once per approval (auto approval included)', async () => {
    const { ben } = await people();
    grokOn();
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    await setRuleSwitch(db, 'order_approved_grokbot', true, { id: ben.id, name: 'Ben' });
    const { order } = await orderNeedingBen();
    const approved = await decidePurchaseApproval(db, order.id, 'approve', benActor(ben.id));
    expect(captures).toHaveLength(1);
    // A repeat of the same approval (webhook retry, listener called again) does nothing.
    const { pushApprovedOrder } = await import('../../server/automations/grokbot');
    await pushApprovedOrder(db, approved);
    expect(captures).toHaveLength(1);
    expect((await firings('order_approved_grokbot')).map((f) => f.status)).toEqual(['sent']);

    // The purchase rules approving an order themselves pushes too (small necessary parts: approved automatically).
    const { order: o2 } = await orderNeedingBen('Jones');
    await db.update(purchaseOrders).set({ status: 'prepared', approvalReasons: [], approvedTotalCents: 2_500 }).where(eq(purchaseOrders.id, o2.id));
    await db.update(purchaseRequests).set({unitCostCents:500}).where(eq(purchaseRequests.orderId,o2.id));
    await db.update(purchaseOrderLines).set({ unitCostCents: 500 }).where(eq(purchaseOrderLines.orderId, o2.id));
    expect((await submitOrder(db, o2.id, benActor(ben.id))).status).toBe('approved');
    expect(captures).toHaveLength(2);
    expect(captures[1]!.body).toMatchObject({ order_id: o2.id, approved_by: 'purchase rules' });
  });

  it('a held push for an order that was claimed or cancelled meanwhile is never sent', async () => {
    const { ben } = await people();
    grokOn();
    const { order } = await orderNeedingBen();
    await decidePurchaseApproval(db, order.id, 'approve', benActor(ben.id));
    await db.update(purchaseOrders).set({ status: 'cancelled' }).where(eq(purchaseOrders.id, order.id));
    await setRuleSwitch(db, 'order_approved_grokbot', true, { id: ben.id, name: 'Ben' });
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    expect(await sendQueuedPushes(db)).toEqual({ sent: 0, waiting: 0, dropped: 1 });
    expect(captures).toHaveLength(0);
    expect((await firings('order_approved_grokbot'))[0]).toMatchObject({ status: 'skipped' });
  });

  it('a failed send stays queued for the outbox and never blocks the approval', async () => {
    const { ben } = await people();
    grokOn();
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    await setRuleSwitch(db, 'order_approved_grokbot', true, { id: ben.id, name: 'Ben' });
    replyStatus = 503;
    const { order } = await orderNeedingBen();
    const row = await decidePurchaseApproval(db, order.id, 'approve', benActor(ben.id));
    expect(row.status).toBe('approved');
    expect((await firings('order_approved_grokbot'))[0]).toMatchObject({ status: 'queued' });
    replyStatus = 200;
    expect((await sendQueuedPushes(db)).sent).toBe(1);
    expect(captures).toHaveLength(2);
  });
});

// ---------- Timing reminders ----------

/** A job installing on `install`, with a materials list: one line not ordered, one ordered (in transit), one at NextFab. */
async function installJob(install: string) {
  const [c] = await db.insert(customers).values({ displayName: 'Emil Smith', firstName: 'Emil', email: 'emil@example.com' }).returning();
  const [job] = await db.insert(coreProjects).values({ customerId: c!.id, name: 'Kitchen and theater' }).returning();
  await db.insert(jobLifecycle).values({ jobId: job!.id, installStart: install, installEnd: install });
  const [list] = await db.insert(P.projects).values({ name: 'Smith materials', coreProjectId: job!.id }).returning();
  await db.insert(P.items).values([
    { projectId: list!.id, itemName: 'Araknis 310 Switch', qtyRequired: 2, itemType: 'Equipment', lastUpdatedStatus1: 'Not Ordered' },
    { projectId: list!.id, itemName: 'UniFi U7 Pro', qtyRequired: 3, qtyOrdered: 3, itemType: 'Equipment', lastUpdatedStatus1: 'Ordered' },
    { projectId: list!.id, itemName: 'Sonos Amp', qtyRequired: 1, itemType: 'Equipment', lastUpdatedStatus1: 'NextFab' },
  ]);
  return { job: job!, list: list! };
}

describe('AUT-030..035 timing reminders from the business rules', () => {
  it('T-4 courier, T-2 recheck and T-1 missing for tomorrow fire once each, to Ben and the project managers', async () => {
    const { ben, mike, jules } = await people();
    const today = localDate();
    const install = addDays(today, 10);
    const { job } = await installJob(install);
    // Before T-4: nothing.
    expect((await runTimingReminders(db, addDays(install, -5))).fired).toEqual({ courier_check: 0, recheck: 0, missing_tomorrow: 0 });
    // T-4: the line not ordered needs a courier.
    expect((await runTimingReminders(db, addDays(install, -4))).fired).toEqual({ courier_check: 1, recheck: 0, missing_tomorrow: 0 });
    expect((await runTimingReminders(db, addDays(install, -4))).fired.courier_check).toBe(0);
    const courier = await notesFor(mike.id, 'automation_courier');
    expect(courier).toHaveLength(1);
    expect(courier[0]!.title).toMatch(/Courier needed for Kitchen and theater: 1 line not ordered/);
    expect(courier[0]!.body).toContain('2 × Araknis 310 Switch');
    expect(await notesFor(ben.id, 'automation_courier')).toHaveLength(1);
    expect(await notesFor(jules.id, 'automation_courier')).toHaveLength(0);
    // T-3: still nothing new. T-2: the ordered line has not arrived.
    expect((await runTimingReminders(db, addDays(install, -3))).fired).toEqual({ courier_check: 0, recheck: 0, missing_tomorrow: 0 });
    expect((await runTimingReminders(db, addDays(install, -2))).fired).toEqual({ courier_check: 0, recheck: 1, missing_tomorrow: 0 });
    expect((await notesFor(ben.id, 'automation_recheck'))[0]!.body).toContain('3 × UniFi U7 Pro');
    // T-1: still short → notification and one inbox item.
    expect((await runTimingReminders(db, addDays(install, -1))).fired).toEqual({ courier_check: 0, recheck: 0, missing_tomorrow: 1 });
    expect((await runTimingReminders(db, addDays(install, -1))).fired.missing_tomorrow).toBe(0);
    const items = await db.select().from(inboxItems);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: 'action_item', coreProjectId: job.id, title: 'Missing for tomorrow: Kitchen and theater (2 lines)' });
    // Install day itself: nothing.
    expect((await runTimingReminders(db, install)).checked).toBe(0);
    const all = await db.select().from(automationFirings);
    expect(all.map((f) => [f.rule, f.status, f.jobId])).toEqual(expect.arrayContaining([['courier_check', 'done', job.id], ['recheck', 'done', job.id], ['missing_tomorrow', 'done', job.id]]));
    expect(all.every((f) => !/\$/.test(f.summary))).toBe(true);
  });

  it('a moved install date re-arms every point; the numbers come from the business rules', async () => {
    const { asBen } = await people();
    const today = localDate();
    const install = addDays(today, 10);
    const { job } = await installJob(install);
    expect((await runTimingReminders(db, addDays(install, -4))).fired.courier_check).toBe(1);
    const moved = addDays(install, 7);
    await db.update(jobLifecycle).set({ installStart: moved }).where(eq(jobLifecycle.jobId, job.id));
    expect((await runTimingReminders(db, addDays(moved, -5))).fired.courier_check).toBe(0);
    expect((await runTimingReminders(db, addDays(moved, -4))).fired.courier_check).toBe(1);
    expect((await firings('courier_check')).map((f) => f.dedupeKey).sort()).toEqual([`${job.id}:${install}`, `${job.id}:${moved}`].sort());
    // Ben changes "courier" to 6 days in Business rules: the reminder follows (stored once, not copied here).
    const rules = (await asBen.get('/api/business-rules')).body.rules.orderTiming;
    expect((await asBen.put('/api/business-rules/orderTiming').send({ ...rules, courierDaysBefore: 6 })).status).toBe(200);
    const later = addDays(moved, 20);
    await db.update(jobLifecycle).set({ installStart: later }).where(eq(jobLifecycle.jobId, job.id));
    expect((await runTimingReminders(db, addDays(later, -6))).fired.courier_check).toBe(1);
    const page = (await asBen.get('/api/automations')).body;
    expect(page.rules.find((r: { key: string }) => r.key === 'courier_check').timing).toMatchObject({ days: 6, field: 'courierDaysBefore', label: '6 days before the first install day' });
  });

  it('switched off: no reminder', async () => {
    const { ben } = await people();
    const install = addDays(localDate(), 10);
    await installJob(install);
    for (const k of ['courier_check', 'recheck', 'missing_tomorrow'] as const) await setRuleSwitch(db, k, false, { id: ben.id, name: 'Ben' });
    for (const d of [-4, -2, -1]) expect((await runTimingReminders(db, addDays(install, d))).checked).toBe(0);
    expect((await db.select().from(automationFirings)).every((f) => f.status === 'switched')).toBe(true);
    expect(await db.select().from(inboxItems)).toHaveLength(0);
  });
});

// ---------- Labor hours ----------

async function laborJob() {
  const [job] = await db.insert(coreProjects).values({ name: 'Smith house' }).returning();
  const [tp] = await db.insert(tcProjects).values({ name: 'Smith', clientName: 'Emil Smith', coreProjectId: job!.id }).returning();
  const [w] = await db.insert(workers).values({ username: 'alman', firstName: 'Alman', lastName: 'Tech', role: 'technician' }).returning();
  const clock = async (day: string, hours: number) => {
    const start = new Date(`${day}T14:00:00Z`);
    await db.insert(timeEntries).values({ userId: w!.id, clockInTime: start, clockOutTime: new Date(start.getTime() + hours * 3600_000), locationType: 'on-site', projectId: tp!.id });
  };
  return { job: job!, clock };
}

describe('AUT-040..042 labor hours warnings; MNY-057, MNY-058 imported D-Tools hours, project managers see hours, never money', () => {
  it('80% then 100% notify admins and project managers once each; a budget change re-arms them', async () => {
    const { ben, mike, jules, asMike } = await people();
    const { job, clock } = await laborJob();
    await clock('2026-12-01', 8.5);
    expect((await runLaborWarnings(db)).fired).toBe(0); // no budget yet
    expect((await asMike.put(`/api/money/jobs/${job.id}/labor/budget`).send({ budgetHours: 10 })).status).toBe(200);
    expect((await runLaborWarnings(db)).fired).toBe(1);
    expect((await runLaborWarnings(db)).fired).toBe(0);
    const n80 = await notesFor(mike.id, 'automation_labor_hours');
    expect(n80.map((n) => n.title)).toEqual(['Smith house: 80% of the labor budget used']);
    expect(n80[0]!.body).toMatch(/8\.5 of 10 budgeted hours clocked \(85%\)/);
    expect(n80[0]!.body).not.toMatch(/\$|rate|cost|pay/i);
    expect(await notesFor(ben.id, 'automation_labor_hours')).toHaveLength(1);
    expect(await notesFor(jules.id, 'automation_labor_hours')).toHaveLength(0);
    await clock('2026-12-02', 2);
    expect((await runLaborWarnings(db)).fired).toBe(1);
    expect((await notesFor(mike.id, 'automation_labor_hours')).map((n) => n.title)).toContain('Smith house: labor budget used up');
    // A bigger budget re-arms: nothing at 52%, then 80% again once reached.
    await asMike.put(`/api/money/jobs/${job.id}/labor/budget`).send({ budgetHours: 20 });
    expect((await runLaborWarnings(db)).fired).toBe(0);
    await clock('2026-12-03', 6);
    expect((await runLaborWarnings(db)).fired).toBe(1);
    expect((await firings('labor_hours')).filter((f) => f.status === 'done').map((f) => f.dedupeKey).sort()).toEqual([`${job.id}:100:10`, `${job.id}:80:10`, `${job.id}:80:20`].sort());
  });

  it('passing both steps at once sends one warning; switched off sends none', async () => {
    const { ben, mike, asMike } = await people();
    const { job, clock } = await laborJob();
    await clock('2026-12-01', 12);
    await asMike.put(`/api/money/jobs/${job.id}/labor/budget`).send({ budgetHours: 10 });
    await setRuleSwitch(db, 'labor_hours', false, { id: ben.id, name: 'Ben' });
    expect(await runLaborWarnings(db)).toEqual({ checked: 0, fired: 0 });
    await setRuleSwitch(db, 'labor_hours', true, { id: ben.id, name: 'Ben' });
    expect((await runLaborWarnings(db)).fired).toBe(1);
    expect((await notesFor(mike.id, 'automation_labor_hours')).map((n) => n.title)).toEqual(['Smith house: labor budget used up']);
    expect((await firings('labor_hours')).map((f) => f.status).sort()).toEqual(['done', 'skipped']);
  });

  it('accepted D-Tools quotes imported and linked to the job feed the budget hours', async () => {
    const { asMike } = await people();
    const { job } = await laborJob();
    const tenantId = await proposalsTenant();
    const now = new Date().toISOString();
    await db.execute(sql`insert into proposals.clients (id, tenant_id, name, rev, created_at, updated_at) values ('cl_dt1', ${tenantId}, 'Emil Smith', 1, ${now}, ${now})`);
    await db.execute(sql`insert into proposals.opportunities (id, tenant_id, client_id, name, stage, rev, created_at, updated_at, core_project_id, source, dtools_id)
      values ('op_dt1', ${tenantId}, 'cl_dt1', 'Smith house', 'won', 1, ${now}, ${now}, ${job.id}, 'dtools', 'dt-opp-1')`);
    const content = {
      title: 'Smith', lines: [line({ id: 'a', name: 'Install labor', kind: 'labor', quantity: 6, priceCents: 12_500 }), line({ id: 'b', name: 'Speaker', quantity: 2, laborHours: 1, priceCents: 10_000 })],
      discountBps: 0, taxBps: 0, laborTaxBps: 0, laborRateCents: 12_500, laborCostCents: 6_500, adjustments: [], paymentSchedule: [],
    };
    for (const [id, status, n] of [['qt_dt1', 'accepted', 'DT-1'], ['qt_dt2', 'open', 'DT-1-v2']] as const) {
      await db.execute(sql`insert into proposals.quotes (id, tenant_id, opportunity_id, number, version, status, expires_on, content, rev, created_at, updated_at, source, dtools_id)
        values (${id}, ${tenantId}, 'op_dt1', ${n}, ${id === 'qt_dt1' ? 1 : 2}, ${status}, '2027-01-01', ${JSON.stringify(content)}, 1, ${now}, ${now}, 'dtools', ${id})`);
    }
    const res = await asMike.get(`/api/money/jobs/${job.id}/labor`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ budgetHours: 8, budgetSource: 'proposal', proposalHours: 8, proposalHoursFrom: 'dtools' });
  });

  it('project managers see a job’s hours but not its money; technicians see neither', async () => {
    const { asMike, asJules } = await people();
    const { job, clock } = await laborJob();
    await clock('2026-12-01', 4);
    const labor = await asMike.get(`/api/money/jobs/${job.id}/labor`);
    expect(labor.status).toBe(200);
    expect(labor.body).toMatchObject({ actualHours: 4 });
    expect(JSON.stringify(labor.body)).not.toMatch(/cents|rate|cost|pay/i);
    expect((await asMike.get(`/api/money/jobs/${job.id}/invoices`)).status).toBe(403);
    expect((await asJules.get(`/api/money/jobs/${job.id}/labor`)).status).toBe(403);
  });
});

// ---------- The Automations page, the scheduled runs ----------

describe('AUT-001..005, AUT-050 the Automations page and its scheduled runs', () => {
  it('lists every rule with its switch (internal on, GrokBot off), timing and activity; admins switch, project managers read', async () => {
    const { asBen, asMike, asJules } = await people();
    const page = (await asBen.get('/api/automations')).body;
    expect(page.rules.map((r: { key: string }) => r.key)).toEqual([...AUTOMATION_RULE_KEYS]);
    expect(Object.fromEntries(page.rules.map((r: { key: string; enabled: boolean }) => [r.key, r.enabled]))).toEqual({
      proposal_accepted: true, order_approved_grokbot: false, courier_check: true, recheck: true, missing_tomorrow: true, labor_hours: true, parking_ticket_grokbot: false, return_requested_grokbot: false,
    });
    expect(page.rules.find((r: { key: string }) => r.key === 'recheck').timing).toMatchObject({ days: 2, label: '2 days before the first install day' });
    expect(page).toMatchObject({ canEdit: true, outboundEnabled: false });
    expect(page.rules.every((r: { when: string; then: string }) => r.when && r.then)).toBe(true);

    const mike = await asMike.get('/api/automations');
    expect(mike.status).toBe(200);
    expect(mike.body.canEdit).toBe(false);
    expect((await asMike.put('/api/automations/labor_hours').send({ enabled: false })).status).toBe(403);
    expect((await asJules.get('/api/automations')).status).toBe(403);

    const off = await asBen.put('/api/automations/labor_hours').send({ enabled: false });
    expect(off.status).toBe(200);
    const rule = off.body.rules.find((r: { key: string }) => r.key === 'labor_hours');
    expect(rule).toMatchObject({ enabled: false, isDefault: false, changedBy: 'Ben' });
    expect(rule.activity[0]).toMatchObject({ status: 'switched', summary: 'Turned off by Ben.' });
    expect((await asBen.put('/api/automations/nope').send({ enabled: true })).status).toBe(404);
    expect((await asBen.put('/api/automations/labor_hours').send({ enabled: 'yes' })).status).toBe(400);
    const audit = (await db.execute(sql`select action from core.audit_log where entity = 'automation'`)).rows;
    expect(audit).toEqual([{ action: 'automations.switched' }]);
  });

  it('the scheduled runs are registered, in vercel.json, need the cron secret, and record their last run', async () => {
    await people();
    expect(listJobs().map((j) => j.name)).toEqual(expect.arrayContaining(['automations-daily', 'automations-frequent']));
    const crons: Array<{ path: string; schedule: string }> = JSON.parse(readFileSync('vercel.json', 'utf8')).crons;
    for (const j of listJobs().filter((x) => x.name.startsWith('automations-'))) expect(crons).toContainEqual({ path: `/api/jobs/${j.name}`, schedule: j.schedule });
    const { app } = await import('./helpers');
    const request = (await import('supertest')).default;
    expect((await request(app).get('/api/jobs/automations-daily')).status).toBe(403);
    const res = await request(app).get('/api/jobs/automations-daily').set('Authorization', 'Bearer test-cron-secret-0123456789');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect((await runJob(db, 'automations-frequent')).status).toBe('ok');
    const page = (await (await loggedIn('ben@example.com')).get('/api/automations')).body;
    expect(page.rules.find((r: { key: string }) => r.key === 'courier_check').lastRunAt).toBeTruthy();
    expect(page.rules.find((r: { key: string }) => r.key === 'labor_hours').lastRunSummary).toMatch(/Checked 0 jobs/);
  });
});
