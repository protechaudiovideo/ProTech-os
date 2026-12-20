import { expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { users, timeEntries, clockInRequests, clockOutRequests, mcpAuditEvents, ptoRequests } from '@shared/schema/timeclock';

it('limits Timeclock self-service reads to linked active workers, including for managers', async () => {
  await resetDb();
  const manager = await createUser({ email: 'manager@example.com', role: 'admin' });
  const technician = await createUser({ email: 'technician@example.com', role: 'technician' });
  const admin = await loggedIn('manager@example.com');
  const mint = async (userId: string) => (await admin.post('/api/admin/tokens')
    .send({ name: 'Fixture', userId, scopes: ['timeclock:read'] }).expect(201)).body.token as string;
  const reader = await mint(technician.id);
  const manage = await mint(manager.id);
  const call = (name: string, args: object = {}, token = reader) =>
    request(app).post('/api/agent/tools/timeclock_' + name).set('Authorization', 'Bearer ' + token).send(args);

  await call('my_shift').expect(403);
  expect(await db.select().from(users)).toHaveLength(0);
  const [own, other] = await db.insert(users).values([
    { username: 'own', firstName: 'Test', lastName: 'Worker', coreUserId: technician.id, role: 'admin' },
    { username: 'other', firstName: 'Test', lastName: 'Manager', coreUserId: manager.id },
  ]).returning();
  const clockInTime = new Date('2026-03-08T05:00:00Z');
  for (const userId of [own.id, other.id]) {
    const [shift] = await db.insert(timeEntries).values({ userId, clockInTime, locationType: 'remote',
      latitude: 40, longitude: -75, address: 'private', notes: 'private' }).returning();
    await db.insert(clockInRequests).values({ userId, requestedClockInTime: clockInTime, locationType: 'remote',
      status: 'rejected', reviewedAt: new Date(), rejectionReason: 'private', reviewedBy: 'private' });
    await db.insert(clockOutRequests).values({ userId, timeEntryId: shift.id, requestedClockOutTime: new Date(), notes: 'private' });
    await db.insert(ptoRequests).values({ userId, date: '2026-03-10', minutes: 60, notes: 'private', sourceEventId: 'private' });
  }
  await db.insert(clockInRequests).values({ userId: own.id, requestedClockInTime: clockInTime, locationType: 'remote',
    status: 'approved', reviewedAt: new Date(0) });
  await call('my_time_entries', { weekStart: '2026-03-08', userId: other.id }).expect(400);
  const shift = await call('my_shift').expect(200);
  expect(shift.body.result.activeShift.clockInTime).toBe(clockInTime.toISOString());
  expect(shift.text).not.toMatch(/private|latitude|longitude|hourlyRate|password|address/);
  const week = await call('my_time_entries', { weekStart: '2026-03-08' }).expect(200);
  expect(week.body.result.total).toBe(1);
  for (const status of ['pending', 'decided']) {
    const requests = await call('my_requests', { status }).expect(200);
    expect(requests.body.result.total).toBe(1);
    expect(requests.text).not.toMatch(/private|reviewedBy|rejectionReason/);
  }
  for (const token of [reader, manage]) {
    const leave = await call('my_leave', { year: 2026 }, token).expect(200);
    expect(leave.body.result.total).toBe(1);
    expect(leave.text).not.toMatch(/private|sourceEventId|reviewedBy/);
  }
  expect((await call('clock_settings').expect(200)).body.result).toHaveProperty('requireProject');
  expect(Object.keys((await call('calendar_status').expect(200)).body.result).sort()).toEqual(['available', 'connected']);
  await call('list_mcp_audits').expect(403);
  await db.insert(mcpAuditEvents).values({ toolName: 'fixture', action: 'read', outcome: 'success', afterData: { key: 'private' }, reason: 'private' });
  const history = await call('list_mcp_audits', { limit: 1 }, manage).expect(200);
  expect(history.body.result).toHaveLength(1);
  expect(Object.keys(history.body.result[0]).sort()).toEqual(['createdAt', 'outcome', 'toolName']);
  const events = await db.select().from(mcpAuditEvents).where(eq(mcpAuditEvents.toolName, 'my_shift'));
  expect(events.map(row => row.outcome).sort()).toEqual(['error', 'success']);
  expect(events.every(row => row.afterData == null)).toBe(true);
  await db.update(users).set({ loginEnabled: false }).where(eq(users.id, own.id));
  await call('my_shift').expect(403);
  await db.update(users).set({ isActive: false }).where(eq(users.id, other.id));
  await call('list_mcp_audits', {}, manage).expect(403);
});
