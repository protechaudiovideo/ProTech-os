import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it, vi } from 'vitest';
import { auditLog } from '@shared/schema';
import { projectRacks, projects, rackVersions } from '@shared/schema/rackbuilder';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { notifyRackLock } from '../../server/today/alerts';

vi.mock('../../server/today/alerts', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/today/alerts')>(),
  notifyRackLock: vi.fn(async () => 0),
}));

beforeEach(resetDb);

it('locks exactly the reviewed rack, requires manage to reopen, and rejects stale retries without duplicate notices', async () => {
  const admin = await createUser({ email: 'lock-admin@example.com', role: 'admin' });
  const pm = await createUser({ email: 'lock-pm@example.com', role: 'project_manager' });
  const tech = await createUser({ email: 'lock-tech@example.com', role: 'technician' });
  const session = await loggedIn(admin.email);
  const mint = async (userId: string, scope = 'rackbuilder:write') => (await session.post('/api/admin/tokens')
    .send({ name: 'Rack fixture', userId, scopes: [scope] }).expect(201)).body.token as string;
  const manager = await mint(admin.id);
  const editor = await mint(pm.id);
  const viewer = await mint(tech.id);
  const reader = await mint(admin.id, 'rackbuilder:read');
  const call = (action: string, args: object, token = editor) =>
    request(app).post('/api/agent/tools/rackbuilder_rack_' + action).set('Authorization', 'Bearer ' + token).send(args);
  const [p] = await db.insert(projects).values({ name: 'Review', clientName: 'Fixture', jobAddress: 'Test' }).returning();
  const [r] = await db.insert(projectRacks).values({ projectId: p!.id, currentVersion: 1 }).returning();
  const rackId = r!.id;
  const doc = { version: 1, rack: { id: 'main', name: 'Panel', heightU: 24, depthIn: 24, type: 'floor' }, devices: [] };
  await db.insert(rackVersions).values({ rackId, version: 1, doc, deviceSnapshots: [], totals: {}, findings: [],
    unverifiedDraft: false, actorId: pm.id, actorEmail: pm.email });
  const read = async () => (await call('get', { rackId, includeWiring: true }, reader).expect(200)).body.result;
  const review = async () => {
    const current = await read();
    return { rackId, expectedVersion: current.version, expectedLockRevision: current.lockRevision, confirmReviewed: true };
  };
  const old = await review();
  for (const token of [viewer, reader]) await call('lock', old, token).expect(403);
  for (const token of [viewer, reader, editor]) await call('unlock', old, token).expect(403);
  await call('lock', { ...old, confirmReviewed: false }).expect(400);
  await call('lock', { ...old, bypass: true }).expect(400);
  await call('lock', { ...old, expectedVersion: 2 }).expect(409);
  // A physically valid draft below the two-unit expansion minimum must stay unlocked.
  await db.update(rackVersions).set({ doc: { ...doc, rack: { ...doc.rack, heightU: 1 } } }).where(eq(rackVersions.rackId, rackId));
  const tight = await read();
  expect(tight.checks[0].ok).toBe(true);
  expect(tight.totals.expansion).toEqual({ requiredU: 2, availableU: 1, ok: false });
  await call('lock', await review()).expect(409);
  expect(await read()).toEqual(tight);
  // Same-version autosave invalidates the previous review.
  await db.update(rackVersions).set({ doc: { ...doc, rack: { ...doc.rack, name: 'New panel' } } }).where(eq(rackVersions.rackId, rackId));
  await call('lock', old).expect(409);
  expect(notifyRackLock).not.toHaveBeenCalled();

  const initial = await review();
  const results = await Promise.all([call('lock', initial), call('lock', initial)]);
  expect(results.map(x => x.status).sort()).toEqual([200, 409]);
  const current = await read();
  expect(current.lockedForInstall).toBeTruthy();
  expect(current).toEqual(results.find(x => x.status === 200)!.body.result);
  expect(JSON.stringify(current)).not.toMatch(/dealerCost|msrp/);
  const approval = await review();
  await call('unlock', approval, editor).expect(403);
  await call('unlock', approval, manager).expect(200);
  expect((await read()).lockedForInstall).toBeNull();
  await call('unlock', approval, manager).expect(409);
  await call('lock', initial).expect(409);
  await call('lock', await review()).expect(200);
  await call('unlock', approval, manager).expect(409);
  expect(notifyRackLock).toHaveBeenCalledTimes(3);
  const changes = await db.select().from(auditLog).where(eq(auditLog.entityId, rackId));
  expect(changes.filter(a => a.action === 'rack.lock')).toHaveLength(2);
  expect(changes.filter(a => a.action === 'rack.unlock')).toMatchObject([{ actorUserId: admin.id, actorKind: 'bot' }]);
  const calls = await db.select().from(auditLog).where(eq(auditLog.action, 'tool.rackbuilder_rack_lock'));
  expect(calls).toHaveLength(2);
  expect(calls.every(x => x.actorUserId === pm.id && x.actorKind === 'bot')).toBe(true);
});
