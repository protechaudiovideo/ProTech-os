// Phase 6 file move, import side: import codes (admin only, hashed, 24 hours, one app, revocable, used up when
// the export finishes), the import endpoint (prefix and size rules, storage keys per module, idempotency,
// pieces for big files, nothing overwritten), the checks, and the served export script's text.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { auditLog, datamoveFileChunks, datamoveFileCodes, datamoveFiles } from '@shared/schema';
import { agent, app, createUser, db, loggedIn, resetDb } from '../helpers';
import { setStorage } from '../../../server/platform/files';
import { CHUNK_BYTES, CONFIG_PLACEHOLDER } from '../../../server/datamove/files/import';
import { FILE_APPS } from '../../../server/datamove/files/apps';
import { bytes, memoryStorage, sha } from './files-helpers';

const mem = memoryStorage();
beforeAll(() => setStorage(mem.storage));
afterAll(() => setStorage(undefined));

const saved = { ...process.env };
afterEach(() => {
  for (const k of ['VERCEL_ENV', 'ALLOW_PRODUCTION_DATAMOVE']) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

let admin: Awaited<ReturnType<typeof loggedIn>>;
beforeEach(async () => {
  await resetDb();
  mem.files.clear();
  mem.puts.length = 0;
  await createUser({ email: 'ben@protech.example', name: 'Ben', role: 'admin' });
  await createUser({ email: 'pm@protech.example', name: 'Pat', role: 'project_manager' });
  admin = await loggedIn('ben@protech.example');
});

async function newCode(appKey: string) {
  const res = await admin.post(`/api/admin/datamove/files/apps/${appKey}/codes`);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const code = /\/api\/import-files\/script\/(ptfi_[A-Za-z0-9_-]+)'/.exec(res.body.command)![1]!;
  return { ...res.body, code } as { id: number; command: string; scriptUrl: string; hint: string; code: string };
}

/** The script's own requests: no session, no Origin, just the code. */
const script = {
  post: (route: string, code?: string) => {
    const r = request(app).post(`/api/import-files${route}`);
    return code ? r.set('Authorization', `Bearer ${code}`) : r;
  },
};

function upload(code: string, path: string, data: Buffer, opts: { size?: number; sha256?: string; idx?: number; count?: number; piece?: Buffer } = {}) {
  const size = opts.size ?? data.length;
  const count = opts.count ?? Math.max(1, Math.ceil(size / CHUNK_BYTES));
  return script
    .post('/upload', code)
    .set('Content-Type', 'application/octet-stream')
    .set('X-File-Path', encodeURIComponent(path))
    .set('X-File-Size', String(size))
    .set('X-File-Sha256', opts.sha256 ?? sha(data))
    .set('X-Chunk-Index', String(opts.idx ?? 0))
    .set('X-Chunk-Count', String(count))
    .send(opts.piece ?? data);
}

const UUID = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b';

describe('import codes', () => {
  it('only admins create them; the code is shown once and only its hash is kept', async () => {
    const pm = await loggedIn('pm@protech.example');
    expect((await pm.post('/api/admin/datamove/files/apps/protrack/codes')).status).toBe(403);
    expect((await agent().post('/api/admin/datamove/files/apps/protrack/codes')).status).toBe(401);
    expect((await admin.post('/api/admin/datamove/files/apps/kgear/codes')).status).toBe(404);

    const c = await newCode('protrack');
    expect(c.command).toBe(`curl -fsS 'http://127.0.0.1/api/import-files/script/${c.code}' | node -`);
    expect(c.code).toMatch(/^ptfi_[A-Za-z0-9_-]{32}$/);
    expect(c.hint).toBe(c.code.slice(-4));
    const [row] = await db.select().from(datamoveFileCodes).where(eq(datamoveFileCodes.id, c.id));
    expect(row!.codeHash).toBe(sha(Buffer.from(c.code)));
    expect(row!.expiresAt.getTime() - row!.createdAt.getTime()).toBe(24 * 3600 * 1000);
    const everything = JSON.stringify(await db.execute(sql`select * from datamove.file_codes`)) + JSON.stringify(await db.select().from(auditLog));
    expect(everything).not.toContain(c.code);
    // The overview never shows a code either.
    const overview = await admin.get('/api/admin/datamove/files');
    expect(overview.status).toBe(200);
    expect(JSON.stringify(overview.body)).not.toContain(c.code);
    expect(overview.body.apps.map((a: { key: string }) => a.key)).toEqual(['projects', 'protrack', 'rackbuilder', 'sign', 'inventory']);
    expect(overview.body.apps[1].codes[0]).toMatchObject({ hint: c.hint, status: 'open', createdBy: 'Ben' });
  });

  it('is required, must be valid, and expires after 24 hours', async () => {
    const c = await newCode('inventory');
    const body = { files: [] };
    expect((await script.post('/start').send(body)).status).toBe(401);
    expect((await script.post('/start', 'ptfi_wrongwrongwrongwrongwrongwrongwron').send(body)).status).toBe(401);
    expect((await script.post('/start', 'ptos_notanimportcode').send(body)).status).toBe(401);
    expect((await request(app).get('/api/import-files/script/ptfi_nope')).status).toBe(401);
    // A browser session is not a code.
    expect((await admin.post('/api/import-files/start').send(body)).status).toBe(401);
    expect((await script.post('/start', c.code).send(body)).status).toBe(200);

    await db.update(datamoveFileCodes).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(datamoveFileCodes.id, c.id));
    const expired = await script.post('/start', c.code).send(body);
    expect(expired.status).toBe(410);
    expect(expired.body.code).toBe('code_expired');
    expect((await request(app).get(`/api/import-files/script/${c.code}`)).status).toBe(410);
  });

  it('works for one app only, is used up when the export finishes, and can be revoked', async () => {
    const first = await newCode('protrack');
    const sign = await newCode('sign');
    // A new code for the same app revokes the older one; other apps keep theirs.
    const second = await newCode('protrack');
    const old = await script.post('/start', first.code).send({ files: [] });
    expect(old.status).toBe(410);
    expect(old.body.code).toBe('code_revoked');
    expect((await script.post('/start', sign.code).send({ files: [] })).status).toBe(200);

    // A ProTrack code cannot send Sign files.
    const pdf = Buffer.from('%PDF-1.7 test');
    const wrongApp = await upload(second.code, `agreements/${UUID}.pdf`, pdf);
    expect(wrongApp.status).toBe(400);
    expect(wrongApp.body.code).toBe('path_refused');

    const fin = await script.post('/finish', second.code).send({ stored: 0, skipped: 0, failed: 0, bytes: 0, failures: [] });
    expect(fin.status).toBe(200);
    const used = await upload(second.code, `uploads/${UUID}`, Buffer.from([0xff, 0xd8, 1]));
    expect(used.status).toBe(410);
    expect(used.body.code).toBe('code_used');

    const revoke = await admin.post(`/api/admin/datamove/files/codes/${sign.id}/revoke`);
    expect(revoke.status).toBe(200);
    expect(revoke.body.status).toBe('revoked');
    expect((await script.post('/start', sign.code).send({ files: [] })).status).toBe(410);
    expect((await admin.post(`/api/admin/datamove/files/codes/${sign.id}/revoke`)).status).toBe(404);
    expect(mem.files.size).toBe(0);
  });

  it('is refused in production until the final copy is allowed', async () => {
    const c = await newCode('sign');
    process.env.VERCEL_ENV = 'production';
    expect((await admin.post('/api/admin/datamove/files/apps/sign/codes')).status).toBe(403);
    expect((await script.post('/start', c.code).send({ files: [] })).status).toBe(403);
    process.env.ALLOW_PRODUCTION_DATAMOVE = 'true';
    expect((await script.post('/start', c.code).send({ files: [] })).status).toBe(200);
  });
});

describe('import endpoint', () => {
  it('stores each app’s files under the key its module reads, whatever the client says', async () => {
    const cases: Array<[string, string, string]> = [
      ['projects', 'manuals/1712345678901-ab12cd-Sonos_Arc.pdf', 'projects/manuals/1712345678901-ab12cd-Sonos_Arc.pdf'],
      ['projects', `project-documents/p-17/${UUID}-Floor_plan.pdf`, `projects/project-documents/p-17/${UUID}-Floor_plan.pdf`],
      ['protrack', `uploads/${UUID.toUpperCase()}`, `protrack/objects/uploads/${UUID}`],
      ['rackbuilder', `verified/${UUID}`, `rackbuilder/verified/${UUID}`],
      ['rackbuilder', `uploads/${UUID}`, `rackbuilder/uploads/${UUID}`],
      ['sign', `agreements/${UUID}.pdf`, `sign/agreements/${UUID}.pdf`],
      ['sign', `agreements/${UUID}.png`, `sign/agreements/${UUID}.png`],
      ['inventory', 'item-1712345678901-123456789.JPG', 'inventory/uploads/item-1712345678901-123456789.JPG'],
    ];
    for (const [appKey, path, key] of cases) {
      const c = await newCode(appKey);
      const data = bytes(1000 + path.length, path.length);
      const res = await upload(c.code, path, data).set('X-Storage-Key', 'core/evil').set('X-File-Key', '../../core/evil');
      expect(res.status, `${appKey} ${path}: ${JSON.stringify(res.body)}`).toBe(200);
      expect(res.body).toEqual({ status: 'stored', storageKey: key });
      expect(mem.files.get(key)!.data.equals(data)).toBe(true);
      const [row] = await db.select().from(datamoveFiles).where(eq(datamoveFiles.storageKey, key));
      expect(row).toMatchObject({ app: appKey, path, size: data.length, sha256: sha(data), codeId: c.id });
    }
    expect([...mem.files.keys()].some((k) => k.includes('evil'))).toBe(false);
  });

  it('the modules serve the imported files', async () => {
    const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), bytes(500)]);
    const trk = await newCode('protrack');
    expect((await upload(trk.code, `uploads/${UUID}`, photo)).status).toBe(200);
    const served = await admin.get(`/api/protrack/objects/uploads/${UUID}`);
    expect(served.status).toBe(200);
    expect(Buffer.from(served.body).equals(photo)).toBe(true);

    const inv = await newCode('inventory');
    expect((await upload(inv.code, 'item-1-2.jpg', photo)).status).toBe(200);
    const item = await admin.get('/api/inventory/_root/uploads/item-1-2.jpg');
    expect(item.status).toBe(200);
    expect(Buffer.from(item.body).equals(photo)).toBe(true);
  });

  it('refuses paths outside the app’s folders and files over the size cap', async () => {
    const c = await newCode('protrack');
    const data = Buffer.from('x');
    for (const bad of [`uploads/../${UUID}`, `/uploads/${UUID}`, `uploads/${UUID}/extra`, 'uploads/not-a-uuid', `.private/uploads/${UUID}`, `uploads\\${UUID}`, `manuals/a.pdf`, '']) {
      const res = await upload(c.code, bad, data);
      expect(res.status, bad).toBe(400);
    }
    const big = await upload(c.code, `uploads/${UUID}`, data, { size: 25 * 1024 * 1024 + 1, count: 9 });
    expect(big.status).toBe(413);
    expect(big.body.code).toBe('too_big');
    const tooBigCheck = await script.post('/check', c.code).send({ path: `uploads/${UUID}`, size: 26 * 1024 * 1024, sha256: sha(data) });
    expect(tooBigCheck.status).toBe(413);

    const start = await script.post('/start', c.code).send({ files: [{ path: `uploads/${UUID}`, size: 10 }, { path: 'manuals/x.pdf', size: 10 }, { path: `uploads/${UUID.replace('3f', '4f')}`, size: 30 * 1024 * 1024 }] });
    expect(start.status).toBe(200);
    expect(start.body).toMatchObject({ app: 'protrack', maxBytes: 25 * 1024 * 1024, chunkBytes: CHUNK_BYTES });
    expect(start.body.refused.map((r: { path: string }) => r.path)).toEqual(['manuals/x.pdf', `uploads/${UUID.replace('3f', '4f')}`]);

    const inv = await newCode('inventory');
    for (const bad of ['notes.txt', 'sub/item.jpg', '.hidden.jpg', 'item.jpg.exe']) expect((await upload(inv.code, bad, data)).status, bad).toBe(400);

    const [row] = await db.select().from(datamoveFileCodes).where(eq(datamoveFileCodes.id, c.id));
    expect(row!.rejected).toBe(10);
    expect(row!.rejections.at(-1)!.reason).toMatch(/at most/);
    expect(mem.files.size).toBe(0);
  });

  it('skips the same file sent again and never overwrites a different one', async () => {
    const c = await newCode('sign');
    const path = `agreements/${UUID}.pdf`;
    const pdf = Buffer.from('%PDF-1.7 signed agreement');
    expect((await script.post('/check', c.code).send({ path, size: pdf.length, sha256: sha(pdf) })).body).toEqual({ status: 'need' });
    expect((await upload(c.code, path, pdf)).body.status).toBe('stored');
    expect((await script.post('/check', c.code).send({ path, size: pdf.length, sha256: sha(pdf) })).body).toEqual({ status: 'have' });
    expect((await upload(c.code, path, pdf)).body).toEqual({ status: 'skipped' });
    // A later code (a rerun) skips it too.
    const again = await newCode('sign');
    expect((await upload(again.code, path, pdf)).body).toEqual({ status: 'skipped' });
    expect(mem.puts.filter((k) => k === `sign/${path}`)).toHaveLength(1);

    const other = Buffer.from('%PDF-1.7 a different file');
    const clash = await upload(again.code, path, other);
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe('different_file');
    expect((await script.post('/check', again.code).send({ path, size: other.length, sha256: sha(other) })).status).toBe(409);
    expect(mem.files.get(`sign/${path}`)!.data.equals(pdf)).toBe(true);
    expect((await db.select().from(datamoveFiles)).length).toBe(1);
  });

  it('checks size and SHA-256, and records a file already in storage from an interrupted attempt', async () => {
    const c = await newCode('rackbuilder');
    const data = bytes(2000);
    const path = `verified/${UUID}`;
    expect((await upload(c.code, path, data, { sha256: sha(Buffer.from('other')) })).body.code).toBe('sha256_mismatch');
    expect((await upload(c.code, path, data, { size: 1999 })).body.code).toBe('size_mismatch');
    expect(mem.files.size).toBe(0);

    // The bytes reached storage but the row was not written (the request died in between).
    await mem.storage.put(`rackbuilder/${path}`, data, 'application/octet-stream');
    expect((await upload(c.code, path, data)).body.status).toBe('stored');
    expect((await db.select().from(datamoveFiles)).length).toBe(1);
    // Something different already at the key is left alone.
    const path2 = `uploads/${UUID}`;
    await mem.storage.put(`rackbuilder/${path2}`, Buffer.from('made in ProTech OS'), 'image/png');
    const clash = await upload(c.code, path2, data);
    expect(clash.status).toBe(409);
    expect(mem.files.get(`rackbuilder/${path2}`)!.data.toString()).toBe('made in ProTech OS');
  });

  it('takes a big file in 3 MB pieces and stores it once complete', async () => {
    const c = await newCode('projects');
    const data = bytes(CHUNK_BYTES * 2 + 12345, 7);
    const path = 'manuals/1712345678901-ab12cd-Big_manual.pdf';
    const pieces = [0, 1, 2].map((i) => data.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES));
    // The wrong number of pieces, or a piece of the wrong size, is refused.
    expect((await upload(c.code, path, data, { count: 2, idx: 0, piece: pieces[0] })).body.code).toBe('bad_chunks');
    expect((await upload(c.code, path, data, { idx: 0, piece: pieces[1]!.subarray(0, 10) })).body.code).toBe('bad_chunks');
    // Out of order and one piece twice is fine.
    expect((await upload(c.code, path, data, { idx: 2, piece: pieces[2] })).body).toEqual({ status: 'partial', received: 1, of: 3 });
    expect((await upload(c.code, path, data, { idx: 0, piece: pieces[0] })).body).toEqual({ status: 'partial', received: 2, of: 3 });
    expect((await upload(c.code, path, data, { idx: 0, piece: pieces[0] })).body).toEqual({ status: 'partial', received: 2, of: 3 });
    expect(mem.files.size).toBe(0);
    expect((await upload(c.code, path, data, { idx: 1, piece: pieces[1] })).body.status).toBe('stored');
    expect(mem.files.get(`projects/${path}`)!.data.equals(data)).toBe(true);
    expect((await db.select().from(datamoveFileChunks)).length).toBe(0);
    // A file that changed between runs: old pieces are dropped, not mixed in.
    const path2 = 'manuals/1712345678901-ab12cd-Changed.pdf';
    const v1 = bytes(CHUNK_BYTES + 10, 1);
    const v2 = bytes(CHUNK_BYTES + 10, 2);
    await upload(c.code, path2, v1, { idx: 0, piece: v1.subarray(0, CHUNK_BYTES) });
    await upload(c.code, path2, v2, { idx: 1, piece: v2.subarray(CHUNK_BYTES) });
    expect((await upload(c.code, path2, v2, { idx: 0, piece: v2.subarray(0, CHUNK_BYTES) })).body.status).toBe('stored');
    expect(mem.files.get(`projects/${path2}`)!.data.equals(v2)).toBe(true);
  });
});

describe('checks', () => {
  it('compares what arrived with the export’s list and with the files module rows reference', async () => {
    const [ben] = await db.execute<{ id: string }>(sql`select id from core.users where email = 'ben@protech.example'`).then((r) => r.rows);
    const c = await newCode('rackbuilder');
    const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
    const files = ids.map((id, i) => ({ path: `verified/${id}`, data: bytes(100 + i, i) }));
    await script.post('/start', c.code).send({ files: [...files.map((f) => ({ path: f.path, size: f.data.length })), { path: 'verified/not-a-uuid', size: 5 }], notMoved: { 'tmp/': 2 } });
    for (const f of files.slice(0, 2)) expect((await upload(c.code, f.path, f.data)).status).toBe(200);
    // Rows that reference: one copied with the new key, one still with the app's /objects/ path, one never sent,
    // one made in ProTech OS itself.
    await mem.storage.put('rackbuilder/verified/44444444-4444-4444-8444-444444444444', Buffer.from('native'), 'image/png');
    for (const objectPath of [`rackbuilder/verified/${ids[0]}`, `/objects/verified/${ids[1]}`, '/objects/verified/55555555-5555-4555-8555-555555555555', 'rackbuilder/verified/44444444-4444-4444-8444-444444444444']) {
      await db.execute(sql`insert into rackbuilder.assets (owner_id, name, size, content_type, object_path, status) values (${ben!.id}, 'a', 1, 'image/png', ${objectPath}, 'ready')`);
    }
    const res = await admin.get('/api/admin/datamove/files/apps/rackbuilder/checks');
    expect(res.status).toBe(200);
    const byKind = Object.fromEntries(res.body.checks.map((x: { kind: string }) => [x.kind, x]));
    expect(byKind.received.status).toBe('fail');
    expect(byKind.received.message).toContain('listed 3 files');
    expect(byKind.received.message).toContain('2 of them arrived');
    expect(byKind.received.examples).toEqual([`verified/${ids[2]} (0.0 MB)`]);
    expect(byKind.refused.status).toBe('fail');
    expect(byKind.refused.message).toContain('tmp/ (2)');
    expect(byKind.summary.status).toBe('warn');
    expect(byKind.references.status).toBe('fail');
    expect(byKind.references.message).toBe('4 files are referenced by Rack Builder rows; 2 arrived through the file move, 1 were made in ProTech OS, 1 are missing.');
    expect(byKind.references.examples).toEqual(['asset /objects/verified/55555555-5555-4555-8555-555555555555 → rackbuilder/verified/55555555-5555-4555-8555-555555555555']);

    expect((await upload(c.code, files[2]!.path, files[2]!.data)).status).toBe(200);
    await script.post('/finish', c.code).send({ stored: 3, skipped: 0, failed: 1, bytes: 303, failures: [{ path: 'verified/not-a-uuid', reason: 'refused' }] });
    const after = Object.fromEntries((await admin.get('/api/admin/datamove/files/apps/rackbuilder/checks')).body.checks.map((x: { kind: string }) => [x.kind, x]));
    expect(after.received.status).toBe('pass');
    expect(after.summary).toMatchObject({ status: 'fail', message: 'The export finished: 3 sent, 0 already here, 1 failed (0.0 MB read).' });

    const overview = await admin.get('/api/admin/datamove/files');
    const rack = overview.body.apps.find((a: { key: string }) => a.key === 'rackbuilder');
    expect(rack.received).toEqual({ files: 3, bytes: 303 });
    expect(rack.codes[0]).toMatchObject({ status: 'finished', listed: { files: 4, bytes: 308 }, result: { stored: 3, failed: 1 } });
  });

  it('every app’s reference query runs against the real tables', async () => {
    for (const a of FILE_APPS) {
      const res = await admin.get(`/api/admin/datamove/files/apps/${a.key}/checks`);
      expect(res.status, a.key).toBe(200);
      expect(res.body.checks.find((x: { kind: string }) => x.kind === 'references').status, a.key).toBe('pass');
    }
  });
});

describe('the served export script', () => {
  const templatePath = 'server/assets/datamove/export-files.cjs';
  const template = readFileSync(templatePath, 'utf8');

  it('is the committed script with only the CONFIG line filled in, and holds no secrets', async () => {
    const c = await newCode('projects');
    const res = await request(app).get(`/api/import-files/script/${c.code}`).set('Host', 'os.example.test');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/javascript/);
    expect(res.headers['cache-control']).toBe('no-store');
    const text = res.text;
    const lines = text.split('\n');
    const tLines = template.split('\n');
    expect(lines.length).toBe(tLines.length);
    const diff = lines.map((l, i) => [l, tLines[i]] as const).filter(([a, b]) => a !== b);
    expect(diff).toEqual([[`const CONFIG = ${JSON.stringify({ app: 'projects', url: 'http://os.example.test/api/import-files', code: c.code })};`, CONFIG_PLACEHOLDER]]);
    // Its only secret is its own import code; nothing from the server's settings.
    expect(text.split(c.code)).toHaveLength(2);
    for (const k of ['DATABASE_URL', 'SETUP_TOKEN', 'CRON_SECRET', 'BLOB_READ_WRITE_TOKEN', 'DATA_ENCRYPTION_KEY']) {
      const v = process.env[k];
      if (v) expect(text).not.toContain(v);
    }
    expect(template).not.toMatch(/ptfi_[A-Za-z0-9]|ptos_|postgres:\/\/|Bearer [A-Za-z0-9]/);
    // No long random-looking strings (keys) in the reviewed text.
    expect(template.match(/[A-Za-z0-9+/_-]{40,}/g) ?? []).toEqual([]);
    expect((await db.select().from(datamoveFileCodes))[0]!.scriptFetchedAt).not.toBeNull();
  });

  it('only reads: no file writes, no storage changes, no other programs, and talks only to its own address', () => {
    const code = template.replace(/^\s*\/\/.*$/gm, '');
    for (const banned of [
      /writeFile|appendFile|createWriteStream|mkdir|rmdir|\brm\(|unlink|rename|copyFile|symlink|chmod|chown|truncate|utimes|\bopen(Sync)?\(/,
      /child_process|\bexec\(|spawn|execFile|worker_threads/,
      /\.save\(|\.delete\(|\.upload\(|\.copy\(|\.move\(|\.setMetadata\(|\.makePublic|\.createWriteStream|\.combine\(|\.deleteFiles/,
      /process\.env\.[A-Z_]+\s*=/,
      /\beval\(|new Function/,
    ]) {
      expect(code, String(banned)).not.toMatch(banned);
    }
    // The storage calls it makes are listing and downloading.
    expect([...code.matchAll(/(?:bucket|object|client)\.(\w+)\(/g)].map((m) => m[1]).sort()).toEqual(['bucket', 'download', 'file', 'getFiles']);
    // Every request goes to CONFIG.url.
    expect([...code.matchAll(/fetch\(([^,]+),/g)].map((m) => m[1])).toEqual(['`${CONFIG.url}${route}`']);
    expect(code).not.toMatch(/https?:\/\/(?!127\.0\.0\.1:1106)/);
    // It is valid Node syntax.
    execFileSync(process.execPath, ['--check', templatePath]);
  });
});
