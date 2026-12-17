import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { packages, unassignedPhotos, users } from '@shared/schema/protrack';
import { sha256 } from '../../../server/lib/crypto';
import { MAX_UPLOAD_BYTES, setStorage, type FileStorage } from '../../../server/platform/files';
import { readPackagePhoto, storageKeyFor } from '../../../server/protrack/photo-files';
import type { PhotoPin } from '../../../server/protrack/legacy-photo-manifest';
import { app, createUser, db, loggedIn, resetDb } from '../helpers';

const pins = vi.hoisted(() => new Map<string, PhotoPin>());
vi.mock('../../../server/protrack/legacy-photo-manifest', () => ({ legacyPhotos: pins }));

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const path = () => '/objects/uploads/' + randomUUID();
function pin(id: string, bytes = png) {
  pins.set(sha256(id), { size: bytes.length, digest: sha256(bytes) });
}
const files = new Map<string, Buffer>();
const storage: FileStorage = {
  kind: 'local',
  async get(key) { return files.get(key) ?? null; },
  async put(key, data) {
    if (files.has(key)) throw new Error('Already exists');
    files.set(key, data);
  },
  async delete() { throw new Error('Unexpected delete'); },
};
const fetchOriginal = vi.fn<typeof fetch>();
let userId: string;

beforeEach(async () => {
  await resetDb();
  pins.clear();
  files.clear();
  setStorage(storage);
  fetchOriginal.mockReset().mockImplementation(async () => new Response(new Uint8Array(png)));
  vi.stubGlobal('fetch', fetchOriginal);
  const [user] = await db.insert(users).values({ email: 'receiver@example.test' }).returning();
  userId = user.id;
});
afterEach(() => {
  vi.unstubAllGlobals();
  setStorage(undefined);
});

it('restores a missing package photo behind login and serves subsequent reads from private storage', async () => {
  const photo = path();
  pin(photo);
  await db.insert(packages).values({ userId, trackingNumber: '123456789123', carrier: 'ups', photos: [photo] });
  await createUser({ email: 'tech@example.test', role: 'technician' });
  const tech = await loggedIn('tech@example.test');
  const url = '/api/protrack' + photo;
  expect((await request(app).get(url)).status).toBe(401);
  expect(fetchOriginal).not.toHaveBeenCalled();
  for (let i = 0; i < 2; i++) {
    const result = await tech.get(url);
    expect(result.status).toBe(200);
    expect(result.headers['content-type']).toBe('image/png');
    expect(result.body).toEqual(png);
  }
  expect(files.get(storageKeyFor(photo))).toEqual(png);
  expect(fetchOriginal).toHaveBeenCalledExactlyOnceWith('https://protechtracker.replit.app' + photo,
    { redirect: 'error', credentials: 'omit', signal: expect.any(AbortSignal) });
});

it('never requests an unlisted, unreferenced or malformed path from the old host', async () => {
  const linked = path();
  const removed = path();
  await db.insert(unassignedPhotos).values({ userId, photoUrl: linked });
  pin(removed);
  for (const ref of [linked, removed, linked + '?secret', '../' + linked, 'https://example.test' + linked]) {
    expect(await readPackagePhoto(storage, ref)).toBeNull();
  }
  expect(fetchOriginal).not.toHaveBeenCalled();
});

it('limits parallel downloads, shares requests for the same unassigned photo and keeps a concurrent private copy', async () => {
  const photos = Array.from({ length: 7 }, path);
  await db.insert(unassignedPhotos).values(photos.map(photoUrl => ({ userId, photoUrl })));
  for (const photo of photos) pin(photo);
  let active = 0, peak = 0;
  fetchOriginal.mockImplementation(async url => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 20));
    if (String(url).endsWith(photos[0])) files.set(storageKeyFor(photos[0]), Buffer.from('already saved'));
    active--;
    return new Response(new Uint8Array(png));
  });
  const results = await Promise.all([...photos, photos[0]].map(photo => readPackagePhoto(storage, photo)));
  expect(results[0]?.toString()).toBe('already saved');
  expect(results.at(-1)).toEqual(results[0]);
  expect(results[1]).toEqual(png);
  expect(fetchOriginal).toHaveBeenCalledTimes(photos.length);
  expect(peak).toBeLessThanOrEqual(3);
});

it('rejects redirects, truncated or oversized streams, changed content and non-images, and retries after timeout', async () => {
  const photo = path();
  await db.insert(unassignedPhotos).values({ userId, photoUrl: photo });
  pin(photo);
  const wrong = Buffer.from(png);
  wrong[15] ^= 1;
  for (const result of [
    Response.redirect('https://example.test/other'),
    new Response(new Uint8Array(png), { headers: { 'content-length': String(26 * 1024 * 1024) } }),
    new Response(new Uint8Array(png.subarray(0, 20))),
    new Response(new Uint8Array(png.length + 1)),
    new Response(new Uint8Array(wrong)),
  ]) {
    fetchOriginal.mockResolvedValueOnce(result);
    expect(await readPackagePhoto(storage, photo)).toBeNull();
  }
  const html = Buffer.from('<html>Unrelated content</html>');
  pin(photo, html);
  fetchOriginal.mockResolvedValueOnce(new Response(new Uint8Array(html)));
  expect(await readPackagePhoto(storage, photo)).toBeNull();
  pin(photo);
  fetchOriginal.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'));
  await expect(readPackagePhoto(storage, photo)).rejects.toThrow('Timed out');
  expect(files.size).toBe(0);
  expect(await readPackagePhoto(storage, photo)).toEqual(png);
});

it('uses an expiring private link for an original larger than the response limit', async () => {
  const photo = path();
  const signedReadUrl = vi.fn(async () => 'https://private.example.test/photo');
  setStorage({ ...storage, signedReadUrl });
  files.set(storageKeyFor(photo), Buffer.alloc(MAX_UPLOAD_BYTES + 1));
  await createUser({ email: 'tech@example.test', role: 'technician' });
  const tech = await loggedIn('tech@example.test');
  const response = await tech.get('/api/protrack' + photo);
  expect(response.status).toBe(302);
  expect(response.headers.location).toBe('https://private.example.test/photo');
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(signedReadUrl).toHaveBeenCalledWith(storageKeyFor(photo), 300_000);
  expect(fetchOriginal).not.toHaveBeenCalled();
});
