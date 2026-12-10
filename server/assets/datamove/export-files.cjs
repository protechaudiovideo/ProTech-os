// ProTech OS file export (Phase 6, docs/phase-6-plan.md "Files"). This is the reviewed script; ProTech OS serves
// it with only the CONFIG line filled in (the app, the ProTech OS address and the one-time import code).
//
// Run once in the Replit app's Shell, with the command from ProTech OS (Admin -> Data move -> Files):
//     curl -fsS '<address from ProTech OS>' | node -
//
// What it does:
//   1. Checks it runs inside the expected app (package.json name and the app's own files). Otherwise it stops.
//   2. Lists the app's files: Replit file storage through the app's own installed @google-cloud/storage package
//      and Replit's local storage sign-in (127.0.0.1:1106), exactly as the app itself reaches it; for Inventory,
//      the app's uploads/ folder.
//   3. Sends each file to ProTech OS with the import code, one file per request (a file over 3 MB in 3 MB
//      pieces), after asking whether ProTech OS already has it. Prints progress and a final summary.
//
// It only READS. It writes, changes and deletes nothing: not in the app's storage, not on this Repl's disk, not in
// the app's files. It talks only to Replit's storage (as the app does) and to the ProTech OS address in CONFIG.
'use strict';

const CONFIG = null; // filled in by ProTech OS when the script is fetched

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');

// Where each app keeps its files (the same rules as server/datamove/files/apps.ts in ProTech OS).
const APPS = {
  projects: {
    label: 'Projects',
    rootPackage: 'rest-express',
    markers: [{ file: 'shared/schema.ts', contains: '"product_manuals"' }],
    source: 'storage',
    packageFrom: 'package.json',
    // Manuals and project documents sit at the top of the app's bucket (the first part of PRIVATE_OBJECT_DIR).
    base: 'bucket',
    prefixes: ['manuals/', 'project-documents/'],
  },
  protrack: {
    label: 'ProTrack',
    rootPackage: 'rest-express',
    markers: [{ file: 'shared/schema.ts', contains: '"unassigned_photos"' }],
    source: 'storage',
    packageFrom: 'package.json',
    // Package photos: <PRIVATE_OBJECT_DIR>/uploads/<id>.
    base: 'private',
    prefixes: ['uploads/'],
  },
  rackbuilder: {
    label: 'Rack Builder',
    rootPackage: 'workspace',
    markers: [
      { file: 'artifacts/rack-builder/package.json', contains: '"@workspace/rack-builder"' },
      { file: 'artifacts/api-server/package.json', contains: '"@workspace/api-server"' },
    ],
    source: 'storage',
    packageFrom: 'artifacts/api-server/package.json',
    // Artwork and imports: <PRIVATE_OBJECT_DIR>/verified/<id> and uploads/<id>.
    base: 'private',
    prefixes: ['verified/', 'uploads/'],
  },
  sign: {
    label: 'Sign',
    rootPackage: 'workspace',
    markers: [
      { file: 'artifacts/protech-sign/package.json', contains: '"@workspace/protech-sign"' },
      { file: 'artifacts/api-server/package.json', contains: '"@workspace/api-server"' },
    ],
    source: 'storage',
    packageFrom: 'artifacts/api-server/package.json',
    // Agreements (PDFs, signatures, certificates): <PRIVATE_OBJECT_DIR>/agreements/<id>.<ext>.
    base: 'private',
    prefixes: ['agreements/'],
  },
  inventory: {
    label: 'Inventory',
    rootPackage: 'rest-express',
    markers: [{ file: 'shared/schema.ts', contains: 'pgTable("folders"' }, { file: 'server/voice-matching.ts' }],
    // Item photos in the app's own uploads/ folder.
    source: 'folder',
    folder: 'uploads',
  },
};

// Replit's local storage sign-in, the same settings the app's objectStorage.ts uses.
const REPLIT_SIDECAR_ENDPOINT = 'http://127.0.0.1:1106';
const WORKERS = 3;
const MB = 1024 * 1024;

const mb = (n) => `${(n / MB).toFixed(1)} MB`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stop(message, exitCode = 2) {
  console.error(`\nStopped: ${message}\nNothing was changed.`);
  process.exit(exitCode);
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** Refuses to run anywhere but the expected app's folder. */
function checkInsideApp(app, dir) {
  const pkgText = readText(path.join(dir, 'package.json'));
  let name = null;
  try {
    name = pkgText ? JSON.parse(pkgText).name : null;
  } catch {
    name = null;
  }
  if (name !== app.rootPackage) {
    stop(`this folder (${dir}) is not the ${app.label} app: its package.json name is ${JSON.stringify(name)}, expected ${JSON.stringify(app.rootPackage)}. Open the ${app.label} Repl's Shell and run the command there.`);
  }
  for (const m of app.markers) {
    const text = readText(path.join(dir, m.file));
    if (text === null || (m.contains && !text.includes(m.contains))) {
      stop(`this folder (${dir}) is not the ${app.label} app (${m.file}${m.contains ? ` with ${m.contains}` : ''} not found). Open the ${app.label} Repl's Shell and run the command there.`);
    }
  }
}

// == reading the app's files (read only)

/** Files in Replit file storage, read through the app's own @google-cloud/storage package. */
async function listStorage(app, dir) {
  const privateDir = (process.env.PRIVATE_OBJECT_DIR || '').trim();
  if (!privateDir) {
    stop("PRIVATE_OBJECT_DIR is not set in this Shell. It is the app's storage folder, e.g. /replit-objstore-<id>/.private (the Repl's Secrets or Object Storage tool shows it). Type: export PRIVATE_OBJECT_DIR='<that value>' and run the same command again.");
  }
  const parts = privateDir.split('/').filter(Boolean);
  if (!parts.length) stop('PRIVATE_OBJECT_DIR has no bucket name.');
  const bucketName = parts[0];
  let Storage;
  try {
    ({ Storage } = createRequire(path.join(dir, app.packageFrom))('@google-cloud/storage'));
  } catch {
    stop(`the app's @google-cloud/storage package is not installed in this Repl (looked from ${app.packageFrom}).`);
  }
  const client = new Storage({
    credentials: {
      audience: 'replit',
      subject_token_type: 'access_token',
      token_url: `${REPLIT_SIDECAR_ENDPOINT}/token`,
      type: 'external_account',
      credential_source: { url: `${REPLIT_SIDECAR_ENDPOINT}/credential`, format: { type: 'json', subject_token_field_name: 'access_token' } },
      universe_domain: 'googleapis.com',
    },
    projectId: '',
  });
  const bucket = client.bucket(bucketName);
  // 'bucket': paths are relative to the bucket; 'private': relative to PRIVATE_OBJECT_DIR.
  const root = app.base === 'private' && parts.length > 1 ? `${parts.slice(1).join('/')}/` : '';
  const listPrefixes = app.base === 'private' ? [root] : app.prefixes;
  const files = [];
  const notMoved = {};
  for (const prefix of listPrefixes) {
    let query = { prefix, autoPaginate: false, maxResults: 1000 };
    while (query) {
      const [page, next] = await bucket.getFiles(query);
      for (const f of page) {
        if (f.name.endsWith('/')) continue; // a folder marker, not a file
        const rel = f.name.slice(root.length);
        if (!app.prefixes.some((p) => rel.startsWith(p))) {
          const first = `${rel.split('/')[0]}/`;
          notMoved[first] = (notMoved[first] || 0) + 1;
          continue;
        }
        const object = bucket.file(f.name);
        files.push({ path: rel, size: Number(f.metadata && f.metadata.size), read: async () => (await object.download())[0] });
      }
      query = next && next.pageToken ? Object.assign({}, query, { pageToken: next.pageToken }) : null;
    }
  }
  return { files, notMoved, from: `bucket ${bucketName}${root ? `, folder ${root}` : ''}` };
}

/** Files in the app's own folder (Inventory's uploads/): plain files only, no sub-folders, no links. */
async function listFolder(app, dir) {
  const folder = path.join(dir, app.folder);
  let entries = [];
  try {
    entries = await fs.promises.readdir(folder, { withFileTypes: true });
  } catch {
    entries = [];
  }
  const files = [];
  const notMoved = {};
  for (const e of entries) {
    const full = path.join(folder, e.name);
    if (!e.isFile()) {
      const what = e.isDirectory() ? `${e.name}/` : `${e.name} (not a plain file)`;
      notMoved[what] = (notMoved[what] || 0) + 1;
      continue;
    }
    const st = await fs.promises.lstat(full);
    files.push({ path: e.name, size: st.size, read: () => fs.promises.readFile(full) });
  }
  return { files, notMoved, from: `folder ${app.folder}/` };
}

// == talking to ProTech OS

class Fatal extends Error {}

async function call(route, { json, body, headers } = {}) {
  const h = Object.assign({ Authorization: `Bearer ${CONFIG.code}` }, headers || {});
  // Only if Ben set it in this Shell: lets the request through Vercel's preview protection.
  if (process.env.VERCEL_AUTOMATION_BYPASS_SECRET) h['x-vercel-protection-bypass'] = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (json !== undefined) h['Content-Type'] = 'application/json';
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetch(`${CONFIG.url}${route}`, { method: 'POST', headers: h, body: json !== undefined ? JSON.stringify(json) : body });
    } catch (err) {
      if (attempt < 4) {
        await sleep(attempt * 2000);
        continue;
      }
      throw new Error(`cannot reach ProTech OS (${err && err.message})`);
    }
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text.slice(0, 200) || `HTTP ${res.status}` };
    }
    if (res.ok) return data;
    if ((res.status >= 500 || res.status === 429) && attempt < 4) {
      await sleep(attempt * 2000);
      continue;
    }
    const message = data.error || `HTTP ${res.status}`;
    if (res.status === 401 || res.status === 410 || (res.status === 403 && route === '/start')) throw new Fatal(message);
    throw new Error(message);
  }
}

async function sendFile(item, limits) {
  if (!(item.size <= limits.maxBytes)) throw new Error(`${mb(item.size)} is over the ${mb(limits.maxBytes)} limit`);
  const data = await item.read();
  if (data.length > limits.maxBytes) throw new Error(`${mb(data.length)} is over the ${mb(limits.maxBytes)} limit`);
  const sha256 = crypto.createHash('sha256').update(data).digest('hex');
  const check = await call('/check', { json: { path: item.path, size: data.length, sha256 } });
  if (check.status === 'have') return { status: 'skipped', bytes: data.length };
  const count = Math.max(1, Math.ceil(data.length / limits.chunkBytes));
  for (let i = 0; i < count; i++) {
    const piece = data.subarray(i * limits.chunkBytes, (i + 1) * limits.chunkBytes);
    const res = await call('/upload', {
      body: piece,
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Path': encodeURIComponent(item.path),
        'X-File-Size': String(data.length),
        'X-File-Sha256': sha256,
        'X-Chunk-Index': String(i),
        'X-Chunk-Count': String(count),
      },
    });
    if (res.status === 'skipped') return { status: 'skipped', bytes: data.length };
  }
  return { status: 'stored', bytes: data.length };
}

async function main() {
  if (!CONFIG || !CONFIG.app || !CONFIG.url || !CONFIG.code) stop('this script must be fetched from ProTech OS (Admin -> Data move -> Files gives the command).');
  if (typeof fetch !== 'function') stop('this needs Node 18 or newer.');
  const app = APPS[CONFIG.app];
  if (!app) stop(`unknown app ${JSON.stringify(CONFIG.app)}.`);
  const dir = process.cwd();
  checkInsideApp(app, dir);
  console.log(`ProTech OS file export: ${app.label} -> ${new URL(CONFIG.url).host}`);
  console.log('Reads only: nothing in this Repl or its storage is changed.\n');

  const listing = app.source === 'folder' ? await listFolder(app, dir) : await listStorage(app, dir);
  const listedBytes = listing.files.reduce((s, f) => s + f.size, 0);
  console.log(`Found ${listing.files.length} files (${mb(listedBytes)}) in ${listing.from}.`);
  for (const [k, n] of Object.entries(listing.notMoved)) console.log(`  Not part of this move: ${k} ${n} object(s)`);

  let start;
  try {
    start = await call('/start', { json: { files: listing.files.map((f) => ({ path: f.path, size: f.size })), notMoved: listing.notMoved } });
  } catch (err) {
    stop(`ProTech OS did not accept the export: ${err.message}`);
  }
  const limits = { maxBytes: start.maxBytes, chunkBytes: start.chunkBytes };
  const refused = new Map((start.refused || []).map((r) => [r.path, r.reason]));

  const failures = [];
  const totals = { stored: 0, skipped: 0, bytes: 0 };
  const width = String(listing.files.length).length;
  let done = 0;
  let fatal = null;
  const queue = listing.files.slice();
  async function worker() {
    while (queue.length && !fatal) {
      const item = queue.shift();
      let line;
      if (refused.has(item.path)) {
        failures.push({ path: item.path, reason: refused.get(item.path) });
        line = `refused  ${item.path}: ${refused.get(item.path)}`;
      } else {
        try {
          const r = await sendFile(item, limits);
          totals[r.status] += 1;
          totals.bytes += r.bytes;
          line = `${r.status === 'stored' ? 'sent    ' : 'had it  '} ${item.path} (${mb(r.bytes)})`;
        } catch (err) {
          if (err instanceof Fatal) fatal = err;
          failures.push({ path: item.path, reason: String((err && err.message) || err).slice(0, 300) });
          line = `FAILED   ${item.path}: ${err && err.message}`;
        }
      }
      done += 1;
      console.log(`[${String(done).padStart(width)}/${listing.files.length}] ${line}`);
    }
  }
  await Promise.all(Array.from({ length: WORKERS }, worker));
  if (fatal) stop(`ProTech OS stopped the export: ${fatal.message}`, 1);

  const summary = { stored: totals.stored, skipped: totals.skipped, failed: failures.length, bytes: totals.bytes, failures: failures.slice(0, 1000) };
  console.log(`\nSummary for ${app.label}: ${listing.files.length} files found (${mb(listedBytes)}); ${totals.stored} sent, ${totals.skipped} already in ProTech OS, ${failures.length} failed; ${mb(totals.bytes)} read.`);
  if (failures.length) {
    console.log('Failed:');
    for (const f of failures.slice(0, 50)) console.log(`  ${f.path}: ${f.reason}`);
    if (failures.length > 50) console.log(`  ... and ${failures.length - 50} more (listed in ProTech OS).`);
  }
  try {
    const fin = await call('/finish', { json: summary });
    console.log(`ProTech OS now has ${fin.received.files} ${app.label} files (${mb(fin.received.bytes)}). This import code is now used up.`);
  } catch (err) {
    console.log(`Could not send the summary to ProTech OS: ${err.message}`);
  }
  process.exitCode = failures.length ? 1 : 0;
}

main().catch((err) => stop(`unexpected error: ${(err && err.message) || err}`, 1));
