import { expect, it } from 'vitest';
import { getPool } from '../../server/db';
import { retireSnapshotCredentials, verifySnapshot } from '../../scripts/prepare-live';
import { resetDb, loggedIn, createUser, db } from './helpers';
import { sessions } from '@shared/schema';

it('rejects a preview or an unrelated endpoint before any writes', () => {
  const live = 'postgres://ep-super-voice-am1ozw57-pooler.c-5.us-east-1.aws.neon.tech/neondb';
  expect(() => verifySnapshot('preview', live)).toThrow();
  expect(() => verifySnapshot('production', live.replace('super', 'another'))).toThrow();
  expect(() => verifySnapshot('production', live)).not.toThrow();
});

it('expires only copied credentials and keeps new sessions on retry', async () => {
  await resetDb();
  await createUser({ email: 'check@example.com', role: 'project_manager' });
  const old = await loggedIn('check@example.com');
  expect((await old.get('/api/auth/me')).status).toBe(200);
  await retireSnapshotCredentials(getPool());
  expect((await db.select().from(sessions))[0]!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
  expect((await old.get('/api/auth/me')).status).toBe(401);
  const live = await loggedIn('check@example.com');
  await retireSnapshotCredentials(getPool());
  expect((await live.get('/api/auth/me')).status).toBe(200);
});
