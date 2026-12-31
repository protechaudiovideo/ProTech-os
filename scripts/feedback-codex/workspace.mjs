// Only this parent touches the authenticated Git remote. Neither the model nor
// the verification processes receive the checkout used to authorize a push.
import { publishCandidate, withGitHub } from './publish.mjs';
import { execFile, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const trustedRemote = 'https://github.com/protechaudiovideo/ProTech-os.git';
const preview = 'claude/phase-5';
const mainHost = 'https://os.protechaudiovideo.com';
const demoHost = 'https://protech-os-demo.vercel.app';
const releaseActor = '41898282+github-actions[bot]@users.noreply.github.com';
const releaseInputs = ['package.json', 'package-lock.json', 'scripts/release-tree.sh', '.github/workflows/release.yml'];
const releaseScript = join(import.meta.dirname, '../release-tree.sh');
const sha = /^[a-f0-9]{40}$/;
const openJobs = new WeakMap();
const gitError = 'The isolated checkout could not be verified. Check repository access and the Git history.';
const review = 'These changes require a code review before release. The automatic release was held.';
const overlap = 'A branch or a shared file changed. Reconcile the request with the current release before continuing.';
const missingProof = 'The phone and desktop checks need matching views of the affected screen.';
const testFailure = 'The isolated checks did not pass. Review the changes and run the tests again.';
const unconfirmed = 'Publication could not be confirmed. Check the demo and live revisions before trying again.';
const dbFailure = 'The temporary test database could not be prepared. Check PostgreSQL on the development Mac.';
function requireCheck(ok, reason) {
  if (!ok) throw Object.assign(new Error(reason), {reason});
}

function baseEnv(home) {
  return {
    HOME: home, PATH: process.env.PATH, LANG: 'en_US.UTF-8', GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1',
  };
}

// No shell interpolation, no remote stderr, tokens or generated text in feedback.
async function command(cwd, program, args, {env, signal, reason = gitError, input, timeout = 120_000} = {}) {
  signal?.throwIfAborted();
  try {
    const execution = run(program, args, {cwd, env: env ?? baseEnv(cwd), signal: signal ?? undefined, timeout, maxBuffer: 4e6});
    execution.child.stdin.on('error', () => {}).end(input);
    return (await execution).stdout;
  } catch {
    signal?.throwIfAborted();
    requireCheck(false, reason);
  }
}

async function git(dir, args, options = {}) {
  return (await command(dir, '/usr/bin/git', [
    '--literal-pathspecs', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'core.attributesFile=/dev/null', '-c', 'commit.gpgSign=false', ...args,
  ], options)).trimEnd();
}

async function network(control, args, signal, reason) {
  return git(control, ['-c', 'credential.helper=osxkeychain', '-c', 'http.followRedirects=false', ...args], {
    env: baseEnv(process.env.HOME), signal, reason,
  });
}

async function references(control, signal) {
  const refs = await network(control, ['ls-remote', '--heads', trustedRemote, 'main', preview], signal);
  const heads = new Map(refs.split('\n').map(line => line.split('\t').reverse()));
  const main = heads.get('refs/heads/main'), demo = heads.get('refs/heads/' + preview);
  requireCheck(sha.test(main) && sha.test(demo), gitError);
  return {main, demo};
}

// Do not use linked worktrees. A scratch clone contains no local credentials,
// Git remotes or references to the owner's other branches.
async function checkout(control, destination, ref, signal) {
  await mkdir(destination, {mode: 0o700});
  await git(destination, ['init', '-q', '--template='], {signal});
  await git(destination, ['fetch', '--no-tags', '--depth=1', control, ref], {signal});
  await git(destination, ['checkout', '--detach', '-q', ref], {signal});
}

async function provision(control, signal) {
  // Install only the reviewed lockfile. Neither candidate code nor project
  // lifecycle scripts run during dependency resolution.
  const reason = 'Check Node 22 and the locked dependencies on the development Mac.';
  await command(control, 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'], {
    env: {...baseEnv(control), npm_config_cache: join(control, '.npm'), npm_config_userconfig: '/dev/null'},
    timeout: 300_000, signal, reason,
  });
}

async function copyPackages(control, destination, signal) {
  // APFS clones are independent copies, never shared writable links.
  const from = join(control, 'node_modules'), to = join(destination, 'node_modules');
  if (process.platform === 'darwin') {
    await command(control, '/bin/cp', ['-cR', from, to], {signal, reason: testFailure});
  } else {
    await cp(from, to, {recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE});
  }
}

// Allow a concurrently running release to finish before taking the build
// snapshot. Never fold someone else's pending demo changes into this job.
export async function verifiedBase(read, pause, attempts = 101) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const {main,demo,subject} = await read();
    if (subject === 'Release verified demo ' + demo) return {main,demo};
    if (attempt < attempts - 1) await pause();
  }
  requireCheck(false,overlap);
}

const sameHeads = (a, b) => a?.main === b.main && a?.demo === b.demo;
async function snapshot(control, signal, {plan = false, depth = 2} = {}) {
  let cached;
  const read = async () => {
    const heads = await references(control, signal);
    if (!sameHeads(cached, heads)) {
      await network(control, ['fetch', '--no-tags', '--depth=' + depth, trustedRemote, heads.main, heads.demo], signal);
      cached = {...heads, subject: await git(control, ['show', '-s', '--format=%s', heads.main], {signal})};
    }
    return cached;
  };
  return plan ? read() : verifiedBase(read, () => wait(15_000, null, {signal}));
}

export async function prepareWorkspace({repo, root, job, signal}) {
  requireCheck(isAbsolute(repo) && isAbsolute(root) && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(job.id)
    && ['plan', 'build'].includes(job.kind), gitError);
  const origin = await git(repo, ['remote', 'get-url', 'origin'], {signal});
  requireCheck([trustedRemote, trustedRemote.slice(0, -4)].includes(origin), gitError);
  await mkdir(root, {recursive: true, mode: 0o700});
  const dir = await mkdtemp(join(await realpath(root), 'workspace-'));
  const control = join(dir, 'control'), cwd = join(dir, 'source');
  try {
    await mkdir(control, {mode: 0o700});
    await git(control, ['init', '-q', '--template='], {signal});
    const {main, demo} = await snapshot(control, signal, {plan: job.kind === 'plan'});
    await git(control, ['checkout', '-q', '--detach', main], {signal});
    await checkout(control, cwd, main, signal);
    if (job.kind === 'build') {
      await provision(control, signal);
      await copyPackages(control, cwd, signal);
    }
    const handle = Object.freeze({cwd});
    openJobs.set(handle, {dir, control, cwd, main, demo, id: job.id, kind: job.kind, started: false});
    return handle;
  } catch (error) {
    await rm(dir, {recursive: true, force: true});
    throw error;
  }
}

export async function cleanupWorkspace(handle) {
  const state = openJobs.get(handle);
  if (!state) return;
  openJobs.delete(handle);
  await rm(state.dir, {recursive: true, force: true, maxRetries: 2});
}

const testFile = /^(?:(?:tests\/server|shared)\/.+\.test\.ts|tests\/e2e\/.+\.spec\.ts)$/;
const pathText = /^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/;
const source = /^(?:client\/src\/(?:pages|components)\/.+\.(?:tsx?|css)|shared\/.+\.ts|server\/(?:layout|projects|rackbuilder|conduit|origin|kgear|photos|inventory|engineering)\/.+\.ts)$/;
const protectedFile = /(?:^|\/)(?:admin|auth|access|config|schema|node_modules|generated|money|payments?|payroll|automations?|billing|sales|portal|balances|accounting|missioncontrol|autosms|integrations|credentials?|users?|sign|login|setup|webhooks?|jobs|tools|mcp|scripts|permissions?|security|secrets?|releases?|feedback|invitations|migrations?|roles?|workers?|schedules?|db|env|accounts?|purchasing|passwords?|stripe|api-keys?|tokens?|policies|policy|approval|global-setup|modules)(?:[./-]|$)/i;
const protectedCode = /(?:ptos_|sk-[a-z0-9_-]{16}|gh[pousr]_|xox[bpars]-|BEGIN [\w ]*PRIVATE KEY|authorization\s*:|bearer\s+[\w-]+|(?:password|secret|apiKey)\s*[:=]\s*['"]|['"](?:node:)?(?:child_process|worker_threads|vm|fs|net|dns|os|https?|tls|dgram|module)['"/]|process\.|\.env\b|[/.]git(?:[/'"]|$)|\.ssh|\.codex|[a-z]+:\/\/|\/\/[a-z0-9-]+\.[a-z]+\/|\b(?:fetch|eval|require|execSync|import|Function|atob|btoa)\s*\(|\b(?:isAdmin|hasScope|requireUser|requireAdmin|requireModule|principal|permissions?|localStorage|sessionStorage|dangerouslySetInnerHTML)\b|document\.cookie|\.skip\s*\(|\.(?:only|todo|fails)\s*\(|@ts-(?:ignore|nocheck)|design-exception:|@mcp skip)/i;

async function plainFile(cwd, path, limit) {
  const full = join(cwd, path);
  requireCheck(await realpath(full) === full, review);
  const file = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await file.stat();
    requireCheck(st.isFile() && st.nlink === 1 && st.size <= limit && !(st.mode & 0o111), review);
    const data = await file.readFile();
    requireCheck(!data.includes(0) && Buffer.from(data.toString()).equals(data), review);
    return data;
  } finally {
    await file.close();
  }
}

async function uiChecks(cwd) {
  try {
    const views = JSON.parse((await plainFile(cwd, '.tmp/feedback-proof/check.json', 12_000)).toString());
    const selector = s => typeof s === 'string' && s.length <= 250 && !!s.trim() && !/^[-]/.test(s) && !/[\0\r\n]/.test(s);
    requireCheck(Array.isArray(views) && views.length > 0 && views.length <= 4 && views.every(v =>
      typeof v.route === 'string' && /^\/[a-z0-9][a-z0-9/_-]{0,180}$/i.test(v.route)
      && ['admin', 'tech', 'pm', 'va'].some(r => v.user === r + '@e2e.test') && selector(v.ready)
      && (v.click === undefined || (Array.isArray(v.click) && v.click.length <= 6 && v.click.every(selector)))
      && (v.focus === undefined || selector(v.focus))), missingProof);
    return views;
  } catch { requireCheck(false, missingProof); }
}

// Diff through the parent's index only. No child-created .git metadata, config,
// dependencies, ignored files, executables, symlinks or deletes can enter this tree.
export async function reviewPatch({control, cwd, main}, {files, tests}) {
  requireCheck(Array.isArray(files) && files.length > 0 && files.length <= 20 && new Set(files).size === files.length
    && files.every(path => typeof path === 'string' && pathText.test(path) && path.length < 225
      && (source.test(path) || testFile.test(path)) && !protectedFile.test(path) && !path.includes('.generated.'))
    && files.some(path => !testFile.test(path)), review);
  requireCheck(Array.isArray(tests) && tests.length > 0 && tests.length <= 16
    && tests.every(t => typeof t === 'string' && pathText.test(t) && testFile.test(t)), testFailure);
  const changed = await git(control, ['--work-tree=' + cwd, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']);
  const rows = changed.split('\0').filter(Boolean);
  requireCheck(rows.length === files.length && rows.every(entry => /^(?: M|\?\?) /.test(entry) && files.includes(entry.slice(3))), review);
  for (const path of files) {
    const data = await plainFile(cwd, path, 700_000);
    const hash = await git(control, ['hash-object', '-w', '--stdin'], {input: data});
    await git(control, ['update-index', '--add', '--cacheinfo', '100644,' + hash + ',' + path]);
  }
  await git(control, ['diff', '--cached', '--check', main], {reason: review});
  const diff = await stagedDiff(control, main);
  const edits = diff.split('\n').filter(line => /^[+-]/.test(line) && !/^(\+\+\+ |--- )/.test(line));
  requireCheck(edits.length > 0 && edits.length <= 900 && diff.length <= 120_000 && !diff.includes('Binary files ')
    && !edits.some(line => protectedCode.test(line)), review);
  const suite = [...new Set([...tests, ...files.filter(p => testFile.test(p))])];
  for (const test of suite) {
    const row = await git(control, ['ls-files', '-s', '--', test]);
    requireCheck(row.startsWith('100644 ') && row.endsWith('\t' + test), testFailure);
  }
  const ui = files.some(path => path.startsWith('client/') || path === 'shared/layout/devices.ts');
  if (ui) requireCheck(suite.some(path => path.startsWith('tests/e2e/')), missingProof);
  return {tree: await git(control, ['write-tree']), diff, suite, views: ui ? await uiChecks(cwd) : []};
}

function stagedDiff(control, main) {
  return command(control, '/usr/bin/git', ['diff', '--cached', '--no-renames', '--no-ext-diff',
    '--no-textconv', '--full-index', '--no-color', main, '--']);
}

// Keep the exact approved bytes, even if the source checkout changes later.
// A clean textual merge is insufficient when another release edited the file.
export async function refreshCandidate(previous, {main, demo}, patch, files, signal) {
  const {control} = previous;
  const options = {signal, reason: overlap};
  requireCheck([main, demo].every(value => sha.test(value)) && main !== previous.main && demo !== previous.demo, overlap);
  const inputs = [...files, ...patch.suite, ...releaseInputs, 'scripts/feedback-codex', '.gitattributes',
    'tests/server/auth.test.ts', 'tests/server/mcp-coverage.test.ts', 'tests/e2e/ui-policy.spec.ts'];
  for (const [base, tip] of [[previous.main, main], [previous.demo, demo]]) {
    await git(control, ['merge-base', '--is-ancestor', base, tip], options);
    await git(control, ['diff', '--quiet', '--no-ext-diff', '--no-textconv', base, tip, '--', ...inputs], options);
  }
  const record = await git(control, ['show', '-s', '--format=%s%n%ce', main], options);
  requireCheck(record === 'Release verified demo ' + demo + '\n' + releaseActor, overlap);
  await verifyPinnedWorkflow(control, demo);
  await git(control, ['read-tree', main], options);
  await command(control, '/usr/bin/git', ['apply', '--cached', '--whitespace=error'], {...options, input: patch.diff});
  requireCheck(await stagedDiff(control, main) === patch.diff, overlap);
  const tree = await git(control, ['write-tree'], options);
  await git(control, ['diff', '--quiet', '--no-ext-diff', '--no-textconv', patch.tree, tree, '--', ...files], options);
  // The original workspace owns the package copies. The database and all
  // comparison evidence must be new for each validated pair of base revisions.
  const dir = await mkdtemp(join(dirname(control), 'refresh-'));
  const proof = join(previous.proofRoot, main);
  await mkdir(proof, {mode: 0o700});
  await writeFile(join(proof, main + '.patch'), patch.diff, {flag: 'wx', mode: 0o600});
  return {state: {...previous, main, demo, dir, proof}, patch: {...patch, tree}};
}

export async function assemblePreview({control, main, demo, id}, {tree, diff}) {
  const subject = await git(control, ['show', '-s', '--format=%s', main]);
  requireCheck(subject === 'Release verified demo ' + demo, overlap);
  await git(control, ['diff', '--quiet', main, demo, '--', ...releaseInputs], {reason: overlap});
  await git(control, ['read-tree', demo]);
  await command(control, '/usr/bin/git', ['apply', '--cached', '--whitespace=error'], {input: diff, reason: overlap});
  const previewTree = await git(control, ['write-tree']);
  // This temporary commit exists only for the release-tree comparison.
  // The signed-in GitHub account creates the actual remote commit.
  const author = 'Local verification', email = 'verification@localhost.invalid';
  const demoSha = await git(control, ['commit-tree', previewTree, '-p', demo, '-m', 'Implement approved feedback ' + id],
    {env: {...baseEnv(control), GIT_AUTHOR_NAME: author, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: author, GIT_COMMITTER_EMAIL: email}});
  const assembled = await command(control, '/bin/bash', [releaseScript, demo, demoSha, main], {reason: overlap});
  requireCheck(assembled.trim() === tree, overlap);
  return demoSha;
}

async function freePort() {
  const socket = createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

// A brand new cluster, no inherited PG* or app environment, non-superuser test
// roles and different random credentials per run. Never truncate a host database.
export async function withFixtures({dir, control}, runTests, signal) {
  const storage = join(dir, 'postgres');
  const port = await freePort();
  const secret = () => randomBytes(24).toString('hex');
  const admin = secret(), user = secret();
  const pass = join(dir, 'init-password');
  await writeFile(pass, admin + '\n', {flag: 'wx', mode: 0o600});
  const pg = (cmd, args, abort = signal) => command(dir, cmd, args, {env: baseEnv(dir), signal: abort, reason: dbFailure});
  await pg('initdb', ['-D', storage, '-U', 'postgres', '--auth=scram-sha-256', '--pwfile=' + pass, '--no-locale', '--encoding=UTF8']);
  await pg('pg_ctl', ['-D', storage, '-l', join(dir, 'pg.log'), '-o', "-F -h 127.0.0.1 -k '' -p " + port, '-w', 'start']);
  try {
    const {Client} = createRequire(join(control, 'package.json'))('pg');
    const client = new Client({host: '127.0.0.1', port, user: 'postgres', password: admin, database: 'postgres', connectionTimeoutMillis: 4000});
    try {
      await client.connect();
      const result = await client.query("select current_setting('data_directory') as dir");
      requireCheck(result.rows[0].dir === storage, dbFailure);
      await client.query("CREATE ROLE fixture LOGIN PASSWORD '" + user + "'");
      await client.query('CREATE DATABASE protech_os_test OWNER fixture');
      await client.query('CREATE DATABASE protech_os_e2e OWNER fixture');
    } finally { await client.end(); }
    const url = 'postgres://fixture:' + user + '@127.0.0.1:' + port + '/protech_os_';
    return await runTests({TEST_DATABASE_URL: url + 'test', E2E_DATABASE_URL: url + 'e2e', E2E_PORT: String(await freePort())});
  } finally {
    await pg('pg_ctl', ['-D', storage, '-m', 'immediate', '-w', 'stop'], null);
  }
}

// The agent's checkout is never executed. Checks run in separately reconstructed
// candidates with their own sandbox, private temporary home and loopback only.
export function seatbelt(cwd, tools) {
  const readers = ['/System', '/usr', '/bin', '/sbin', '/Library/Developer', '/Library/Fonts',
    '/Applications/Xcode.app', '/Applications/Google Chrome.app', '/dev', ...tools];
  return [
    '(version 1)(allow default)(deny file-read* file-write* network* signal)(import "system.sb")',
    '(deny mach-lookup (global-name "com.apple.securityd")(global-name "com.apple.trustd")(global-name "com.apple.systemevents"))',
    '(allow file-read* (literal "/private/etc/hosts") (literal "/private/etc/resolv.conf"))',
    // Headless browsers allocate private launch sockets under the Darwin temp
    // folder even with TMPDIR and the fixture user's home set explicitly.
    '(allow network* file-read* file-write* (regex #"^/private/var/folders/[^/]+/[^/]+/T/(com[.]google[.]Chrome[.][a-zA-Z0-9]+|org[.]chromium[.][a-zA-Z0-9]+|com[.]apple[.]WebKit[^/]*)(/|$)"))',
    '(allow process-exec process-fork sysctl-read file-read-metadata)',
    '(allow file-read* ' + readers.map(p => '(subpath ' + JSON.stringify(p) + ')').join(' ') + ')',
    '(allow file-read* file-write* (subpath ' + JSON.stringify(cwd) + ') (literal "/dev/null"))',
    '(allow network* (subpath ' + JSON.stringify(cwd) + '))',
    '(allow network-outbound (remote ip "localhost:*"))',
    '(allow network-bind network-inbound (local ip "*:*"))',
    '(allow signal (target same-sandbox))',
  ].join('\n');
}

async function testContext(cwd, db, signal) {
  requireCheck(process.platform === 'darwin', 'The automated release checks require a macOS sandbox.');
  const home = join(cwd, '.tmp', 'home');
  // Chrome checks the default Downloads directory even when Playwright
  // sets its own destination. Keep both locations inside the fixture.
  await mkdir(join(home, 'Downloads'), {recursive: true, mode: 0o700});
  const nodeHome = dirname(dirname(await realpath(process.execPath)));
  const gitBin = dirname((await command(cwd, '/usr/bin/xcrun', ['--find', 'git'], {env: baseEnv(process.env.HOME)})).trim());
  const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(process.env.HOME, 'Library/Caches/ms-playwright');
  const env = {
    ...baseEnv(home), PATH: [join(nodeHome, 'bin'), gitBin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    CFFIXED_USER_HOME: home, TMPDIR: home, PLAYWRIGHT_BROWSERS_PATH: browsers, PW_CHROMIUM_PATH: process.env.PW_CHROMIUM_PATH || '',
    ...db, OUTBOUND_ENABLED: 'false', CI: '1', npm_config_offline: 'true', npm_config_yes: 'false',
  };
  const profile = seatbelt(cwd, [nodeHome, browsers]);
  return (args, reason = testFailure, overrides = {}) => {
    signal?.throwIfAborted();
    const child = spawn('/usr/bin/sandbox-exec', ['-p', profile, ...args], {
      cwd, detached: true, env: {...env, ...overrides}, stdio: 'ignore',
    });
    const stop = () => { if (child.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already stopped */ } };
    const timer = setTimeout(stop, 12 * 60_000);
    signal?.addEventListener('abort', stop, {once: true});
    const done = new Promise(resolve => {
      child.once('error', () => resolve(false));
      child.once('exit', code => resolve(code === 0));
    }).finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      stop();
    });
    return {
      stop, done,
      async check() {
        const ok = await done;
        signal?.throwIfAborted();
        requireCheck(ok, reason);
      },
    };
  };
}

// Allow one clean browser restart only when the inspector did not finish
// writing a report. Completed measurements, including errors, are final.
export async function inspectScreen(report, inspect, signal) {
  try {
    await inspect();
  } catch (error) {
    signal?.throwIfAborted();
    const unfinished = await lstat(report).then(() => false, e => e.code === 'ENOENT');
    if (!unfinished || error?.reason !== missingProof) throw error;
    await inspect();
  }
}

async function capture(cwd, runTest, db, views, proof, phase, signal) {
  const local = {
    NODE_ENV: 'test', DATABASE_URL: db.E2E_DATABASE_URL, PORT: db.E2E_PORT,
    DATA_ENCRYPTION_KEY: 'ZTJlLXRlc3Qta2V5LW5vdC1zZWNyZXQtMDEyMzQ1Njc=',
    SETUP_TOKEN: 'e2e-setup-token-0123456789abcdef', LOCAL_FILES_DIR: '.tmp/files', SERVE_BUILT: '1',
  };
  await runTest(['node_modules/.bin/tsx', 'tests/e2e/prepare-db.ts'], dbFailure, local).check();
  await runTest(['node_modules/.bin/vite', 'build', '--logLevel', 'error']).check();
  const app = runTest(['node_modules/.bin/tsx', 'server/index.ts'], missingProof, local);
  const url = 'http://127.0.0.1:' + db.E2E_PORT + '/api/health';
  try {
    let ready = false;
    for (let attempt = 0; attempt < 90; attempt++) {
      if (await Promise.race([app.done.then(() => true), wait(500, false, {signal})])) break;
      if (await fetch(url, {redirect: 'error', signal: AbortSignal.timeout(1500)}).then(r => r.ok).catch(() => false)) {
        ready = true;
        break;
      }
    }
    requireCheck(ready, missingProof);
    for (const [i, view] of views.entries()) {
      for (const theme of ['light', 'dark']) {
        const key = i + '-' + theme;
        const folder = join(cwd, '.tmp', 'captures', key);
        await mkdir(folder, {recursive: true});
        if (phase === 'after') await cp(join(proof, key, 'before.json'), join(folder, 'before.json'));
        const inspect = () => runTest(['node', '.agents/skills/protech-frontend/scripts/inspect.mjs', view.route, phase, folder,
          '--user', view.user, '--theme', theme, '--ready', view.ready, ...(view.click ?? []).flatMap(s => ['--click', s]),
          ...(view.focus ? ['--focus', view.focus] : [])], missingProof, local).check();
        await inspectScreen(join(folder, phase + '.json'), inspect, signal);
        const details = await plainFile(cwd, '.tmp/captures/' + key + '/' + phase + '.json', 500_000);
        const report = JSON.parse(details);
        const saved = join(proof, key);
        await mkdir(saved, {recursive: true});
        for (const name of ['phone', 'desktop', 'narrow', 'tablet']) {
          const screen = report.views[name];
          requireCheck(screen?.errors?.length === 0 && !screen.review.some(s => s.startsWith('Fewer visible rows')), missingProof);
          const file = phase + '-' + name + '.png';
          const image = join(folder, file);
          requireCheck((await realpath(image)) === image && (await lstat(image)).isFile(), missingProof);
          await cp(image, join(saved, file), {force: false, errorOnExist: true});
        }
        await writeFile(join(saved, phase + '.json'), details, {flag: 'wx'});
      }
    }
  } finally { app.stop(); await app.done; }
}

export async function testCandidates(state, {suite, diff, views}, signal) {
  const {dir, control, main, demo, id} = state;
  const proof = state.proof ?? join(dirname(dir), 'proof', id);
  const candidates = [main, demo];
  await withFixtures(state, async db => {
    for (const ref of candidates) {
      // Keep tsx and WebKit socket names below Darwin's Unix path limit.
      const scratch = await mkdtemp('/private/tmp/protech-review-');
      try {
        const cwd = join(scratch, 'candidate');
        await checkout(control, cwd, ref, signal);
        await copyPackages(control, cwd, signal);
        const runTest = await testContext(cwd, db, signal);
        if (views.length && ref === main) await capture(cwd, runTest, db, views, proof, 'before', signal);
        await command(cwd, '/usr/bin/git', ['apply', '--whitespace=error'], {signal, input: diff, reason: overlap});
        await runTest(['npm', 'run', 'check'], 'The application checks failed. Inspect the candidate before releasing.').check();
        const serverTests = new Set(['tests/server/auth.test.ts', 'tests/server/mcp-coverage.test.ts',
          ...suite.filter(path => path.endsWith('.test.ts'))]);
        await runTest(['npm', 'test', '--', ...serverTests]).check();
        const browserTests = new Set(suite.filter(path => path.endsWith('.spec.ts')));
        if (views.length) browserTests.add('tests/e2e/ui-policy.spec.ts');
        if (browserTests.size) {
          await runTest(['npm', 'run', 'test:e2e', '--', '--trace', 'off',
            ...[...browserTests].map(f => f.replaceAll('.', '\\.') + '$')], 'The browser checks failed. Review the phone and desktop results.').check();
        }
        if (views.length && ref === main) await capture(cwd, runTest, db, views, proof, 'after', signal);
      } finally { await rm(scratch, {recursive: true, force: true, maxRetries: 2}); }
    }
  }, signal);
}

export function verifyReleaseCommit({main, demoSha, tree}, productionSha, record) {
  const [actual, parent, releaseTree, subject] = record.trimEnd().split('\n');
  requireCheck([actual, main, tree, productionSha, demoSha].every(id => sha.test(id))
    && actual === productionSha && parent === main && releaseTree === tree
    && subject === 'Release verified demo ' + demoSha, unconfirmed);
}

export async function isDeployed(response, expected, demoSha = null) {
  return response.status === 200 && !response.redirected && sha.test(expected)
    && response.headers.get('X-ProTech-Commit') === expected
    && (!demoSha || (sha.test(demoSha) && response.headers.get('X-ProTech-Demo') === demoSha))
    && /^[0-9a-f]{24}$/.test(response.headers.get('X-ProTech-Revision') ?? '')
    && (await response.json())?.ok === true;
}

async function health(host, commit, demoSha) {
  try {
    const response = await fetch(host + '/api/health', {
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
    });
    return await isDeployed(response, commit, demoSha);
  } catch { return false; }
}

// Trust the installed, reviewed release gate only. A newer workflow must
// first be reviewed and installed with the worker. In particular, the GitHub
// action checks the exact project's Vercel status before promoting the tree.
export async function verifyPinnedWorkflow(control, demoSha) {
  requireCheck(sha.test(demoSha), review);
  for (const file of ['.github/workflows/release.yml', 'scripts/release-tree.sh']) {
    const pinned = await readFile(join(import.meta.dirname, '../..', file), 'utf8');
    const published = await command(control, '/usr/bin/git', ['show', demoSha + ':' + file]);
    requireCheck(pinned.length > 100 && pinned === published, 'The release checks changed. Review and update the Mac worker.');
  }
}

export function isProtectedPreview(response) {
  if (response.status !== 302) return false;
  const location = URL.parse(response.headers.get('location') ?? '');
  return location?.origin === 'https://vercel.com' && location.pathname === '/sso-api' && !location.username && !location.password;
}

export function vercelStatus(data, demoSha) {
  if (data?.sha !== demoSha || !sha.test(demoSha) || !Array.isArray(data.statuses)) return 'pending';
  const matches = data.statuses.filter(row => row?.context === 'Vercel'
    && typeof row.target_url === 'string' && row.target_url.startsWith('https://vercel.com/pro-tech-audio-video/protech-os/'));
  if (matches.some(row => ['failure', 'error'].includes(row.state))) return 'failed';
  return matches.length === 1 && matches[0].state === 'success' ? 'verified' : 'pending';
}

async function previewStatus(control, demoSha, signal) {
  requireCheck(sha.test(demoSha), unconfirmed);
  signal?.throwIfAborted();
  try {
    // Public read-only repository status. No token is needed for this request.
    const response = await fetch('https://api.github.com/repos/protechaudiovideo/ProTech-os/commits/' + demoSha + '/status', {
      headers: {Accept: 'application/vnd.github+json', 'User-Agent': 'ProTech-Feedback-Worker'},
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    if ([401, 403, 404].includes(response.status)) return 'unavailable';
    return response.ok ? vercelStatus(await response.json(), demoSha) : 'pending';
  } catch { return 'pending'; }
}

async function previewProof(control, demoSha, signal) {
  let protectedHost = false;
  try {
    const response = await fetch(demoHost + '/api/health', {
      cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(8000),
    });
    if (await isDeployed(response, demoSha)) return 'verified';
    protectedHost = isProtectedPreview(response);
  } catch { /* A transient failure is not proof of a protected preview. */ }
  if (!protectedHost) return 'pending';
  return previewStatus(control, demoSha, signal);
}

export async function verifyNewerDemo({control, demo, id}, demoSha, head, previewTree, signal) {
  requireCheck([demoSha, head, previewTree].every(value => sha.test(value)) && head !== demoSha, unconfirmed);
  const options = {signal, reason: unconfirmed};
  await git(control, ['merge-base', '--is-ancestor', demoSha, head], options);
  const record = await git(control, ['show', '-s', '--format=%P%n%T%n%s', demoSha], options);
  requireCheck(record === demo + '\n' + previewTree + '\nImplement approved feedback ' + id, unconfirmed);
  await verifyPinnedWorkflow(control, demoSha);
}

export function hasDemoProof(status, advanced) {
  requireCheck(status !== 'failed', unconfirmed);
  return status === 'verified' || (!advanced && status === 'unavailable');
}

async function verifyPublication(state, demoSha, tree, previewTree, signal) {
  const {main, demo, control} = state;
  const freshBy = Date.now() + 60_000;
  const deadline = Date.now() + 35 * 60_000;
  let demoReady = false, observed = demoSha, verified;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const heads = await references(control, signal);
    if (heads.demo === demo && Date.now() < freshBy && !verified) {
      // A GitHub read replica may still serve the predecessor after update_ref.
      // Observe again without repeating the write.
      await wait(3000,null,{signal});
      continue;
    }
    requireCheck(!verified || heads.main === verified, unconfirmed);
    if (heads.demo !== observed) {
      // A later preview can replace the alias before production finishes.
      // Require the published commit itself in its history and a fresh,
      // commit-specific GitHub status. Never attest a newer production tree.
      await network(control, ['fetch', '--depth=32', '--no-tags', trustedRemote, heads.demo], signal, unconfirmed);
      await verifyNewerDemo(state, demoSha, heads.demo, previewTree, signal);
      observed = heads.demo;
      demoReady = false;
    }
    if (!verified && heads.main !== main) {
      await network(control, ['fetch', '--depth=2', '--no-tags', trustedRemote, heads.main], signal, unconfirmed);
      const record = await git(control, ['show', '-s', '--format=%H%n%P%n%T%n%s', heads.main]);
      verifyReleaseCommit({main, demoSha, tree}, heads.main, record);
      requireCheck(await git(control, ['show', '-s', '--format=%ce', heads.main]) === releaseActor, unconfirmed);
      verified = heads.main;
    }
    if (verified && !demoReady) {
      const advanced = observed !== demoSha;
      const status = advanced ? await previewStatus(control, demoSha, signal) : await previewProof(control, demoSha, signal);
      // A protected preview's redirect proves nothing by itself. If direct
      // GitHub status access is unavailable, require the pinned workflow AND
      // its exact verified promotion from the expected parent and tree.
      demoReady = hasDemoProof(status, advanced);
    }
    if (verified && demoReady && await health(mainHost, verified, demoSha)) {
      return {demoSha, productionSha: verified};
    }
    await wait(15_000, null, {signal});
  }
  requireCheck(false, unconfirmed);
}

// Refresh only while there is no release receipt and no ref update. Once the
// server is asked to reserve a SHA, even an ambiguous error is terminal.
export async function withStableBase(candidate, {read, refresh, check, publish, onReleasing}) {
  const moved = new Error(overlap);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) candidate = await refresh(candidate.state);
    const {state, patch} = candidate;
    const current = async () => sameHeads(state, await read());
    if (!await current()) continue;
    const commit = await check(state, patch);
    if (!await current()) continue;
    let reserved;
    try {
      const demoSha = await publish(state, commit, async shaToReserve => {
        requireCheck(!reserved && sha.test(shaToReserve), unconfirmed);
        if (!await current()) throw moved;
        reserved = shaToReserve;
        await onReleasing(reserved);
        requireCheck(await current(), overlap);
      });
      requireCheck(reserved && demoSha === reserved, unconfirmed);
      return {state, patch, commit, demoSha};
    } catch (error) {
      if (reserved || error !== moved) throw error;
    }
  }
  requireCheck(false, overlap);
}

async function publishTested({control, demo}, previewCommit, files, signal, onReleasing) {
  // Read only the tested objects from the parent repository, never the model's checkout.
  const entries = [];
  for (const path of files) {
    const oid = await git(control, ['rev-parse', previewCommit + ':' + path], {signal});
    const content = await command(control, '/usr/bin/git', ['cat-file','blob',oid], {signal});
    entries.push({path,oid,content});
  }
  const baseTree = await git(control, ['rev-parse', demo+'^{tree}'], {signal});
  const tree = await git(control, ['rev-parse', previewCommit+'^{tree}'], {signal});
  const message = await git(control, ['show','-s','--format=%s',previewCommit], {signal});
  return withGitHub(call => publishCandidate({
    parent: demo, baseTree, tree, message, files: entries, signal, onReleasing,
  }, call), signal);
}

export async function verifyAndRelease(handle, {job, files, tests, signal, onReleasing}) {
  const initial = openJobs.get(handle);
  requireCheck(initial && initial.id === job.id && initial.kind === 'build' && job.kind === 'build'
    && !initial.started && typeof onReleasing === 'function', review);
  initial.started = true;
  signal?.throwIfAborted();
  const approved = await reviewPatch(initial, {files, tests});
  // Preserve the reviewed delta and local comparison evidence on a blocked
  // request. Do not retain raw model output, credentials or unchecked files.
  const {control} = initial;
  const proof = join(dirname(initial.dir), 'proof', initial.id);
  await mkdir(proof, {recursive: true, mode: 0o700});
  await writeFile(join(proof, initial.main + '.patch'), approved.diff, {flag: 'wx', mode: 0o600});
  const result = await withStableBase({state: {...initial, proofRoot: proof}, patch: approved}, {
    read: () => references(control, signal),
    async refresh(previous) {
      const heads = await snapshot(control, signal, {depth: 32});
      return refreshCandidate(previous, heads, approved, files, signal);
    },
    async check(state, patch) {
      const commit = await assemblePreview(state, patch);
      await verifyPinnedWorkflow(control, commit);
      await testCandidates(state, patch, signal);
      return commit;
    },
    publish: (state, commit, reserve) => publishTested(state, commit, files, signal, reserve),
    onReleasing,
  });
  const tree = await git(control, ['rev-parse', result.commit + '^{tree}'], {signal});
  return verifyPublication(result.state, result.demoSha, result.patch.tree, tree, signal);
}
