// A valid acceptance is never permission to invoice another customer on a reassigned job.
import { readFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { projects as materials } from '@shared/schema/projects';
import { purchaseOrders, jobFlags, payments, automationFirings, clientDocuments, customers, invoiceMilestones, invoiceSchedules, invoices,
  jobLifecycle, leads, projects, signDocuments, timelineEvents } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { setEmailSender } from '../../server/platform/email';
import { setProposalsContext } from '../../server/proposals';
import { getAcceptedPaymentSchedule } from '../../server/proposals/os/accepted';
import { runAcceptanceAutomation } from '../../server/automations/acceptance';
import { createMilestoneSchedule, milestoneViews } from '../../server/money/milestones';
import { computeLifecycle } from '../../server/lifecycle/stages';
import { workRelease } from '../../server/projects/accepted-plan';
import { loadJob } from '../../server/purchasing/context';
import { createPurchaseRequest, isDepositCleared } from '../../server/purchasing/requests';
import { claimOrder, prepareOrders } from '../../server/purchasing/orders';
import { setPayGateway } from '../../server/money/stripe';
import { createFakeStripe } from '../../server/money/stripe-fake';
import { handleStripeEvent } from '../../server/money/webhooks';
import { recordManualPayment } from '../../server/money/payments';
import { runInvoiceAutomation } from '../../server/money/automation';
import { issue, markSent, sendInvoice } from '../../server/money/invoices';
import { syncSignatures } from '../../server/proposals/os/client-link';
import { PNG } from './sign-fixtures';
import { ensureDepositInvoice } from '../../server/proposals/portal/proposal';
import { savePaymentSettings } from '../../server/money/payment-settings';
import { inspectCollection } from '../../server/money/collections';
import { app, createUser, db, loggedIn, ORIGIN, resetDb } from './helpers';

const send = vi.fn(async () => ({ ok: true, status: 200, id: 'private-delivery' }));
beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
  send.mockClear();
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  vi.stubEnv('APP_URL', 'https://os.example.test');
  vi.stubEnv('OUTBOUND_ENABLED', 'true');
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('No live requests in this fixture'); }));
  resetEnvCache();
  setEmailSender({ send, async status() { return { ok: true }; } });
});
afterEach(() => {
  setEmailSender(undefined);
  setPayGateway(null);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function sale() {
  const person = await createUser({ role: 'admin', email: 'office@example.test' });
  const admin = await loggedIn(person.email);
  const [a, b] = await db.insert(customers).values(['A', 'B'].map(key => ({
    displayName: 'Customer ' + key, firstName: key === 'A' ? 'Avery' : 'Blake', email: key + '@example.test',
  }))).returning();
  const lead = (await admin.post('/api/crm/leads').send({ title: 'Sound system', customerId: a!.id }).expect(201)).body;
  const version = (await admin.get('/api/crm/calls?leadId=' + lead.id).expect(200)).body.items[0].call.version;
  const { opportunityId } = (await admin.post('/api/crm/leads/' + lead.id + '/call')
    .send({ outcome: 'booked', requestId: randomUUID(), expectedVersion: version }).expect(200)).body;
  const [job] = await db.insert(projects).values({ customerId: a!.id, name: 'Project for Avery', priceCents: 12345 }).returning();
  const jobId = job!.id;
  await db.execute(sql`update proposals.opportunities set core_project_id=${jobId} where id=${opportunityId}`);
  const workspace = async () => (await admin.get('/api/proposals/workspace').expect(200)).body;
  const command = async (command: object) => (await admin.post('/api/proposals/workspace')
    .send({ command, revision: (await workspace()).revision }).expect(200)).body.selectedId as string;
  const quoteId = await command({ type: 'quote.create', opportunityId });
  await command({ type: 'quote.save', quoteId, patch: { lines: [
    { id: 'speaker', name: 'Speakers', quantity: 2, priceCents: 40000, laborHours: 1, location: 'Den' },
  ] } });
  const expectedFingerprint = (await admin.get('/api/proposals/proposals?quoteId=' + quoteId).expect(200)).body.current.fingerprint;
  const publication = (await admin.post('/api/proposals/proposals').send({ quoteId, expectedFingerprint, action: 'present' }).expect(201)).body.publication;
  const accept = () => admin.post('/api/proposals/proposals/' + publication.id + '/accept').send({
    expectedFingerprint, approverName: 'Avery', acknowledgeOffline: true, note: 'Confirmed in person.',
  }).expect(200);
  const reassign = (customerId: string) => db.update(projects).set({
    customerId, name: customerId === a!.id ? 'Project for Avery' : 'Confidential job for Blake',
  }).where(eq(projects.id, jobId));
  return { admin, person, a: a!, b: b!, jobId, opportunityId, quoteId, lead, accept, reassign, workspace };
}

it('preserves an acceptance for A without changing B’s linked job, booking, tasks or deposit on replay', async () => {
  const s = await sale();
  await s.reassign(s.b.id);
  const before = await db.select().from(projects);
  const booking = await db.select().from(leads);
  const retry = () => runAcceptanceAutomation(db, { quoteId: s.quoteId, method: 'offline_acceptance', actorName: 'Office' });
  await s.accept();
  await Promise.all([retry(), retry()]);
  const [quote] = (await db.execute(sql`select status, accepted_publication_id from proposals.quotes where id=${s.quoteId}`)).rows;
  expect(quote).toMatchObject({ status: 'accepted', accepted_publication_id: expect.any(String) });
  expect(await db.select().from(invoices)).toHaveLength(0);
  expect(await db.select().from(invoiceSchedules)).toHaveLength(0);
  expect(await db.select().from(jobLifecycle)).toHaveLength(0);
  expect(await db.select().from(projects)).toEqual(before);
  expect(await db.select().from(leads)).toEqual(booking);
  expect((await db.execute(sql`select * from proposals.job_handoffs`)).rows).toHaveLength(0);
  expect((await db.execute(sql`select * from proposals.tasks`)).rows).toHaveLength(0);
  expect((await db.execute(sql`select * from projects.projects`)).rows).toHaveLength(0);
  expect((await db.execute(sql`select stage from proposals.opportunities where id=${s.opportunityId}`)).rows[0]?.stage).not.toBe('won');
  expect(await db.select().from(timelineEvents).where(eq(timelineEvents.projectId, s.jobId))).toHaveLength(0);
  expect(await db.select().from(automationFirings).where(eq(automationFirings.rule, 'proposal_accepted'))).toMatchObject([
    { status: 'error', summary: expect.stringMatching(/customer|job/i) },
  ]);
  expect(send).not.toHaveBeenCalled();
  // Staff restore the exact link. Replaying acceptance now creates one set of records for A.
  await s.reassign(s.a.id);
  await retry();
  await retry();
  expect(await db.select().from(invoices)).toMatchObject([{ kind: 'deposit', jobId: s.jobId, customerId: s.a.id }]);
  expect(await db.select().from(leads)).toMatchObject([{ id: s.lead.id, status: 'won' }]);
  expect((await db.execute(sql`select * from proposals.job_handoffs`)).rows).toHaveLength(1);
});

it('holds an existing deposit, replay, reminders, pay token and linked documents after the owner changes', async () => {
  const s = await sale();
  await s.accept();
  const [deposit] = await db.select().from(invoices);
  expect(deposit).toMatchObject({ customerId: s.a.id, jobId: s.jobId, kind: 'deposit' });
  const pay = '/api/public/pay/' + deposit!.payToken;
  await request(app).get(pay).expect(200);
  await markSent(db, deposit!, 'marked', s.person.id);
  const old = await db.select().from(invoiceMilestones);
  const [handoff] = (await db.execute(sql`select project_id from proposals.job_handoffs`)).rows;
  await s.reassign(s.b.id);
  await savePaymentSettings(db, { emailInvoices: true, autoSendInvoices: true }, s.person.id);
  await expect(sendInvoice(db, deposit!.id, { actorUserId: s.person.id, auto: false })).rejects.toMatchObject({ status: 409 });
  await s.admin.post('/api/proposals/os/projects/' + handoff!.project_id + '/handoff').send({}).expect(409);
  expect(await getAcceptedPaymentSchedule(db, s.jobId)).toBeNull();
  const tool = (name: string, args: object) => s.admin.post('/api/agent/tools/' + name).send(args);
  expect((await tool('proposals_payment_schedule', { jobId: s.jobId }).expect(200)).body.result.schedule).toBeNull();
  const checked = (await tool('money_milestone_check', { milestoneId: deposit!.milestoneId }).expect(200)).body.result;
  expect(checked.ok).toBe(false);
  expect(checked.checks).toContainEqual(expect.objectContaining({ key: 'evidence', ok: false, detail: expect.stringMatching(/customer/i) }));
  expect(JSON.stringify(checked)).not.toContain(deposit!.payToken);
  expect((await inspectCollection(db, { subject: 'invoices', id: deposit!.id }, '2030-08-12'))?.view)
    .toMatchObject({ action: 'evidence', email: null, text: null });
  const report = await milestoneViews(db, s.jobId);
  expect(report.milestones.every(m => m.requiresReview && m.dueDate == null)).toBe(true);
  await expect(createMilestoneSchedule(db, s.jobId, { terms: 'proposal', userId: null })).rejects.toMatchObject({ status: 409 });
  await expect(issue(db, { sourceKey: deposit!.sourceKey, kind: 'deposit', jobId: s.jobId, customerId: null,
    label: deposit!.label, amountCents: deposit!.amountCents, milestoneId: deposit!.milestoneId })).rejects.toMatchObject({ status: 409 });
  for (const endpoint of [pay, pay + '/receipt/' + randomUUID()]) {
    const result = await request(app).get(endpoint).expect(404);
    expect(result.text).not.toContain('Blake');
  }
  await request(app).post(pay + '/intent').set('Host', '127.0.0.1').set('Origin', ORIGIN).send({ method: 'card' }).expect(404);
  expect(send).not.toHaveBeenCalled();
  expect(await db.select().from(invoiceMilestones)).toEqual(old);
  await s.reassign(s.a.id);
  await request(app).get(pay).expect(200);
  // A later change to both mutable links cannot erase the original handoff witness.
  await s.reassign(s.b.id);
  await db.execute(sql`update proposals.clients set customer_id=${s.b.id} where customer_id=${s.a.id}`);
  expect(await getAcceptedPaymentSchedule(db, s.jobId)).toBeNull();
});

it('keeps the completed signature for A and pauses setup when B takes over before the signature returns', async () => {
  const s = await sale();
  const share = (await s.admin.post('/api/proposals/os/quotes/' + s.quoteId + '/share').send({}).expect(200)).body;
  const page = '/api/public/customer-link/' + share.linkUrl.split('/c/')[1] + '/proposals/' + share.publicationId;
  const signing = (await request(app).post(page + '/sign').send({}).expect(200)).body.signUrl;
  const path = '/api/public' + signing;
  const view = (await request(app).get(path).expect(200)).body;
  const values: Record<string, string> = {};
  for (const field of view.fields) values[field.id] = field.type === 'signature' ? PNG : 'x';
  await s.reassign(s.b.id);
  const done = await request(app).post(path).send({ consent: true, values, methods: {} }).expect(200);
  expect(done.body.completed).toBe(true);
  await syncSignatures({ customerId: s.a.id });
  expect(await db.select().from(signDocuments)).toMatchObject([{ customerId: s.a.id, status: 'Completed' }]);
  expect((await db.execute(sql`select status from proposals.quotes where id=${s.quoteId}`)).rows[0]?.status).toBe('accepted');
  expect((await db.execute(sql`select status from proposals.signature_requests where quote_id=${s.quoteId}`)).rows[0]?.status).toBe('signed');
  expect(await db.select().from(projects)).toMatchObject([{ id: s.jobId, customerId: s.b.id, priceCents: 12345, leadId: null }]);
  expect(await db.select().from(invoices)).toHaveLength(0);
  expect(await db.select().from(invoiceSchedules)).toHaveLength(0);
  expect(await db.select().from(leads)).toMatchObject([{ id: s.lead.id, status: 'open' }]);
  await s.reassign(s.a.id);
  await syncSignatures({ customerId: s.a.id });
  expect(await db.select().from(invoices)).toMatchObject([{ kind: 'deposit', customerId: s.a.id, jobId: s.jobId }]);
});

it('revalidates an older signed schedule under lock before issuing its first invoice', async () => {
  const s = await sale();
  const terms = JSON.stringify([{ label: 'Deposit', due: 'Acceptance', amountCents: 12345, basisPoints: 10000 }]);
  await db.execute(sql`update proposals.quotes set status='accepted' where id=${s.quoteId}`);
  await db.execute(sql`insert into proposals.projects(id,tenant_id,number,name,client_id,opportunity_id,quote_id,status,accepted,bom,
    contract_cents,base_contract_cents,payment_schedule,contract_quote,rev,created_at,updated_at,core_project_id)
    select 'old',o.tenant_id,'P-1',o.name,o.client_id,o.id,${s.quoteId},'planning','{}','[]',12345,12345,${terms},'{}',1,'today','today',o.core_project_id
    from proposals.opportunities o where o.id=${s.opportunityId}`);
  const { milestones } = await createMilestoneSchedule(db, s.jobId, { terms: 'proposal', userId: null });
  const m = milestones[0]!;
  await s.reassign(s.b.id);
  const worker = () => runInvoiceAutomation(db, { jobId: s.jobId });
  const manual = () => issue(db, { kind: 'deposit', jobId: s.jobId, customerId: null, milestoneId: m.id,
    sourceKey: 'milestone:' + m.id, amountCents: m.amountCents, label: m.label });
  await expect(manual()).rejects.toMatchObject({ status: 409 });
  expect(await worker()).toMatchObject({ issued: [], skipped: 1 });
  expect(await db.select().from(invoices)).toHaveLength(0);
  expect((await db.select().from(invoiceMilestones))[0]).toEqual(m);
  await s.reassign(s.a.id);
  await Promise.all([worker(), manual()]);
  expect(await db.select().from(invoices)).toMatchObject([{ customerId: s.a.id, amountCents: 12345, milestoneId: m.id }]);
});

it('refuses a different job, customer, invoice kind or quote through a stored deposit pointer', async () => {
  const s = await sale();
  await s.accept();
  const [deposit] = await db.select().from(invoices);
  const [doc] = await db.insert(clientDocuments).values({ kind: 'proposal', jobId: s.jobId, customerId: s.a.id,
    refId: s.quoteId, title: 'Signed proposal', acceptedAt: new Date(), invoiceId: deposit!.id }).returning();
  expect((await ensureDepositInvoice(db, doc!)).payUrl).toContain(deposit!.payToken);
  const wrongJob = (await db.insert(projects).values({ customerId: s.a.id, name: 'Other site' }).returning())[0]!;
  for (const [customerId, jobId, kind] of [[s.a.id, wrongJob.id, 'deposit'], [s.b.id, null, 'deposit'], [s.a.id, s.jobId, 'service']] as const) {
    const { invoice } = await issue(db, { kind, jobId, customerId, sourceKey: randomUUID(), label: 'Separate invoice', amountCents: 123, dispatch: false });
    await expect(ensureDepositInvoice(db, { ...doc!, invoiceId: invoice.id })).rejects.toMatchObject({ status: 409 });
  }
  await expect(ensureDepositInvoice(db, { ...doc!, refId: 'different-quote' })).rejects.toMatchObject({ status: 409 });
  expect(send).not.toHaveBeenCalled();
});

it('holds a settled proposal and its technician tasks when the job is reassigned, without rewriting the receipt', async () => {
  const s = await sale();
  await s.accept();
  const [invoice] = await db.select().from(invoices);
  const list = (await db.select().from(materials))[0]!;
  await recordManualPayment(db, { invoiceId: invoice!.id, method: 'check', amountCents: invoice!.amountCents, userId: s.person.id });
  const ledger = await db.select().from(payments);
  const flag = await db.select().from(jobFlags);
  expect(await workRelease(db, list.id)).toBe('released');
  expect(await isDepositCleared(db, { coreProjectId: s.jobId })).toBe(true);
  const [{ projectId }] = (await db.execute<{ projectId: string }>(
    sql`select project_id as "projectId" from proposals.job_handoffs where core_project_id=${s.jobId}`,
  )).rows;
  const endpoint = '/api/proposals/os/projects/' + projectId + '/handoff';
  const tool = () => s.admin.post('/api/agent/tools/proposals_handoff').send({ projectId });
  expect((await s.admin.get(endpoint).expect(200)).body).toMatchObject({
    canOpenJob: true, canCreateJob: false, handoff: { coreProjectId: s.jobId, materialsProjectId: list.id },
  });
  expect((await tool().expect(200)).body.result.handoff.coreProjectId).toBe(s.jobId);
  await s.reassign(s.b.id);
  for (const response of [await s.admin.get(endpoint).expect(409), await tool().expect(409)]) {
    expect(response.body).not.toHaveProperty('handoff');
    expect(response.body).not.toHaveProperty('result');
    expect(response.body).not.toHaveProperty('canCreateJob');
    expect(JSON.stringify(response.body)).not.toContain(s.b.id);
  }
  expect(await workRelease(db, list.id)).toBe('pending_deposit');
  const plan = (await s.admin.post('/api/agent/tools/projects_get_technician_checklist').send({ id: list.id }).expect(200)).body.result;
  expect(plan.workRelease).toBe('pending_deposit');
  plan.checklist.sections[0].tasks[0].completed = true;
  await s.admin.patch('/api/projects/projects/' + list.id + '/technician-checklist')
    .send({ sections: plan.checklist.sections, revision: plan.checklist.revision }).expect(423);
  const queue = (await s.admin.post('/api/agent/tools/purchasing_queue').send({ projectId: list.id }).expect(200)).body.result.items;
  expect(queue).toMatchObject([{ depositCleared: false, customerReviewRequired: true }]);
  expect(JSON.stringify(queue)).not.toContain(s.a.id);
  expect(await isDepositCleared(db, { coreProjectId: s.jobId })).toBe(false);
  expect((await loadJob(db, list.id))?.depositCleared).toBe(false);
  expect((await computeLifecycle(db, s.jobId)).stages.find(v => v.key === 'deposit_cleared')?.done).toBe(false);
  expect(await db.select().from(payments)).toEqual(ledger);
  expect(await db.select().from(jobFlags)).toEqual(flag);
  await s.reassign(s.a.id);
  expect(await workRelease(db, list.id)).toBe('released');
});

async function nativeJob() {
  const person = await createUser({ role: 'admin', email: 'office@example.test' });
  const admin = await loggedIn(person.email);
  const [a, b] = await db.insert(customers).values([{ displayName: 'First customer' }, { displayName: 'Second customer' }]).returning();
  const [job] = await db.insert(projects).values({ customerId: a!.id, name: 'Native job', dtoolsStage: 'Accepted', priceCents: 100000 }).returning();
  const [list] = await db.insert(materials).values({ name: 'Equipment', coreProjectId: job!.id, projectDate: '2032-10-30' }).returning();
  const assign = (customerId: string) => db.update(projects).set({ customerId }).where(eq(projects.id, job!.id));
  return { a: a!, b: b!, person, admin, assign, jobId: job!.id, listId: list!.id };
}

it.each(['invoice', 'direct', 'lifecycle', 'purchasing'] as const)('holds a native %s deposit for the original customer only', async via => {
  const { person, admin, assign, jobId, listId, a, b } = await nativeJob();
  if (via === 'lifecycle') await admin.post('/api/lifecycle/jobs/' + jobId + '/stages/deposit_cleared/confirm').send({ note: 'Cleared for first customer' }).expect(200);
  else if (via === 'purchasing') await admin.post('/api/purchasing/jobs/' + listId + '/flags').send({ depositCleared: true, expectedCoreProjectId: jobId, expectedCustomerId: a.id }).expect(200);
  else {
    const { milestones } = await createMilestoneSchedule(db, jobId, { terms: 'standard', userId: null });
    if (via === 'invoice') await runInvoiceAutomation(db, { jobId });
    await recordManualPayment(db, { method: 'check', milestoneId: milestones[0]!.id, amountCents: milestones[0]!.amountCents, userId: person.id });
  }
  const ledger = await db.select().from(payments);
  expect(await isDepositCleared(db, { projectId: listId })).toBe(true);
  await assign(b.id);
  expect(await isDepositCleared(db, { coreProjectId: jobId })).toBe(false);
  expect(await isDepositCleared(db, { projectId: listId })).toBe(false);
  expect((await computeLifecycle(db, jobId)).stages.find(v => v.key === 'deposit_cleared')?.done).toBe(false);
  expect(await db.select().from(payments)).toEqual(ledger);
  await assign(a.id);
  expect(await isDepositCleared(db, { projectId: listId })).toBe(true);
});

it('does not transfer an owner’s deliberate early purchase exception to another customer', async () => {
  const { admin, assign, listId, jobId, a, b } = await nativeJob();
  const item = await createPurchaseRequest(db, { projectId: listId, itemName: 'Cable', quantity: 1, unitCostCents: 2000,
    vendor: 'B&H', requestedBy: { role: 'project_manager', name: 'Manager' } });
  const selection = { requestIds: [item.id] };
  const preview = await admin.post('/api/purchasing/review/requests').send(selection).expect(200);
  const approve = () => admin.post('/api/purchasing/review/early').send({
    ...selection, scope: preview.body.scope, projectId: listId, evidence: 'Owner verified the lead time.', confirmEarly: true,
  });
  await assign(b.id);
  await approve().expect(409);
  expect(await db.select().from(purchaseOrders)).toHaveLength(0);
  await assign(a.id);
  const order = (await approve().expect(201)).body.orders[0];
  const claim = () => claimOrder(db, order.id, { key: 'fixture', name: 'Test operator' });
  await assign(b.id);
  await expect(claim()).rejects.toThrow(/customer|exception|deposit/i);
  const set = (depositCleared: boolean) => admin.post('/api/purchasing/jobs/' + listId + '/flags').send({ depositCleared, expectedCoreProjectId: jobId, expectedCustomerId: b.id }).expect(200);
  await set(true);
  expect(await isDepositCleared(db, { projectId: listId })).toBe(true);
  await expect(claim()).rejects.toThrow(/customer/i);
  await set(false);
  await assign(a.id);
  expect((await claim()).status).toBe('claimed');
});

it('holds both an older approval with conflicting deposit proof and a new order after clearance for another customer', async () => {
  const { admin, person, assign, listId, jobId, a, b } = await nativeJob();
  const paid = (expectedCustomerId: string) => admin.post('/api/purchasing/jobs/' + listId + '/flags').send({ depositCleared: true, expectedCoreProjectId: jobId, expectedCustomerId }).expect(200);
  await paid(a.id);
  const item = await createPurchaseRequest(db, { projectId: listId, itemName: 'Cable', quantity: 1, unitCostCents: 2000,
    vendor: 'B&H', requestedBy: { role: 'project_manager', name: 'Manager' } });
  const [order] = await prepareOrders(db, { requestIds: [item.id] }, { kind: 'person', name: person.name, userId: person.id });
  expect(order?.status).toBe('approved');
  const claim = () => claimOrder(db, order!.id, { key: 'fixture', name: 'Test operator' });
  const original = order!.reviewBasis!;
  // Reproduce the previous, unprefixed scope hash on a real approval.
  await db.update(purchaseOrders).set({ reviewBasis: original.split(':').at(-1) });
  const saved = await db.select().from(purchaseOrders);
  await assign(b.id);
  await expect(claim()).rejects.toThrow(/customer/i);
  expect(await db.select().from(purchaseOrders)).toEqual(saved);
  await db.update(purchaseOrders).set({ reviewBasis: original });
  await paid(b.id);
  expect(await isDepositCleared(db, { projectId: listId })).toBe(true);
  await expect(claim()).rejects.toThrow(/customer/i);
  await assign(a.id);
  await paid(a.id);
  expect((await claim()).status).toBe('claimed');
});

it('records delayed bank settlement on the original invoice without advancing a different customer’s job', async () => {
  const { assign, jobId, a, b, listId } = await nativeJob();
  const stripe = createFakeStripe();
  setPayGateway(stripe);
  await createMilestoneSchedule(db, jobId, { terms: 'standard', userId: null });
  await runInvoiceAutomation(db, { jobId });
  const [invoice] = await db.select().from(invoices);
  const pay = '/api/public/pay/' + invoice!.payToken + '/intent';
  const start = await request(app).post(pay).set('Host', '127.0.0.1').set('Origin', ORIGIN).send({ method: 'ach' }).expect(200);
  const id = start.body.intentId;
  const pending = stripe.confirm(id, 'processing');
  expect(await handleStripeEvent(db, stripe.event('payment_intent.processing', pending))).toBe('processed');
  await assign(b.id);
  const settled = stripe.event('payment_intent.succeeded', stripe.settle(id));
  expect(await handleStripeEvent(db, settled)).toBe('processed');
  expect(await db.select().from(payments)).toMatchObject([{
    customerId: a.id, invoiceId: invoice!.id, status: 'succeeded', amountCents: invoice!.amountCents, receiptState: 'held',
  }]);
  expect(await db.select().from(invoices)).toMatchObject([{ customerId: a.id, status: 'paid' }]);
  expect(await db.select().from(timelineEvents).where(eq(timelineEvents.customerId, b.id))).toHaveLength(0);
  expect((await db.select().from(jobLifecycle))[0]?.stageConfirmations.deposit_cleared).toBeUndefined();
  expect(await isDepositCleared(db, { projectId: listId })).toBe(false);
  expect(send).not.toHaveBeenCalled();
});

it('checks a manual clearance even when there is no materials list', async () => {
  const { admin, assign, jobId, a, b } = await nativeJob();
  await db.delete(materials);
  await admin.post('/api/lifecycle/jobs/' + jobId + '/stages/deposit_cleared/confirm').send({}).expect(200);
  expect(await isDepositCleared(db, { coreProjectId: jobId })).toBe(true);
  await assign(b.id);
  expect(await isDepositCleared(db, { coreProjectId: jobId })).toBe(false);
  await assign(a.id);
  expect(await isDepositCleared(db, { coreProjectId: jobId })).toBe(true);
});

it('upgrades old flags without attribution and only records the customer on new or renewed deposits', async () => {
  const { jobId, listId, a, b } = await nativeJob();
  const migration = readFileSync('migrations/0105_deposit_customer.sql', 'utf8').replaceAll('purchasing.', 'pg_temp.');
  await db.transaction(async tx => {
    await tx.execute(sql`create temporary table job_flags (project_id text primary key, core_project_id uuid,
      deposit_cleared_at timestamptz, accepted_at timestamptz, note text) on commit drop`);
    await tx.execute(sql`insert into pg_temp.job_flags values (${listId},${jobId},'2026-01-01','2025-12-01','existing')`);
    for (const statement of migration.split('--> statement-breakpoint')) await tx.execute(sql.raw(statement));
    const row = async () => (await tx.execute(sql`select deposit_customer_id, deposit_cleared_at::date::text as cleared,
      accepted_at::date::text as accepted, note from pg_temp.job_flags`)).rows[0];
    const old = { deposit_customer_id: null, cleared: '2026-01-01', accepted: '2025-12-01', note: 'existing' };
    expect(await row()).toEqual(old);
    await tx.execute(sql`update pg_temp.job_flags set deposit_cleared_at=deposit_cleared_at`);
    expect(await row()).toEqual(old);
    await tx.execute(sql`update pg_temp.job_flags set deposit_cleared_at='2026-01-02'`);
    expect(await row()).toEqual({ ...old, deposit_customer_id: a.id, cleared: '2026-01-02' });
    await tx.update(projects).set({ customerId: b.id }).where(eq(projects.id, jobId));
    await tx.execute(sql`update pg_temp.job_flags set accepted_at='2025-12-02', note='new'`);
    const updated = { deposit_customer_id: a.id, cleared: '2026-01-02', accepted: '2025-12-02', note: 'new' };
    expect(await row()).toEqual(updated);
    await tx.execute(sql`update pg_temp.job_flags set deposit_cleared_at=deposit_cleared_at`);
    expect(await row()).toEqual(updated);
    await tx.execute(sql`update pg_temp.job_flags set deposit_cleared_at='2026-01-03'`);
    expect(await row()).toEqual({ ...updated, deposit_customer_id: b.id, cleared: '2026-01-03' });
    await tx.execute(sql`update pg_temp.job_flags set deposit_cleared_at=null`);
    expect(await row()).toEqual({ ...updated, deposit_customer_id: null, cleared: null });
    await tx.execute(sql`drop function pg_temp.capture_deposit_customer() cascade`);
  });
});
