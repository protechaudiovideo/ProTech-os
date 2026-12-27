// Timeclock feature tests through the ProTech OS API (docs/features/timeclock.md, Feature → test map): time-change
// rules, the approval switch, admin edits, workers, paychecks, Wise quotes (fake Wise), bot tools.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { eq, like } from 'drizzle-orm';
import { notifications } from '@shared/schema';
import { appSettings, clockInRequests, paychecks, projects, ptoRequests, timeEntries, users as workers } from '@shared/schema/timeclock';
import { payrollDateRange } from '@shared/timeclock/payroll-period';
import { resetTimeclockApp } from '../../server/timeclock';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  resetTimeclockApp();
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.WISE_API_TOKEN;
});

async function setup() {
  await createUser({ email: 'admin@example.com', role: 'admin', name: 'Ben Owner' });
  await createUser({ email: 'tech@example.com', role: 'technician', name: 'Terry Tech' });
  await createUser({ email: 'other@example.com', role: 'technician', name: 'Olive Other' });
  const admin = await loggedIn('admin@example.com');
  const tech = await loggedIn('tech@example.com');
  const other = await loggedIn('other@example.com');
  await admin.get('/api/timeclock/admin/users');
  const [techWorker] = await db.select().from(workers).where(eq(workers.email, 'tech@example.com'));
  return { admin, tech, other, techWorker: techWorker! };
}

const entry = (userId: string, start: string, end: string | null, extra: Record<string, unknown> = {}) =>
  ({ userId, locationType: 'warehouse', clockInTime: new Date(start), clockOutTime: end ? new Date(end) : null, ...extra });

// Entry writes return before the audit worker finishes. Wait for its final delivery write
// before resetDb truncates the users and notifications referenced by that worker.
async function expectAuditDelivery(...events: [entryId: string, action: 'created' | 'updated' | 'deleted', source: string][]) {
  await vi.waitFor(async () => {
    const rows = await db.select().from(appSettings).where(like(appSettings.key, 'time-change-audit:%'));
    expect(rows.map(({ value }) => JSON.parse(value).status)).toEqual(events.map(() => 'delivered'));
  }, { timeout: 5_000 });

  const audits = await db.select().from(notifications).where(eq(notifications.kind, 'time-change-audit'));
  for (const [id, action, source] of events) {
    const note = audits.find((n) => n.title === `Time entry ${action}` && n.body?.includes(`Time entry ID: ${id}`));
    expect(note?.body).toContain(`Source: ${source}`);
  }
}

describe('Timeclock features', () => {
  it('TCK-030/031/032/034/035: owner checks, one pending request per entry, and the approval switch', async () => {
    const { admin, tech, other, techWorker } = await setup();
    const [e] = await db.insert(timeEntries).values(entry(techWorker.id, '2026-12-01T14:00:00Z', '2026-12-01T22:00:00Z')).returning();
    // Only the owner may ask to change an entry.
    expect((await other.post('/api/timeclock/clock-in-requests').send({ requestedClockInTime: '2026-12-01T13:30:00Z', locationType: 'warehouse', timeEntryId: e!.id })).status).toBe(403);
    expect((await other.post('/api/timeclock/clock-out-requests').send({ timeEntryId: e!.id, requestedClockOutTime: '2026-12-01T23:00:00Z' })).status).toBe(403);
    expect((await tech.post('/api/timeclock/clock-in-requests').send({ requestedClockInTime: '2026-12-01T13:30:00Z', locationType: 'warehouse', timeEntryId: e!.id })).status).toBe(201);
    expect((await tech.post('/api/timeclock/clock-in-requests').send({ requestedClockInTime: '2026-12-01T13:15:00Z', locationType: 'warehouse', timeEntryId: e!.id })).body.message).toBe('You already have a pending clock-in change request for this entry');
    expect((await tech.post('/api/timeclock/clock-out-requests').send({ timeEntryId: e!.id, requestedClockOutTime: '2026-12-01T23:00:00Z' })).status).toBe(201);
    expect((await tech.post('/api/timeclock/clock-out-requests').send({ timeEntryId: e!.id, requestedClockOutTime: '2026-12-01T23:30:00Z' })).body.message).toBe('You already have a pending clock-out change request for this entry');
    expect((await tech.get('/api/timeclock/clock-in-requests/pending')).body).toHaveLength(1);
    expect((await tech.get('/api/timeclock/clock-out-requests/pending')).body).toHaveLength(1);
    expect((await admin.get('/api/timeclock/admin/clock-in-requests')).body).toHaveLength(1);

    // Switch off: technician changes apply at once, approved by "auto", and managers hear "(auto-applied)".
    expect((await tech.put('/api/timeclock/admin/settings/require-approval').send({ requireApproval: false })).status).toBe(403);
    expect((await admin.put('/api/timeclock/admin/settings/require-approval').send({ requireApproval: false })).body).toEqual({ requireApproval: false });
    const auto = await tech.post('/api/timeclock/clock-in-requests').send({ requestedClockInTime: '2026-12-02T14:00:00Z', locationType: 'remote' });
    expect(auto.body).toMatchObject({ status: 'approved' });
    expect(auto.body.entry.clockOutTime).toBeNull();
    const notes = await db.select().from(notifications);
    expect(notes.some((n) => n.title === 'Terry Tech clocked in late (auto-applied)')).toBe(true);
    // Admins' own requests always apply at once.
    await admin.put('/api/timeclock/admin/settings/require-approval').send({ requireApproval: true });
    const adminReq = await admin.post('/api/timeclock/clock-in-requests').send({ requestedClockInTime: '2026-12-02T13:00:00Z', requestedClockOutTime: '2026-12-02T15:00:00Z', locationType: 'warehouse' });
    expect(adminReq.body.status).toBe('approved');
    expect(adminReq.body.entry.isManual).toBe(true);
    await expectAuditDelivery(
      [auto.body.entry.id, 'created', 'autoapproved_clock_in_request'],
      [adminReq.body.entry.id, 'created', 'autoapproved_clock_in_request'],
    );
  });

  it('TCK-057/058/060: admin and project-manager edits follow the app rules; only admins delete', async () => {
    const { admin, tech, techWorker } = await setup();
    const [e] = await db.insert(timeEntries).values(entry(techWorker.id, '2026-12-01T14:00:00Z', '2026-12-01T22:00:00Z')).returning();
    const put = (body: object) => admin.put(`/api/timeclock/admin/time-entries/${e!.id}`).send(body);
    expect((await put({ clockOutTime: '2026-12-01T13:00:00.000Z' })).body.message).toBe('Clock-out time must be after clock-in time');
    expect((await put({ breakMinutes: 600 })).body.message).toBe('Break time cannot exceed the entry duration');
    expect((await put({ locationType: 'on-site' })).body.message).toBe('Project is required for this location type');
    expect((await put({ userId: 'x' })).status).toBe(400); // unknown fields refused
    const saved = await put({ breakMinutes: 30, notes: 'Lunch', clockOutTime: null });
    expect(saved.body).toMatchObject({ breakMinutes: 30, notes: 'Lunch', clockOutTime: null });
    expect((await tech.put(`/api/timeclock/admin/time-entries/${e!.id}`).send({ notes: 'mine' })).status).toBe(403);
    expect((await tech.get('/api/timeclock/time-adjustment/users')).status).toBe(403);
    const list = (await admin.get('/api/timeclock/time-adjustment/users')).body as Array<Record<string, unknown>>;
    expect(Object.keys(list[0]!).sort()).toEqual(['displayName', 'driveTimeAllowance', 'employmentType', 'id', 'isActive', 'role', 'username']);
    expect((await admin.delete(`/api/timeclock/time-entries/${e!.id}`)).status).toBe(200);
    await expectAuditDelivery([e!.id, 'updated', 'admin_time_entry_edit'], [e!.id, 'deleted', 'user_delete']);
  });

  it('keeps historical jobs on corrections but rejects new time against unlinked or invented projects', async () => {
    const { admin, tech, techWorker } = await setup();
    const [old, unlinked] = await db.insert(projects).values([
      { name: 'Past job', status: 'archived' }, { name: 'Unverified job', status: 'active' },
    ]).returning();
    const [past] = await db.insert(timeEntries).values(entry(
      techWorker.id, '2026-12-01T14:00:00Z', '2026-12-01T22:00:00Z', { locationType: 'on-site', projectId: old!.id },
    )).returning();
    const edit = (body: object) => admin.put(`/api/timeclock/admin/time-entries/${past!.id}`).send(body);
    for (const projectId of [unlinked!.id, 'invented-project']) {
      expect((await tech.post('/api/timeclock/clock-in-requests').send({
        requestedClockInTime: '2026-12-02T14:00:00Z', locationType: 'consultation', projectId,
      })).status).toBe(400);
      expect((await admin.post('/api/timeclock/time-entries/manual').send({
        date: '2026-12-02', startTime: '09:00', endTime: '10:00', locationType: 'service-call', projectId, userId: techWorker.id,
      })).status).toBe(400);
      expect((await edit({ projectId })).status).toBe(400);
    }
    expect(await db.select().from(clockInRequests)).toHaveLength(0);
    expect(await db.select().from(timeEntries)).toEqual([past]);
    const correction = await edit({ notes: 'Adjusted notes' });
    expect(correction.status).toBe(200);
    expect(correction.body).toMatchObject({ projectId: old!.id, notes: 'Adjusted notes' });
    await expectAuditDelivery([past!.id, 'updated', 'admin_time_entry_edit']);
  });

  it('TCK-074/083 (A-TCK-12): archived workers keep their names in project hours and cannot get new time', async () => {
    const { admin, techWorker } = await setup();
    const project = (await admin.post('/api/timeclock/projects').send({ name: 'Smith', clientName: 'Smith' })).body;
    await db.insert(timeEntries).values(entry(techWorker.id, '2026-12-01T14:00:00Z', '2026-12-01T22:00:00Z', { locationType: 'on-site', projectId: project.id }));
    expect((await admin.delete(`/api/timeclock/admin/users/${techWorker.id}`)).body.message).toBe('User deactivated');
    const hours = await admin.get(`/api/timeclock/projects/${project.id}/time-entries`);
    expect(hours.body.entries[0].user.displayName).toBe('Terry Tech');
    expect((await admin.post('/api/timeclock/time-entries/manual').send({ date: '2026-12-02', startTime: '09:00', endTime: '10:00', locationType: 'warehouse', userId: techWorker.id })).body.message).toBe('Worker is archived. Reactivate before adding time.');
    expect((await admin.post(`/api/timeclock/admin/users/${techWorker.id}/reactivate`)).body.message).toBe('User reactivated');
  });

  it('applies linked account deactivation to active rosters while preserving worker, timesheet and ledger history', async () => {
    const { admin, techWorker } = await setup();
    const userId = techWorker.id;
    const account = `/api/admin/users/${techWorker.coreUserId}`;
    const [past] = await db.insert(timeEntries).values(entry(userId, '2026-09-03T14:00:00Z', '2026-09-03T22:00:00Z')).returning();
    const [check] = await db.insert(paychecks).values({
      userId, periodStart: past!.clockInTime, periodEnd: past!.clockOutTime!, totalMinutes: 480,
      totalPay: 160, hourlyRate: 20, createdBy: 'original',
    }).returning();
    const [unlinked] = await db.insert(workers).values({
      username: 'unlinked', firstName: 'Unlinked', lastName: 'Worker', role: 'technician',
    }).returning();
    const bot = await createUser({ email: 'roster@example.com', role: 'admin' });
    const token = (await admin.post('/api/admin/tokens').send({ name: 'Roster test', userId: bot.id, scopes: ['timeclock:read'] })).body.token;
    const list = async (body: object = {}) => (await request(app).post('/api/agent/tools/timeclock_list_users')
      .set('Authorization', `Bearer ${token}`).send(body).expect(200)).body.result;
    const roster = async () => (await admin.get('/api/timeclock/admin/users').expect(200)).body;
    const employee = expect.objectContaining({ userId });
    await admin.patch(account).send({ isActive: false }).expect(200);
    const inactive = expect.objectContaining({ id: userId, isActive: false, coreInactive: true });
    expect(await roster()).toContainEqual(inactive);
    expect((await admin.get('/api/timeclock/time-adjustment/users').expect(200)).body)
      .toContainEqual(expect.objectContaining({ id: userId, isActive: false }));
    const active = await list();
    expect(active).not.toContainEqual(expect.objectContaining({ id: userId }));
    expect(active).toContainEqual(expect.objectContaining({ id: unlinked!.id, isActive: true }));
    expect(await list({ includeInactive: true })).toContainEqual(inactive);
    expect((await admin.get('/api/timeclock/admin/pay-settings').expect(200)).body.employees).not.toContainEqual(employee);
    const dashboard = (await admin.get('/api/timeclock/admin/pay-runs').expect(200)).body;
    expect(dashboard.runs).not.toContainEqual(employee);
    expect(dashboard.ledger).toContainEqual(expect.objectContaining({ id: check!.id, name: 'Terry Tech', archived: true }));
    expect((await admin.get('/api/timeclock/admin/time-entries').expect(200)).body[0].user.displayName).toBe('Terry Tech');
    expect(await db.select().from(workers).where(eq(workers.id, userId))).toEqual([techWorker]);
    expect(await db.select().from(timeEntries)).toEqual([past]);
    expect(await db.select().from(paychecks)).toEqual([check]);

    await admin.patch(account).send({ isActive: true }).expect(200);
    expect(await list()).toContainEqual(expect.objectContaining({ id: userId, isActive: true }));
    await admin.delete(`/api/timeclock/admin/users/${userId}`).expect(200);
    await admin.patch(account).send({ isActive: false }).expect(200);
    await admin.patch(account).send({ isActive: true }).expect(200);
    expect(await roster()).toContainEqual(expect.objectContaining({ id: userId, isActive: false, coreInactive: false }));
    expect(await list()).not.toContainEqual(expect.objectContaining({ id: userId }));
  });

  it('keeps archived leave and time history readable while blocking new time and leave through the API and MCP', async () => {
    const { admin, tech, techWorker } = await setup();
    const userId = techWorker.id;
    const bot = await createUser({ email: 'bot@example.com', role: 'admin' });
    const token = (await admin.post('/api/admin/tokens').send({ name: 'Archive test', userId: bot.id, scopes: ['timeclock:write'] })).body.token;
    const call = (name: string, body: object) => request(app).post(`/api/agent/tools/timeclock_${name}`).set('Authorization', `Bearer ${token}`).send(body);
    const roster = (await admin.get('/api/timeclock/admin/users')).body;
    const botWorker = roster.find((u: { coreUserId: string }) => u.coreUserId === bot.id);
    const allowance = { userId, year: 2026, hours: 40, leaveType: 'pto' };
    await admin.put('/api/timeclock/pto/allowances').send(allowance).expect(200);
    const [pending, approved] = await db.insert(ptoRequests).values([
      { userId, date: '2026-09-01', minutes: 480 }, { userId, date: '2026-09-02', minutes: 480, status: 'approved' },
    ]).returning();
    const [past] = await db.insert(timeEntries).values(entry(userId, '2026-09-03T14:00:00Z', '2026-09-03T22:00:00Z')).returning();
    const queued = await tech.post('/api/timeclock/clock-in-requests').send({ requestedClockInTime: '2026-09-04T14:00:00Z', locationType: 'warehouse' }).expect(201);
    await admin.delete(`/api/timeclock/admin/users/${userId}`).expect(200);
    await tech.post('/api/timeclock/time-entries/clock-in').send({ locationType: 'warehouse' }).expect(401);
    expect((await admin.get('/api/timeclock/admin/clock-in-requests').expect(200)).body).toEqual([]);
    await admin.post(`/api/timeclock/admin/clock-in-requests/${queued.body.id}/approve`).expect(403);
    await admin.put('/api/timeclock/pto/allowances').send({ ...allowance, hours: 80, alsoSetNextYear: true }).expect(409);
    await admin.post('/api/timeclock/leave').send({ userId, date: '2026-09-05', leaveType: 'pto', hours: 8 }).expect(409);
    await admin.patch(`/api/timeclock/pto/${pending.id}`).send({ status: 'approved' }).expect(409);
    await admin.patch(`/api/timeclock/pto/${approved.id}`).send({ status: 'cancelled' }).expect(409);
    await call('set_leave_allowance', { ...allowance, hours: 80, reason: 'Change allowance', idempotencyKey: 'archive-01' }).expect(409);
    const history = (await call('list_leave', { userId, year: 2026 }).expect(200)).body.result;
    expect(history.balances[0]).toMatchObject({ userId, allowedMinutes: 2400, pendingMinutes: 480, approvedMinutes: 480 });
    expect(history.requests).toHaveLength(2);
    expect(await db.select().from(timeEntries)).toEqual([past]);
    expect((await admin.get('/api/timeclock/admin/time-entries')).body[0].user.displayName).toBe('Terry Tech');
    await admin.delete(`/api/timeclock/admin/users/${botWorker.id}`).expect(200);
    await call('list_leave', { userId, year: 2026 }).expect(403);
    await call('reactivate_user', { userId: botWorker.id, reason: 'Self reactivation', idempotencyKey: 'archive-02' }).expect(403);
    await admin.post(`/api/timeclock/admin/users/${userId}/reactivate`).expect(200);
    await admin.put('/api/timeclock/pto/allowances').send({ ...allowance, hours: 80 }).expect(200);
  });

  it('TCK-120/121/124/125/126: legacy paycheck history and calculations stay readable while manual writes are retired', async () => {
    const { admin, techWorker } = await setup();
    // Sun 25 Oct – Sat 7 Nov 2026: five 9-hour warehouse days in week 1 = 45 h → 5 h overtime.
    const days = ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30'];
    await db.insert(timeEntries).values(days.map((d) => entry(techWorker.id, `${d}T13:00:00Z`, `${d}T22:00:00Z`)));
    const calc = await admin.get(`/api/timeclock/admin/paychecks/calculate?userId=${techWorker.id}&periodStart=2026-10-25&periodEnd=2026-11-07`);
    expect(calc.status, JSON.stringify(calc.body)).toBe(200);
    expect(calc.body).toMatchObject({ totalMinutes: 2400, overtimeMinutes: 300, entryCount: 5 });
    const root = '/api/timeclock/admin/paychecks';
    await admin.post(root).send({
      userId: techWorker.id, periodStart: '2026-10-25', periodEnd: '2026-11-07', hourlyRate: 20, totalMinutes: 0, totalPay: 0,
    }).expect(409);
    const { start, end } = payrollDateRange('2026-10-25', '2026-11-07');
    const [legacy] = await db.insert(paychecks).values({
      userId: techWorker.id, createdBy: 'system', periodStart: start, periodEnd: end, autoGenerated: true,
      hourlyRate: 20, totalMinutes: 2400, overtimeMinutes: 300, totalPay: 950,
    }).returning();
    const history = await admin.get(root).expect(200);
    expect(history.body).toMatchObject([{ id: legacy.id, totalMinutes: 2400, overtimeMinutes: 300, totalPay: 950 }]);
    const path = `${root}/${legacy.id}`;
    await admin.get(`${path}/recalculate-preview`).expect(409);
    await admin.post(`${path}/recalculate`).send({ expectedSnapshot: 'a'.repeat(64) }).expect(409);
    await admin.patch(path).send({ overtimeMinutes: 60, hourlyRate: 25 }).expect(409);
    await admin.delete(path).expect(409);
    expect(await db.select().from(paychecks)).toEqual([legacy]);
  });

  it('TCK-140/141/142: Wise status, saved recipients and quotes through a fake Wise; never a transfer', async () => {
    const { admin, techWorker } = await setup();
    process.env.WISE_API_TOKEN = 'test-only-fake';
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/v2/profiles')) return new Response(JSON.stringify([{ id: 7, type: 'PERSONAL' }, { id: 9, type: 'BUSINESS' }]));
      if (url.includes('/v1/accounts?profile=9')) return new Response(JSON.stringify([{ id: 55, accountHolderName: 'Terry Tech', currency: 'USD', type: 'aba', active: true, details: { accountNumber: 'secret' } }]));
      if (url.endsWith('/v3/profiles/9/quotes')) return new Response(JSON.stringify({ rate: 1, sourceCurrency: 'USD', targetCurrency: 'USD', paymentOptions: [{ payIn: 'BANK_TRANSFER', fee: { total: 2.5 }, targetAmount: 497.5 }, { payIn: 'BALANCE', fee: { total: 1.25 }, targetAmount: 498.75 }] }));
      throw new Error(`unexpected ${url}`);
    });
    expect((await admin.get('/api/timeclock/admin/wise/status')).body).toEqual({ configured: true, profile: { id: 9, type: 'BUSINESS' } });
    const saved = await admin.get('/api/timeclock/admin/wise/saved-recipients');
    expect(saved.body).toEqual([{ id: 55, name: 'Terry Tech', currency: 'USD', type: 'aba' }]);
    const linked = await admin.post('/api/timeclock/admin/wise/link-recipient').send({ userId: techWorker.id, recipientId: 55 });
    expect(linked.body).toMatchObject({ wiseRecipientId: 55, name: 'Terry Tech' });
    expect(linked.body.accountDetails).toBeUndefined();
    const quote = await admin.post('/api/timeclock/admin/wise/quote').send({ sourceAmount: 500, sourceCurrency: 'USD', targetCurrency: 'USD' });
    expect(quote.body).toMatchObject({ fee: 1.25, targetAmount: 498.75 }); // balance before bank transfer
    expect(calls.every((c) => !/transfers/.test(c))).toBe(true);
  });

  it('uses the existing audited entry workflow to explicitly classify a work block and preserve the original text', async () => {
    const { admin, techWorker } = await setup();
    const call = (name: string, body: object) => admin.post('/api/agent/tools/timeclock_' + name).send(body);
    const base = { userId: techWorker.id, clockInTime: '2026-11-30T10:00:00Z', clockOutTime: '2026-11-30T11:00:00Z',
      reason: 'Test classification', idempotencyKey: 'create-001', locationType: 'remote', notes: 'Existing note' };
    await call('create_time_entry', { ...base, workType: 'invalid' }).expect(400);
    const { id } = (await call('create_time_entry', { ...base, workType: 'programming' }).expect(200)).body.result;
    const snap = (await call('get_time_entry_snapshot', { id }).expect(200)).body.result;
    expect(snap.workType).toBe('programming');
    const patch = { id, expectedSnapshot: snap.expectedSnapshot, reason: 'Correct work', workType: 'training', idempotencyKey: 'change-001' };
    await call('update_time_entry', patch).expect(200);
    await call('update_time_entry', { ...patch, idempotencyKey: 'change-002' }).expect(400);
    const current = (await call('get_time_entry_snapshot', { id }).expect(200)).body.result;
    expect(current.entry.notes).toBe('[training] Existing note');
    expect(current.entry.clockOutTime).toBe(new Date(base.clockOutTime).toISOString());
    await call('update_time_entry', { ...patch, workType:null, expectedSnapshot: current.expectedSnapshot, idempotencyKey: 'change-003' }).expect(200);
    expect((await call('get_time_entry_snapshot', { id })).body.result.entry.notes).toBe('Existing note');
  });

  it('TCK-174/175/176: bot edits are compare-and-swap, deletes need a preview token, approvals are claimed', async () => {
    const { admin, tech, techWorker } = await setup();
    const bot = await createUser({ email: 'grok@example.com', role: 'admin', name: 'GrokBot' });
    const token = (await admin.post('/api/admin/tokens').send({ name: 'GrokBot', userId: bot.id, scopes: ['timeclock:write'] })).body.token as string;
    const call = (name: string, body: object) => request(app).post(`/api/agent/tools/timeclock_${name}`).set('Authorization', `Bearer ${token}`).send(body);
    const [e] = await db.insert(timeEntries).values(entry(techWorker.id, '2026-11-30T14:00:00Z', '2026-11-30T22:00:00Z')).returning();
    const snap = (await call('get_time_entry_snapshot', { id: e!.id })).body.result;
    expect(snap.entry.clockInTime).toBe('2026-11-30T14:00:00.000Z');
    const updated = await call('update_time_entry', { id: e!.id, expectedSnapshot: snap.expectedSnapshot, notes: 'Bot fix', reason: 'Fix note', idempotencyKey: 'upd-0001' });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    const stale = await call('update_time_entry', { id: e!.id, expectedSnapshot: snap.expectedSnapshot, notes: 'Again', reason: 'Fix note', idempotencyKey: 'upd-0002' });
    expect(stale.body.message ?? stale.text).toMatch(/changed since it was read/);
    const overlap = await call('create_time_entry', { userId: techWorker.id, clockInTime: '2026-11-30T15:00:00Z', clockOutTime: '2026-11-30T16:00:00Z', locationType: 'warehouse', reason: 'Add', idempotencyKey: 'add-00001' });
    expect(overlap.body.message ?? overlap.text).toMatch(/overlaps existing entry/);
    const preview = (await call('preview_delete_time_entry', { id: e!.id })).body.result;
    expect(preview.confirmationToken.length).toBeGreaterThan(20);
    expect((await call('delete_time_entry', { id: e!.id, confirmationToken: `${preview.confirmationToken}x`, reason: 'Remove', idempotencyKey: 'del-00001' })).status).not.toBe(200);
    expect((await call('delete_time_entry', { id: e!.id, confirmationToken: preview.confirmationToken, reason: 'Remove', idempotencyKey: 'del-00002' })).body.result.deleted).toBe(true);

    const req = await tech.post('/api/timeclock/clock-in-requests').send({ requestedClockInTime: '2026-12-03T14:00:00Z', locationType: 'remote' });
    const approved = await call('approve_clock_in_request', { requestId: req.body.id, reason: 'Looks right', idempotencyKey: 'apr-00001' });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect((await call('approve_clock_in_request', { requestId: req.body.id, reason: 'Again', idempotencyKey: 'apr-00002' })).status).not.toBe(200);
    const review = (await call('review_weekly_inconsistencies', { weekStart: '2026-11-30T12:00:00Z' })).body.result;
    expect(review.timezone).toBe('America/New_York');
    expect(review.findings.some((f: { code: string }) => f.code === 'open_shift')).toBe(true);
    await expectAuditDelivery(
      [e!.id, 'updated', 'mcp'],
      [e!.id, 'deleted', 'mcp'],
      [approved.body.result.entry.id, 'created', 'mcp_approved_clock_in_request'],
    );
  });
});
