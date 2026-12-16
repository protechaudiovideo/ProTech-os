// Run locally with: node --experimental-strip-types --test scripts/copy-live-files.test.ts
// No server test database, Vercel, or provider credentials are used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyLiveFiles } from './copy-live-files.ts';

const env = {
  VERCEL_ENV: 'production', COPY_LIVE_FILES: 'true', LIVE_DATABASE_URL: 'postgresql://snapshot.invalid/live',
  BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_demo_test', LIVE_BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_live_test',
};
type Dependencies = NonNullable<Parameters<typeof copyLiveFiles>[1]>;

function harness(source: Record<string, string>, dest: Record<string, string> = {}, refs = Object.keys(source)) {
  const reads: string[] = [];
  const writes: string[] = [];
  let active = 0;
  let peak = 0;
  function meta(key: string, token: string) {
    const demo = token === env.BLOB_READ_WRITE_TOKEN;
    assert.ok(demo || token === env.LIVE_BLOB_READ_WRITE_TOKEN);
    const body = (demo ? source : dest)[key];
    return {
      pathname: key, size: body.length, contentType: 'application/pdf',
      etag: demo ? 'original' : 'multipart',
      url: `https://${demo ? 'demo' : 'live'}.private.blob.vercel-storage.com/${key}`,
    };
  }
  const api = {
    async list({ token, cursor }: { token: string; cursor?: string }) {
      const keys = Object.keys(token === env.BLOB_READ_WRITE_TOKEN ? source : dest);
      const offset = Number(cursor ?? 0);
      return { blobs: keys.slice(offset, offset + 2).map(k => meta(k, token)), hasMore: keys.length > offset + 2, cursor: String(offset + 2) };
    },
    async get(key: string, { token, access }: { token: string; access: string }) {
      assert.equal(access, 'private');
      reads.push(key);
      const body = (token === env.BLOB_READ_WRITE_TOKEN ? source : dest)[key];
      return { statusCode: 200, stream: new Response(body).body!, blob: meta(key, token) };
    },
    async put(key: string, stream: ReadableStream, options: Record<string, unknown>) {
      assert.ok(stream instanceof ReadableStream);
      assert.equal(options.token, env.LIVE_BLOB_READ_WRITE_TOKEN);
      assert.equal(options.access, 'private');
      assert.equal(options.allowOverwrite, false);
      assert.equal(options.addRandomSuffix, false);
      assert.equal(options.contentType, 'application/pdf');
      assert.equal(dest[key], undefined);
      peak = Math.max(peak, ++active);
      writes.push(key);
      dest[key] = await new Response(stream).text();
      active--;
    },
    async head(key: string, { token }: { token: string }) {
      assert.equal(token, env.LIVE_BLOB_READ_WRITE_TOKEN);
      return meta(key, token);
    },
  };
  const deps = {
    api: api as unknown as Dependencies['api'],
    async references(url: string) {
      assert.equal(url, env.LIVE_DATABASE_URL);
      return new Set(refs);
    },
  };
  return { deps, writes, reads, dest, peak: () => peak };
}

test('production, distinct stores and an independent DB are mandatory before any I/O', async () => {
  let started = false;
  const deps = harness({}).deps;
  deps.references = async () => { started = true; return new Set<string>(); };
  for (const bad of [
    { VERCEL_ENV: 'preview' }, { COPY_LIVE_FILES: '' }, { LIVE_DATABASE_URL: '' },
    { REHEARSAL_DATABASE_URL: 'postgres://preview.invalid' }, { DATABASE_URL: 'postgresql://snapshot-pooler.invalid/shared' },
    { BLOB_READ_WRITE_TOKEN: '' }, { LIVE_BLOB_READ_WRITE_TOKEN: '' }, { LIVE_BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_DEMO_other' },
  ]) await assert.rejects(copyLiveFiles({ ...env, ...bad }, deps));
  assert.equal(started, false);
});

test('copies only referenced files, reports preexisting holes and resumes without a rewrite', async () => {
  const h = harness({ 'a/1': 'first', 'a/2': 'second', 'a/private': 'unrelated', 'a/3': 'third' },
    { 'a/2': 'second' }, ['a/1', 'a/2', 'a/3', 'a/4', 'a/1']);
  assert.deepEqual(await copyLiveFiles(env, h.deps), { referenced: 4, missingSource: 1, copied: 2, resumed: 1, verifiedBytes: 16 });
  assert.deepEqual(h.writes.sort(), ['a/1', 'a/3']);
  assert.equal(h.reads.includes('a/private'), false);
  assert.equal((await copyLiveFiles(env, h.deps)).resumed, 3);
  assert.equal(h.writes.length, 2);
});

test('a conflicting destination aborts even when sizes match and does not leak any path or credential', async () => {
  for (const data of ['123', '1234']) {
    const h = harness({ 'a/sensitive': 'abc' }, { 'a/sensitive': data });
    await assert.rejects(copyLiveFiles(env, h.deps), { message: 'Production private file copy incomplete. Verify configuration and counts before resuming.' });
    assert.deepEqual(h.writes, []);
  }
});

test('unsafe DB references and a completely missing source stop the copy', async () => {
  for (const key of ['https://untrusted.invalid', 'foo/../secrets', 'a/missing']) {
    const h = harness({ 'a/unrelated': 'never read' }, {}, [key]);
    await assert.rejects(copyLiveFiles(env, h.deps));
    assert.deepEqual(h.reads, []);
    assert.deepEqual(h.writes, []);
  }
});

test('bounds concurrent transfers', async () => {
  const h = harness(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`a/${i}`, 'one'])));
  assert.equal((await copyLiveFiles(env, h.deps)).copied, 20);
  assert.ok(h.peak() > 1 && h.peak() <= 8);
});

test('a lost upload response rechecks the destination and never writes twice', async () => {
  const h = harness({ 'projects/example': 'one' });
  const send = h.deps.api!.put;
  h.deps.api!.put = async (...args) => {
    await send(...args);
    throw new Error('connection lost');
  };
  assert.equal((await copyLiveFiles(env, h.deps)).copied, 1);
  assert.deepEqual(h.writes, ['projects/example']);
});

test('a temporary source outage retries only after confirming the destination is absent', async () => {
  const { BlobNotFoundError } = await import('@vercel/blob');
  const h = harness({ 'photos/example': 'value' });
  const api = h.deps.api!;
  const get = api.get;
  const head = api.head;
  let available = false;
  api.get = async (...args) => {
    if (!available) { available = true; throw new Error('try again'); }
    return get(...args);
  };
  api.head = async (...args) => {
    if (!h.writes.length) throw new BlobNotFoundError();
    return head(...args);
  };
  assert.equal((await copyLiveFiles(env, h.deps)).copied, 1);
  assert.equal(h.writes.length, 1);
});
