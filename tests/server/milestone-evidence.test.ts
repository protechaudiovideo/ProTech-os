import { afterEach, beforeEach } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { changeOrders, clientDocuments, customers, invoiceMilestones, invoices, invoiceSchedules, payments, projects, serviceTickets, timelineEvents } from '@shared/schema';
import { constructionFromScope, termsForConstruction } from '@shared/proposals/pricing-rules';
import { addDays, localDate, updateLifecycle } from '../../server/lifecycle/store';
import { onAccepted, runInvoiceAutomation } from '../../server/money/automation';
import { billingEvidence, recordHandoverEvidence, recordInstallationEvidence, registerFieldProgress } from '../../server/money/evidence';
import { issue, markSent } from '../../server/money/invoices';
import { createMilestoneSchedule, milestoneViews } from '../../server/money/milestones';
import { billingQueue } from '../../server/money/today';
import { runInvoiceReminders } from '../../server/money/reminders';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { describe, expect, it } from 'vitest';
import { triggerFromText } from '@shared/money';
import { milestoneDueEvent } from '@shared/proposals/pricing-rules';

describe('Milestone event agreement from proposal to invoice', () => {
  it('never treats completed prewire as a client handover in the proposal', () => {
    expect(milestoneDueEvent({ id: 'progress', label: 'Prewire', due: 'Prewire complete' })).toBe('prewire_complete');
  });
  it('never treats completed prewire as a client handover in the invoice', () => {
    expect(triggerFromText('Prewire complete', 'Progress')).toBe('prewire_complete');
  });
});

const day = (n = 0) => addDays(localDate(), n);
const actor = { userId: null, name: 'Synthetic installer' };

async function fixture() {
  const [customer] = await db.insert(customers).values({ displayName: 'Test Residence', firstName: 'Taylor', email: 'resident@example.test' }).returning();
  const [job] = await db.insert(projects).values({
    customerId: customer!.id, name: 'Synthetic installation', priceCents: 5_000_000, dtoolsStageGroup: 'Completed', dtoolsStage: 'Complete',
  }).returning();
  const id = job!.id;
  const run = () => runInvoiceAutomation(db, { jobId: id });
  const record = async (event: Parameters<typeof recordInstallationEvidence>[2]['event'], n: number) => {
    const revision = (await billingEvidence(db, id))?.revision ?? 0;
    return db.transaction(tx => recordInstallationEvidence(tx, id, { event, occurredOn: day(n), revision, note: 'Field proof for ' + event }, actor));
  };
  const handover = (punch: string | null) => db.transaction(tx => recordHandoverEvidence(tx, id, day(-1), punch, actor, 'Training complete and equipment usable.'));
  const setup = (terms: 'standard' | 'newConstruction') => createMilestoneSchedule(db, id, { terms, acceptedOn: day(-12), userId: null });
  return { id, run, record, handover, setup };
}

async function office() {
  const person = await createUser({ email: 'office@example.test', name: 'Finance Test', role: 'admin' });
  return loggedIn(person.email);
}

describe('Construction type, job evidence and issuance', () => {
  beforeEach(async () => { await resetDb(); });
  let restore: (() => void) | undefined;
  afterEach(() => { restore?.(); restore = undefined; });

  it('uses construction type alone and recognizes conditional terms conservatively', () => {
    expect(termsForConstruction(constructionFromScope('One TV in a small new build')!)).toBe('newConstruction');
    expect(termsForConstruction(constructionFromScope('Large whole-home retrofit with prewire')!)).toBe('standard');
    for (const s of ['Whole-home audio with 20 rooms', 'Not a new build', 'Existing home or new construction?'])
      expect(constructionFromScope(s)).toBeNull();
    expect(triggerFromText('Final punch list complete')).toBe('punch_complete');
    expect(triggerFromText('Upon completion of all pre-wiring')).toBe('prewire_complete');
    expect(triggerFromText('If prewire is complete and equipment has arrived')).toBe('date');
  });

  it('never earns a progress or final installment for service booking or the start of prewire', async () => {
    const { id, setup } = await fixture();
    await setup('newConstruction');
    expect((await runInvoiceAutomation(db)).issued).toHaveLength(1);
    const [job] = await db.select().from(projects).where(eq(projects.id, id));
    await db.insert(serviceTickets).values({
      jobId: id, customerId: job!.customerId, title: 'Troubleshoot a speaker', status: 'scheduled', scheduledFor: day(-2),
    });
    await updateLifecycle(db, id, null, () => ({ installStart: day(-2), installEnd: day(-1) }));
    expect((await runInvoiceAutomation(db)).issued).toHaveLength(0);
    await db.insert(timelineEvents).values({
      projectId: id, customerId: job!.customerId, kind: 'project', title: 'Prewire started', occurredAt: new Date(),
    });
    await updateLifecycle(db, id, null, () => ({ stageConfirmations: {
      installing: { at: new Date().toISOString(), byId: null, byName: 'Test crew', note: 'First prewire visit in progress' },
    } }));
    restore = registerFieldProgress(async () => ({
      prewirePlanned: true, prewireComplete: false, installationStarted: false,
      prewireBlockers: ['Open room'], installBlockers: [], handoverBlockers: [],
    }), async () => true, async () => null);
    expect((await runInvoiceAutomation(db)).issued).toHaveLength(0);
    expect(await billingEvidence(db, id)).toBeNull();
    expect((await db.select().from(invoices)).map(i => i.kind)).toEqual(['deposit']);
  });

  it('issues only the four earned amounts once, with outstanding progress and a separate later punch date', async () => {
    const { id, setup, record, handover, run } = await fixture();
    const { milestones } = await setup('newConstruction');
    expect(milestones.map(m => m.trigger)).toEqual(['acceptance', 'prewire_complete', 'first_install_day', 'substantial_completion']);
    expect((await run()).issued).toHaveLength(1);
    await record('prewire_return', -9);
    await record('install_canceled', -8);
    const queue = await billingQueue(db);
    expect(queue.review).toMatchObject([{ jobId: id, source: expect.stringMatching(/Return work/) }]);
    expect(queue.due[0]).toMatchObject({ status: 'issued', daysOverdue: 0 });
    expect((await run()).issued).toHaveLength(0);
    await expect(record('prewire_complete', -10)).rejects.toMatchObject({ code: 'prewire_return' });
    await record('prewire_complete', -7);
    expect((await record('prewire_complete', -7)).replay).toBe(true);
    const first = await Promise.all([run(), run(), run()]);
    expect(first.flatMap(r => r.issued)).toHaveLength(1);
    await record('first_install_day', -3);
    expect((await run()).issued).toHaveLength(1);
    await handover(null);
    expect((await billingEvidence(db, id))?.punchCompleteOn).toBeNull();
    expect((await run()).issued).toHaveLength(1);
    await handover(day());
    await handover(day());
    expect((await run()).issued).toHaveLength(0);
    const issued = await db.select().from(invoices).orderBy(invoices.dueDate);
    expect(issued.map(i => [i.kind, i.amountCents, i.dueDate])).toEqual([
      ['deposit', 1_500_000, day(-12)], ['progress', 1_500_000, day(-7)],
      ['progress', 1_500_000, day(-3)], ['final', 500_000, day(-1)],
    ]);
    expect(issued.every(i => !i.sentAt && !i.paidCents)).toBe(true);
    expect(await db.select().from(payments)).toHaveLength(0);
  });

  it('blocks the calendar, stale trigger flags, manual overrides, unlinked billing and unconfirmed room work', async () => {
    const { id, setup, record, handover, run } = await fixture();
    const { milestones } = await setup('standard');
    const admin = await office();
    const path = '/api/money/milestones/' + milestones[1]!.id;
    await db.update(invoiceMilestones).set({ triggeredAt: day(-5), dueDateManual: day(-5) }).where(eq(invoiceMilestones.id, milestones[1]!.id));
    expect((await run()).issued).toHaveLength(1);
    expect((await admin.post(path + '/issue')).status).toBe(409);
    expect((await admin.post(path + '/invoiced').send({ invoiceNumber: 'OLD-1', override: 'Office override' })).status).toBe(409);
    expect((await admin.post(path + '/request-approval')).status).toBe(409);
    expect((await admin.post('/api/money/jobs/' + id + '/closeout/final-invoice').send({ override: 'Admin review' })).status).toBe(409);
    expect((await admin.post('/api/money/invoices').send({ jobId: id, kind: 'progress', label: 'Equipment', amountCents: 2_000_000 })).status).toBe(409);
    await record('first_install_day', -4);
    expect((await run()).issued).toHaveLength(0);
    await admin.patch(path).send({ dueDate: null }).expect(200);
    const rooms = { prewirePlanned: false, prewireComplete: false, installationStarted: false, prewireBlockers: [], installBlockers: [], handoverBlockers: ['Network offline'] };
    let tracked: string | null = 'Resolve the returned equipment.';
    restore = registerFieldProgress(async () => rooms, async () => false, async () => tracked);
    expect((await run()).issued).toHaveLength(0);
    rooms.installationStarted = true;
    await Promise.all([run(), admin.post(path + '/issue')]);
    await handover(null);
    expect((await run()).issued).toHaveLength(0);
    rooms.handoverBlockers = [];
    expect((await run()).issued).toHaveLength(0);
    tracked = null;
    expect((await run()).issued).toHaveLength(1);
    const issued = await db.select().from(invoices).orderBy(invoices.dueDate);
    expect(issued.map(i => i.amountCents)).toEqual([2_500_000, 2_000_000, 500_000]);
    expect((await admin.post('/api/money/jobs/' + id + '/closeout/final-invoice').send({})).status).toBe(200);
    expect(await db.select().from(invoices)).toHaveLength(3);
  });

  it('uses exact signed custom cents despite approved changes and corrected historical prewire classification', async () => {
    const { id, run, record } = await fixture();
    const signed = [
      { label: 'Commitment', due: 'Acceptance', basisPoints: 4000, amountCents: 2_000_001 },
      { label: 'Rough in', due: 'Prewire complete', basisPoints: 4500, amountCents: 2_250_000 },
      { label: 'Handover', due: 'Substantial completion', basisPoints: 1500, amountCents: 750_000 },
    ];
    await db.execute(sql`
      insert into proposals.tenants(id,name,company,created_at,updated_at) values ('t','Firm','{}','today','today');
      insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at) values ('c','t','Client',1,'today','today');
      insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at) values ('o','t','c','Job','won',1,'today','today');
      insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
        values ('q','t','o','Q1',1,'accepted','','{}',1,'today','today');`);
    await db.execute(sql`insert into proposals.projects (id,tenant_id,number,name,client_id,opportunity_id,quote_id,status,accepted,bom,
      contract_cents,base_contract_cents,payment_schedule,contract_quote,rev,created_at,updated_at,core_project_id)
      values ('p','t','P1','Custom','c','o','q','planning','{}','[]',6000000,5000001,${JSON.stringify(signed)},'{}',1,'today','today',${id})`);
    await db.execute(sql`update proposals.clients set customer_id=(select customer_id from core.projects where id=${id}) where id='c'`);
    // A delayed first handoff of a previously signed proposal keeps the earlier payer instructions.
    await db.execute(sql`update proposals.projects set accepted=${JSON.stringify({ acceptedAt: day(-5) + 'T15:00:00Z' })} where id='p'`);
    await db.execute(sql`insert into core.money_settings(key, value) values ('payment-instructions-v1','{"terms":"Original instructions"}'::jsonb)
      on conflict (key) do update set value=excluded.value`);
    const { milestones, schedule } = await createMilestoneSchedule(db, id, { terms: 'proposal', acceptedOn: day(-5), userId: null });
    expect(schedule.paymentTerms).toBe('Original instructions');
    expect(schedule.totalCents).toBe(5_000_001);
    expect(milestones.map(m => m.amountCents)).toEqual(signed.map(m => m.amountCents));
    await expect(createMilestoneSchedule(db, id, { terms: 'standard', userId: null })).rejects.toMatchObject({ code: 'signed_schedule_locked' });
    const admin = await office();
    await admin.patch('/api/money/milestones/' + milestones[1]!.id).send({ amountCents: 250_000 }).expect(409);
    await db.update(invoiceMilestones).set({ trigger: 'substantial_completion' }).where(eq(invoiceMilestones.id, milestones[1]!.id));
    await record('prewire_complete', -4);
    await db.update(invoiceSchedules).set({ autoInvoice: false });
    expect((await onAccepted(db, id, day())).issued).toHaveLength(0);
    await db.update(invoiceSchedules).set({ autoInvoice: true });
    expect((await run()).issued).toHaveLength(2);
    expect((await db.select().from(invoices)).map(i => i.paymentTerms)).toEqual(['Original instructions', 'Original instructions']);
    expect((await milestoneViews(db, id)).milestones[1]).toMatchObject({ trigger: 'prewire_complete', dueDate: day(-4) });
    expect((await db.execute(sql`select payment_schedule from proposals.projects where id = 'p'`)).rows[0]!.payment_schedule).toBe(JSON.stringify(signed));
  });

  it('requires a field session, rejects stale or future work and redacts staff proof on MCP', async () => {
    const { id } = await fixture();
    const admin = await office();
    const tech = await createUser({ email: 'field@example.test', role: 'technician', name: 'Field Test' });
    const field = await loggedIn(tech.email);
    const path = '/api/money/jobs/' + id + '/billing-evidence';
    const payload = { event: 'prewire_return', occurredOn: day(), note: 'Private note from field', revision: 0 };
    await field.post(path).send({ ...payload, occurredOn: day(1) }).expect(400);
    await field.post(path).send(payload).expect(403);
    await updateLifecycle(db, id, tech.id, () => ({ crewUserIds: [tech.id] }));
    await field.post(path).send({ ...payload, note: 'WiFi password in private notes' }).expect(400);
    await field.post(path).send(payload).expect(200);
    await field.post(path).send(payload).expect(200);
    await field.post(path).send({ ...payload, event: 'prewire_complete' }).expect(409);
    expect((await billingEvidence(db, id))?.revision).toBe(1);
    const token = await admin.post('/api/admin/tokens').send({ name: 'Test field agent', userId: tech.id, scopes: ['crm:read', 'projects:read'] }).expect(201);
    const auth = 'Bearer ' + token.body.token;
    await request(app).post(path).set('Authorization', auth).send(payload).expect(403);
    await request(app).get('/api/money/jobs/' + id + '/closeout').set('Authorization', auth).expect(403);
    const raw = await request(app).get(path).set('Authorization', auth).expect(200);
    expect(raw.text).not.toMatch(/Private note|Field Test/);
    const r = await request(app).post('/mcp').set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'money_job_evidence', arguments: { jobId: id } } });
    const text = r.body.result.content[0].text;
    expect(text).toContain(day());
    expect(text).not.toMatch(/Private note|Field Test|amountCents|invoiceNumber/);
  });

  it('holds the full final amount when a signed credit reduces the unbilled authorization', async () => {
    const { id, run, record, handover, setup } = await fixture();
    const { milestones } = await setup('standard');
    await record('first_install_day', -3);
    expect((await run()).issued).toHaveLength(2);
    const [co] = await db.insert(changeOrders).values({ jobId: id, seq: 1, status: 'sent' }).returning();
    const [job] = await db.select().from(projects).where(eq(projects.id, id));
    await db.insert(clientDocuments).values({ kind: 'change_order', changeOrderId: co!.id, refId: co!.id, jobId: id,
      customerId: job!.customerId, title: 'Approved credit', acceptedAt: new Date(), signedAt: new Date(), acceptedTotalCents: -250000 });
    await handover(null);
    expect((await run()).issued).toHaveLength(0);
    const admin = await office();
    const url = '/api/money/milestones/' + milestones[2]!.id;
    await admin.post(url + '/issue').expect(409);
    await admin.post(url + '/invoiced').send({ invoiceNumber: 'CREDIT-1', override: 'Do not bill again' }).expect(409);
    await admin.post('/api/money/invoices').send({ jobId: id, kind: 'change_order', label: 'Extra', amountCents: 100 }).expect(409);
    expect((await milestoneViews(db, id)).milestones[2]).toMatchObject({ requiresReview: true, dueDate: null, amountCents: 500000 });
    await db.update(clientDocuments).set({ declinedAt: new Date() }).where(eq(clientDocuments.jobId, id));
    expect((await run()).issued).toHaveLength(0); // a contradictory record cannot remove the credit
    expect((await milestoneViews(db, id)).milestones[2]?.requiresReview).toBe(true);
  });

  it('holds installation and punch work after a site change or reopened handover', async () => {
    const { id, run, record, handover } = await fixture();
    await createMilestoneSchedule(db, id, { acceptedOn: day(-6), userId: null, milestones: [
      { label: 'Installation', percent: 90, trigger: 'first_install_day' },
      { label: 'Punch work', percent: 10, trigger: 'punch_complete' },
    ] });
    await record('first_install_day', -3);
    await handover(day());
    const [buyer] = await db.insert(customers).values({ displayName: 'New resident' }).returning();
    await db.update(projects).set({ customerId: buyer!.id }).where(eq(projects.id, id));
    expect((await run()).issued).toHaveLength(0);
    await db.transaction(tx => recordHandoverEvidence(tx, id, null, day(), actor, 'Reopened'));
    await record('first_install_day', -3);
    expect((await run()).issued).toHaveLength(1);
    expect((await milestoneViews(db, id)).milestones[1]?.dueDate).toBeNull();
    await handover(day());
    expect((await run()).issued).toHaveLength(1);
  });

  it('respects promises, replies, pending transfers and disputes without chasing unsigned changes or repeating past sends', async () => {
    const { id } = await fixture();
    const admin = await office();
    const bill = async (kind: 'service' | 'other') => {
      const { invoice } = await issue(db, { jobId: id, customerId: null, kind, label: 'Synthetic service', sourceKey: 'test:' + kind,
        amountCents: 40000, dueDate: day(-8), dispatch: false });
      return markSent(db, invoice, 'marked', null);
    };
    const invoice = await bill('service');
    await db.update(invoices).set({ sentAt: new Date(day(-8) + 'T15:00:00Z') }).where(eq(invoices.id, invoice.id));
    const unsigned = await bill('other');
    await db.update(invoices).set({ kind: 'change_order' }).where(eq(invoices.id, unsigned.id));
    const path = '/api/money/invoices/' + invoice.id + '/follow-up';
    await admin.put(path).send({ hold: { reason: 'promise', through: day(-1) } }).expect(400);
    await admin.put(path).send({ hold: { reason: 'promise', through: day(1) } }).expect(200);
    expect((await runInvoiceReminders(db, day(1))).prepared).toBe(0);
    for (const reason of ['reply', 'dispute']) {
      await admin.put(path).send({ hold: { reason, through: null } }).expect(200);
      expect((await runInvoiceReminders(db, day(2))).prepared).toBe(0);
    }
    await admin.put(path).send({ hold: null }).expect(200);
    await db.insert(payments).values({ invoiceId: invoice.id, method: 'ach', status: 'pending', provider: 'stripe', amountCents: 5000, appliedCents: 5000 });
    expect((await runInvoiceReminders(db, day(2))).prepared).toBe(0);
    await db.update(payments).set({ status: 'disputed' });
    expect((await runInvoiceReminders(db, day(2))).prepared).toBe(0);
    await db.update(payments).set({ status: 'failed' });
    expect(await runInvoiceReminders(db, day(2))).toEqual({ prepared: 1, held: 1, sent: 0 });
    expect((await runInvoiceReminders(db, day(3))).prepared).toBe(0);
  });
});

it('carries construction type from both CRM proposals into the saved offers without a manual terms selection', async () => {
  await resetDb();
  await createUser({ role: 'admin', email: 'scopes@fixture.test' });
  const user = await loggedIn('scopes@fixture.test');
  const client = (await user.post('/api/crm/customers').send({displayName:'Synthetic comparison'}).expect(201)).body;
  const pathname = '/api/proposals/os/proposals';
  const create = async (name: string, constructionType: string) =>
    (await user.post(pathname).send({customerId:client.id,name,constructionType}).expect(201)).body.quoteId;
  const build = await create('Small new build · one room', 'new_construction');
  const upgrade = await create('Existing whole-home retrofit · 26 rooms', 'existing');
  expect(build).not.toBe(upgrade);
  const saved = async () => (await user.get('/api/proposals/workspace').expect(200)).body.quotes as Array<{
    id: string; paymentSchedule: {basisPoints:number; due:string}[];
  }>;
  const quotes = await saved();
  const phase = (id:string) => quotes.find(row=>row.id===id)!.paymentSchedule
    .map(row=>[row.basisPoints, triggerFromText(row.due)]);
  expect(phase(build)).toEqual([[3000,'acceptance'],[3000,'prewire_complete'],[3000,'first_install_day'],[1000,'substantial_completion']]);
  expect(phase(upgrade)).toEqual([[5000,'acceptance'],[4000,'first_install_day'],[1000,'substantial_completion']]);
  await user.post(pathname).send({customerId:client.id,name:'Conflicting selection',
    constructionType:'existing',paymentTermsKey:'newConstruction'}).expect(409);
  expect(await saved()).toEqual(quotes);
});
