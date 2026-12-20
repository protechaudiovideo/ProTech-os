import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, originSavedConfigs } from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => { await resetDb(); });
const call = (token: string, name: string, args: object) => request(app).post('/api/agent/tools/origin_' + name)
  .set('Authorization', 'Bearer ' + token).send(args);

it('requires manage plus write for catalog edits and binds revocation to the owner and specific share', async () => {
  const admin = await createUser({ email: 'admin@example.com', role: 'admin' });
  const pm = await createUser({ email: 'pm@example.com', role: 'project_manager' });
  const session = await loggedIn(admin.email);
  const token = async (userId: string, scope: string) => (await session.post('/api/admin/tokens')
    .send({ userId, name: 'Origin catalog', scopes: [scope] }).expect(201)).body.token as string;
  const manager = await token(admin.id, 'origin:write');
  const reader = await token(admin.id, 'origin:read');
  const editor = await token(pm.id, 'origin:write');
  for (const kind of ['speaker', 'amplifier']) {
    const spec = kind === 'speaker' ? { name: 'Fixture', powerWatts: 100, impedanceOhms: 8 }
      : { model: 'Test-120', price: 200, lowZChannels: 2, wattsPerChannel8Ohm: 120 };
    const input = { requestId: randomUUID(), spec };
    const create = 'create_' + kind;
    await call(reader, create, input).expect(403);
    await call(editor, create, input).expect(403);
    await call(manager, create, { ...input, spec: { ...spec, id: 1 } }).expect(400);
    const created = (await call(manager, create, input).expect(200)).body.result;
    const { id, version } = created;
    expect((await call(manager, create, input).expect(200)).body.result).toMatchObject({ id, replayed: true });
    await call(manager, create, { ...input, spec: { ...spec, notes: 'changed' } }).expect(409);
    const edit = { id, expectedVersion: version, changes: { series: 'Updated' } };
    const update = 'update_' + kind;
    await call(editor, update, edit).expect(403);
    await call(manager, update, { ...edit, changes: kind === 'speaker' ? { hasHiZ: true } : { hiZChannels: 3 } }).expect(400);
    await call(manager, update, edit).expect(200);
    await call(manager, update, edit).expect(409);
    const read = (await call(reader, 'spec', { kind, id }).expect(200)).body.result;
    expect(read.fields).toMatchObject({ ...spec, series: 'Updated' });
    expect(read.version).not.toBe(version);
  }

  const [design] = await db.insert(originSavedConfigs).values({ name: 'Test', config: {}, userId: pm.id, shareToken: 'private-current' }).returning();
  const configId = design!.id;
  const status = async () => (await call(editor, 'configs', { configId }).expect(200)).body.result;
  const revoke = { configId, expectedVersion: (await status()).version };
  await call(manager, 'revoke_share', revoke).expect(404);
  await db.update(originSavedConfigs).set({ shareToken: 'private-new' }).where(eq(originSavedConfigs.id, configId));
  await call(editor, 'revoke_share', revoke).expect(409);
  revoke.expectedVersion = (await status()).version;
  const result = await call(editor, 'revoke_share', revoke).expect(200);
  expect(result.body.result).toMatchObject({ revoked: true, shared: false });
  expect(result.text).not.toContain('private-');
  expect((await call(editor, 'revoke_share', revoke).expect(200)).body.result.revoked).toBe(false);
  expect((await status()).shared).toBe(false);
  const logs = await db.select().from(auditLog).where(eq(auditLog.module, 'origin'));
  expect(JSON.stringify(logs)).not.toContain('private-');
  for (const action of ['speaker_spec.created', 'speaker_spec.updated', 'amplifier_spec.created', 'amplifier_spec.updated', 'config.share_revoked'])
    expect(logs.filter(l => l.action === action)).toHaveLength(1);
});
