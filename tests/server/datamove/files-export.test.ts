// Phase 6 file move, end to end: the exact one-line command from Admin → Data move → Files is run (curl | node -)
// inside a stand-in for each Replit app's folder, against a local fake of Replit file storage (a stand-in
// @google-cloud/storage package that reads a temp folder) or a temp uploads/ folder, and imports into this
// test server on 127.0.0.1. Nothing outside this machine is contacted.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { datamoveFileCodes, datamoveFiles } from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from '../helpers';
import { setStorage } from '../../../server/platform/files';
import { CHUNK_BYTES } from '../../../server/datamove/files/import';
import { bytes, memoryStorage } from './files-helpers';

const mem = memoryStorage();
let server: Server;
let port: number;
let root: string;
let admin: Awaited<ReturnType<typeof loggedIn>>;

// A stand-in for @google-cloud/storage: the calls the export makes, reading <FAKE_GCS_ROOT>/<bucket>/<object>.
// It records how it was set up and what was asked (outside the app's folder) so the test can check.
const FAKE_GCS = `
const fs = require('node:fs');
const path = require('node:path');
const log = (x) => fs.appendFileSync(process.env.FAKE_GCS_LOG, JSON.stringify(x) + '\\n');
function walk(dir, base = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name), base + e.name + '/') : [base + e.name]);
}
class Storage {
  constructor(opts) { log({ storage: opts }); }
  bucket(name) {
    const dir = path.join(process.env.FAKE_GCS_ROOT, name);
    return {
      async getFiles(q) {
        log({ getFiles: { bucket: name, ...q } });
        const all = walk(dir).sort().filter((n) => n.startsWith(q.prefix || ''));
        const start = q.pageToken ? Number(q.pageToken) : 0;
        const max = Math.min(q.maxResults || 1000, Number(process.env.FAKE_GCS_PAGE || 1000));
        const page = all.slice(start, start + max).map((n) => ({ name: n, metadata: { size: String(fs.statSync(path.join(dir, n)).size) } }));
        return [page, start + max < all.length ? { ...q, pageToken: String(start + max) } : null, {}];
      },
      file(n) {
        return { name: n, async download() { log({ download: n }); return [fs.readFileSync(path.join(dir, n))]; } };
      },
    };
  }
}
module.exports = { Storage };
`;

function put(file: string, data: Buffer | string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}

/** Every file under a folder with its size and modification time (to prove the export wrote nothing). */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const st = statSync(p);
      out[path.relative(dir, p)] = `${e.isDirectory() ? 'dir' : st.size}:${st.mtimeMs}`;
      if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out;
}

interface FakeApp { dir: string; bucket?: string; objects: Record<string, Buffer> }

/** A folder that looks like the app's Repl: package.json, the marker files, and the storage package. */
function makeApp(appKey: string): FakeApp {
  const dir = path.join(root, 'repl', appKey);
  const gcs = path.join(root, 'gcs');
  const objects: Record<string, Buffer> = {};
  const obj = (bucket: string, name: string, data: Buffer) => {
    put(path.join(gcs, bucket, name), data);
    objects[name] = data;
  };
  const u = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
  switch (appKey) {
    case 'projects':
      put(path.join(dir, 'package.json'), JSON.stringify({ name: 'rest-express', dependencies: { '@google-cloud/storage': '^7.19.0' } }));
      put(path.join(dir, 'shared/schema.ts'), 'export const productManuals = pgTable("product_manuals", {});');
      put(path.join(dir, 'node_modules/@google-cloud/storage/index.js'), FAKE_GCS);
      obj('prj-bucket', 'manuals/1712345678901-ab12cd-Sonos_Arc.pdf', Buffer.concat([Buffer.from('%PDF-1.7\n'), bytes(CHUNK_BYTES + 5000, 3)]));
      obj('prj-bucket', `project-documents/p-1/${u(1)}-Floor_plan.pdf`, Buffer.from('%PDF-1.7 plan'));
      obj('prj-bucket', '.private/something', Buffer.from('not listed: Projects keeps files at the top of its bucket'));
      return { dir, bucket: 'prj-bucket', objects };
    case 'protrack':
      put(path.join(dir, 'package.json'), JSON.stringify({ name: 'rest-express' }));
      put(path.join(dir, 'shared/schema.ts'), 'export const unassignedPhotos = pgTable("unassigned_photos", {});');
      put(path.join(dir, 'node_modules/@google-cloud/storage/index.js'), FAKE_GCS);
      obj('trk-bucket', `.private/uploads/${u(1)}`, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), bytes(2000, 1)]));
      obj('trk-bucket', `.private/uploads/${u(2)}`, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), bytes(CHUNK_BYTES * 2 + 77, 2)]));
      obj('trk-bucket', `.private/uploads/${u(3).toUpperCase()}`, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
      obj('trk-bucket', '.private/uploads/not-a-photo-id', Buffer.from('odd'));
      obj('trk-bucket', '.private/other/thing.bin', Buffer.from('other'));
      return { dir, bucket: 'trk-bucket', objects };
    case 'rackbuilder':
      put(path.join(dir, 'package.json'), JSON.stringify({ name: 'workspace' }));
      put(path.join(dir, 'artifacts/rack-builder/package.json'), JSON.stringify({ name: '@workspace/rack-builder' }));
      put(path.join(dir, 'artifacts/api-server/package.json'), JSON.stringify({ name: '@workspace/api-server' }));
      // pnpm: the package is only reachable from the api-server folder.
      put(path.join(dir, 'artifacts/api-server/node_modules/@google-cloud/storage/index.js'), FAKE_GCS);
      obj('rck-bucket', `.private/verified/${u(4)}`, bytes(3000, 4));
      obj('rck-bucket', `.private/uploads/${u(5)}`, bytes(10, 5));
      return { dir, bucket: 'rck-bucket', objects };
    case 'sign':
      put(path.join(dir, 'package.json'), JSON.stringify({ name: 'workspace' }));
      put(path.join(dir, 'artifacts/protech-sign/package.json'), JSON.stringify({ name: '@workspace/protech-sign' }));
      put(path.join(dir, 'artifacts/api-server/package.json'), JSON.stringify({ name: '@workspace/api-server' }));
      put(path.join(dir, 'artifacts/api-server/node_modules/@google-cloud/storage/index.js'), FAKE_GCS);
      obj('sgn-bucket', `.private/agreements/${u(6)}.pdf`, Buffer.from('%PDF-1.7 signed'));
      obj('sgn-bucket', `.private/agreements/${u(7)}.png`, Buffer.from([0x89, 0x50, 0x4e, 0x47, 9]));
      obj('sgn-bucket', `.private/uploads/${u(8)}`, Buffer.from('raw upload, not moved'));
      return { dir, bucket: 'sgn-bucket', objects };
    case 'inventory':
      put(path.join(dir, 'package.json'), JSON.stringify({ name: 'rest-express' }));
      put(path.join(dir, 'shared/schema.ts'), 'export const folders = pgTable("folders", {});');
      put(path.join(dir, 'server/voice-matching.ts'), '// stand-in');
      for (const [n, data] of [['item-1712345678901-1.jpg', Buffer.from([0xff, 0xd8, 1])], ['item-1712345678902-2.PNG', Buffer.from([0x89, 0x50, 0x4e, 0x47])]] as const) {
        put(path.join(dir, 'uploads', n), data);
        objects[n] = data;
      }
      mkdirSync(path.join(dir, 'uploads/thumbs'), { recursive: true });
      return { dir, objects };
    default:
      throw new Error(appKey);
  }
}

async function codeFor(appKey: string) {
  const res = await admin.post(`/api/admin/datamove/files/apps/${appKey}/codes`).set('Host', `127.0.0.1:${port}`).set('Origin', `http://127.0.0.1:${port}`);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: number; command: string };
}

/** Runs the pasted command the way a person would in the Replit Shell. */
function runCommand(command: string, cwd: string, env: Record<string, string> = {}) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    const child = spawn('sh', ['-c', command], {
      cwd,
      env: { PATH: process.env.PATH!, HOME: path.join(root, 'home'), NO_PROXY: '*', FAKE_GCS_ROOT: path.join(root, 'gcs'), FAKE_GCS_LOG: path.join(root, 'gcs.log'), ...env },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

function gcsLog() {
  return readFileSync(path.join(root, 'gcs.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

beforeAll(async () => {
  setStorage(mem.storage);
  await resetDb();
  await createUser({ email: 'ben@protech.example', name: 'Ben', role: 'admin' });
  admin = await loggedIn('ben@protech.example');
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  port = (server.address() as AddressInfo).port;
  root = mkdtempSync(path.join(tmpdir(), 'protech-file-export-'));
  mkdirSync(path.join(root, 'home'));
  writeFileSync(path.join(root, 'gcs.log'), '');
});

afterAll(async () => {
  setStorage(undefined);
  await new Promise((r) => server.close(r));
  rmSync(root, { recursive: true, force: true });
});

describe('export script, end to end', () => {
  const PRIVATE = (bucket: string) => ({ PRIVATE_OBJECT_DIR: `/${bucket}/.private` });

  it('ProTrack: lists and downloads only, pages through the listing, sends big photos in pieces, reports a refused path', async () => {
    const trk = makeApp('protrack');
    const before = { repl: snapshot(trk.dir), gcs: snapshot(path.join(root, 'gcs')) };
    const c = await codeFor('protrack');
    const run = await runCommand(c.command, trk.dir, { ...PRIVATE(trk.bucket!), FAKE_GCS_PAGE: '2' });
    expect(run.err).toBe('');
    expect(run.code).toBe(1); // one file failed
    expect(run.out).toContain('ProTech OS file export: ProTrack -> 127.0.0.1:');
    expect(run.out).toContain('Found 4 files');
    expect(run.out).toContain('Not part of this move: other/ 1 object(s)');
    expect(run.out).toMatch(/refused {2}uploads\/not-a-photo-id: Not one of ProTrack's file folders/);
    expect(run.out).toContain('Summary for ProTrack: 4 files found (6.0 MB); 3 sent, 0 already in ProTech OS, 1 failed');
    expect(run.out).toContain('ProTech OS now has 3 ProTrack files');

    for (const [name, data] of Object.entries(trk.objects)) {
      if (!name.startsWith('.private/uploads/') || name.endsWith('not-a-photo-id')) continue;
      const key = `protrack/objects/uploads/${name.slice('.private/uploads/'.length).toLowerCase()}`;
      expect(mem.files.get(key)?.data.equals(data), key).toBe(true);
    }
    expect([...mem.files.keys()].filter((k) => k.startsWith('protrack/'))).toHaveLength(3);

    // Read only: the app's folder and its storage are unchanged; the storage package was set up like the app's
    // (Replit's local sign-in on 127.0.0.1:1106) and only listed and downloaded.
    expect(snapshot(trk.dir)).toEqual(before.repl);
    expect(snapshot(path.join(root, 'gcs'))).toEqual(before.gcs);
    const log = gcsLog();
    expect(log[0].storage).toEqual({
      credentials: {
        audience: 'replit', subject_token_type: 'access_token', token_url: 'http://127.0.0.1:1106/token', type: 'external_account',
        credential_source: { url: 'http://127.0.0.1:1106/credential', format: { type: 'json', subject_token_field_name: 'access_token' } },
        universe_domain: 'googleapis.com',
      },
      projectId: '',
    });
    expect(new Set(log.flatMap((l) => Object.keys(l)))).toEqual(new Set(['storage', 'getFiles', 'download']));
    expect(log.filter((l) => l.getFiles).map((l) => l.getFiles.pageToken ?? null)).toEqual([null, '2', '4']);

    const [code] = await db.select().from(datamoveFileCodes).where(eq(datamoveFileCodes.id, c.id));
    expect(code!.finishedAt).not.toBeNull();
    expect(code!.manifest).toHaveLength(4);
    expect(code!.result).toMatchObject({ stored: 3, skipped: 0, failed: 1 });

    // Running it again with the used code is refused before anything is read.
    const again = await runCommand(c.command, trk.dir, PRIVATE(trk.bucket!));
    expect(again.err).toContain('error: 410'); // curl -f prints the status; node gets an empty script
    expect(again.out).toBe('');
    // A new code: everything already here is skipped.
    const rerun = await runCommand((await codeFor('protrack')).command, trk.dir, PRIVATE(trk.bucket!));
    expect(rerun.out).toContain('0 sent, 3 already in ProTech OS, 1 failed');
    expect(mem.puts.filter((k) => k.startsWith('protrack/'))).toHaveLength(3);
  });

  it('Projects, Rack Builder, Sign and Inventory: every file lands under its module key', async () => {
    const expected: Record<string, Array<[string, string]>> = {
      projects: [['manuals/1712345678901-ab12cd-Sonos_Arc.pdf', 'projects/manuals/1712345678901-ab12cd-Sonos_Arc.pdf'], ['project-documents/p-1/11111111-1111-4111-8111-111111111111-Floor_plan.pdf', 'projects/project-documents/p-1/11111111-1111-4111-8111-111111111111-Floor_plan.pdf']],
      rackbuilder: [['.private/verified/44444444-4444-4444-8444-444444444444', 'rackbuilder/verified/44444444-4444-4444-8444-444444444444'], ['.private/uploads/55555555-5555-4555-8555-555555555555', 'rackbuilder/uploads/55555555-5555-4555-8555-555555555555']],
      sign: [['.private/agreements/66666666-6666-4666-8666-666666666666.pdf', 'sign/agreements/66666666-6666-4666-8666-666666666666.pdf'], ['.private/agreements/77777777-7777-4777-8777-777777777777.png', 'sign/agreements/77777777-7777-4777-8777-777777777777.png']],
      inventory: [['item-1712345678901-1.jpg', 'inventory/uploads/item-1712345678901-1.jpg'], ['item-1712345678902-2.PNG', 'inventory/uploads/item-1712345678902-2.PNG']],
    };
    for (const appKey of Object.keys(expected)) {
      const fake = makeApp(appKey);
      const before = snapshot(fake.dir);
      const c = await codeFor(appKey);
      const run = await runCommand(c.command, fake.dir, fake.bucket ? PRIVATE(fake.bucket) : {});
      expect(run.err, appKey).toBe('');
      expect(run.code, `${appKey}\n${run.out}`).toBe(0);
      expect(run.out).toContain(', 0 failed;');
      for (const [object, key] of expected[appKey]!) expect(mem.files.get(key)?.data.equals(fake.objects[object]!), key).toBe(true);
      expect(await db.select().from(datamoveFiles).where(eq(datamoveFiles.app, appKey))).toHaveLength(2);
      expect(snapshot(fake.dir), appKey).toEqual(before);
    }
    expect(mem.files.has('projects/.private/something')).toBe(false);
    expect(mem.files.has('sign/uploads/88888888-8888-4888-8888-888888888888')).toBe(false);
  });

  it('refuses to run outside the expected app, and without the storage setting', async () => {
    const trkDir = path.join(root, 'repl', 'protrack');
    const c = await codeFor('projects');
    const wrong = await runCommand(c.command, trkDir, PRIVATE('trk-bucket'));
    expect(wrong.code).toBe(2);
    expect(wrong.err).toContain('is not the Projects app');
    expect(wrong.err).toContain('Nothing was changed.');
    const [code] = await db.select().from(datamoveFileCodes).where(eq(datamoveFileCodes.id, c.id));
    expect(code!.startedAt).toBeNull();

    const prjDir = path.join(root, 'repl', 'projects');
    const noDir = await runCommand(c.command, prjDir);
    expect(noDir.code).toBe(2);
    expect(noDir.err).toContain('PRIVATE_OBJECT_DIR is not set');

    // Not fetched from ProTech OS (no CONFIG): stops.
    const bare = await runCommand(`node - < ${JSON.stringify(path.resolve('server/assets/datamove/export-files.cjs'))}`, prjDir);
    expect(bare.code).toBe(2);
    expect(bare.err).toContain('must be fetched from ProTech OS');
  });
});
