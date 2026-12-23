import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clientComms, customers, jobBillingEvidence, jobLifecycle, leads, projects, properties,
  serviceTickets, smsMessages, timelineEvents,
} from '@shared/schema';
import { items, projects as lists } from '@shared/schema/projects';
import type { ServiceCheckIn } from '@shared/service-guide';
import { dispatchComms, prepareComms, reconcileComms, type jobComms } from '../../server/lifecycle/comms';
import { addDays, localDate } from '../../server/lifecycle/store';
import { setEmailSender } from '../../server/platform/email';
import { createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);
afterEach(() => {
  setEmailSender(undefined);
  vi.unstubAllEnvs();
});

it('H32 routes one complaint from approved outreach to owner follow-up and keeps it open until service resolves it', async () => {
  const send = vi.fn(async () => { throw new Error('No email should reach the provider.'); });
  setEmailSender({ send, status: async () => ({ ok: false }) });
  const admin = await createUser({ role: 'admin', email: 'owner@example.test' });
  vi.stubEnv('PROTECH_OWNER_USER_ID', admin.id);
  const manager = await createUser({ role: 'project_manager', email: 'manager@example.test' });
  const owner = await loggedIn(admin.email);
  const pm = await loggedIn(manager.email);
  const email = 'client@example.test', phone = '2155550118', address1 = '18 Example Street';
  const [client] = await db.insert(customers).values({ displayName: 'Example client', email, phone }).returning();
  const customerId = client!.id;
  const [home] = await db.insert(properties).values({ customerId, address1 }).returning();
  const [job] = await db.insert(projects).values({ customerId, propertyId: home!.id, name: 'Den audio' }).returning();
  const jobId = job!.id;
  const on = addDays(localDate(), -200);
  const [list] = await db.insert(lists).values({ coreProjectId: jobId, name: 'Audio' }).returning();
  await db.insert(items).values({ projectId: list!.id, itemName: 'Den amplifier', qtyRequired: 1, qtyInstalled: 1, installed: 'Yes' });
  await db.insert(jobBillingEvidence).values({ jobId, firstInstallOn: on });
  const confirmation = (daysAgo: number) => ({
    at: new Date(Date.now() - daysAgo * 86_400_000).toISOString(), byId: admin.id, byName: admin.name,
  });
  await db.insert(jobLifecycle).values({
    jobId, installStart: on, installEnd: on, stageConfirmations: { final_invoice: confirmation(6), complete: confirmation(5) },
  });
  for (const [revision, event] of [
    { kind: 'programming', on, summary: 'Checked every input.' },
    { kind: 'training', on, summary: 'Practiced switching sources.' },
    { kind: 'handover', on, usable: true, demonstration: 'Client switched inputs and played music.' },
    { kind: 'support', on, owner: manager.name },
  ].entries()) {
    await pm.post(`/api/money/jobs/${jobId}/handover`).send({ operationId: randomUUID(), revision, event }).expect(200);
  }

  const calls = '/api/service/check-ins';
  const due = async (): Promise<ServiceCheckIn[]> => (await owner.get(calls + '?jobId=' + jobId).expect(200)).body.calls;
  const card = async (id: string) => (await owner.get('/api/today').expect(200)).body.cards
    .find((c: { id: string }) => c.id === id)?.items ?? [];
  const [routine] = await due();
  expect(routine).toMatchObject({ jobId, siteId: expect.any(String), system: 'Den amplifier', issues: [] });
  expect(await card('service-check-ins')).toMatchObject([{ id: jobId, subtitle: expect.stringContaining('Personal call') }]);

  // Upgrade campaigns are deferred. Exercise both existing scheduled outreach types.
  const settings = (await owner.get('/api/lifecycle/settings').expect(200)).body.comms;
  settings.fromEmail = 'office@example.test';
  settings.kinds.review_request.enabled = true;
  settings.kinds.checkin_2mo.enabled = true;
  await owner.put('/api/lifecycle/settings/comms').send(settings).expect(200);
  const path = `/api/lifecycle/jobs/${jobId}/comms`;
  const drafts = async (): ReturnType<typeof jobComms> => (await pm.get(path).expect(200)).body.comms;
  const review = (draft: { id: string; version: string }) =>
    owner.post(`${path}/${draft.id}/review`).send({ version: draft.version });
  await prepareComms(db, new Date(), jobId);
  const scheduled = await drafts();
  expect(scheduled.map((m) => m.kind)).toEqual(['review_request', 'checkin_2mo']);
  for (const draft of scheduled) await review(draft).expect(200);
  expect(await drafts()).toMatchObject(scheduled.map(({ id }) => ({ id, reviewed: true })));

  const message = 'The den amplifier stopped working.';
  const capture = async (channel: 'email' | 'text') => (
    await owner.post('/api/crm/inquiries').send({
      channel, sourceId: randomUUID(), receivedAt: new Date().toISOString(),
      facts: { address1, message, ...(channel === 'email' ? { email } : { phone }) },
    }).expect(201)
  ).body;
  const report = await capture('email');
  const repeat = await capture('text');
  const ticketId = report.ticketId;
  expect(report).toMatchObject({ state: 'service', customerId, ticketId: expect.any(String), leadId: null });
  expect(repeat).toMatchObject({ state: 'service', customerId, ticketId, leadId: null });
  // Inbound service cases should block outreach even before a manager links the project.
  const held = await drafts();
  expect(held).toMatchObject(scheduled.map(({ id }) => ({
    id, reviewed: false, reason: expect.stringMatching(/open client issue/i),
  })));
  const ticket = '/api/service/tickets/' + ticketId;
  const { body: work } = await pm.patch(ticket).send({ jobId, assignedUserId: manager.id, status: 'in_progress' }).expect(200);
  expect(work).toMatchObject({ id: ticketId, customerId, siteId: routine.siteId, jobId });
  for (const draft of scheduled) {
    await review(draft).expect(409);
    const when = new Date(draft.dueAt);
    await Promise.all([dispatchComms(db, when), dispatchComms(db, when)]);
  }
  const suppressed = scheduled.map(({ id }) => ({
    id, status: 'superseded', reviewed: false, detail: expect.stringMatching(/open client issue/i),
  }));
  expect(await drafts()).toMatchObject(suppressed);
  expect(send).not.toHaveBeenCalled();

  await pm.get(calls).expect(403);
  expect(await card('service-check-ins')).toMatchObject([{
    id: jobId, badge: 'Service', href: '/service/check-ins/' + jobId,
    subtitle: expect.stringContaining('Service follow-up · #' + work.number),
  }]);
  const [recovery] = await due();
  expect(recovery).toMatchObject({
    jobId, siteId: routine.siteId, issues: [{ id: ticketId, title: work.title, number: work.number, otherSite: false }],
  });
  const outcome = {
    requestId: randomUUID(), handoverOn: recovery.handoverOn, handoverRevision: recovery.handoverRevision,
    lastEvent: recovery.lastEvent, outcome: 'spoke',
  };
  const record = () => owner.post(calls + '/' + jobId).send(outcome).expect(200);
  expect((await record()).body.duplicate).toBe(false);
  expect((await record()).body.duplicate).toBe(true);
  expect(await due()).toEqual([]);
  expect(await db.select().from(timelineEvents).where(eq(timelineEvents.module, 'service.checkin')))
    .toMatchObject([{ customerId, projectId: jobId, actorUserId: admin.id, sourceRef: outcome.requestId, kind: 'call' }]);
  expect((await pm.get(ticket).expect(200)).body).toMatchObject({
    id: ticketId, status: 'in_progress', assignedUserId: manager.id, resolution: null, resolvedAt: null,
  });
  expect(await card('service-tickets')).toMatchObject([{ id: ticketId, href: '/service/tickets/' + ticketId }]);

  const resolution = 'Reconnected the amplifier and verified playback with the client.';
  await pm.patch(ticket).send({ status: 'resolved', resolution }).expect(200);
  expect(await db.select().from(serviceTickets)).toMatchObject([{ id: ticketId, status: 'resolved', resolution }]);
  expect(await card('service-tickets')).toEqual([]);
  expect(await card('service-check-ins')).toEqual([]);
  // A resolved ticket does not restore the approval or release a delayed duplicate.
  for (const draft of scheduled) await review(draft).expect(409);
  const after = new Date(scheduled[1].dueAt);
  await prepareComms(db, after, jobId);
  await dispatchComms(db, after);
  await reconcileComms(db, after);
  expect(await drafts()).toMatchObject(suppressed);
  expect(await db.select().from(clientComms)).toMatchObject(scheduled.map(() => ({ providerId: null, actedAt: null })));
  expect(await db.select().from(smsMessages).where(eq(smsMessages.direction, 'outbound'))).toHaveLength(0);
  expect(await db.select().from(leads)).toHaveLength(0);
  expect(send).not.toHaveBeenCalled();
});
