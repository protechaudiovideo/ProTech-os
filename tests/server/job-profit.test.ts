import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import {
  auditLog, changeOrderItems, changeOrders, clientDocuments, customers, invoiceMilestones,
  invoiceSchedules, invoices, jobBillingEvidence, jobProfitReviews, payments, projects,
  serviceSites, serviceTickets, siteEquipment,
  purchaseOrderLines, purchaseOrders, purchaseReturns, userPermissionOverrides,
} from '@shared/schema';
import { emptyProfitInputs, type ProfitInputs, type ProfitView } from '@shared/job-profit';
import { projects as lists, items } from '@shared/schema/projects';
import { projects as clockJobs, timeEntries } from '@shared/schema/timeclock';
import { acceptedEstimate } from '../../server/money/job-reconciliation';
import { localDate } from '../../server/lifecycle/store';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  delete process.env.PROTECH_OWNER_USER_ID;
});
afterEach(() => { delete process.env.PROTECH_OWNER_USER_ID; });

const sample = {
  title: 'Test fixture', paymentSchedule: [{ id: 'base', label: 'Base', basisPoints: 10_000, due: 'On signing' }],
  laborCostCents: 4_000, laborRateCents: 10_000,
  lines: [
    { id: 'a', name: 'Screen', kind: 'equipment', quantity: 1, priceCents: 800_000, costCents: 500_000, laborHours: 15 },
    { id: 'b', name: 'Labor', kind: 'labor', quantity: 5, priceCents: 10_000, costCents: 4_000 },
    { id: 'c', name: 'Unselected', kind: 'equipment', quantity: 1, priceCents: 100_000, optional: true, selected: false },
  ],
};
const actuals: ProfitInputs = {
  ...emptyProfitInputs, equipmentCents: 520_000, laborCents: 100_000, freightCents: 12_000,
  returnCostCents: 3_000, vendorCreditsCents: 5_000, repeatCostCents: 8_000, repeatVisits: 1,
  otherCents: 0, salesTaxCents: 0, source: 'Verified against the test financial packet',
  finding: 'Fixture owner-only reference. The crew returned for missing hardware.', lesson: 'List the brackets before the next estimate.',
};

async function fixture() {
  const admin = await createUser({ email: 'owner@example.test', role: 'admin' });
  const manager = await createUser({ email: 'pm@example.test', role: 'project_manager' });
  const field = await createUser({ email: 'field@example.test', role: 'technician' });
  const [customer] = await db.insert(customers).values({ displayName: 'Example home' }).returning();
  const customerId = customer!.id;
  const [job] = await db.insert(projects).values({ customerId, name: 'Example room' }).returning();
  const jobId = job!.id;
  const [schedule] = await db.insert(invoiceSchedules).values({
    jobId, terms: 'custom', termsName: 'Signed terms', totalSource: 'proposal', totalCents: 1_000_000,
  }).returning();
  const [first] = await db.insert(invoiceMilestones).values({
    jobId, seq: 1, label: 'Progress', percent: 90, trigger: 'first_install_day', amountCents: 900_000, scheduledCents: 900_000,
    invoiceNumber: 'FIXTURE-1', invoicedAt: new Date(), paidCents: 500_000,
  }).returning();
  const [inv] = await db.insert(invoices).values({
    jobId, customerId, sourceKey: 'fixture', kind: 'progress', number: 'FIXTURE-1', label: 'Work',
    milestoneId: first!.id, amountCents: 900_000, paidCents: 500_000, payToken: 'secret-fixture-link',
    status: 'partially_paid',
  }).returning();
  const [receipt] = await db.insert(payments).values({
    jobId, customerId, invoiceId: inv!.id, provider: 'manual', method: 'check', amountCents: 500_000,
    appliedCents: 500_000, status: 'succeeded', settledAt: new Date(), providerRef: 'secret-provider-ref',
  }).returning();
  await db.insert(invoices).values(['void', 'draft'].map(status => ({
    jobId, customerId, kind: 'other', status, sourceKey: status, number: status, label: 'Ignore', payToken: status, amountCents: 991_999,
  })));
  const owner = await loggedIn(admin.email);
  const url = '/api/money/jobs/' + jobId + '/profitability';
  const read = async ():Promise<ProfitView> => (await owner.get(url).expect(200)).body;
  return { owner, admin, manager, field, jobId, customerId, first: first!, inv: inv!, receipt: receipt!, schedule: schedule!, url, read };
}

async function attachAcceptedQuote(jobId: string, customerId: string) {
  await db.execute(sql`insert into proposals.tenants (id,name,company,created_at,updated_at) values ('protech','Fixture','{}','now','now')`);
  await db.execute(sql`insert into proposals.clients (id,tenant_id,name,customer_id,rev,created_at,updated_at)
    values ('client','protech','Fixture',${customerId},1,'now','now')`);
  await db.execute(sql`insert into proposals.opportunities (id,tenant_id,client_id,name,stage,rev,created_at,updated_at)
    values ('opp','protech','client','Fixture','won',1,'now','now')`);
  await db.execute(sql`insert into proposals.quotes (id,tenant_id,opportunity_id,number,version,status,expires_on,content,total_cents,rev,created_at,updated_at)
    values ('quote','protech','opp','Example',2,'accepted','',${JSON.stringify(sample)},1000000,1,'now','now')`);
  await db.execute(sql`insert into proposals.projects (id,tenant_id,number,name,client_id,opportunity_id,quote_id,status,accepted,bom,
    contract_cents,base_contract_cents,payment_schedule,contract_quote,rev,core_project_id,created_at,updated_at) values
    ('project','protech','P-1','Fixture','client','opp','quote','complete','{}','[]',1050000,1000000,'[]','{}',1,${jobId},'now','now')`);
}

describe('owner-only reconciliation', () => {
  it('preserves unknown costs and only counts the original accepted lines including attached and standalone labor', () => {
    expect(acceptedEstimate(JSON.stringify(sample), 1_000_000, 'fixture')).toMatchObject({
      equipmentCents: 500_000, laborCents: 80_000, hours: 20, netCents: 1_000_000, taxCents: 0,
    });
    const missing = { ...sample, laborCostCents: undefined, lines: sample.lines.map(l => ({ ...l, costCents: 0 })) };
    expect(acceptedEstimate(JSON.stringify(missing), 1_000_000, 'fixture')).toMatchObject({ equipmentCents: null, laborCents: null });
    expect(acceptedEstimate('{}', 1_000_000, 'fixture').netCents).toBeNull();
    expect(acceptedEstimate(JSON.stringify(sample), 1, 'fixture').equipmentCents).toBeNull();
  });

  it('never rebills unpaid amounts, counts accepted changes and credits once, ignores drafts, voids and unsigned promises', async () => {
    const { read, jobId, customerId, receipt } = await fixture();
    const initial = await read();
    expect(initial.evidence.billing).toMatchObject({
      authorizedCents: 1_000_000, invoicedCents: 900_000, collectedCents: 500_000, receivableCents: 400_000, unbilledCents: 100_000,
    });
    expect(initial.review.actualProfitCents).toBeNull();
    expect(initial.review.estimatedProfitCents).toBeNull();
    expect(JSON.stringify(initial)).not.toMatch(/secret-fixture-link|secret-provider-ref/);
    await attachAcceptedQuote(jobId, customerId);
    const changes = await db.insert(changeOrders).values(['sent', 'sent', 'approved', 'courtesy'].map((status, index) =>
      ({ jobId, seq: index + 1, status }))).returning();
    await db.insert(changeOrderItems).values(changes.map(c => ({
      changeOrderId: c.id, jobId, kind: 'equipment', description: 'Example', quantity: 1, source: 'field',
    })));
    await db.insert(clientDocuments).values(changes.slice(0, 2).map((c, index) => ({
      jobId, customerId, kind: 'change_order', refId: c.id, changeOrderId: c.id, title: 'Fixture',
      acceptedAt: new Date(), signedAt: new Date(), acceptedTotalCents: index ? -10_000 : 60_000,
    })));
    await db.insert(invoices).values({
      jobId, customerId, sourceKey: 'change', kind: 'change_order', number: 'FIXTURE-2', label: 'Change',
      changeOrderId: changes[0]!.id, amountCents: 30_000, payToken: 'fixture-change',
    });
    await db.update(payments).set({ refundedCents: 10_000, status: 'partially_refunded' }).where(eq(payments.id, receipt.id));
    const { billing } = (await read()).evidence;
    expect(billing).toMatchObject({
      authorizedCents: 1_050_000, signedChangesCents: 60_000, signedCreditsCents: 10_000,
      invoicedCents: 930_000, collectedCents: 490_000, receivableCents: 440_000,
      unbilledCents: 120_000, unbilledChangesCents: 30_000, unsigned: 1, unpriced: 1, courtesy: 1,
    });
    expect(billing.conflicts.join(' ')).toMatch(/receipts/);
    await db.update(clientDocuments).set({ signedAt: null });
    expect((await read()).evidence.billing.authorizedCents).toBeNull();
  });

  it('holds contradictory signatures, orphaned documents and references to another job instead of changing authorized sales', async () => {
    const { jobId, customerId, read } = await fixture();
    const [change] = await db.insert(changeOrders).values({ jobId, seq: 1, status: 'sent' }).returning();
    const [doc] = await db.insert(clientDocuments).values({
      jobId, customerId, kind: 'change_order', refId: change!.id, changeOrderId: change!.id,
      signedAt: new Date(), acceptedAt: new Date(), acceptedTotalCents: -10_000, title: 'Test credit',
    }).returning();
    expect((await read()).evidence.billing.authorizedCents).toBe(990_000);
    const [other] = await db.insert(projects).values({ customerId, name: 'Another job' }).returning();
    for (const patch of [
      { refId: randomUUID() }, { refId: change!.id, jobId: other!.id },
      { jobId, declinedAt: new Date() }, { declinedAt: null, changeOrderId: null },
    ]) {
      await db.update(clientDocuments).set(patch).where(eq(clientDocuments.id, doc!.id));
      expect((await read()).evidence.billing).toMatchObject({ authorizedCents: null, unbilledCents: null });
    }
  });

  it('holds mismatched receipts, drops stale pending amounts and excludes separate service sales', async () => {
    const { jobId, customerId, read, receipt, inv } = await fixture();
    const [service] = await db.insert(invoices).values({
      jobId, customerId, kind: 'service', sourceKey: 'ticket', number: 'Service', label: 'Separate service',
      amountCents: 76_000, paidCents: 76_000, payToken: 'private-service-ref',
    }).returning();
    await db.insert(payments).values({
      jobId, customerId, invoiceId: service!.id, provider: 'manual', method: 'check', amountCents: 76_000,
      appliedCents: 76_000, status: 'succeeded', settledAt: new Date(),
    });
    await db.update(invoices).set({ pendingCents: 100_000 }).where(eq(invoices.id, inv.id));
    expect((await read()).evidence.billing).toMatchObject({ invoicedCents: 900_000, collectedCents: 500_000, pendingCents: 0 });
    const [other] = await db.insert(projects).values({ customerId, name: 'Different project' }).returning();
    await db.update(payments).set({ jobId: other!.id }).where(eq(payments.id, receipt.id));
    const { billing } = (await read()).evidence;
    expect(billing).toMatchObject({ collectedCents: 0, pendingCents: 0 });
    expect(billing.conflicts.join(' ')).toMatch(/unmatched receipt/);
  });

  it('keeps invoice and milestone links unique and excludes pending or reversed receipts even if cached paid amounts are stale', async () => {
    const { read, receipt, inv } = await fixture();
    await db.update(payments).set({ status: 'pending', settledAt: null }).where(eq(payments.id, receipt.id));
    expect((await read()).evidence.billing).toMatchObject({
      collectedCents: 0, pendingCents: 500_000, receivableCents: 900_000, unbilledCents: 100_000,
    });
    await db.update(payments).set({ status: 'succeeded', settledAt: new Date(), voidedAt: new Date() }).where(eq(payments.id, receipt.id));
    await db.update(invoices).set({ milestoneId: null }).where(eq(invoices.id, inv.id));
    const { billing } = (await read()).evidence;
    expect(billing).toMatchObject({
      collectedCents: 0, pendingCents: 0, invoicedCents: 900_000, receivableCents: 900_000, unbilledCents: 100_000,
    });
    expect(billing.conflicts.join(' ')).toMatch(/matching an existing invoice/);
  });

  it('keeps direct receipts separate, blocks pending transfers, open returns, stale or incomplete reviews and explains final margin movement', async () => {
    const { read, owner, admin, jobId, customerId, inv, receipt, first, url } = await fixture();
    await attachAcceptedQuote(jobId, customerId);
    const today = localDate();
    await db.insert(jobBillingEvidence).values({ jobId, firstInstallOn: today });
    const steps = [
      { kind: 'programming', on: today, summary: 'Checked the controls' },
      { kind: 'training', on: today, summary: 'Demonstrated switching' },
      { kind: 'handover', on: today, demonstration: 'Client used the remote', usable: true },
      { kind: 'punch_complete', on: today },
    ];
    for (const [revision, event] of steps.entries())
      await owner.post(url.replace('/profitability', '/handover')).send({ revision, event, operationId: randomUUID() }).expect(200);
    await db.insert(invoiceMilestones).values({
      jobId, seq: 2, label: 'Signed final', percent: 10, trigger: 'substantial_completion', amountCents: 100_000,
      scheduledCents: 100_000, paidAt: new Date(), paidCents: 100_000,
    });
    const [order] = await db.insert(purchaseOrders).values({
      coreProjectId: jobId, vendor: 'Fixture', poName: 'PO-TEST', shipToLabel: 'Test', status: 'received',
    }).returning();
    await db.insert(purchaseOrderLines).values({
      orderId: order!.id, itemName: 'Widget', quantity: 2, receivedQuantity: 2, placedUnitCostCents: 260_000,
    });
    await db.insert(purchaseReturns).values({ orderId: order!.id, itemName: 'Spare', status: 'refund_pending', refundExpectedCents: 5000 });
    const [clockJob] = await db.insert(clockJobs).values({ coreProjectId: jobId, name: 'Test' }).returning();
    await db.insert(timeEntries).values({
      projectId: clockJob!.id, userId: 'synthetic-worker', clockInTime: new Date('2026-02-01T00:00:00Z'),
      clockOutTime: new Date('2026-02-02T01:30:00Z'), breakMinutes: 30, locationType: 'on-site',
    });
    const draft = await read();
    expect(draft.evidence).toMatchObject({
      billing: { directCents: 100_000, unbilledCents: 0, receivableCents: 400_000 },
      labor: { hours: 25 }, materials: { receivedOrders: 1, placedCostsCents: 520_000, openReturns: 1, receivedCreditsCents: null },
    });
    const body = { revision: 0, sourceRevision: draft.sourceRevision, inputs: actuals, finalize: true };
    await owner.put(url).send(body).expect(409);
    await owner.put(url).send({ ...body, finalize: false }).expect(200);
    await db.update(purchaseReturns).set({ status: 'refunded', refundReceivedCents: 5000, refundCheckedAt: new Date() });
    await db.update(payments).set({ appliedCents: 900_000, amountCents: 900_000 }).where(eq(payments.id, receipt.id));
    await db.update(invoices).set({ paidCents: 900_000, status: 'paid' }).where(eq(invoices.id, inv.id));
    await db.update(invoiceMilestones).set({ paidCents: 900_000, paidAt: new Date() }).where(eq(invoiceMilestones.id, first.id));
    const current = await read();
    expect(current.stale).toBe(true);
    expect(current.review.gaps).toEqual([]);
    await owner.put(url).send({ ...body, revision: 1 }).expect(409);
    const response = await owner.put(url).send({ ...body, revision: 1, sourceRevision: current.sourceRevision }).expect(200);
    const final: ProfitView = response.body;
    expect(final).toMatchObject({
      final: true, revision: 2, review: {
        hoursDelta: 5, costCents: 638_000, netCents: 1_000_000, estimatedProfitCents: 420_000,
        actualProfitCents: 362_000, actualMargin: 36.2, deltaCents: -58_000,
      },
    });
    expect(final.review.drivers.reduce((sum, row) => sum + row.impactCents, 0)).toBe(-58_000);
    expect(await db.select().from(jobProfitReviews)).toHaveLength(2);
    const token = (await owner.post('/api/admin/tokens').send({
      name: 'Synthetic estimating check', userId: admin.id,
      scopes: ['balances','crm','projects','proposals','timeclock','purchasing','inventory','service'].map(k => k + ':read'),
    }).expect(201)).body.token;
    const lessons = (topic: string) => request(app).post('/api/agent/tools/money_estimating_lessons')
      .set('Authorization', 'Bearer ' + token).send({ topic });
    expect((await lessons('BRACKET').expect(200)).body.result).toEqual([{ lesson: actuals.lesson, reviewedAt: expect.any(String) }]);
    expect((await lessons('unrelated').expect(200)).body.result).toEqual([]);
    const history = await db.select().from(auditLog).where(eq(auditLog.action, 'job.review_saved'));
    expect(history).toHaveLength(2);
    expect(JSON.stringify(history)).not.toMatch(/Cents|owner-only reference|520000|brackets/);
    await db.update(payments).set({ status: 'pending', settledAt: null }).where(eq(payments.id, receipt.id));
    expect(await read()).toMatchObject({ final: false, stale: true, evidence: { billing: { pendingCents: 900_000 } } });
  });

  it('counts each checked credit once across return queues and excludes separately billed service time', async () => {
    const { jobId, customerId, admin, read } = await fixture();
    const [job] = await db.insert(clockJobs).values({ coreProjectId: jobId, name: 'Test' }).returning();
    await db.insert(timeEntries).values(['service-call', 'on-site'].map(locationType => ({
      projectId: job!.id, userId: 'synthetic-worker', locationType, clockInTime: new Date('2026-01-01T13:00:00Z'),
      clockOutTime: new Date('2026-01-01T14:00:00Z'),
    })));
    const [list] = await db.insert(lists).values({ coreProjectId: jobId, name: 'Audio' }).returning();
    const [line] = await db.insert(items).values({ projectId: list!.id, itemName: 'Speaker', qtyRequired: 1 }).returning();
    const [order] = await db.insert(purchaseOrders).values({
      coreProjectId: jobId, projectId: list!.id, vendor: 'Test', poName: 'PO-TEST', shipToLabel: 'Test', status: 'received',
    }).returning();
    const [source] = await db.insert(purchaseOrderLines).values({
      orderId: order!.id, projectItemId: line!.id, itemName: 'Speaker', quantity: 1, receivedQuantity: 1, placedUnitCostCents: 7000,
    }).returning();
    const [site] = await db.insert(serviceSites).values({ customerId, name: 'Test' }).returning();
    const [equipment] = await db.insert(siteEquipment).values({ siteId: site!.id, jobId, name: 'Speaker' }).returning();
    const [ticket] = await db.insert(serviceTickets).values({ customerId, siteId: site!.id, jobId, title: 'Test' }).returning();
    await db.execute(sql`insert into core.service_returns(ticket_id,equipment_id,credit) values(${ticket!.id},${equipment!.id},'pending')`);
    await db.execute(sql`insert into purchasing.native_returns(requested_by, source,order_line_id,details)
      values(${admin.id},'app',${source!.id},'{}')`);
    await db.execute(sql`with room as (insert into purchasing.room_requirements(project_id,item_id,room,phase,quantity,basis)
      values(${list!.id},${line!.id},'Room','install',1,'sample') returning id)
      insert into purchasing.custody(requirement_id,order_line_id,quantity,state,credit_pending)
      select id,${source!.id},1,'returned',true from room`);
    await db.insert(purchaseReturns).values({
      orderId: order!.id, orderLineId: source!.id, itemName: 'Speaker', status: 'refunded',
      refundReceivedCents: 7000, refundCheckedAt: new Date(),
    });
    const review = await read();
    expect(review.evidence).toMatchObject({
      labor: { hours: 1, clockDays: 1 },
      materials: { openWarehouseCredits: 1, openReturnRequests: 1, pendingReplacements: 1, serviceCreditsToReview: 1,
        receivedCreditsCents: 7000, placedCostsCents: 7000, unconfirmed: 1 },
    });
    expect(review.review.gaps.join(' ')).toMatch(/warehouse credits/);
    expect(review.review.gaps.join(' ')).toMatch(/replacement installation/);
  });

  it('H35 denies a field token before job lookup without private output, console logs or audit payloads', async () => {
    const { owner, field, jobId, url, read } = await fixture();
    const draft = await read();
    await owner.put(url).send({ revision: 0, sourceRevision: draft.sourceRevision, inputs: actuals, finalize: false }).expect(200);
    // Even a token with every relevant scope cannot elevate the account's role.
    const key: string = (await owner.post('/api/admin/tokens').send({
      name: 'Synthetic field check', userId: field.id,
      scopes: ['balances','crm','projects','proposals','timeclock','purchasing','inventory','service'].map(k => k + ':read'),
    }).expect(201)).body.token;
    const auditBefore = await db.select().from(auditLog).orderBy(auditLog.id);
    const auth = 'Bearer ' + key, name = 'money_job_profitability', missing = randomUUID();
    const requests = async (id: string) => {
      const api = await request(app).get(url.replace(jobId, id)).set('Authorization', auth).expect(403);
      const mirror = await request(app).post('/api/agent/tools/' + name).set('Authorization', auth).send({ jobId: id }).expect(403);
      const rpc = await request(app).post('/mcp').set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', method: 'tools/call', id: 1, params: { name, arguments: { jobId: id } } });
      expect(!!rpc.body.error || rpc.body.result?.isError === true).toBe(true);
      return [api.body, mirror.body, { status: rpc.status, body: rpc.body }];
    };
    const logs: string[] = [];
    const capture = (...values: unknown[]) => { logs.push(inspect(values, { depth: null, maxStringLength: null })); };
    const spies = (['log','info','debug','warn','error'] as const).map(method => vi.spyOn(console, method).mockImplementation(capture));
    try {
      const knownResponse = await requests(jobId), missingResponse = await requests(missing);
      expect(knownResponse).toEqual(missingResponse);
      const auditAfter = await db.select().from(auditLog).orderBy(auditLog.id);
      expect(auditAfter).toEqual(auditBefore);
      const output = JSON.stringify(knownResponse) + logs.join('\n');
      for (const privateValue of [jobId, missing, key, 'secret-fixture-link', 'secret-provider-ref', actuals.finding,
        actuals.lesson, '520000', '900000', '1000000', 'payToken', 'Cents', '/pay/', 'https://']) {
        expect(output.includes(privateValue)).toBe(false);
      }
    } finally { for (const spy of spies) spy.mockRestore(); }
  });

  it('denies manager and field requests at source, enforces every owner token scope and disallows private writes by agents', async () => {
    const { owner, admin, manager, field, jobId, url } = await fixture();
    await db.insert(userPermissionOverrides).values({ userId: manager.id, module: 'balances', level: 'manage' });
    const users = [await loggedIn(manager.email), await loggedIn(field.email)];
    for (const person of users) {
      const denial = await person.get(url).expect(403);
      expect(denial.body).toEqual((await person.get(url.replace(jobId, randomUUID())).expect(403)).body);
      await person.put(url).send({ arbitrary: true }).expect(403);
      const handover = await person.get(url.replace('profitability', 'handover')).expect(200);
      expect(JSON.stringify(handover.body)).not.toMatch(/owner":true|profit|balance|Cents|invoice|secret|payToken/);
    }
    const scopes = ['balances','crm','projects','proposals','timeclock','purchasing','inventory','service'].map(k => k + ':read');
    const token = async (userId: string, grants: string[]) => (await owner.post('/api/admin/tokens')
      .send({ name: 'Fixture', userId, scopes: grants }).expect(201)).body.token;
    const tools = async (key: string) => (await request(app).get('/api/agent/tools').set('Authorization', 'Bearer ' + key)
      .expect(200)).body.map((t: { name: string }) => t.name);
    const name = 'money_job_profitability';
    const key = await token(admin.id, scopes);
    expect(await tools(key)).toContain(name);
    for (const scope of ['purchasing:read','inventory:read','service:read']) {
      expect(await tools(await token(admin.id, scopes.filter(s => s !== scope)))).not.toContain(name);
    }
    const managerKey = await token(manager.id, scopes);
    expect(await tools(managerKey)).not.toContain(name);
    expect(await tools(managerKey)).not.toContain('money_estimating_lessons');
    const call = (bearer: string) => request(app).post('/api/agent/tools/' + name)
      .set('Authorization', 'Bearer ' + bearer).send({ jobId });
    await call(managerKey).expect(403);
    const result = await call(key).expect(200);
    expect(result.body.result.evidence.billing.unbilledCents).toBe(100_000);
    await request(app).put(url).set('Authorization', 'Bearer ' + key).send({}).expect(403);
    expect(await db.select().from(jobProfitReviews)).toHaveLength(0);
  });
});
