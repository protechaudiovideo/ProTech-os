import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import {
  connectAudits, connectMembers, connectRecaps, connectReviews, connectSessions, customers, inboxItems,
  notifications, projects, properties, userPermissionOverrides, users,
} from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { loadPrincipal } from '../../server/access/permissions';
import { findSite } from '../../server/connect/access';
import { clearReviews, reviewDetail, submitReview } from '../../server/connect/review';
import { resetEnvCache } from '../../server/env';
import { inboxQuestionsForTv } from '../../server/inbox/missioncontrol';
import { notifyNew, sendInboxReminders, settleInboxByKey } from '../../server/inbox/store';

const recap = {
  summary: 'Private test discussion', playback: true, meetingId: 'recording-do-not-project',
  actions: ['Mike will confirm the four speaker locations.', 'MIKE will   confirm the four speaker locations.', 'Discuss the projector.'],
};

beforeEach(resetDb);
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function fixture() {
  const owner = await createUser({ email: 'host@test.local', role: 'admin' });
  const other = await createUser({ email: 'outside@test.local', role: 'admin' });
  const participant = await createUser({ email: 'participant@test.local', role: 'project_manager' });
  vi.stubEnv('CONNECT_ENABLED', 'true');
  vi.stubEnv('CONNECT_ALLOWED_EMAILS', owner.email + ',' + participant.email);
  vi.stubEnv('CONNECT_HOST_EMAILS', owner.email);
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner.id);
  resetEnvCache();
  const [customer] = await db.insert(customers).values({ displayName: 'Sample' }).returning();
  const [site] = await db.insert(properties).values({ customerId: customer!.id, address1: '12 Pilot Lane' }).returning();
  const [job] = await db.insert(projects).values({ name: 'Job A', customerId: customer!.id, propertyId: site!.id }).returning();
  const [session] = await db.insert(connectSessions).values({
    jobId: job!.id, customerId: customer!.id, propertyId: site!.id, propertyKey: (await findSite(db, job!.id))!.propertyKey,
    ownerId: owner.id, ownerEmail: owner.email, requestId: randomUUID(), requestHash: 'test',
    purpose: 'Proposal review', call: 'ended', roomId: '81234567891', capture: 'stopped', scope: 'screen',
    recap: 'ready', retentionDays: 30, recordingAt: new Date(),
  }).returning();
  await db.insert(connectMembers).values([
    { sessionId: session!.id, userId: owner.id, email: owner.email, role: 'owner', consent: 'screen' },
    { sessionId: session!.id, userId: participant.id, email: participant.email, role: 'participant', consent: 'screen' },
  ]);
  await db.insert(connectRecaps).values({
    sessionId: session!.id, meetingId: recap.meetingId, ownerEmail: owner.email, status: 'ready', basis: 'test', sealedRecap: 'fixture',
  });
  const p = (await loadPrincipal(db, owner.id))!;
  const detail = await reviewDetail(db, session!, recap);
  const selected = detail.actions[0]!.id;
  const submit = (id = selected, actor = p) => db.transaction(tx => submitReview(tx, actor, session!, recap, id));
  return { owner, other, p, participant, session: session!, detail, selected, submit };
}

it('claims the selected candidate once, keeps its wording in Connect and only projects a link in the signed-in owner inbox', async () => {
  const { owner, other, session, detail, selected, submit } = await fixture();
  expect(detail.actions).toHaveLength(2);
  expect(detail.actions.map(a => a.reviewed)).toEqual([false, false]);
  await expect(submit('f'.repeat(64))).rejects.toMatchObject({ status: 409 });
  expect(await db.select().from(inboxItems)).toHaveLength(0);
  await Promise.all([submit(), submit()]);
  const refreshed = await reviewDetail(db, session, { ...recap, actions: [recap.actions[2]!, recap.actions[1]!] });
  expect(refreshed.actions.map(a => a.reviewed)).toEqual([false, true]);
  const rows = await db.select().from(inboxItems);
  expect(rows).toHaveLength(1);
  const item = rows[0]!;
  expect(item).toMatchObject({ type: 'action_item', evidenceUrl: null, handler: null, remindAt: null, coreProjectId: null, customerId: null });
  const stored = JSON.stringify(rows);
  for (const secret of [session.id, session.jobId, session.customerId, session.propertyId, owner.email, recap.meetingId,
    selected, session.purpose, recap.summary, ...recap.actions]) expect(stored).not.toContain(secret);
  expect(await db.select().from(connectReviews)).toHaveLength(1);
  expect(await db.select().from(connectAudits)).toHaveLength(1);
  expect(await inboxQuestionsForTv(db)).toEqual({ open: [], older: [] });
  await notifyNew(db, rows);
  expect(await sendInboxReminders(db, new Date(Date.now() + 1e9))).toEqual({ due: 0, notified: 0 });
  expect(await db.select().from(notifications)).toHaveLength(0);
  expect(await settleInboxByKey(db, item.dedupeKey, 'Done')).toBeNull();

  const ben = await loggedIn(owner.email);
  const separate = await loggedIn(other.email);
  const url = '/api/inbox/' + item.id;
  const link = '/projects/' + session.jobId + '?connect=' + session.id + '&candidate=' + selected;
  expect((await ben.get('/api/inbox').expect(200)).body.items).toMatchObject([{ evidenceUrl: link }]);
  expect((await ben.get(url).expect(200)).body.evidenceUrl).toBe(link);
  expect((await separate.get('/api/inbox/count').expect(200)).body.open).toBe(0);
  await separate.get(url).expect(404);
  await separate.post(url + '/answer').send({ answer: 'Reviewed' }).expect(404);
  const token = (await ben.post('/api/admin/tokens').send({
    userId: owner.id, scopes: ['missioncontrol:write'], name: 'Review fixture',
  }).expect(201)).body.token;
  const invoke = (action: string, payload: object) => request(app).post('/api/agent/tools/inbox_' + action)
    .set('Authorization', 'Bearer ' + token).send(payload);
  expect((await invoke('list', {}).expect(200)).body.result.items).toEqual([]);
  await invoke('get', { id: item.id }).expect(404);
  await invoke('answer', { id: item.id, answer: 'Reviewed' }).expect(404);
  await invoke('post', { type: 'action_item', title: 'Attempt', dedupeKey: item.dedupeKey }).expect(403);
  await invoke('post', { type: 'action_item', title: 'Attempt', dedupeKey: 'other', source: item.source }).expect(403);
  await ben.post(url + '/answer').send({ outcome: 'approved' }).expect(400);
  await ben.post(url + '/answer').send({ answer: 'Order the equipment' }).expect(400);
  const close = () => ben.post(url + '/answer').send({ answer: 'Reviewed' }).expect(200);
  expect((await Promise.all([close(), close()])).map(r => r.body.already).sort()).toEqual([false, true]);
  await submit();
  expect((await ben.get('/api/inbox/count').expect(200)).body.open).toBe(0);
  expect(await db.select().from(connectAudits)).toHaveLength(2);
  expect(await db.select().from(inboxItems)).toHaveLength(1);
  expect((await db.execute(sql`select 1 from core.job_kickoff_events`)).rowCount).toBe(0);
  await clearReviews(db, session.id);
  expect(await db.select().from(inboxItems)).toHaveLength(0);
  expect(await db.select().from(connectReviews)).toHaveLength(0);
  await ben.get(url).expect(404);
});

it('denies token, non-owner and invalid site access, including revoked or stale review links', async () => {
  const { owner, participant, session, selected, p, submit } = await fixture();
  const ben = await loggedIn(owner.email);
  await expect(submit(selected, { ...p, via: 'token' })).rejects.toMatchObject({ status: 403 });
  await expect(submit(selected, (await loadPrincipal(db, participant.id))!)).rejects.toMatchObject({ status: 403 });
  vi.stubEnv('PROTECH_OWNER_USER_ID', undefined);
  await expect(submit()).rejects.toMatchObject({ status: 403 });
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner.id);
  await submit();
  const [item] = await db.select().from(inboxItems);
  const url = '/api/inbox/' + item!.id;
  const hidden = async () => {
    expect((await ben.get('/api/inbox/count').expect(200)).body.open).toBe(0);
    expect((await ben.get('/api/inbox').expect(200)).body.items).toEqual([]);
    await ben.get(url).expect(404);
    await ben.post(url + '/answer').send({ answer: 'Reviewed' }).expect(404);
  };
  await ben.get(url).expect(200);
  vi.stubEnv('CONNECT_HOST_EMAILS', '');
  resetEnvCache();
  await hidden();
  vi.stubEnv('CONNECT_HOST_EMAILS', owner.email);
  resetEnvCache();
  await db.update(properties).set({ address1: 'Other address' }).where(eq(properties.id, session.propertyId));
  await hidden();
  await db.update(properties).set({ address1: '12 Pilot Lane' }).where(eq(properties.id, session.propertyId));
  await db.update(connectSessions).set({ recordingAt: new Date(Date.now() - 31 * 86400000) });
  await hidden();
  await db.update(connectSessions).set({ recordingAt: new Date() });
  await ben.get(url).expect(200);
  await db.update(users).set({ isActive: false }).where(eq(users.id, participant.id));
  await hidden();
  await db.update(users).set({ isActive: true }).where(eq(users.id, participant.id));
  await db.insert(userPermissionOverrides).values({ userId: participant.id, module: 'crm', level: 'none' });
  await hidden();
  await db.delete(userPermissionOverrides).where(eq(userPermissionOverrides.userId, participant.id));
  await ben.get(url).expect(200);
  await db.update(connectMembers).set({ revokedAt: new Date() }).where(eq(connectMembers.userId, participant.id));
  await hidden();
  await expect(submit()).rejects.toMatchObject({ status: 404 });
});
