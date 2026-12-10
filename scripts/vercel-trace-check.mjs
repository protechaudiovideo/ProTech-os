// Starts the Vercel build of the server with only the files Vercel would ship, the way Vercel does.
//
// Vercel doesn't upload node_modules: it traces which files the handler imports (@vercel/nft) and ships those.
// A package loaded indirectly is left out, and the whole server then fails to start on Vercel while every local
// test passes (Rack Builder's pdf-parse, Dec 2026). This copies the traced files to an empty folder, starts the
// handler there with an unreachable database (it must answer 503, not crash), and loads pdf.js there too.
//
// Run after `npx vite build && node scripts/build-server.mjs --vercel` (CI does).
import { nodeFileTrace } from '@vercel/nft';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const entry = 'dist/vercel/handler.mjs';
if (!fs.existsSync(path.join(root, entry))) {
  console.error(`${entry} is missing: run node scripts/build-server.mjs --vercel first.`);
  process.exit(1);
}

const { fileList, warnings } = await nodeFileTrace([entry], { base: root, processCwd: root });
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'vercel-trace-'));
for (const file of fileList) {
  const from = path.join(root, file);
  const to = path.join(out, file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const stat = fs.lstatSync(from);
  if (stat.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), to);
  else if (stat.isFile()) fs.copyFileSync(from, to);
}
console.log(`Traced ${fileList.size} files (${warnings.size} tracer warnings) into ${out}`);

const run = (label, code) => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: out,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      VERCEL: '1',
      DATABASE_URL: 'postgres://nobody:nobody@127.0.0.1:1/none',
      SESSION_SECRET: 'trace-check-only-not-a-secret',
    },
    encoding: 'utf8',
    timeout: 60_000,
  });
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  if (r.status !== 0) {
    console.error(`FAIL ${label} (exit ${r.status ?? r.signal})\n${output}`);
    return false;
  }
  console.log(`ok   ${label}${output ? `\n${output.split('\n').slice(-3).join('\n')}` : ''}`);
  return true;
};

const results = [
  run(
    'the handler starts and answers /api/health without its database',
    `const { default: app } = await import('./${entry}');
     const server = app.listen(0, async () => {
       const r = await fetch('http://127.0.0.1:' + server.address().port + '/api/health');
       server.close();
       if (r.status >= 500 && r.status !== 503) { console.error('health answered', r.status); process.exit(1); }
       process.exit(0);
     });`,
  ),
  // The same imports as server/platform/pdf-parse.ts, resolved from the traced files only.
  run(
    'pdf.js loads from the traced files (Projects and Rack Builder PDF reading)',
    `await import('@napi-rs/canvas');
     const { PDFParse } = await import('pdf-parse');
     const worker = await import('pdf-parse/worker');
     PDFParse.setWorker(worker.getData());`,
  ),
  // Account Balances' readers and Sign's Word → PDF load the browser only when they run (server/balances/browser.ts,
  // server/sign/docx.ts): both packages must still ship. (The Chromium binary itself comes from vercel.json
  // includeFiles: node_modules/@sparticuz/chromium/bin.)
  run(
    'the headless browser packages load from the traced files (Account Balances readers, Sign Word → PDF)',
    `const puppeteer = (await import('puppeteer-core')).default;
     if (typeof puppeteer.launch !== 'function') { console.error('puppeteer-core has no launch'); process.exit(1); }
     const chromium = (await import('@sparticuz/chromium')).default;
     if (typeof chromium.executablePath !== 'function') { console.error('@sparticuz/chromium has no executablePath'); process.exit(1); }`,
  ),
];

fs.rmSync(out, { recursive: true, force: true });
process.exit(results.every(Boolean) ? 0 : 1);
