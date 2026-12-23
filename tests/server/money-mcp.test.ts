import { it } from 'vitest';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { invoices, payments, invoiceMilestones, invoiceSchedules, jobBudgets, qboConnection } from '@shared/schema';
import type { Principal } from '../../server/access/permissions';
import { visibleTools, type ToolContext } from '../../server/platform/mcp';
import '../../server/money/tools';

const full = ['balances', 'crm', 'projects', 'timeclock', 'proposals'];
function actor(modules = full, granted = full) {
  return { via: 'token', isAdmin: false, access: Object.fromEntries(modules.map(m => [m, 'manage'])), scopes: granted.map(m => m + ':read') } as Principal;
}
const tools = (p: Principal) => visibleTools(p).filter(t => t.name.startsWith('money_'));
const has = (p: Principal, name: string) => tools(p).some(t => t.name === 'money_' + name);

it('requires both role and per-source scope, including for administrators', () => {
  assert(has(actor(), 'job_evidence'));
  assert(has(actor(), 'collection_plan'));
  assert(!has(actor(full, ['balances']), 'collection_plan'));
  assert(!has(actor(full, ['crm']), 'collection_plan'));
  assert(!has(actor(full, ['crm']), 'job_evidence'));
  for (const t of tools(actor())) {
    assert.equal(t.access, 'read');
    assert(t.strictInput);
    z.toJSONSchema(z.strictObject(t.input));
  }
  assert.equal(tools(actor([], full)).length, 0);
  assert.equal(tools({ ...actor(), isAdmin: true, scopes: ['operations:read'] }).length, 0);
  assert(!has({ ...actor(full, ['crm']), isAdmin: true }, 'payments'));
  assert(!has(actor(['crm', 'projects']), 'invoice_get'));
  assert(!has(actor(full, ['balances']), 'invoices'));
  assert(has(actor(full, ['balances']), 'quickbooks_status'));
  assert(has(actor(full, ['balances']), 'payment_settings'));
  assert(!has(actor(full, ['crm']), 'payment_settings'));
  assert.equal(tools({ ...actor(), via: 'device' }).length, 0);
  assert(!has(actor(full, ['crm', 'projects', 'timeclock']), 'job_labor'));
  assert(!has(actor(full, ['crm', 'projects', 'proposals']), 'job_labor'));
  assert(has(actor(full, ['crm', 'projects', 'proposals', 'timeclock']), 'job_labor'));
  assert(!has(actor(full, ['crm']), 'job_closeout'));
});

it('reads through the shared views without exposing pay links, processor references, workers or sync errors', async () => {
  const invoiceId = randomUUID(), paymentId = randomUUID(), jobId = randomUUID(), milestoneId = randomUUID();
  const hidden = 'PRIVATE-FIXTURE';
  const data = new Map<unknown, object[]>([
    [invoices, [{ id: invoiceId, number: 'INV-1', payToken: hidden, lines: [], status: 'issued', amountCents: 9000, paidCents: 2000, pendingCents: 0, sendDetail: hidden }]],
    [payments, [{ id: paymentId, amountCents: 2000, appliedCents: 2000, refundedCents: 0, method: 'cash', status: 'succeeded',
      providerRef: hidden, verifyUrl: hidden, methodDetail: hidden, note: hidden, failureReason: hidden }]],
    [invoiceSchedules, [{ jobId, acceptedOn: '2020-01-01' }]],
    [invoiceMilestones, [{ id: milestoneId, jobId, trigger: 'acceptance', amountCents: 9000, scheduledCents: 9000, invoiceUrl: hidden, paymentRef: hidden }]],
    [jobBudgets, [{ budgetHours: 10, note: hidden }]],
    [qboConnection, [{ realmId: hidden, lastSyncDetail: hidden, sealedTokens: hidden }]],
  ]);
  // No writes or external requests are available in this fixture.
  const db = {
    select: () => ({ from: (table: unknown) => ({ leftJoin: () => ({ where: () => ({
      orderBy: () => [{ invoice: data.get(invoices)![0], payment: data.get(payments)![0], refundPending: false }],
    }) }), where: () => {
      const rows: object[] = [...(data.get(table) ?? [])];
      return Object.assign(rows, { orderBy: () => rows, limit: () => rows, offset: () => rows });
    } }) }),
    execute: async (sql: { queryChunks: { value?: string[] }[] }) => {
      const text = sql.queryChunks.flatMap(c => c?.value ?? []).join(' ');
      if (text.includes('select p.id, p.name')) return { rows: [{ id: jobId, name: 'Test', display_name: 'Test', first_name: 'Sam', email: hidden }] };
      if (text.includes('linked.quote_id as "quoteId"')) return { rows: [{ jobId, customerId: null, quoteId: null, verified: true }] };
      if (text.includes('as worker')) return { rows: [{ worker: hidden, hours: 4 }] };
      return { rows: [] };
    },
  };
  const call = async (name: string, input: object = {}) => {
    const t = tools(actor()).find(t => t.name === 'money_' + name)!;
    const output = await t.handler(z.strictObject(t.input).parse(input), { db, principal: actor() } as unknown as ToolContext);
    assert(!JSON.stringify(output).includes(hidden));
    return JSON.parse(JSON.stringify(output));
  };
  assert.equal((await call('invoices')).invoices[0].id, invoiceId);
  const invoice = await call('invoice_get', { invoiceId });
  assert.equal(invoice.balanceCents, 7000);
  assert.deepEqual(invoice.settlement, { state: 'partial', paid: false, paidAt: null, balanceCents: 7000, paidCents: 2000, pendingCents: 0 });
  assert.equal((await call('payments')).payments[0].amountCents, 2000);
  assert.equal((await call('payment_get', { paymentId })).payment.id, paymentId);
  assert.equal((await call('milestones', { jobId })).milestones[0].id, milestoneId);
  assert.equal((await call('job_evidence', { jobId })).firstInstallOn, null);
  assert.equal((await call('milestone_check', { milestoneId })).ok, true);
  Object.assign(data.get(invoiceMilestones)![0]!, { paidCents: 3000, paidAt: null });
  assert.equal((await call('milestones', { jobId })).milestones[0].paidCents, 3000);
  assert.equal((await call('milestone_check', { milestoneId })).ok, false);
  assert.equal((await call('job_labor', { jobId })).usedPercent, 40);
  const closeout = await call('job_closeout', { jobId });
  assert(!JSON.stringify(closeout).includes('register'));
  assert(!JSON.stringify(closeout).includes('plan'));
  assert(!('racks' in closeout));
  assert.equal((await call('reminder_settings')).remindersToClient, false);
  assert(!('realmId' in await call('quickbooks_status')));
  await assert.rejects(call('payments', { from: '2027-01-02', to: '2027-01-01' }));
  await assert.rejects(call('invoice_get', { invoiceId, send: true }));
});
