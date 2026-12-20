import { expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { appSettings, mcpAuditEvents, projects, timeEntries, users } from '@shared/schema/timeclock';

it('uses personal report selections and restricts directory review and invoice previews', async () => {
  await resetDb();
  const boss = await createUser({ email: 'admin@example.com', role: 'admin' });
  const pm = await createUser({ email: 'pm@example.com', role: 'project_manager' });
  const tech = await createUser({ email: 'tech@example.com', role: 'technician' });
  const admin = await loggedIn(boss.email);
  const mint = async (userId: string, scope = 'timeclock:write') => (await admin.post('/api/admin/tokens')
    .send({ name: 'Fixture', userId, scopes: [scope] }).expect(201)).body.token as string;
  const manager = await mint(boss.id);
  const reader = await mint(boss.id, 'timeclock:read');
  const projectManager = await mint(pm.id);
  const technician = await mint(tech.id);
  const call = (token: string, name: string, args: object = {}) => request(app)
    .post('/api/agent/tools/timeclock_' + name).set('Authorization', 'Bearer ' + token).send(args);

  const [owner, planner, installer, sub, archived] = await db.insert(users).values([
    { username: 'owner', firstName: 'Owner', lastName: 'Test', coreUserId: boss.id },
    { username: 'planner', firstName: 'Planner', lastName: 'Test', coreUserId: pm.id, role: 'project_manager' },
    { username: 'mike', displayName: 'Mike private', firstName: 'Mike', lastName: 'Test', coreUserId: tech.id, role: 'admin' },
    { username: 'vendor', firstName: 'Vendor', lastName: 'Test', employmentType: 'subcontractor', role: null, loginEnabled: false, hourlyRate: 55 },
    { username: 'archived', firstName: 'Former', lastName: 'Test', isActive: false },
  ]).returning();
  await db.insert(appSettings).values([
    { key: 'report-workers:' + owner.id, value: JSON.stringify([sub.id]) },
    { key: 'report-workers:' + planner.id, value: JSON.stringify([installer.id, archived.id, installer.id]) },
  ]);
  await call(technician, 'my_report_workers').expect(403);
  await call(projectManager, 'my_report_workers', { userId: owner.id }).expect(400);
  expect((await call(projectManager, 'my_report_workers').expect(200)).body.result.ids).toEqual([installer.id]);
  expect((await call(reader, 'my_report_workers').expect(200)).body.result.ids).toEqual([sub.id]);

  const [project] = await db.insert(projects).values({ name: 'private', address: 'private' }).returning();
  await call(projectManager, 'directory_review').expect(403);
  const review = await call(reader, 'directory_review', { projectId: project.id }).expect(200);
  expect(review.body.result.projects[0]).toMatchObject({ projectId: project.id, selectable: false });
  expect(review.text).not.toContain('private');
  await db.insert(timeEntries).values([installer.id, sub.id].map(userId => ({
    projectId: project.id, userId, clockInTime: new Date('2025-01-08T14:00:00Z'),
    clockOutTime: new Date('2025-01-08T18:00:00Z'), locationType: 'on-site',
  })));
  const row = { date: '2025-01-08', minutes: 240 };
  const input = { userId: sub.id, rows: [row] };
  const tool = 'preview_invoice_hours';
  for (const token of [reader, projectManager, technician]) await call(token, tool, input).expect(403);
  await call(manager, tool, { ...input, rows: [{ ...row, start: '09:00' }] }).expect(400);
  await call(manager, tool, { ...input, userId: installer.id }).expect(409);
  const preview = await call(manager, tool, input).expect(200);
  expect(preview.body.result).toEqual({ preview: true, rows: [{ ...row, start: '09:00', projectId: null, conflict: true }] });
  expect(preview.text).not.toMatch(/private|hourlyRate|basis/);
  expect(await db.select().from(timeEntries)).toHaveLength(2);
  expect(await db.select().from(projects)).toHaveLength(1);
  const events = await db.select().from(mcpAuditEvents).where(eq(mcpAuditEvents.toolName, tool));
  expect(events.some(e => e.outcome === 'success')).toBe(true);
  expect(events.every(e => e.afterData == null)).toBe(true);
  await db.update(users).set({ loginEnabled: false }).where(eq(users.id, owner.id));
  await call(manager, tool, input).expect(403);
});
