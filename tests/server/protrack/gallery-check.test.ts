import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { auditLog, notifications } from '@shared/schema';
import { packages, unassignedPhotos, users } from '@shared/schema/protrack';
import { sha256 } from '../../../server/lib/crypto';
import { setStorage, type FileStorage } from '../../../server/platform/files';
import { storageKeyFor } from '../../../server/protrack/photo-files';
import type { PhotoPin } from '../../../server/protrack/legacy-photo-manifest';
import { app, db, resetDb } from '../helpers';
import { botTokens } from '../projects/bot-tools';

const pins = vi.hoisted(() => new Map<string, PhotoPin>());
vi.mock('../../../server/protrack/legacy-photo-manifest', () => ({ legacyPhotos: pins }));

const tool = 'protrack_verify_gallery';
const call = (token: string, input: object) => request(app).post('/api/agent/tools/' + tool)
  .set('Authorization', 'Bearer ' + token).send(input);
const path = () => '/objects/uploads/' + randomUUID();
const image = Buffer.from('ffd8ffdb0004ffda0007ffd9', 'hex');
const wrong = Buffer.from(image);
wrong[4] ^= 1;
const files = new Map<string, Buffer>();
const storage: FileStorage = {
  kind: 'local',
  async get(key) { return files.get(key) ?? null; },
  async put(key, data) {
    if (files.has(key)) throw new Error('Unexpected overwrite');
    files.set(key, data);
  },
  async delete() { throw new Error('Unexpected deletion'); },
};
const fetchOriginal = vi.fn<typeof fetch>();

beforeEach(async () => {
  await resetDb();
  files.clear();
  pins.clear();
  setStorage(storage);
  fetchOriginal.mockReset().mockImplementation(async () => new Response(new Uint8Array(image)));
  vi.stubGlobal('fetch', fetchOriginal);
});
afterEach(() => {
  vi.unstubAllGlobals();
  setStorage(undefined);
});

async function gallery() {
  const { bot, mint } = await botTokens('Gallery admin', 'admin');
  const token = await mint(['protrack:write']);
  const refs = Array.from({ length: 10 }, path);
  for (const ref of refs) pins.set(sha256(ref), { size: image.length, digest: sha256(image) });
  const [actor] = await db.insert(users).values({ id: randomUUID() }).returning();
  await db.insert(packages).values({
    userId: actor.id, trackingNumber: '1Z123', carrier: 'ups', isArchived: true,
    photos: [refs[0], refs[0], refs[1], ...refs.slice(4), path()],
  });
  await db.insert(unassignedPhotos).values({ userId: actor.id, photoUrl: refs[2] });
  files.set(storageKeyFor(refs[0]), image);
  files.set(storageKeyFor(refs[1]), wrong);
  return { token, mint, bot, refs };
}

it('requires an admin write token and rejects arbitrary paths and unbounded input', async () => {
  const { token, mint, refs } = await gallery();
  const other = await botTokens('Technician', 'technician');
  await call(await mint(['protrack:read']), { repair: true }).expect(403);
  await call(await other.mint(['protrack:write']), { repair: true }).expect(403);
  for (const invalid of [{ limit: 9 }, { offset: -1 }, { offset: 10 }, { repair: 'true' }, { path: refs[2] }])
    await call(token, invalid).expect(400);
  expect(fetchOriginal).not.toHaveBeenCalled();
});

it('checks pinned private bytes in stable bounded pages and counts each slot once without repair', async () => {
  const { token, refs } = await gallery();
  const response = await request(app).post('/mcp').set('Authorization', 'Bearer ' + token)
    .set('Accept', 'application/json, text/event-stream').send({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: {} },
    }).expect(200);
  const batch = JSON.parse(response.body.result.content[0].text);
  expect(batch).toMatchObject({ total: 10, offset: 0, checked: 8, nextOffset: 8, verified: 1, recovered: 0 });
  expect(batch.failed).toHaveLength(7);
  expect(batch.failed.slice(0, 3)).toEqual([
    { offset: 1, reason: 'mismatch' }, { offset: 2, reason: 'missing' }, { offset: 3, reason: 'unreferenced' },
  ]);
  expect(response.text).not.toContain(refs[0]);
  expect(response.text).not.toContain(sha256(image));
  const last = await call(token, { offset: batch.nextOffset }).expect(200);
  expect(last.body.result).toMatchObject({ checked: 2, nextOffset: null, verified: 0 });
  expect(fetchOriginal).not.toHaveBeenCalled();
  expect(files.size).toBe(2);
});

it('repairs only missing originals, rereads storage, audits and never changes package or photo records', async () => {
  const { token, bot, refs } = await gallery();
  const before = await db.select().from(packages);
  const result = await call(token, { limit: 5, repair: true }).expect(200);
  expect(result.body.result).toEqual({
    total: 10, offset: 0, checked: 5, verified: 3, recovered: 2, nextOffset: 5,
    failed: [{ offset: 1, reason: 'mismatch' }, { offset: 3, reason: 'unreferenced' }],
  });
  expect(files.get(storageKeyFor(refs[1]))).toEqual(wrong);
  expect(files.get(storageKeyFor(refs[2]))).toEqual(image);
  expect(files.get(storageKeyFor(refs[4]))).toEqual(image);
  expect((await call(token, { limit: 5, repair: true })).body.result.recovered).toBe(0);
  expect(fetchOriginal).toHaveBeenCalledTimes(2);
  expect(await db.select().from(packages)).toEqual(before);
  expect(await db.select().from(unassignedPhotos)).toHaveLength(1);
  expect(await db.select().from(notifications)).toHaveLength(0);
  const rows = await db.select().from(auditLog).where(eq(auditLog.action, 'gallery.verified'));
  expect(rows).toContainEqual(expect.objectContaining({
    actorUserId: bot.id, after: expect.objectContaining({ verified: 3, recovered: 2, repair: true }),
  }));
  expect(JSON.stringify(rows)).not.toContain('objects/uploads');
});

it('does not trust the returned source bytes or disclose provider failures when verification fails', async () => {
  const { token } = await gallery();
  setStorage({ ...storage, async put(key) { files.set(key, wrong); } });
  fetchOriginal.mockRejectedValueOnce(new Error('private storage detail'));
  const response = await call(token, { offset: 5, limit: 2, repair: true }).expect(200);
  expect(response.body.result).toMatchObject({
    verified: 0, recovered: 0,
    failed: [{ offset: 5, reason: 'unavailable' }, { offset: 6, reason: 'mismatch' }],
  });
  expect(response.text).not.toContain('private storage detail');
});
