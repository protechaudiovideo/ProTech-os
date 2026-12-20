import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { files } from '@shared/schema';
import { db, resetDb, createUser, loggedIn } from './helpers';
import { dtools } from '../../server/integrations/dtools';
import { setStorage } from '../../server/platform/files';
import { captureFile, sendHistoryFile } from '../../server/proposals/os/history-files';

const source = randomUUID();
const ref = { id: source, name: 'Agreement.pdf' };
const url = 'https://dtcloudprodstorage.blob.core.windows.net/tenants/abc/Agreement.pdf?sig=private';
const pdf = Buffer.from('%PDF-1.4\n%Fixture\n%%EOF\n');
const blobs = new Map<string, Buffer>();
const body = () => new Response(pdf, { headers: { 'content-type': 'application/pdf' } });
const retrieve = vi.fn(async (_url: URL, _init: RequestInit) => body());

beforeEach(async () => {
  await resetDb();
  vi.spyOn(dtools, 'file').mockResolvedValue({ ...ref, url });
  vi.stubGlobal('fetch', retrieve);
  blobs.clear();
  setStorage({
    kind: 'local',
    async put(key, bytes) {
      if (blobs.has(key)) throw new Error('Already exists');
      blobs.set(key, bytes);
    },
    async get(key) { return blobs.get(key) ?? null; },
    async delete(key) { blobs.delete(key); },
  });
});
afterEach(() => {
  setStorage(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  retrieve.mockReset();
});

describe('Private D-Tools history attachments', () => {
  it('verifies source bytes and reuses the original ID across retries and a missing blob', async () => {
    const first = await captureFile(db, source, ref);
    expect(first.fileId).toBeTruthy();
    expect(retrieve).toHaveBeenCalledWith(new URL(url), expect.objectContaining({ redirect: 'error', credentials: 'omit' }));
    expect(retrieve.mock.calls[0]![1].headers).toBeUndefined();
    expect(await captureFile(db, source, ref)).toEqual(first);
    expect(retrieve).toHaveBeenCalledTimes(1);
    blobs.clear();
    expect(await captureFile(db, source, ref)).toEqual(first);
    expect(blobs.size).toBe(1);
    const rows = await db.select().from(files);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain('sig=');
    const download = express();
    download.get('/', async (_req, res) => sendHistoryFile(db, first.fileId!, res));
    const result = await request(download).get('/').expect(200);
    expect(result.body).toEqual(pdf);
    expect(result.headers['content-disposition']).toContain('attachment; filename=Agreement.pdf');
    expect(result.headers['cache-control']).toBe('private, no-store');
    expect(result.headers['x-content-type-options']).toBe('nosniff');
    // The standard file routes cannot read or delete history, even for an editor.
    await createUser({ email: 'manager@example.invalid', role: 'admin' });
    const user = await loggedIn('manager@example.invalid');
    await user.get('/api/files/' + first.fileId).expect(404);
    await user.delete('/api/files/' + first.fileId).expect(404);
    blobs.set(rows[0]!.storageKey, Buffer.from('wrong bytes'));
    expect((await captureFile(db, source, ref)).fileId).toBeNull();
    await expect(sendHistoryFile(db, first.fileId!, {} as express.Response)).rejects.toMatchObject({ status: 404 });
  });

  it('reports only an unknown hostname and rejects credentials, ports and mismatched source IDs', async () => {
    vi.mocked(dtools.file).mockResolvedValueOnce({ ...ref, url: 'https://files.example/secret?sig=private' });
    expect(await captureFile(db, source, ref)).toEqual({ fileId: null, reason: 'Unrecognized storage host files.example' });
    for (const invalid of ['http://files.d-tools.com/fixture', 'https://user@files.d-tools.com/fixture', 'https://files.d-tools.com:8888/fixture']) {
      vi.mocked(dtools.file).mockResolvedValueOnce({ ...ref, url: invalid });
      expect((await captureFile(db, source, ref)).fileId).toBeNull();
    }
    vi.mocked(dtools.file).mockResolvedValueOnce({ id: randomUUID(), url });
    expect((await captureFile(db, source, ref)).fileId).toBeNull();
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('never accepts a partial response, error HTML, oversized file or corrupt existing object', async () => {
    for (const response of [
      new Response(pdf, { status: 206 }), new Response('<html>Sign in</html>'),
      new Response(pdf, { headers: { 'content-length': '999999999' } }),
      new Response(pdf, { headers: { 'content-length': '12345' } }),
    ]) {
      retrieve.mockResolvedValueOnce(response);
      expect((await captureFile(db, source, ref)).fileId).toBeNull();
    }
    expect(blobs.size).toBe(0);
    retrieve.mockRejectedValueOnce(new Error('token in URL ' + url));
    expect(await captureFile(db, source, ref)).toEqual({ fileId: null, reason: 'File download failed' });
    blobs.set('proposals-history/' + source, Buffer.from('different'));
    expect((await captureFile(db, source, ref)).fileId).toBeNull();
    expect(await db.select().from(files)).toHaveLength(0);
  });
});
