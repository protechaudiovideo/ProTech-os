import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, serviceWorkLogs, userPermissionOverrides } from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => { await resetDb(); });

async function fixture() {
  await createUser({ email: 'admin@example.com', role: 'admin' });
  const technician = await createUser({ email: 'tech@example.com', name: 'Test Tech', role: 'technician' });
  const inactive = await createUser({ email: 'inactive@example.com', role: 'technician', active: false });
  const admin = await loggedIn('admin@example.com');
  async function token(scope: string) {
    const r = await admin.post('/api/admin/tokens').send({ name: scope, userId: technician.id, scopes: [scope] }).expect(201);
    return r.body.token as string;
  }
  const rw = await token('service:write');
  const ro = await token('service:read');
  const ticket = (await admin.post('/api/service/tickets').send({ title: 'Fixture troubleshooting' }).expect(201)).body;
  return { technician, inactive, rw, ro, ticket, admin };
}

async function rpc(token: string, method: string, params: object = {}) {
  const r = await request(app).post('/mcp').set('Authorization', 'Bearer ' + token)
    .set('Accept', 'application/json, text/event-stream').send({ jsonrpc: '2.0', id: 1, method, params }).expect(200);
  return r.body.result;
}

async function call(token: string, name: string, args: object = {}) {
  const result = await rpc(token, 'tools/call', { name, arguments: args });
  return result && !result.isError ? JSON.parse(result.content[0].text) : null;
}

it('discovers active people, assigns and schedules, rejects stale and unauthorized updates', async () => {
  const { rw, ro, technician, inactive, ticket } = await fixture();
  const names = async (token: string) => (await rpc(token, 'tools/list')).tools.map((t: { name: string }) => t.name);
  expect(await names(rw)).toEqual(expect.arrayContaining(['service_ticket_assignees', 'service_ticket_update', 'service_ticket_log_work']));
  expect(await names(ro)).not.toContain('service_ticket_update');
  expect(await names(ro)).not.toContain('service_ticket_log_work');
  const people = await call(rw, 'service_ticket_assignees');
  expect(people).toContainEqual({ id: technician.id, name: technician.name });
  expect(people).not.toContainEqual(expect.objectContaining({ id: inactive.id }));
  const ticketId = ticket.id;
  const saved = await call(rw, 'service_ticket_get', { ticketId });
  const edit = { ticketId, expectedUpdatedAt: saved.updatedAt, assignedUserId: technician.id, scheduledFor: '2027-01-08', status: 'scheduled' };
  expect(await call(ro, 'service_ticket_update', edit)).toBeNull();
  expect(await call(rw, 'service_ticket_update', { ...edit, coverage: 'covered' })).toBeNull();
  expect(await call(rw, 'service_ticket_update', { ...edit, assignedUserId: inactive.id })).toBeNull();
  expect(await call(rw, 'service_ticket_update', { ...edit, scheduledFor: '2027-02-30' })).toBeNull();
  expect(await call(rw, 'service_ticket_update', edit)).toMatchObject({ assignedUserId: technician.id, status: 'scheduled' });
  expect(await call(rw, 'service_ticket_update', { ...edit, assignedUserId: null })).toBeNull();
  const current = await call(ro, 'service_ticket_get', { ticketId });
  expect(current).toMatchObject({ assignedUserId: technician.id, scheduledFor: edit.scheduledFor, status: edit.status, coverage: 'billable' });
  for (const key of ['billingAmountCents', 'billingRateCents', 'invoiceNumber', 'invoiceUrl', 'sourceRef']) expect(current).not.toHaveProperty(key);
  const audits = await db.select().from(auditLog).where(eq(auditLog.entityId, ticketId));
  expect(audits).toContainEqual(expect.objectContaining({ action: 'ticket.updated', actorUserId: technician.id, actorKind: 'bot' }));
  await db.insert(userPermissionOverrides).values({ userId: technician.id, module: 'service', level: 'view' });
  expect(await call(rw, 'service_ticket_assignees')).toBeNull();
  expect(await names(rw)).not.toContain('service_ticket_update');
});

it('records one log and one business audit on concurrent retries, rejecting changed or unauthorized input', async () => {
  const { rw, ro, ticket, technician, admin } = await fixture();
  const args = { ticketId: ticket.id, requestId: randomUUID(), workedOn: '2027-01-08', free: true, minutes: 45, kind: 'phone', note: 'Test fixture' };
  const name = 'service_ticket_log_work';
  expect(await call(ro, name, args)).toBeNull();
  expect(await call(rw, name, { ...args, userId: randomUUID() })).toBeNull();
  const logs = await Promise.all([call(rw, name, args), call(rw, name, args)]);
  expect(logs.map(l => l.alreadyLogged).sort()).toEqual([false, true]);
  expect(await call(rw, name, { ...args, minutes: 50 })).toBeNull();
  expect(await db.select().from(serviceWorkLogs)).toMatchObject([{ id: args.requestId, userId: technician.id, minutes: args.minutes }]);
  const get = await call(ro, 'service_ticket_get', { ticketId: ticket.id });
  expect(get.logs).toMatchObject([{ id: args.requestId, minutes: args.minutes, free: true }]);
  expect((await admin.get('/api/service/tickets/' + ticket.id)).body.logs).toEqual(get.logs);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'ticket.work_logged')))
    .toMatchObject([{ actorUserId: technician.id, actorKind: 'bot', entityId: ticket.id }]);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'tool.service_ticket_log_work'))).toHaveLength(2);
});
