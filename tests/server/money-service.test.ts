// Money and the service desk (docs/features/money-service.md, MNY-xxx / SVC-xxx): milestone invoicing with the
// pre-send check and Ben's approval, payments (deposit → "Deposit cleared"), overdue reminders (held unless switched
// on and OUTBOUND_ENABLED), QuickBooks read-only sync with a fake Intuit, labor variance, the Timeclock project rule
// and open-clock alerts, the job closeout, service tickets, sites and plans, UniFi health, bot tools and who sees
// money (technicians never; project managers no invoices).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import {
  customers, invoiceMilestones, invoiceReminders, jobBillingEvidence, jobLogins, notifications, projects as coreProjects, properties, serviceTickets, siteEquipment, timelineEvents,
  userPermissionOverrides,
} from '@shared/schema';
import * as P from '@shared/schema/projects';
import { projects as tcProjects, timeEntries, users as workers } from '@shared/schema/timeclock';
import { planPriceCents, renewalDate, splitSerialMac, serviceAmountCents } from '@shared/service';
import { preSendChecks, realGreetingName, splitByPercent, triggerFromText, milestoneStatus } from '@shared/money';
import { resetEnvCache } from '../../server/env';
import { resetProjectsApp } from '../../server/projects';
import { resetTimeclockApp } from '../../server/timeclock';
import { isDepositCleared } from '../../server/purchasing';
import { setInvoiceApprovalHandler } from '../../server/money/approvals';
import { runInvoiceReminders } from '../../server/money/reminders';
import { setQboFetch, syncQbo } from '../../server/money/qbo';
import { alertOpenClocks, openClocksCard } from '../../server/money/today';
import { setServiceBillingApprovalHandler, setPlanRenewalApprovalHandler } from '../../server/service/approvals';
import { runPlanRenewals } from '../../server/service/plans';
import { clearUnifiCache, setUnifiFetch } from '../../server/service/unifi';
import { setEmailSender } from '../../server/platform/email';
import { addDays, localDate } from '../../server/lifecycle/store';
import { seal } from '../../server/lib/seal';
import { listJobs } from '../../server/platform/jobs';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const KEY = randomBytes(32).toString('base64');
beforeAll(() => {
  process.env.DATA_ENCRYPTION_KEY = KEY;
  resetEnvCache();
});
afterAll(() => {
  delete process.env.DATA_ENCRYPTION_KEY;
  resetEnvCache();
});

beforeEach(async () => {
  await resetDb();
  resetProjectsApp();
  resetTimeclockApp();
  setInvoiceApprovalHandler(null);
  setServiceBillingApprovalHandler(null);
  setPlanRenewalApprovalHandler(null);
  clearUnifiCache();
});
afterEach(() => {
  setEmailSender(undefined);
  setQboFetch(null);
  setUnifiFetch(null);
  for (const k of ['OUTBOUND_ENABLED', 'QBO_CLIENT_ID', 'QBO_CLIENT_SECRET', 'APP_URL', 'UNIFI_SITE_MANAGER_API_KEY']) delete process.env[k];
  resetEnvCache();
});

async function people() {
  const admin = await createUser({ email: 'ben@example.com', role: 'admin', name: 'Ben Admin' });
  const pm = await createUser({ email: 'mike@example.com', role: 'project_manager', name: 'Mike Manager' });
  const tech = await createUser({ email: 'jules@example.com', role: 'technician', name: 'Jules Tech' });
  const va = await createUser({ email: 'val@example.com', role: 'virtual_assistant', name: 'Val Assistant' });
  // Val keeps the books: Account Balances "view" (finances) on top of her role.
  await db.insert(userPermissionOverrides).values({ userId: va.id, module: 'balances', level: 'view' });
  return {
    admin, pm, tech, va,
    ben: await loggedIn('ben@example.com'), mike: await loggedIn('mike@example.com'), jules: await loggedIn('jules@example.com'), val: await loggedIn('val@example.com'),
  };
}

async function job(opts: { firstName?: string | null; priceCents?: number | null; lines?: Array<{ name: string; qty: number; installed?: boolean; serial?: string }> } = {}) {
  const [c] = await db.insert(customers).values({ displayName: 'Emil Smith', firstName: opts.firstName === undefined ? 'Emil' : opts.firstName, email: 'emil@example.com', mobile: '(215) 555-0101' }).returning();
  await db.insert(properties).values({ customerId: c!.id, address1: '12 Elm St', city: 'Philadelphia', state: 'PA', postalCode: '19103', label: 'Elm St house' });
  const [j] = await db.insert(coreProjects).values({ customerId: c!.id, name: 'Kitchen and theater', number: 'P-68', dtoolsId: `dt-${Math.random().toString(36).slice(2, 10)}`, dtoolsStageGroup: 'In Progress', dtoolsStage: 'Ordering', priceCents: opts.priceCents === undefined ? 1_000_000 : opts.priceCents }).returning();
  const [list] = await db.insert(P.projects).values({ name: 'Kitchen list', coreProjectId: j!.id }).returning();
  const items = [];
  for (const l of opts.lines ?? []) {
    const [i] = await db.insert(P.items).values({ projectId: list!.id, itemName: l.name, qtyRequired: l.qty, lastUpdatedStatus1: l.installed ? 'Installed' : 'Onsite', installed: l.installed ? 'Yes' : 'No', serialMacIp: l.serial ?? null }).returning();
    items.push(i!);
  }
  return { customer: c!, job: j!, list: list!, items };
}

async function token(ben: Awaited<ReturnType<typeof loggedIn>>, userId: string, scopes: string[]) {
  const res = await ben.post('/api/admin/tokens').send({ name: 'GrokBot', userId, scopes });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.token as string;
}

async function mcpCall(t: string, name: string, args: Record<string, unknown> = {}) {
  const res = await request(app).post('/mcp').set('Authorization', `Bearer ${t}`).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  const text = String(res.body.result?.content?.[0]?.text ?? res.body.error?.message ?? '');
  return { isError: res.body.result?.isError === true || !!res.body.error, text, json: (() => { try { return JSON.parse(text); } catch { return undefined; } })() };
}

const notesFor = (userId: string) => db.select().from(notifications).where(eq(notifications.userId, userId));

describe('MNY rules (shared)', () => {
  it('splits a total by percent with the remainder on the last milestone, reads due points and finds placeholder greetings', () => {
    expect(splitByPercent(1_000_001, [50, 40, 10])).toEqual([500_001, 400_000, 100_000]);
    expect(splitByPercent(999_99, [30, 30, 30, 10]).reduce((a, b) => a + b, 0)).toBe(999_99);
    expect(triggerFromText('First install day (equipment delivery day)', 'Equipment')).toBe('first_install_day');
    expect(triggerFromText('On acceptance', 'Deposit')).toBe('acceptance');
    expect(triggerFromText('Substantial completion', 'Completion')).toBe('substantial_completion');
    expect(triggerFromText('Mid-project milestone', 'Progress')).toBe('mid_project');
    for (const bad of ['', '{Name}', 'Customer', 'name', 'Hi', 'x']) expect(realGreetingName(bad), bad).toBe(false);
    expect(realGreetingName('Emil')).toBe(true);
    expect(realGreetingName('Mary-Ann')).toBe(true);
    const checks = preSendChecks({ customerName: 'Catch', customerEmail: 'c@x.com', greetingName: '', amountCents: 100, scheduledCents: 100, alreadyInvoiced: false, invoiceNumberTaken: false });
    expect(checks.find((c) => c.key === 'greeting')).toMatchObject({ ok: false });
    expect(checks.find((c) => c.key === 'greeting')!.detail).toContain('Hi {Name},');
    expect(milestoneStatus({ invoicedAt: new Date(), paidAt: null, dueDate: '2026-01-01' }, '2026-02-01')).toBe('overdue');
    expect(milestoneStatus({ invoicedAt: null, paidAt: null, dueDate: null }, '2026-02-01')).toBe('not_invoiced');
  });
});

describe('MNY-010..025 milestone invoicing', () => {
  it('builds the 50/40/10 schedule from the D-Tools price; only finances see it; due dates follow acceptance and the install day', async () => {
    const { ben, mike, jules, val } = await people();
    const { job: j } = await job();
    // Technicians and project managers never see invoices (D-39); Val (Account Balances) and Ben do.
    expect((await jules.get(`/api/money/jobs/${j.id}/invoices`)).status).toBe(403);
    expect((await mike.get(`/api/money/jobs/${j.id}/invoices`)).status).toBe(403);
    expect((await mike.put(`/api/money/jobs/${j.id}/invoices/schedule`).send({})).status).toBe(403);
    let res = await val.put(`/api/money/jobs/${j.id}/invoices/schedule`).send({ acceptedOn: '2026-12-01' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.schedule).toMatchObject({ terms: 'standard', totalCents: 1_000_000, totalSource: 'dtools' });
    expect(res.body.milestones.map((m: { label: string; amountCents: number; trigger: string }) => [m.label, m.amountCents, m.trigger])).toEqual([
      ['Deposit', 500_000, 'acceptance'], ['Equipment', 400_000, 'first_install_day'], ['Completion', 100_000, 'substantial_completion'],
    ]);
    expect(res.body.milestones[0].dueDate).toBe('2026-12-01');
    expect(res.body.milestones[1].dueDate).toBeNull();

    // Scheduled visits do not prove an equipment installation.
    await mike.put(`/api/lifecycle/jobs/${j.id}/schedule`).send({ installStart: '2027-01-05', installEnd: '2027-01-07' });
    res = await ben.get(`/api/money/jobs/${j.id}/invoices`);
    expect(res.body.milestones[1]).toMatchObject({ dueDate: null });
    await db.insert(jobBillingEvidence).values({ jobId: j.id, firstInstallOn: localDate() });
    res = await ben.get('/api/money/jobs/' + j.id + '/invoices');
    expect(res.body.milestones[1]).toMatchObject({ dueDate: localDate(), dueSource: 'First equipment installation' });

    // New-construction terms rebuild the schedule (nothing invoiced yet); a manual total wins.
    res = await ben.put(`/api/money/jobs/${j.id}/invoices/schedule`).send({ terms: 'newConstruction', totalCents: 2_000_000 });
    expect(res.body.milestones.map((m: { amountCents: number }) => m.amountCents)).toEqual([600_000, 600_000, 600_000, 200_000]);
    expect((await db.select().from(invoiceMilestones).where(eq(invoiceMilestones.jobId, j.id))).length).toBe(7); // old rows hidden, kept

    // A job with no price needs a typed total.
    const { job: j2 } = await job({ priceCents: null });
    res = await ben.put(`/api/money/jobs/${j2.id}/invoices/schedule`).send({});
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('total_needed');
  });

  it('pre-send check → Ben approves → the invoice number is recorded once → payment: deposit cleared, timeline, Slack (off)', async () => {
    const { ben, val, admin } = await people();
    const { job: j, customer } = await job({ firstName: null });
    const calls: string[] = [];
    setInvoiceApprovalHandler(async (_db, r) => { calls.push(`${r.milestone.label}:${r.amountCents}`); return { channel: 'inbox' }; });
    let res = await val.put(`/api/money/jobs/${j.id}/invoices/schedule`).send({ acceptedOn: localDate() });
    const deposit = res.body.milestones[0];
    // "Hi {Name}," is caught: no first name on the customer.
    res = await val.post(`/api/money/milestones/${deposit.id}/request-approval`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('check_failed');
    expect(res.body.error).toContain('Hi {Name},');
    await db.update(customers).set({ firstName: 'Emil' }).where(eq(customers.id, customer.id));
    // A changed amount no longer matches the schedule.
    await val.patch(`/api/money/milestones/${deposit.id}`).send({ amountCents: 499_000 });
    res = await val.post(`/api/money/milestones/${deposit.id}/request-approval`);
    expect(res.body.error).toContain('does not match the schedule');
    await val.patch(`/api/money/milestones/${deposit.id}`).send({ amountCents: 500_000 });
    res = await val.post(`/api/money/milestones/${deposit.id}/request-approval`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.approvalStatus).toBe('pending');
    expect(calls).toEqual(['Deposit:500000']);

    // Recording before approval is refused; only admins decide.
    expect((await val.post(`/api/money/milestones/${deposit.id}/invoiced`).send({ invoiceNumber: 'INV-140' })).status).toBe(409);
    expect((await val.post(`/api/money/milestones/${deposit.id}/decide`).send({ decision: 'approve' })).status).toBe(403);
    expect((await ben.post(`/api/money/milestones/${deposit.id}/decide`).send({ decision: 'approve' })).body.approvalStatus).toBe('approved');
    res = await val.post(`/api/money/milestones/${deposit.id}/invoiced`).send({ invoiceNumber: 'INV-140', invoiceUrl: 'https://app.qbo.intuit.com/app/invoice?txnId=1' });
    expect(res.status).toBe(200);
    expect(res.body.invoiceNumber).toBe('INV-140');

    // The duplicate invoice is caught (same number on another milestone).
    res = await ben.get(`/api/money/jobs/${j.id}/invoices`);
    const equipment = res.body.milestones[1];
    res = await ben.post(`/api/money/milestones/${equipment.id}/invoiced`).send({ invoiceNumber: 'INV-140', override: 'old invoice' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('duplicate');

    // Paid: deposit cleared on the job (stage bar and Purchasing's gate), timeline entry.
    expect(await isDepositCleared(db, { coreProjectId: j.id })).toBe(false);
    res = await val.post(`/api/money/milestones/${deposit.id}/paid`).send({ ref: 'Check 1001' });
    expect(res.status).toBe(200);
    expect(res.body.paidSource).toBe('manual');
    expect(await isDepositCleared(db, { coreProjectId: j.id })).toBe(true);
    const life = await ben.get(`/api/lifecycle/jobs/${j.id}`);
    expect(life.body.stages.find((s: { key: string }) => s.key === 'deposit_cleared')).toMatchObject({ done: true });
    const tl = await db.select().from(timelineEvents).where(eq(timelineEvents.customerId, customer.id));
    expect(tl.map((t) => t.title)).toEqual(expect.arrayContaining(['Invoice INV-140: Deposit', 'Payment received: Deposit']));
    expect((await notesFor(admin.id)).length).toBe(0); // the custom handler took the approval request
  });

  it('the default approval handler notifies admins with a link to the job’s Invoices tab', async () => {
    const { val, admin } = await people();
    const { job: j } = await job();
    const res = await val.put(`/api/money/jobs/${j.id}/invoices/schedule`).send({});
    await val.post(`/api/money/milestones/${res.body.milestones[0].id}/request-approval`);
    const notes = await notesFor(admin.id);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ kind: 'invoice_approval', url: `/projects/${j.id}?tab=invoices` });
  });

  it('MNY-030 overdue reminders: prepared once per level, held unless switched on with OUTBOUND_ENABLED', async () => {
    const { ben, admin } = await people();
    const { job: j } = await job();
    const res = await ben.put(`/api/money/jobs/${j.id}/invoices/schedule`).send({});
    const m = res.body.milestones[0];
    const first = '2026-06-23'; // Tuesday, with subsequent worker dates on Tuesday and Thursday
    const due = addDays(first, -8);
    await ben.patch(`/api/money/milestones/${m.id}`).send({ dueDate: due });
    await ben.post(`/api/money/milestones/${m.id}/invoiced`).send({ invoiceNumber: 'INV-200', override: 'Sent from D-Tools last month' });
    await db.update(invoiceMilestones).set({ invoicedAt: new Date(due + 'T15:00:00Z') }).where(eq(invoiceMilestones.id, m.id));
    let out = await runInvoiceReminders(db, first);
    expect(out).toEqual({ prepared: 1, sent: 0, held: 1 });
    let [r] = await db.select().from(invoiceReminders).where(eq(invoiceReminders.milestoneId, m.id));
    expect(r).toMatchObject({ level: 7, status: 'held', recipient: 'emil@example.com' });
    expect(r!.detail).toContain('switched off');
    expect(r!.body).toContain('Hi Emil');
    expect((await notesFor(admin.id)).some((n) => n.kind === 'invoice_overdue')).toBe(true);
    expect(await runInvoiceReminders(db, first)).toEqual({ prepared: 0, sent: 0, held: 0 });

    // Switched on, a send-from address, sending on: the 30-day reminder goes through the (fake) sender.
    const sent: string[] = [];
    setEmailSender({ async send(msg) { sent.push(`${msg.to}|${msg.subject}`); return { ok: true, status: 200, id: 'x' }; }, async status() { return { ok: true }; } });
    expect((await ben.put('/api/money/settings').send({ remindersToClient: true, fromEmail: 'billing@protech.example', reminderSubject: 'Invoice {invoice}', reminderBody: 'Hi {firstName}, {amount} was due {dueDate}.' })).status).toBe(200);
    out = await runInvoiceReminders(db, addDays(first, 7));
    expect(out).toEqual({ prepared: 1, sent: 0, held: 1 }); // OUTBOUND_ENABLED is still off
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    out = await runInvoiceReminders(db, addDays(first, 23));
    expect(out).toEqual({ prepared: 1, sent: 1, held: 0 });
    expect(sent).toEqual(['emil@example.com|Invoice INV-200']);
    [r] = await db.select().from(invoiceReminders).where(and(eq(invoiceReminders.milestoneId, m.id), eq(invoiceReminders.level, 30)));
    expect(r!.status).toBe('sent');
  });
});

describe('MNY-040..044 QuickBooks (read only) and Stripe (off)', () => {
  it('is off without keys; an admin connects; the sync reads invoices and marks the milestone paid; nothing is written', async () => {
    const { ben, val, mike } = await people();
    let res = await val.get('/api/money/qbo/status');
    expect(res.body).toMatchObject({ state: 'needs_keys', writes: false });
    expect((await mike.get('/api/money/qbo/status')).status).toBe(403);
    expect((await ben.post('/api/money/qbo/connect')).status).toBe(400);
    expect(await syncQbo(db)).toMatchObject({ status: 'off' });

    Object.assign(process.env, { QBO_CLIENT_ID: 'test-client', QBO_CLIENT_SECRET: 'test-secret-not-real', APP_URL: 'https://os.example.com' });
    resetEnvCache();
    expect((await val.post('/api/money/qbo/connect')).status).toBe(403); // admins only
    res = await ben.post('/api/money/qbo/connect');
    const url = new URL(res.body.url);
    expect(url.host).toBe('appcenter.intuit.com');
    expect(url.searchParams.get('redirect_uri')).toBe('https://os.example.com/api/money/qbo/callback');
    const state = url.searchParams.get('state')!;

    const calls: Array<{ method: string; url: string }> = [];
    setQboFetch(async (u, init) => {
      calls.push({ method: init?.method ?? 'GET', url: u });
      if (u.includes('/tokens/bearer')) return Response.json({ access_token: 'at', refresh_token: 'rt', expires_in: 3600 });
      if (u.includes('Invoice')) return Response.json({ QueryResponse: { Invoice: [{ Id: '77', DocNumber: 'INV-300', CustomerRef: { name: 'Emil Smith' }, TotalAmt: 5000, Balance: 0, TxnDate: '2026-12-01', MetaData: { LastUpdatedTime: '2026-12-05T10:00:00Z' } }] } });
      if (u.includes('Payment')) return Response.json({ QueryResponse: { Payment: [{ Id: '9', TxnDate: '2026-12-04', Line: [{ LinkedTxn: [{ TxnId: '77', TxnType: 'Invoice' }] }] }] } });
      return new Response('{}', { status: 404 });
    });
    expect((await ben.get(`/api/money/qbo/callback?code=abc&state=wrong&realmId=123`)).headers.location).toBe('/invoices?qbo=failed');
    res = await ben.get(`/api/money/qbo/callback?code=abc&state=${state}&realmId=123`);
    expect(res.headers.location).toBe('/invoices?qbo=connected');
    expect((await ben.get('/api/money/qbo/status')).body).toMatchObject({ state: 'connected', realmId: '123' });

    const { job: j } = await job();
    const sched = await ben.put(`/api/money/jobs/${j.id}/invoices/schedule`).send({});
    const m = sched.body.milestones[0];
    await ben.post(`/api/money/milestones/${m.id}/invoiced`).send({ invoiceNumber: 'INV-300', override: 'Already sent' });
    const out = await syncQbo(db);
    expect(out).toMatchObject({ status: 'ok', invoices: 1, paid: 1 });
    const [row] = await db.select().from(invoiceMilestones).where(eq(invoiceMilestones.id, m.id));
    expect(row).toMatchObject({ paidSource: 'qbo', paidCents: 500_000 });
    expect(localDate(row!.paidAt!)).toBe('2026-12-04');
    // Read only: the only POST is the OAuth token exchange.
    expect(calls.filter((c) => c.method !== 'GET').map((c) => new URL(c.url).pathname)).toEqual(['/oauth2/v1/tokens/bearer']);

    res = await val.get('/api/money/overview');
    expect(res.body.stripe.state).toBe('off');
    expect(res.body.jobs[0]).toMatchObject({ invoicedCents: 500_000, paidCents: 500_000 });
  });
});

describe('MNY-050..055 labor variance, the Timeclock project rule and open clocks', () => {
  it('compares budgeted hours with Timeclock hours on the job; project managers see hours, technicians do not', async () => {
    const { mike, jules } = await people();
    const { job: j } = await job();
    const [tp] = await db.insert(tcProjects).values({ name: 'Smith', clientName: 'Emil Smith', coreProjectId: j.id }).returning();
    const [w] = await db.insert(workers).values({ username: 'alman', firstName: 'Alman', lastName: 'Tech', role: 'technician' }).returning();
    const t0 = new Date('2026-12-01T14:00:00Z');
    await db.insert(timeEntries).values([
      { userId: w!.id, clockInTime: t0, clockOutTime: new Date(t0.getTime() + 8 * 3600_000), breakMinutes: 30, locationType: 'on-site', projectId: tp!.id },
      { userId: w!.id, clockInTime: new Date('2026-12-02T14:00:00Z'), clockOutTime: new Date('2026-12-02T18:00:00Z'), locationType: 'on-site', projectId: tp!.id },
    ]);
    expect((await jules.get(`/api/money/jobs/${j.id}/labor`)).status).toBe(403);
    let res = await mike.get(`/api/money/jobs/${j.id}/labor`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ actualHours: 11.5, budgetHours: null, linkedProjects: 1 });
    res = await mike.put(`/api/money/jobs/${j.id}/labor/budget`).send({ budgetHours: 10, note: 'From the D-Tools labor lines' });
    expect(res.body).toMatchObject({ budgetHours: 10, actualHours: 11.5, varianceHours: 1.5, usedPercent: 115, budgetSource: 'manual' });
    expect(res.body.byWorker).toEqual([{ name: 'Alman Tech', hours: 11.5 }]);
    expect(JSON.stringify(res.body)).not.toMatch(/rate|cost|pay/i);
  });

  it('job clock-ins need a project unless an admin switches it off (default on)', async () => {
    await people();
    const ben = await loggedIn('ben@example.com');
    const jules = await loggedIn('jules@example.com');
    expect((await jules.get('/api/timeclock/settings/require-project')).body).toEqual({ requireProject: true });
    expect((await jules.post('/api/timeclock/time-entries/clock-in').send({ locationType: 'on-site' })).body.message).toBe('Project is required for this location type');
    expect((await jules.put('/api/timeclock/admin/settings/require-project').send({ requireProject: false })).status).toBe(403);
    expect((await ben.put('/api/timeclock/admin/settings/require-project').send({ requireProject: false })).status).toBe(200);
    expect((await jules.post('/api/timeclock/time-entries/clock-in').send({ locationType: 'on-site' })).status).toBe(201);
  });

  it('uses elapsed time across the Eastern clock change and leaves a shift at exactly 12 hours alone', async () => {
    const [w] = await db.insert(workers).values({ username: 'crew', firstName: 'Crew', lastName: 'Member', role: 'technician' }).returning();
    const start = new Date('2026-11-01T04:30:00Z');
    await db.insert(timeEntries).values({ userId: w!.id, clockInTime: start, locationType: 'on-site' });
    expect(await openClocksCard(db, 12, new Date('2026-11-01T16:30:00Z'))).toEqual([]);
    expect(await openClocksCard(db, 12, new Date('2026-11-01T16:30:01Z'))).toMatchObject([
      { clockedInAt: start.toISOString(), hoursOpen: 12 },
    ]);
  });

  it('a clock open more than 12 hours notifies the worker and the admins, once', async () => {
    const { admin, tech } = await people();
    const [w] = await db.insert(workers).values({ username: 'jules', email: 'jules@example.com', firstName: 'Jules', lastName: 'Tech', role: 'technician', coreUserId: tech.id }).returning();
    await db.insert(timeEntries).values({ userId: w!.id, clockInTime: new Date(Date.now() - 13 * 3600_000), locationType: 'on-site' });
    await db.insert(timeEntries).values({ userId: w!.id, clockInTime: new Date(Date.now() - 2 * 3600_000), locationType: 'remote' });
    expect(await alertOpenClocks(db)).toBe(2);
    expect(await alertOpenClocks(db)).toBe(0);
    const [n] = (await notesFor(tech.id)).filter((x) => x.kind === 'open_clock');
    expect(n!.title).toBe('Jules Tech has been clocked in for 13 hours');
    expect((await notesFor(admin.id)).filter((x) => x.kind === 'open_clock')).toHaveLength(1);
    const today = await (await loggedIn('ben@example.com')).get('/api/money/today');
    expect(today.body.openClocks).toHaveLength(1);
  });

  it('registers the money jobs with a cron schedule', () => {
    expect(listJobs().map((j) => j.name)).toEqual(expect.arrayContaining(['money-daily', 'money-qbo-sync', 'timeclock-open-clocks']));
  });
});

describe('MNY-070..077 closeout', () => {
  it('lines confirmed installed by a person; register, guide, plan and final invoice; the lifecycle reads it back', async () => {
    const { ben, mike, jules, pm } = await people();
    const { job: j, items, customer } = await job({ lines: [
      { name: 'UniFi Dream Machine', qty: 1, serial: 'SN ABC123, MAC 74:83:C2:11:22:33, IP 192.168.1.1' },
      { name: 'Sonos Amp', qty: 2, installed: true },
    ] });
    await db.insert(jobLogins).values({ jobId: j.id, label: 'Wi-Fi (main)', kind: 'wifi', sealed: seal({ username: 'Smith-Home', password: 'hunter22', notes: '' }) });
    await ben.put(`/api/money/jobs/${j.id}/invoices/schedule`).send({});
    let res = await mike.get(`/api/money/jobs/${j.id}/closeout`);
    expect(res.status).toBe(200);
    expect(res.body.steps.find((s: { key: string }) => s.key === 'installed')).toMatchObject({ done: false });
    expect(res.body.lines.find((l: { name: string }) => l.name === 'Sonos Amp').done).toBe(true);

    // The final invoice waits for every line installed.
    res = await mike.post(`/api/money/jobs/${j.id}/closeout/final-invoice`).send({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('milestone_unearned');

    // A technician confirms the line on site (a person; a bot token cannot).
    const t = await token(ben, pm.id, ['crm:write', 'projects:write']);
    expect((await request(app).post(`/api/money/jobs/${j.id}/closeout/lines/${items[0]!.id}/installed`).set('Authorization', `Bearer ${t}`).send({})).status).toBe(403);
    res = await jules.post(`/api/money/jobs/${j.id}/closeout/lines/${items[0]!.id}/installed`).send({});
    expect(res.status).toBe(200);
    expect(res.body.steps.find((s: { key: string }) => s.key === 'installed')).toMatchObject({ done: true });
    const [item] = await db.select().from(P.items).where(eq(P.items.id, items[0]!.id));
    expect(item).toMatchObject({ installed: 'Yes', qtyInstalled: 1, lastUpdatedStatus1: 'Installed' });

    // Technicians cannot run the office steps.
    expect((await jules.post(`/api/money/jobs/${j.id}/closeout/register`)).status).toBe(403);
    res = await mike.post(`/api/money/jobs/${j.id}/closeout/register`);
    expect(res.body).toMatchObject({ added: 2 });
    const eq1 = await db.select().from(siteEquipment);
    expect(eq1.find((e) => e.name === 'UniFi Dream Machine')).toMatchObject({ serial: 'ABC123', mac: '74:83:C2:11:22:33', ip: '192.168.1.1' });
    res = await mike.post(`/api/money/jobs/${j.id}/closeout/register`);
    expect(res.body).toMatchObject({ added: 0, updated: 2 });

    // The client guide: a PDF; logins without secrets unless chosen.
    res = await mike.get(`/api/money/jobs/${j.id}/closeout/guide.pdf`).buffer(true).parse((r, cb) => { const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks))); });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    expect((await jules.get(`/api/money/jobs/${j.id}/closeout/guide.pdf`)).status).toBe(403);

    // Service plan at closeout: Essentials+ annual, 10% off.
    res = await mike.post(`/api/money/jobs/${j.id}/closeout/plan`).send({ decision: 'enrolled', tier: 'essentials_plus', billingPeriod: 'annual', startDate: '2026-12-15' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.plan).toMatchObject({ tier: 'essentials_plus', billingPeriod: 'annual', renewalDate: '2027-12-15' });
    let life = await mike.get(`/api/lifecycle/jobs/${j.id}`);
    expect(life.body.stages.find((s: { key: string }) => s.key === 'service')).toMatchObject({ done: true });
    expect(life.body.stages.find((s: { key: string }) => s.key === 'final_invoice')).toMatchObject({ done: false });

    // Even installed equipment and an enrolled service plan cannot prove client handover.
    expect((await mike.post('/api/money/jobs/' + j.id + '/closeout/final-invoice').send({})).status).toBe(409);
    await db.insert(jobBillingEvidence).values({ jobId: j.id, firstInstallOn: localDate(), handoverOn: localDate() });
    res = await mike.post(`/api/money/jobs/${j.id}/closeout/final-invoice`).send({});
    expect(res.status).toBe(200);
    expect(res.body.steps.every((s: { done: boolean }) => s.done)).toBe(true);
    const inv = await ben.get(`/api/money/jobs/${j.id}/invoices`);
    expect(inv.body.milestones[2]).toMatchObject({ dueDate: localDate(), dueSource: 'Client trained and using the system' });
    await ben.post(`/api/money/milestones/${inv.body.milestones[2].id}/invoiced`).send({ invoiceNumber: 'INV-999', override: 'test' });
    life = await mike.get(`/api/lifecycle/jobs/${j.id}`);
    expect(life.body.stages.find((s: { key: string }) => s.key === 'final_invoice')).toMatchObject({ done: true, how: 'auto' });
    // Closeout views carry no prices.
    expect(JSON.stringify((await mike.get(`/api/money/jobs/${j.id}/closeout`)).body)).not.toMatch(/Cents/);
    expect(customer.id).toBeTruthy();
  });
});

describe('SVC service desk', () => {
  it('plan prices and renewal dates', () => {
    expect(planPriceCents('essentials_plus', 'monthly')).toBe(6_900);
    expect(planPriceCents('essentials_plus', 'annual')).toBe(74_520);
    expect(planPriceCents('signature', 'annual')).toBe(528_120);
    expect(renewalDate('2027-01-31', 'monthly')).toBe('2027-02-28');
    expect(serviceAmountCents(20, 12_500)).toBe(6_250); // rounded up to the quarter hour
    expect(splitSerialMac('MAC 74-83-c2-aa-bb-cc')).toEqual({ serial: null, mac: '74:83:C2:AA:BB:CC', ip: null });
  });

  it('tickets: the field opens and logs; covered vs billable from the plan; free remote fixes counted; billing approval; amounts office only', async () => {
    const { ben, mike, jules, val, admin } = await people();
    const { job: j, customer } = await job();
    // Without verified site coverage a manager first reviews the work.
    let res = await jules.post('/api/service/tickets').send({ title: 'Kitchen Sonos drops out', customerId: customer.id, jobId: j.id, channel: 'phone' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const t1 = res.body;
    expect(t1).toMatchObject({ coverage: 'review', status: 'new', customerName: 'Emil Smith' });
    // Technicians cannot change coverage.
    expect((await jules.patch(`/api/service/tickets/${t1.id}`).send({ coverage: 'covered' })).status).toBe(403);
    expect((await mike.post(`/api/service/tickets/${t1.id}/billing/prepare`)).body.code).toBe('not_billable');
    await mike.patch(`/api/service/tickets/${t1.id}`).send({coverage:'billable'}).expect(200);
    // Logging: a free 20-minute remote fix and 45 billable minutes on the phone.
    await jules.post(`/api/service/tickets/${t1.id}/logs`).send({ kind: 'remote_fix', minutes: 20, free: true, note: 'Rebooted the amp' });
    res = await jules.post(`/api/service/tickets/${t1.id}/logs`).send({ kind: 'phone', minutes: 45 });
    expect(res.body.minutes).toMatchObject({ logged: 65, free: 20, billable: 45 });
    // Timeclock service-call time on the job counts too.
    const [tp] = await db.insert(tcProjects).values({ name: 'Smith', clientName: 'Emil Smith', coreProjectId: j.id }).returning();
    const [w] = await db.insert(workers).values({ username: 'jules', firstName: 'Jules', lastName: 'Tech', role: 'technician' }).returning();
    const start = new Date(Date.now() - 2 * 3600_000);
    await db.insert(timeEntries).values({ userId: w!.id, clockInTime: start, clockOutTime: new Date(start.getTime() + 3600_000), locationType: 'service-call', projectId: tp!.id });
    res = await mike.get(`/api/service/tickets/${t1.id}`);
    expect(res.body.minutes).toMatchObject({ timeclock: 60, billable: 105 });
    expect(res.body.billingAmountCents).toBeUndefined(); // Mike: no business finances

    // Billing: prepared by Mike → waiting for Ben (admins notified); amounts only for the office.
    expect((await jules.post(`/api/service/tickets/${t1.id}/billing/prepare`)).status).toBe(403);
    res = await mike.post(`/api/service/tickets/${t1.id}/billing/prepare`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.billingStatus).toBe('pending_approval');
    expect(res.body.billingAmountCents).toBeUndefined();
    expect((await notesFor(admin.id)).some((n) => n.kind === 'service_billing_approval')).toBe(true);
    res = await val.get(`/api/service/tickets/${t1.id}`);
    expect(res.body).toMatchObject({ billingMinutes: 105, billingRateCents: 12_500, billingAmountCents: 21_875 });
    expect((await val.post(`/api/service/tickets/${t1.id}/billing/invoiced`).send({ invoiceNumber: 'S-1' })).status).toBe(409);
    expect((await mike.post(`/api/service/tickets/${t1.id}/billing/decide`).send({ decision: 'approve' })).status).toBe(403);
    expect((await ben.post(`/api/service/tickets/${t1.id}/billing/decide`).send({ decision: 'approve' })).body.billingStatus).toBe('approved');
    expect((await mike.post(`/api/service/tickets/${t1.id}/billing/invoiced`).send({ invoiceNumber: 'S-1' })).status).toBe(403);
    expect((await val.post(`/api/service/tickets/${t1.id}/billing/invoiced`).send({ invoiceNumber: 'S-1' })).body.billingStatus).toBe('invoiced');

    // Only a verified site plan covers a new ticket.
    const siteId = (await mike.post('/api/service/sites').send({ customerId: customer.id, name: 'Garden House' }).expect(201)).body.id;
    expect((await jules.post('/api/service/plans').send({ customerId: customer.id, siteId, tier: 'priority', startDate: localDate() })).status).toBe(403);
    res = await mike.post('/api/service/plans').send({ customerId: customer.id, siteId, tier: 'priority', startDate: localDate() });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ billingPeriod: 'annual', priceCents: 182_520, billingSetup: 'not_set_up' });
    expect((await mike.post('/api/service/plans').send({ customerId: customer.id, siteId, tier: 'signature', startDate: localDate() })).status).toBe(409);
    res = await jules.post('/api/service/tickets').send({ title: 'Camera offline', customerId: customer.id, siteId });
    expect(res.body.coverage).toBe('covered');
    await jules.post(`/api/service/tickets/${res.body.id}/logs`).send({ kind: 'onsite', minutes: 30 });
    expect((await mike.post(`/api/service/tickets/${res.body.id}/billing/prepare`)).body.code).toBe('not_billable');

    // Plan prices: Mike (Proposals) sees them, Jules does not.
    expect((await mike.get('/api/service/plans')).body.plans[0].priceCents).toBe(182_520);
    const forTech = (await jules.get('/api/service/plans')).body;
    expect(forTech.plans[0].priceCents).toBeUndefined();
    expect(forTech.tiers[0].monthlyCents).toBeUndefined();
    const summary = (await ben.get('/api/service/summary')).body;
    expect(summary.freeWork).toMatchObject({ minutes: 20, entries: 1, tickets: 1 });
    expect(summary.stripe).toEqual(forTech.stripe);
    expect(summary.stripe).toMatchObject({ scope: 'manual_plans', state: 'off' });
  });

  it('keeps the manual plan label scoped when Stripe test keys are configured', async () => {
    const { ben, jules, tech } = await people();
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_synthetic');
    vi.stubEnv('STRIPE_PUBLISHABLE_KEY', 'pk_test_synthetic');
    try {
      resetEnvCache();
      const status = (await ben.get('/api/service/contracts/status').expect(200)).body;
      expect(status).toMatchObject({ mode: 'test', ready: true });
      const plans = (await jules.get('/api/service/plans').expect(200)).body;
      expect(plans.stripe).toEqual({
        scope: 'manual_plans', state: 'off', label: 'These plans use manual billing. See Contracts for automatic Stripe billing.',
      });
      expect((await ben.get('/api/service/summary').expect(200)).body.stripe).toEqual(plans.stripe);
      await jules.get('/api/service/contracts/status').expect(403);
      const ro = await token(ben, tech.id, ['service:read']);
      const summary = await mcpCall(ro, 'service_summary');
      expect(summary.json).toMatchObject({ plans: 0 });
      expect(summary.json).not.toHaveProperty('stripe');
      expect((await mcpCall(ro, 'service_billing_status')).isError).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
    }
  });

  it('GrokBot opens one ticket per call, matched by phone; reads tickets and a site register; never billing', async () => {
    const { ben, va } = await people();
    const { customer, job: j } = await job({ lines: [{ name: 'Sonos Amp', qty: 1, installed: true }] });
    const mike = await loggedIn('mike@example.com');
    await mike.post(`/api/money/jobs/${j.id}/closeout/register`);
    const t = await token(ben, va.id, ['service:write']);
    let out = await mcpCall(t, 'service_ticket_create', { title: 'TV has no picture', description: 'Client called', channel: 'voice_line', contactPhone: '215-555-0101', sourceRef: 'call-123' });
    expect(out.isError, out.text).toBe(false);
    expect(out.json).toMatchObject({ alreadyOpen: false, customerMatched: true, coverage: 'review' });
    out = await mcpCall(t, 'service_ticket_create', { title: 'TV has no picture (again)', sourceRef: 'call-123' });
    expect(out.json.alreadyOpen).toBe(true);
    expect(await db.select().from(serviceTickets)).toHaveLength(1);
    const [ticket] = await db.select().from(serviceTickets);
    expect(ticket).toMatchObject({ customerId: customer.id, createdVia: 'bot' });
    expect(ticket!.siteId).toBeTruthy(); // the client's only site
    out = await mcpCall(t, 'service_ticket_get', { ticketId: ticket!.id });
    expect(out.text).not.toMatch(/billingAmountCents|billingRateCents/);
    out = await mcpCall(t, 'service_site_equipment', { siteId: ticket!.siteId });
    expect(out.json.equipment.map((e: { name: string }) => e.name)).toEqual(['Sonos Amp']);
    // A read-only token cannot open tickets.
    const ro = await token(ben, va.id, ['service:read']);
    expect((await mcpCall(ro, 'service_ticket_create', { title: 'Nope nope' })).isError).toBe(true);
  });

  it('sites: OvrC link, UniFi health off without a key and read-only with one; manual equipment', async () => {
    const { mike, jules } = await people();
    const { customer } = await job();
    expect((await jules.post('/api/service/sites').send({ customerId: customer.id, name: 'Elm St' })).status).toBe(403);
    let res = await mike.post('/api/service/sites').send({ customerId: customer.id, name: 'Elm St', ovrcUrl: 'https://www.ovrc.com/#/locations/123', unifiHostId: 'host-1' });
    expect(res.status).toBe(201);
    const site = res.body;
    expect((await mike.post('/api/service/sites').send({ customerId: customer.id, name: 'X', ovrcUrl: 'http://insecure' })).status).toBe(400);
    res = await jules.get(`/api/service/sites/${site.id}`);
    expect(res.body.unifi.state).toBe('needs_keys');
    process.env.UNIFI_SITE_MANAGER_API_KEY = 'test-key-not-real';
    resetEnvCache();
    const seen: Array<{ url: string; method: string }> = [];
    setUnifiFetch(async (u, init) => {
      seen.push({ url: u, method: init?.method ?? 'GET' });
      return Response.json({ data: [{ hostId: 'host-1', devices: [{ name: 'Dream Machine', model: 'UDM', mac: 'aa:bb:cc:dd:ee:ff', status: 'online' }, { name: 'AP Kitchen', model: 'U6', status: 'offline' }] }] });
    });
    res = await jules.get(`/api/service/sites/${site.id}`);
    expect(res.body.unifi).toMatchObject({ state: 'ok', online: 1, offline: 1 });
    expect(seen.every((s) => s.method === 'GET' && s.url.startsWith('https://api.ui.com/v1/devices'))).toBe(true);
    // The field can add equipment and hide it (never deleted).
    res = await jules.post(`/api/service/sites/${site.id}/equipment`).send({ name: 'Ring doorbell', serial: 'R1' });
    expect(res.status).toBe(201);
    res = await jules.patch(`/api/service/sites/${site.id}/equipment/${res.body.id}`).send({ removed: true });
    expect(res.body.removedAt).toBeTruthy();
    expect((await jules.get(`/api/service/sites/${site.id}`)).body.equipment).toHaveLength(0);
    expect(await db.select().from(siteEquipment)).toHaveLength(1);
  });

  it('plan renewals: a reminder 30 days out goes to Ben; approved plans roll on; declined plans end', async () => {
    const { mike, ben, admin } = await people();
    const { customer } = await job();
    const today = localDate();
    const start = addDays(today, -340);
    const res = await mike.post('/api/service/plans').send({ customerId: customer.id, tier: 'proactive', billingPeriod: 'annual', startDate: start });
    const plan = res.body;
    const handled: string[] = [];
    setPlanRenewalApprovalHandler(async (_db, r) => { handled.push(r.plan.id); return { channel: 'inbox' }; });
    expect(await runPlanRenewals(db, today)).toEqual({ reminded: 1, renewed: 0, ended: 0 });
    expect(await runPlanRenewals(db, today)).toEqual({ reminded: 0, renewed: 0, ended: 0 });
    expect(handled).toEqual([plan.id]);
    expect((await mike.post(`/api/service/plans/${plan.id}/renewal`).send({ decision: 'approve' })).status).toBe(403);
    expect((await ben.post(`/api/service/plans/${plan.id}/renewal`).send({ decision: 'approve' })).body.renewalApproval).toBe('approved');
    const due = plan.renewalDate as string;
    expect(await runPlanRenewals(db, due)).toMatchObject({ renewed: 1 });
    const list = (await ben.get('/api/service/plans')).body.plans;
    expect(list[0]).toMatchObject({ renewalDate: renewalDate(due, 'annual'), renewalApproval: 'none' });
    // The default handler notifies admins; a declined plan ends on its date.
    setPlanRenewalApprovalHandler(null);
    const next = list[0].renewalDate as string;
    expect(await runPlanRenewals(db, addDays(next, -10))).toMatchObject({ reminded: 1 });
    expect((await notesFor(admin.id)).some((n) => n.kind === 'plan_renewal')).toBe(true);
    await ben.post(`/api/service/plans/${plan.id}/renewal`).send({ decision: 'decline' });
    expect(await runPlanRenewals(db, next)).toMatchObject({ ended: 1 });
    expect((await ben.get('/api/service/plans?status=cancelled')).body.plans).toHaveLength(1);
  });

  it('Service is a module: technicians edit, virtual assistants edit, project managers manage; the Today cards respect money', async () => {
    const { jules, ben } = await people();
    const mods = (await jules.get('/api/modules')).body as Array<{ key: string; level: string }>;
    expect(mods.find((m) => m.key === 'service')).toMatchObject({ level: 'edit' });
    const today = (await jules.get('/api/money/today')).body;
    expect(today.invoicesDue).toBeNull();
    expect(today.openTickets).toEqual([]);
    expect((await ben.get('/api/money/today')).body.invoicesDue).toEqual([]);
  });
});

it('limits each Today card to the token scopes even when the token belongs to an admin', async () => {
  const { admin, ben } = await people();
  const limited = await token(ben, admin.id, ['crm:read']);
  const response = await request(app).get('/api/money/today').set('Authorization', 'Bearer ' + limited).expect(200);
  expect(response.body).toEqual({ invoicesDue: null, openTickets: null, plansRenewing: null, openClocks: null });
  const service = await token(ben, admin.id, ['service:read', 'crm:read']);
  const tickets = await request(app).get('/api/money/today').set('Authorization', 'Bearer ' + service).expect(200);
  expect(tickets.body).toEqual({ invoicesDue: null, openTickets: [], plansRenewing: [], openClocks: null });
});
