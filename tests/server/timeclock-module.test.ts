// Timeclock (the Replit "Timeclock Pro" app) inside ProTech OS: sign-in and roles (Q12), clocking in with GPS,
// time-change requests and their audit fixes, notifications instead of Slack (D-16), the jobs that replace the
// app's timers, the one overtime rule (D-12), Wise never sending (Q4) and the tools on the one MCP endpoint.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { customers, notifications, projects as jobs, properties } from '@shared/schema';
import { appSettings, clockInRequests, paychecks, projects, timeEntries, users as workers, wiseRecipients } from '@shared/schema/timeclock';
import { jobLabor } from '../../server/money/labor';
import { resetTimeclockApp } from '../../server/timeclock';
import { checkWeeklyOvertime, runCalendarDigest, runReminderTick } from '../../server/timeclock/jobs';
import { reminderActionToken } from '../../server/timeclock/signing';
import { drainTimeChangeAudits } from '../../server/timeclock/time-change-audit';
import { listJobs, runJob } from '../../server/platform/jobs';
import { runs } from '../../server/timeclock/pay-run-store';
import { easternParts, payrollDateRange } from '@shared/timeclock/payroll-period';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  resetTimeclockApp();
});
afterEach(() => vi.restoreAllMocks());

async function worker(email: string) {
  const [w] = await db.select().from(workers).where(eq(workers.email, email));
  return w!;
}

async function acceptedProject() {
  const [client] = await db.insert(customers).values({ displayName: 'Smith', isActive: true }).returning();
  const [site] = await db.insert(properties).values({
    customerId: client!.id, address1: '12 Oak St', city: 'Bryn Mawr', state: 'PA', postalCode: '19010', isBilling: false,
  }).returning();
  const [job] = await db.insert(jobs).values({
    customerId: client!.id, propertyId: site!.id, name: 'Smith', status: 'active', dtoolsStage: 'Deposit Paid',
  }).returning();
  const [project] = await db.insert(projects).values({
    coreProjectId: job!.id, name: 'Smith', clientName: client!.displayName, address: '12 Oak St, Bryn Mawr, PA 19010',
  }).returning();
  return project!;
}

async function notesFor(email: string) {
  const [u] = await db.execute<{ id: string }>(`select id from core.users where email = '${email}'` as never).then((r) => (r as unknown as { rows: Array<{ id: string }> }).rows);
  return db.select().from(notifications).where(eq(notifications.userId, u!.id));
}

describe('Timeclock module', () => {
  it('maps ProTech OS levels onto the app roles and links workers by email (Q12, D-07)', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin', name: 'Ben Owner' });
    await createUser({ email: 'pm@example.com', role: 'project_manager', name: 'Pat Manager' });
    await createUser({ email: 'tech@example.com', role: 'technician', name: 'Terry Tech' });
    await createUser({ email: 'va@example.com', role: 'virtual_assistant', name: 'Val Assistant' });
    // A worker copied from the Replit app (different case) is linked on first use, not duplicated.
    await db.insert(workers).values({ username: 'terry', email: 'Tech@Example.com', firstName: 'Terry', lastName: 'Tech', displayName: 'Terry T', role: 'technician', hourlyRate: 30 });

    expect((await request(app).get('/api/timeclock/auth/me')).status).toBe(401);
    const tech = await loggedIn('tech@example.com');
    const me = await tech.get('/api/timeclock/auth/me');
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ username: 'terry', role: 'technician', hourlyRate: 30 });
    expect(me.body.password).toBeUndefined();
    expect((await db.select().from(workers)).length).toBe(1);

    // Project Managers have Timeclock edit (D-34): the app's project_manager role, everyone's time but no payroll.
    const pm = await loggedIn('pm@example.com');
    expect((await pm.get('/api/timeclock/auth/me')).body.role).toBe('project_manager');
    expect((await pm.get('/api/timeclock/admin/time-entries')).status).toBe(200);
    expect((await pm.get('/api/timeclock/admin/paychecks')).status).toBe(403);
    expect((await (await loggedIn('va@example.com')).get('/api/timeclock/auth/me')).body.role).toBe('technician'); // edit
    expect((await (await loggedIn('admin@example.com')).get('/api/timeclock/auth/me')).body.role).toBe('admin');

    // The app's sign-up and login are gone (D-07).
    expect((await tech.post('/api/timeclock/auth/signup').send({ email: 'x@protechaudiovideo.com' })).status).toBe(404);
    expect((await tech.post('/api/timeclock/auth/login').send({})).status).toBe(404);
    // Technician-only pages stay closed on the server.
    expect((await tech.get('/api/timeclock/admin/users')).status).toBe(403);
    expect((await tech.get('/api/timeclock/admin/time-entries')).status).toBe(403);
    expect((await tech.get('/api/timeclock/admin/paychecks')).status).toBe(403);

    // A Timeclock "manager" (remote-only) or "project_manager" role set on the worker applies at edit level.
    await db.update(workers).set({ role: 'project_manager' }).where(eq(workers.username, 'terry'));
    expect((await tech.get('/api/timeclock/auth/me')).body.role).toBe('project_manager');
    expect((await tech.get('/api/timeclock/admin/time-entries')).status).toBe(200);
    expect((await tech.get('/api/timeclock/admin/paychecks')).status).toBe(403);
    // An archived worker cannot use Timeclock.
    await db.update(workers).set({ isActive: false }).where(eq(workers.username, 'terry'));
    expect((await tech.get('/api/timeclock/auth/me')).status).toBe(401);
  });

  it('view level only reads; no level is refused', async () => {
    const admin = await createUser({ email: 'admin@example.com', role: 'admin' });
    void admin;
    const a = await loggedIn('admin@example.com');
    const roles = (await a.get('/api/admin/roles')).body as Array<{ id: string; key: string }>;
    const tech = roles.find((r) => r.key === 'technician')!;
    expect((await a.put(`/api/admin/roles/${tech.id}/permissions`).send({ timeclock: 'view' })).status).toBe(200);
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const t = await loggedIn('tech@example.com');
    expect((await t.get('/api/timeclock/time-entries/active')).status).toBe(200);
    expect((await t.post('/api/timeclock/time-entries/clock-in').send({ locationType: 'remote' })).status).toBe(403);
    await a.put(`/api/admin/roles/${tech.id}/permissions`).send({ timeclock: 'none' });
    expect((await t.get('/api/timeclock/time-entries/active')).status).toBe(403);
  });

  it('links a remote block without copying the customer address and retains its explicit tag', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const tech = await loggedIn('tech@example.com');
    const project = await acceptedProject();
    const path = '/api/timeclock/time-entries/';
    await tech.post(path+'clock-in').send({ locationType: 'remote', projectId: 'unknown' }).expect(400);
    await tech.post(path+'clock-in').send({ locationType: 'drive', projectId: project.id }).expect(400);
    const block = await tech.post(path+'clock-in').send({ locationType: 'remote', projectId: project.id, notes:'[programming]' }).expect(201);
    expect(block.body).toMatchObject({ projectId: project.id, address: null, locationType: 'remote' });
    const change = await tech.post(path+'switch').send({
      currentEntryId: block.body.id, locationType: 'remote', projectId: project.id, notes: '[training]',
      previousNotes: 'Driver update',
    }).expect(200);
    expect(change.body.previousEntry.notes).toBe('[programming]\nDriver update');
    expect(change.body.entry.clockInTime).toBe(change.body.previousEntry.clockOutTime);
    const done = await tech.post(path+'clock-out').send({ notes: 'Hand-off' }).expect(200);
    expect(done.body.notes).toBe('[training] Hand-off');
    await tech.post(path+'clock-in').send({ locationType: 'remote' }).expect(201);
  });

  it('clocks in with GPS and a project, switches, breaks and clocks out; managers get the clock events', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await createUser({ email: 'tech@example.com', role: 'technician', name: 'Terry Tech' });
    const tech = await loggedIn('tech@example.com');
    const project = await acceptedProject();

    expect((await tech.post('/api/timeclock/time-entries/clock-in').send({ locationType: 'on-site' })).body.message).toBe('Project is required for this location type');
    expect((await tech.post('/api/timeclock/time-entries/clock-in').send({ locationType: 'remote', latitude: 40 })).status).toBe(400);
    const clockIn = await tech.post('/api/timeclock/time-entries/clock-in').send({ locationType: 'on-site', projectId: project.id, latitude: 40.02, longitude: -75.3, address: '12 Oak St, Bryn Mawr, PA 19010' });
    expect(clockIn.status).toBe(201);
    expect(clockIn.body).toMatchObject({ projectId: project.id, latitude: 40.02, longitude: -75.3, address: '12 Oak St, Bryn Mawr, PA 19010' });
    expect((await tech.post('/api/timeclock/time-entries/clock-in').send({ locationType: 'remote' })).body.message).toBe('Already clocked in');
    expect((await tech.post('/api/timeclock/time-entries/start-break')).status).toBe(200);
    expect((await tech.post('/api/timeclock/time-entries/start-break')).body.message).toBe('Already on break');
    const switched = await tech.post('/api/timeclock/time-entries/switch').send({ currentEntryId: clockIn.body.id, locationType: 'drive', previousNotes: 'done' });
    expect(switched.status).toBe(200);
    expect(switched.body.previousEntry.notes).toBe('done');
    expect((await tech.post('/api/timeclock/time-entries/switch').send({ currentEntryId: clockIn.body.id, locationType: 'warehouse' })).status).toBe(409);
    const out = await tech.post('/api/timeclock/time-entries/clock-out').send({ notes: 'home' });
    expect(out.status).toBe(200);
    expect(out.body.clockOutTime).toBeTruthy();

    const adminNotes = await notesFor('admin@example.com');
    expect(adminNotes.map((n) => n.title)).toEqual(expect.arrayContaining([expect.stringMatching(/^Terry Tech clocked in at .* - On-Site \(Smith\)$/), expect.stringMatching(/^Terry Tech clocked out at/)]));
    expect(adminNotes.every((n) => n.module === 'timeclock')).toBe(true);
    // The company switch turns clock events off (A-TCK-09).
    const admin = await loggedIn('admin@example.com');
    expect((await admin.put('/api/timeclock/settings/notification-preferences').send({ notifyClockEvents: false })).status).toBe(200);
    const before = (await notesFor('admin@example.com')).length;
    await tech.post('/api/timeclock/time-entries/clock-in').send({ locationType: 'remote' });
    expect((await notesFor('admin@example.com')).length).toBe(before);
  });

  it('time-change requests: validated, claimed once, rejection shared with the technician (A-TCK-06/08/24)', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await createUser({ email: 'tech@example.com', role: 'technician', name: 'Terry Tech' });
    const tech = await loggedIn('tech@example.com');
    const admin = await loggedIn('admin@example.com');
    // Record a Day with the end before the start is refused.
    expect((await tech.post('/api/timeclock/clock-in-requests').send({ requestedClockInTime: '2026-11-02T14:00:00Z', requestedClockOutTime: '2026-11-02T13:00:00Z', locationType: 'warehouse' })).body.message).toBe('Clock-out time must be after clock-in time');
    const day = await tech.post('/api/timeclock/clock-in-requests').send({ requestedClockInTime: '2026-11-02T13:00:00Z', requestedClockOutTime: '2026-11-02T21:00:00Z', breakMinutes: 30, locationType: 'warehouse' });
    expect(day.status).toBe(201);
    expect(day.body.status).toBe('pending');
    const asks = (await notesFor('admin@example.com')).filter((n) => n.title === 'Terry Tech is requesting approval for a late clock-in');
    expect(asks.map((n) => n.url), JSON.stringify(await notesFor('admin@example.com'))).toEqual(['/timeclock/admin/requests']);

    const [first, second] = await Promise.all([
      admin.post(`/api/timeclock/admin/clock-in-requests/${day.body.id}/approve`),
      admin.post(`/api/timeclock/admin/clock-in-requests/${day.body.id}/approve`),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 400]);
    expect((await db.select().from(timeEntries)).length).toBe(1);
    const [entry] = await db.select().from(timeEntries);
    expect(entry!.isManual).toBe(true);

    // A clock-out change before the clock-in is refused (A-TCK-06).
    expect((await tech.post('/api/timeclock/clock-out-requests').send({ timeEntryId: entry!.id, requestedClockOutTime: '2026-11-02T12:00:00Z' })).body.message).toBe('Clock-out time must be after clock-in time');
    const change = await tech.post('/api/timeclock/clock-out-requests').send({ timeEntryId: entry!.id, requestedClockOutTime: '2026-11-02T22:00:00Z' });
    expect(change.status).toBe(201);
    expect((await admin.post(`/api/timeclock/admin/clock-out-requests/${change.body.id}/reject`).send({ reason: 'Left at 5' })).status).toBe(200);
    expect((await admin.post(`/api/timeclock/admin/clock-out-requests/${change.body.id}/reject`).send({ reason: 'again' })).status).toBe(400);
    const techNotes = await notesFor('tech@example.com');
    expect(techNotes.find((n) => n.kind === 'request-rejected')?.title).toMatch(/clock-out time change request .* was rejected: Left at 5/);
    const recent = (await tech.get('/api/timeclock/my-requests/recent')).body;
    expect(recent.clockOut[0]).toMatchObject({ status: 'rejected', rejectionReason: 'Left at 5' });
    expect(recent.clockIn[0]).toMatchObject({ status: 'approved' });

    // Every change is audited and delivered to Timeclock managers instead of #timeclock-changes.
    await drainTimeChangeAudits();
    const audits = (await notesFor('admin@example.com')).filter((n) => n.kind === 'time-change-audit');
    expect(audits.length).toBe(1);
    expect(audits[0]!.title).toBe('Time entry created');
    expect(audits[0]!.body).toMatch(/Source: approved_clock_in_request/);

    // Technicians cannot delete their own entries (A-TCK-05); admins can.
    expect((await tech.delete(`/api/timeclock/time-entries/${entry!.id}`)).status).toBe(403);
    expect((await admin.delete(`/api/timeclock/time-entries/${entry!.id}`)).status).toBe(200);

    // Deletion returns before the audit worker writes its notification. Check delivery before
    // the next test truncates the users and notifications referenced by that write.
    await vi.waitFor(async () => {
      const changes = (await notesFor('admin@example.com')).filter((n) => n.kind === 'time-change-audit');
      expect(changes).toHaveLength(2);
      const deleted = changes.find((n) => n.title === 'Time entry deleted');
      expect(deleted?.body).toContain('Source: user_delete');
      expect(deleted?.body).toContain(`Time entry ID: ${entry!.id}`);
    }, { timeout: 5_000 });
  });

  it('only admins can create or edit projects and projects with historical hours cannot be deleted (A-TCK-01, TCK-073)', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await createUser({ email: 'tech@example.com', role: 'technician' });
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const tech = await loggedIn('tech@example.com');
    const admin = await loggedIn('admin@example.com');
    const pm = await loggedIn('pm@example.com');
    expect((await request(app).get('/api/timeclock/projects')).status).toBe(401);
    const details = { name: 'Jones', clientName: 'Jones', address: '19 Jones Ave' };
    for (const user of [tech, pm]) {
      expect((await user.post('/api/timeclock/projects').send(details)).status).toBe(403);
      expect((await user.get('/api/timeclock/projects/review.csv')).status).toBe(403);
      expect((await user.post('/api/timeclock/projects/sync').send({})).status).toBe(403);
    }
    expect(await db.select().from(projects)).toHaveLength(0);
    const created = await admin.post('/api/timeclock/projects').send(details);
    expect(created.status).toBe(201);
    const p = created.body;
    expect((await admin.post('/api/timeclock/projects').send({ ...details, name: ' JONES ' })).status).toBe(409);
    const linked = await acceptedProject();
    expect((await admin.post('/api/timeclock/projects/sync').send({})).status).toBe(200);
    expect((await admin.get('/api/timeclock/projects/review.csv')).text).toContain('Jones');
    expect((await tech.get('/api/timeclock/projects')).body.map((r: {id:string}) => r.id)).toEqual([linked.id]);
    expect((await admin.post('/api/timeclock/projects').send({ name: 'Override', coreProjectId: linked.coreProjectId })).status).toBe(400);
    await db.insert(timeEntries).values({
      userId: (await worker('tech@example.com')).id, locationType: 'service-call', projectId: p.id,
      clockInTime: new Date('2026-11-02T13:00:00Z'), clockOutTime: new Date('2026-11-02T14:00:00Z'),
    });
    expect((await tech.patch(`/api/timeclock/projects/${p.id}`).send({ status: 'archived' })).status).toBe(403);
    expect((await admin.patch(`/api/timeclock/projects/${p.id}`).send({ status: 'archived', extra: 1 })).status).toBe(400);
    expect((await admin.patch(`/api/timeclock/projects/${p.id}`).send({ status: 'archived' })).body.status).toBe('archived');
    expect((await admin.delete(`/api/timeclock/projects/${p.id}`)).status).toBe(409);
  });

  it('checks report locations separately without changing the original GPS or address', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const tech = await loggedIn('tech@example.com');
    const admin = await loggedIn('admin@example.com');
    const project = await acceptedProject();
    const fix = { latitude: 40.02, longitude: -75.3, address: '19 Oak Street, Bryn Mawr, PA 19010' };
    const start = await tech.post('/api/timeclock/time-entries/clock-in').send({
      locationType: 'on-site', projectId: project.id, ...fix,
    });
    expect(start.body).toMatchObject(fix);
    const query = { locations: '1', weekStart: new Date(Date.now() - 86400000).toISOString(), periodDays: 14 };
    const path = '/api/timeclock/admin/time-entries';
    const provider = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ result: { addressMatches: [{
      matchedAddress: '12 OAK ST, BRYN MAWR, PA, 19010', coordinates: { x: -75.3, y: 40.021 },
    }] } }));
    expect((await tech.get(path).query(query)).status).toBe(403);
    expect((await admin.get(path).query({ locations: '1' })).status).toBe(400);
    expect(provider).not.toHaveBeenCalled();
    const report = await admin.get(path).query(query);
    expect(report.body).toEqual({ [start.body.id]: { address: project.address, status: 'near', detectedAddress: fix.address, distanceMiles: expect.any(Number) } });
    expect((await admin.get(path)).body[0]).toMatchObject(fix);
  });

  it('uses the accepted job address without GPS and ignores technician address overrides', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const tech = await loggedIn('tech@example.com');
    const project = await acceptedProject();
    const start = await tech.post('/api/timeclock/time-entries/clock-in').send({
      locationType: 'on-site', projectId: project.id, address: '123 Invented Road',
    });
    expect(start.status).toBe(201);
    expect(start.body.address).toContain('12 Oak St');
    const end = await tech.post('/api/timeclock/time-entries/clock-out').send({ address: '999 Invented Street' });
    expect(end.status).toBe(200);
    expect(end.body.address).toBe(start.body.address);
  });

  it('rejects unlinked and invented project IDs without opening or replacing a shift', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const tech = await loggedIn('tech@example.com');
    const [legacy] = await db.insert(projects).values({ name: 'Unlinked', status: 'active' }).returning();
    const ids = [legacy!.id, 'invented-project'];
    for (const projectId of ids) {
      expect((await tech.post('/api/timeclock/time-entries/clock-in').send({ locationType: 'on-site', projectId })).status).toBe(400);
    }
    expect(await db.select().from(timeEntries)).toHaveLength(0);
    const start = await tech.post('/api/timeclock/time-entries/clock-in').send({ locationType: 'drive' });
    expect(start.status).toBe(201);
    for (const projectId of ids) {
      expect((await tech.post('/api/timeclock/time-entries/switch').send({
        currentEntryId: start.body.id, locationType: 'service-call', projectId,
      })).status).toBe(400);
    }
    expect(await db.select().from(timeEntries)).toMatchObject([{ id: start.body.id, locationType: 'drive', clockOutTime: null }]);
  });

  it('rechecks job eligibility before approving a pending request for new time', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const tech = await loggedIn('tech@example.com');
    const admin = await loggedIn('admin@example.com');
    const project = await acceptedProject();
    const request = await tech.post('/api/timeclock/clock-in-requests').send({
      requestedClockInTime: '2026-12-02T14:00:00Z', requestedClockOutTime: '2026-12-02T15:00:00Z',
      locationType: 'on-site', projectId: project.id,
    });
    expect(request.body.status).toBe('pending');
    await db.update(jobs).set({ status: 'completed', completedAt: new Date() }).where(eq(jobs.id, project.coreProjectId!));
    expect((await admin.post(`/api/timeclock/admin/clock-in-requests/${request.body.id}/approve`)).status).toBe(400);
    expect(await db.select().from(clockInRequests)).toMatchObject([{ id: request.body.id, status: 'pending' }]);
    expect(await db.select().from(timeEntries)).toHaveLength(0);
  });

  it('workers: employees come from ProTech OS, subcontractors are added here; manual entry in Eastern time', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin', name: 'Ben Owner' });
    await createUser({ email: 'tech@example.com', role: 'technician', name: 'Terry Tech' });
    const admin = await loggedIn('admin@example.com');
    const list = (await admin.get('/api/timeclock/admin/users')).body as Array<{ email: string; role: string }>;
    expect(list.map((u) => u.email).sort()).toEqual(['admin@example.com', 'tech@example.com']);
    expect((await admin.post('/api/timeclock/admin/users').send({ username: 'new', displayName: 'New', password: 'abcdef' })).status).toBe(400);
    const sub = await admin.post('/api/timeclock/admin/users').send({ employmentType: 'subcontractor', displayName: 'Acme Wiring', hourlyRate: 55, vendorCompany: 'Acme' });
    expect(sub.status).toBe(201);
    expect(sub.body).toMatchObject({ employmentType: 'subcontractor', loginEnabled: false, role: null });
    const techWorker = await worker('tech@example.com');
    expect((await admin.patch(`/api/timeclock/admin/users/${techWorker.id}`).send({ password: 'newpass1' })).status).toBe(400);
    expect((await admin.patch(`/api/timeclock/admin/users/${techWorker.id}`).send({ hourlyRate: 31 })).body.hourlyRate).toBe(31);

    // Manual entry: 9:00–17:00 on a winter day is Eastern time whatever the server's zone (A-TCK-11 kept).
    const manual = await admin.post('/api/timeclock/time-entries/manual').send({ date: '2026-12-02', startTime: '09:00', endTime: '17:00', locationType: 'warehouse', userId: sub.body.id, breakMinutes: 0 });
    expect(manual.status).toBe(201);
    expect(new Date(manual.body.clockInTime).toISOString()).toBe('2026-12-02T14:00:00.000Z');
    expect(manual.body.isManual).toBe(true);
    const tech = await loggedIn('tech@example.com');
    expect((await tech.post('/api/timeclock/time-entries/manual').send({ date: '2026-12-02', startTime: '09:00', endTime: '17:00', locationType: 'warehouse' })).status).toBe(403);
  });

  describe('report workers and subcontractor invoice hours', () => {
    const preferences = '/api/timeclock/report-workers';
    const invoice = '/api/timeclock/admin/invoice-hours';
    const preview = invoice + '/preview';

    async function invoiceSetup() {
      await createUser({ email: 'admin@example.com', role: 'admin' });
      const admin = await loggedIn('admin@example.com');
      const project = await acceptedProject();
      const sub = await admin.post('/api/timeclock/admin/users').send({
        employmentType: 'subcontractor', displayName: 'Acme Wiring', hourlyRate: 55,
      }).expect(201);
      const row = { date: '2025-01-08', start: '08:15', minutes: 105, projectId: project.id, source: 'invoice' };
      const input = { userId: sub.body.id as string, reference: 'Acme 104', rows: [row] };
      return { admin, project, input, row };
    }

    it('persists separate admin and project manager reports, rejects inactive choices and limits invoice access to admins', async () => {
      const { admin, input } = await invoiceSetup();
      await createUser({ email: 'pm@example.com', role: 'project_manager' });
      await createUser({ email: 'tech@example.com', role: 'technician' });
      const pm = await loggedIn('pm@example.com');
      const tech = await loggedIn('tech@example.com');
      await tech.get(preferences).expect(403);
      await tech.put(preferences).send({ ids: [] }).expect(403);
      for (const actor of [tech, pm]) {
        await actor.post(preview).send(input).expect(403);
        await actor.post(invoice).send(input).expect(403);
      }
      expect(await db.select().from(timeEntries)).toHaveLength(0);
      await admin.get(preferences).expect(200, { ids: null });
      await admin.put(preferences).send({ ids: [input.userId, input.userId] }).expect(200);
      await pm.get(preferences).expect(200, { ids: null });
      const managerId = (await worker('pm@example.com')).id;
      await pm.put(preferences).send({ ids: [managerId] }).expect(200);
      await admin.get(preferences).expect(200, { ids: [input.userId] });
      await admin.delete(`/api/timeclock/admin/users/${input.userId}`).expect(200);
      await pm.put(preferences).send({ ids: [managerId, input.userId] }).expect(409);
      await pm.get(preferences).expect(200, { ids: [managerId] });
      await admin.put(preferences).send({ ids: [] }).expect(200);
      await admin.get(preferences).expect(200, { ids: [] });
    });

    it('suggests the first starts for Mike and Julian and counts only confirmed minutes on the linked job without GPS or payroll', async () => {
      const { admin, project, input, row } = await invoiceSetup();
      const [mike, julian] = await db.insert(workers).values([
        { username: 'mike', displayName: 'Mike Test', firstName: 'Mike', lastName: 'Test' },
        { username: 'julian', displayName: 'Julian Test', firstName: 'Julian', lastName: 'Test' },
      ]).returning();
      const shift = (userId: string, time: string) => {
        const clockInTime = new Date(row.date + 'T' + time + ':00Z');
        return { userId, clockInTime, clockOutTime: new Date(+clockInTime + 3600000), locationType: 'on-site', projectId: project.id };
      };
      const crew = await db.insert(timeEntries).values([
        shift(mike!.id, '13:00'), shift(julian!.id, '13:30'), shift(mike!.id, '15:00'),
      ]).returning();
      const next = { date: '2025-01-09', minutes: 135, project: 'Smith' };
      const draft = { userId: input.userId, rows: [{ date: row.date, minutes: row.minutes }, next] };
      const suggestions = await admin.post(preview).send(draft).expect(200);
      expect(suggestions.body).toMatchObject([
        { projectId: project.id, start: '08:15', basis: 'Mike Test 08:00 · Julian Test 08:30', conflict: false },
        { projectId: project.id, start: null, conflict: false },
      ]);
      expect(await db.select().from(timeEntries).orderBy(timeEntries.clockInTime)).toEqual(crew);
      expect((await jobLabor(db, project.coreProjectId!)).actualHours).toBe(3);
      await admin.post(invoice).send({ ...input, rows: [
        { ...row, source: 'crew' }, { ...row, ...next, start: '09:00', source: 'adjusted' },
      ] }).expect(200, { count: 2 });
      const entries = await db.select().from(timeEntries).where(eq(timeEntries.userId, input.userId)).orderBy(timeEntries.clockInTime);
      expect(entries).toHaveLength(2);
      for (const entry of entries) {
        expect(entry).toMatchObject({ isManual: true, projectId: project.id, locationType: 'on-site',
          address: project.address, breakMinutes: 0, latitude: null, longitude: null });
        expect(entry.notes).toContain(input.reference);
      }
      expect(entries[0]).toMatchObject({ clockInTime: new Date('2025-01-08T13:15:00Z'), clockOutTime: new Date('2025-01-08T15:00:00Z') });
      expect(entries[0]!.notes).toContain('Estimated from crew');
      expect(entries[1]!.notes).toContain('Estimated by admin');
      const labor = await jobLabor(db, project.coreProjectId!);
      expect(labor.actualHours).toBe(7);
      expect(labor.byWorker).toContainEqual({ name: 'Acme Wiring', hours: 4 });
      expect((await admin.post(preview).send(draft).expect(200)).body).toMatchObject([{ conflict: true }, { conflict: true }]);
      const settings = await db.select().from(appSettings);
      expect(settings.filter(s => s.key.startsWith('time-change-audit:') && s.value.includes('subcontractor_invoice'))).toHaveLength(2);
      expect(await db.select().from(paychecks)).toHaveLength(0);
      expect(await db.select().from(runs)).toHaveLength(0);
    });

    it('requires an active subcontractor, a still-selectable linked project and completed same-day Eastern work', async () => {
      const { admin, project, input, row } = await invoiceSetup();
      const employee = (await worker('admin@example.com')).id;
      const [unlinked] = await db.insert(projects).values({ name: 'Unverified' }).returning();
      for (const path of [preview, invoice]) {
        await admin.post(path).send({ ...input, userId: employee }).expect(409);
        await admin.post(path).send({ ...input, rows: [{ ...row, minutes: 0 }] }).expect(400);
        await admin.post(path).send({ ...input, rows: [{ ...row, date: '2099-01-01' }] }).expect(400);
      }
      for (const bad of [{ projectId: unlinked!.id }, { start: '23:30' }, { date: '2025-03-09', start: '01:30' }]) {
        await admin.post(invoice).send({ ...input, rows: [{ ...row, ...bad }] }).expect(409);
      }
      await admin.post(preview).send(input).expect(200);
      await db.update(jobs).set({ status: 'completed', completedAt: new Date() }).where(eq(jobs.id, project.coreProjectId!));
      await admin.post(invoice).send(input).expect(409);
      await db.update(jobs).set({ status: 'active', completedAt: null }).where(eq(jobs.id, project.coreProjectId!));
      await admin.delete(`/api/timeclock/admin/users/${input.userId}`).expect(200);
      await admin.post(preview).send(input).expect(409);
      await admin.post(invoice).send(input).expect(409);
      expect(await db.select().from(timeEntries)).toHaveLength(0);
    });

    it('rejects overlaps atomically and accepts just one concurrent retry per normalized subcontractor invoice', async () => {
      const { admin, input, row } = await invoiceSetup();
      const otherDay = { ...row, date: '2025-01-07' };
      const overlap = await admin.post(invoice).send({ ...input, rows: [row, { ...row, start: '09:00' }] }).expect(409);
      expect(overlap.body.message).toMatch(/overlap/i);
      const [existing] = await db.insert(timeEntries).values({
        userId: input.userId, locationType: 'warehouse', clockInTime: new Date('2025-01-08T14:00Z'), clockOutTime: new Date('2025-01-08T17:00Z'),
      }).returning();
      const conflict = await admin.post(invoice).send({ ...input, rows: [otherDay, row] }).expect(409);
      expect(conflict.body.message).toContain(row.date);
      expect(await db.select().from(timeEntries)).toEqual([existing]);
      const retry = { ...input, rows: [otherDay] };
      const responses = await Promise.all([admin.post(invoice).send(retry), admin.post(invoice).send(retry)]);
      expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
      const duplicate = await admin.post(invoice).send({
        ...input, reference: '  ACME   104 ', rows: [{ ...row, date: '2025-01-10' }],
      }).expect(409);
      expect(duplicate.body.message).toMatch(/already been imported/i);
      const saved = await db.select().from(timeEntries).orderBy(timeEntries.clockInTime);
      expect(saved).toHaveLength(2);
      expect(saved[0]).toMatchObject({ userId: input.userId, notes: expect.stringContaining('Times on invoice') });
      expect(saved[1]).toEqual(existing);
    });
  });

  it('company settings: drive time allowance sets every employee, reminder times are company-wide (A-TCK-09)', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const admin = await loggedIn('admin@example.com');
    await admin.get('/api/timeclock/admin/users'); // creates both workers
    expect((await admin.get('/api/timeclock/settings/drive-time-allowance')).body.driveTimeAllowance).toBe(45);
    expect((await admin.put('/api/timeclock/settings/drive-time-allowance').send({ driveTimeAllowance: 30 })).status).toBe(200);
    expect((await worker('tech@example.com')).driveTimeAllowance).toBe(30);
    expect((await admin.put('/api/timeclock/settings/reminder-times').send({ clockInReminderTime: '08:30' })).body.clockInReminderTime).toBe('08:30');
    const tech = await loggedIn('tech@example.com');
    expect((await tech.get('/api/timeclock/settings/reminder-times')).body.clockInReminderTime).toBe('08:30');
    expect((await tech.put('/api/timeclock/settings/reminder-times').send({ clockInReminderTime: '07:00' })).status).toBe(403);
  });

  it('reminders: daily, follow-up with in-app snooze / day off by signed POST, drive alert (TCK-150..155, A-TCK-18)', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await createUser({ email: 'tech@example.com', role: 'technician', name: 'Terry Tech' });
    const admin = await loggedIn('admin@example.com');
    await admin.get('/api/timeclock/admin/users');
    const techWorker = await worker('tech@example.com');
    await db.update(workers).set({ followUpReminders: true }).where(eq(workers.id, techWorker.id));

    // Monday 2026-12-07 09:00 Eastern = 14:00 UTC: the daily reminder, once.
    await runReminderTick(new Date('2026-12-07T14:00:30Z'));
    await runReminderTick(new Date('2026-12-07T14:01:30Z'));
    const daily = (await notesFor('tech@example.com')).filter((n) => n.kind === 'daily-clock-in-reminder');
    expect(daily).toHaveLength(1);
    expect(daily[0]!.title).toBe("Good morning! It's 9:00 AM — please remember to clock in for the day.");
    // Saturday: nothing.
    expect(await runReminderTick(new Date('2026-12-05T14:00:30Z'))).toEqual([]);

    // 09:05: the follow-up goes to the technician and the managers, with the reminder page link.
    await runReminderTick(new Date('2026-12-07T14:05:10Z'));
    const follow = (await notesFor('tech@example.com')).find((n) => n.kind === 'follow-up-clock-in')!;
    expect(follow.title).toMatch(/^Reminder: Terry Tech has still not clocked in as of \d+:\d\d [AP]M\. Please clock in or contact your manager\.$/);
    expect(follow.url).toMatch(/^\/timeclock\/reminder\?kind=clock-in&userId=/);
    expect((await notesFor('admin@example.com')).some((n) => n.kind === 'follow-up-clock-in')).toBe(true);

    const tech = await loggedIn('tech@example.com');
    const params = new URL(`http://x${follow.url}`).searchParams;
    // A token for one action does not work for another, and a bad token is refused.
    expect((await tech.post('/api/timeclock/reminder-actions/day-off').send({ userId: techWorker.id, token: params.get('snooze') })).status).toBe(403);
    expect((await tech.post('/api/timeclock/reminder-actions/snooze-clock-in').send({ userId: techWorker.id, token: 'x'.repeat(40) })).status).toBe(403);
    // Tokens made today stop working tomorrow (end of the Eastern day).
    const yesterday = await reminderActionToken('snooze-clock-in', techWorker.id, new Date(Date.now() - 2 * 86_400_000));
    expect((await tech.post('/api/timeclock/reminder-actions/snooze-clock-in').send({ userId: techWorker.id, token: yesterday })).status).toBe(403);
    const today = await reminderActionToken('snooze-clock-in', techWorker.id);
    const snoozed = await tech.post('/api/timeclock/reminder-actions/snooze-clock-in').send({ userId: techWorker.id, token: today });
    expect(snoozed.body.title).toBe('Clock-in reminders snoozed');
    expect((await worker('tech@example.com')).clockInReminderSnoozedUntil).toBeTruthy();
    const dayOff = await tech.post('/api/timeclock/reminder-actions/day-off').send({ userId: techWorker.id, token: await reminderActionToken('day-off', techWorker.id) });
    expect(dayOff.body.title).toBe('Day Off - Reminders Muted');

    // Drive alert: 3+ hours of drive today, once per day; "Clock Out Now" closes the drive through the audited path.
    await db.update(workers).set({ remindersMutedUntil: null }).where(eq(workers.id, techWorker.id));
    const now = new Date();
    await db.insert(timeEntries).values({ userId: techWorker.id, clockInTime: new Date(now.getTime() - 200 * 60_000), clockOutTime: null, locationType: 'drive' });
    await runReminderTick(now);
    await runReminderTick(now);
    const drive = (await notesFor('tech@example.com')).filter((n) => n.kind === 'drive-time-alert');
    if (easternParts(now).weekday % 6 !== 0) { // weekdays (Eastern) only, as in the app
      expect(drive).toHaveLength(1);
      expect(drive[0]!.title).toMatch(/Drive Time Alert: Terry Tech has been clocked in as "Drive"/);
    }
    const clockOut = await tech.post('/api/timeclock/reminder-actions/drive-clock-out').send({ userId: techWorker.id, token: await reminderActionToken('drive-clock-out', techWorker.id) });
    expect(clockOut.body.title).toBe('Clocked Out Successfully');
    const [closed] = await db.select().from(timeEntries).where(eq(timeEntries.userId, techWorker.id));
    expect(closed!.clockOutTime).toBeTruthy();
    expect((await db.select().from(appSettings)).some((r) => r.key.startsWith('time-change-audit:') && r.value.includes('drive_time_alert_clock_out'))).toBe(true);
  });

  it('the 32-hour warning uses Sunday–Saturday weeks after the drive rule and counts the open shift (D-12)', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await createUser({ email: 'tech@example.com', role: 'technician', name: 'Terry Tech' });
    const admin = await loggedIn('admin@example.com');
    await admin.get('/api/timeclock/admin/users');
    const techWorker = await worker('tech@example.com');
    // Sunday 2026-12-06 to Thursday: four 8-hour warehouse days (Mon–Thu) = 32 h; the previous Saturday doesn't count.
    const day = (d: string, h = 8) => ({ userId: techWorker.id, locationType: 'warehouse', clockInTime: new Date(`${d}T13:00:00Z`), clockOutTime: new Date(new Date(`${d}T13:00:00Z`).getTime() + h * 3600_000) });
    await db.insert(timeEntries).values([day('2026-12-05', 10), day('2026-12-07'), day('2026-12-08'), day('2026-12-09')]);
    // Thursday morning, 7 h into an open shift... but 24 + 7 = 31 h: not yet.
    await db.insert(timeEntries).values({ userId: techWorker.id, locationType: 'warehouse', clockInTime: new Date('2026-12-10T13:00:00Z') });
    expect(await checkWeeklyOvertime(new Date('2026-12-10T20:00:00Z'))).toEqual([]);
    // An hour later the open shift takes the week to 32 h: one warning, once.
    expect(await checkWeeklyOvertime(new Date('2026-12-10T21:00:00Z'))).toHaveLength(1);
    expect(await checkWeeklyOvertime(new Date('2026-12-10T22:00:00Z'))).toEqual([]);
    const warning = (await notesFor('admin@example.com')).find((n) => n.kind === 'overtime-watch')!;
    expect(warning.title).toMatch(/Terry Tech has worked 32 hours in billable time this week. Only 8 hours remain before reaching 40 hours/);
  });

  it('paychecks: a legacy hourly rate alone cannot generate new runs or backfill checks, and Wise never sends', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const admin = await loggedIn('admin@example.com');
    await admin.get('/api/timeclock/admin/users');
    const techWorker = await worker('tech@example.com');
    await db.update(workers).set({ hourlyRate: 25 }).where(eq(workers.id, techWorker.id));
    const adminWorker = await worker('admin@example.com');
    const { start, end } = payrollDateRange('2026-10-11', '2026-10-24');
    const [created] = await db.insert(paychecks).values({
      userId: techWorker.id, periodStart: start, periodEnd: end, hourlyRate: 25,
      totalMinutes: 480, totalPay: 200, createdBy: adminWorker.id,
    }).returning();
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await runJob(db, 'timeclock-paychecks')).status).toBe('ok');
    }
    expect(await db.select().from(paychecks)).toEqual([created]);
    expect(await db.select().from(runs)).toEqual([]);

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const send = await admin.post(`/api/timeclock/admin/paychecks/${created.id}/send-wise`);
    expect(send.status).toBe(501);
    expect(send.body.message).toMatch(/not switched on in ProTech OS/);
    expect((await admin.get(`/api/timeclock/admin/paychecks/${created.id}/wise-status`)).body.status).toBe('not_sent');
    expect((await admin.get('/api/timeclock/admin/wise/status')).body.configured).toBe(false);
    await db.insert(wiseRecipients).values({ userId: techWorker.id, name: 'Terry', accountType: 'aba', accountDetails: '{"accountNumber":"123"}' });
    const recipients = (await admin.get('/api/timeclock/admin/wise/recipients')).body;
    expect(recipients[0].accountDetails).toBeUndefined();
    const legacy = await admin.post('/api/timeclock/admin/wise/recipients').send({ userId: techWorker.id, name: 'Terry', accountType: 'aba', accountDetails: { accountNumber: '999' } });
    expect(legacy.status).toBe(200);
    const [stored] = await db.select().from(wiseRecipients).where(eq(wiseRecipients.id, legacy.body.id));
    expect(stored!.accountDetails).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('Google Calendar reports not connected (it is connected in Admin → Integrations, D-44); GPS addresses come through ProTech OS (TCK-013)', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const admin = await loggedIn('admin@example.com');
    expect((await admin.get('/api/timeclock/calendar/status')).body).toMatchObject({ connected: false, message: 'Google Calendar is not connected. An admin connects it in Admin → Integrations.', managedIn: '/admin/integrations?section=google_calendar', canConfigure: true });
    const connect = await admin.get('/api/timeclock/calendar/connect');
    expect(connect.status).toBe(409);
    expect(connect.body.url).toBe('/admin/integrations?section=google_calendar');
    expect((await admin.post('/api/timeclock/calendar/disconnect')).status).toBe(409);
    expect((await admin.post('/api/timeclock/admin/calendar-digest')).body.message).toMatch(/not connected/);
    expect(await runCalendarDigest(new Date('2026-12-07T12:00:00Z'))).toMatch(/not connected/);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ address: { house_number: '12', road: 'Oak Street', town: 'Bryn Mawr', state: 'Pennsylvania', postcode: '19010' } }), { status: 200 }));
    const res = await admin.get('/api/timeclock/geocode/reverse?lat=40.02&lon=-75.31');
    expect(res.body.address.road).toBe('Oak Street');
    expect(String(fetchSpy.mock.calls[0]![0])).toMatch(/^https:\/\/nominatim\.openstreetmap\.org\/reverse\?format=json&lat=40\.02&lon=-75\.31/);
    expect((await admin.get('/api/timeclock/geocode/reverse?lat=200&lon=1')).status).toBe(400);
    expect(res.headers['permissions-policy']).toBe('geolocation=(self)');
  });

  it('runs as ProTech OS jobs with matching crons', async () => {
    const names = listJobs().map((j) => j.name);
    for (const n of ['timeclock-minute', 'timeclock-overtime-watch', 'timeclock-paychecks', 'timeclock-calendar-digest']) expect(names).toContain(n);
    expect((await runJob(db, 'timeclock-minute')).status).toBe('ok');
  });

  it('offers the app’s tools as timeclock_* to bot tokens; dates are ISO, managers only (A-TCK-04, A-TCK-17)', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const bot = await createUser({ email: 'grok@example.com', role: 'admin', name: 'GrokBot' }); // Timeclock manage (Project Managers have edit since D-34)
    const techBot = await createUser({ email: 'gavin@example.com', role: 'technician', name: 'Gavin' });
    const admin = await loggedIn('admin@example.com');
    const mint = async (userId: string, scopes: string[]) => (await admin.post('/api/admin/tokens').send({ name: 'Bot', userId, scopes })).body.token as string;
    const reader = await mint(bot.id, ['timeclock:read']);
    const tools = ((await request(app).get('/api/agent/tools').set('Authorization', `Bearer ${reader}`)).body as Array<{ name: string }>).map((t) => t.name);
    expect(tools).toContain('timeclock_get_paycheck_overtime');
    expect(tools).toContain('timeclock_list_users');
    expect(tools).toContain('timeclock_list_payroll_handoffs');
    expect(tools).not.toContain('timeclock_record_payroll_receipt');
    expect(tools).not.toContain('timeclock_create_user'); // write needs timeclock:write

    await admin.get('/api/timeclock/admin/users');
    const techWorker = await worker('admin@example.com');
    await db.insert(timeEntries).values({ userId: techWorker.id, locationType: 'remote', clockInTime: new Date('2026-12-01T14:00:00Z'), clockOutTime: new Date('2026-12-01T22:00:00Z') });
    const listed = await request(app).post('/api/agent/tools/timeclock_list_time_entries').set('Authorization', `Bearer ${reader}`).send({ start: '2026-12-01T00:00:00Z', end: '2026-12-02T00:00:00Z' });
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(listed.body.result[0].clockInTime).toBe('2026-12-01T14:00:00.000Z');

    const writer = await mint(bot.id, ['timeclock:write']);
    const writable = await request(app).get('/api/agent/tools').set('Authorization', `Bearer ${writer}`).expect(200);
    expect(writable.body).toContainEqual(expect.objectContaining({ name: 'timeclock_record_payroll_receipt' }));
    const made = await request(app).post('/api/agent/tools/timeclock_create_user').set('Authorization', `Bearer ${writer}`).send({ reason: 'New sub', idempotencyKey: 'create-sub-1', employmentType: 'subcontractor', displayName: 'Bot Sub', role: 'admin', password: 'sneaky123' });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body.result).toMatchObject({ displayName: 'Bot Sub', role: null });
    const replay = await request(app).post('/api/agent/tools/timeclock_create_user').set('Authorization', `Bearer ${writer}`).send({ reason: 'New sub', idempotencyKey: 'create-sub-1', employmentType: 'subcontractor', displayName: 'Bot Sub' });
    expect(replay.body.result.id).toBe(made.body.result.id);
    expect((await admin.get('/api/timeclock/admin/mcp/audits')).body.some((a: { toolName: string; outcome: string }) => a.toolName === 'create_user' && a.outcome === 'replayed')).toBe(true);

    // A token whose user has only Timeclock edit cannot use the admin tools.
    const techToken = await mint(techBot.id, ['timeclock:read']);
    const refused = await request(app).post('/api/agent/tools/timeclock_list_users').set('Authorization', `Bearer ${techToken}`).send({});
    expect(refused.status).toBe(403);
  });
});
