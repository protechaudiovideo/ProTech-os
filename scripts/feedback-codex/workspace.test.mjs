import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assemblePreview, cleanupWorkspace, hasDemoProof, inspectScreen, isDeployed, prepareWorkspace, refreshCandidate, reviewPatch,
  seatbelt, verifiedBase, verifyAndRelease, verifyNewerDemo, verifyReleaseCommit, withStableBase } from './workspace.mjs';

const feature = 'shared/layout/wireLabels.ts';
const device = 'shared/layout/devices.ts';
const spec = 'tests/e2e/layout.spec.ts';
const unit = 'tests/server/layout.test.ts';
const manifest = {files: [feature], tests: [unit]};
const testUser = {HOME: '/dev/null', PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Local fixture', GIT_AUTHOR_EMAIL: 'fixture@protechaudiovideo.com',
  GIT_COMMITTER_NAME: 'Local fixture', GIT_COMMITTER_EMAIL: 'fixture@protechaudiovideo.com'};
const git = (cwd, ...args) => execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', ...args],
  {cwd, env: testUser, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trimEnd();

async function put(root, path, value) {
  await mkdir(join(root, path, '..'), {recursive: true});
  await writeFile(join(root, path), value);
}

async function fixture(t, {collision = false, pinned = false} = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'pt-feedback-workspace-')));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const control = join(dir, 'control'), cwd = join(dir, 'source');
  await mkdir(control);
  git(control, 'init', '--template=', '-q', '-b', 'main');
  if (pinned) {
    for (const file of ['scripts/release-tree.sh', '.github/workflows/release.yml']) {
      await put(control, file, await readFile(join(import.meta.dirname, '../..', file), 'utf8'));
    }
  }
  for (const [path, text] of [[feature, 'export const count = 1;\n'], [device, 'export const options = [];\n'],
    ['.gitignore', 'node_modules\n.tmp\n'], [unit, 'test();\n'], [spec, 'test();\n']]) {
    await put(control, path, text);
  }
  git(control, 'add', '.');
  git(control, 'commit', '-qm', 'Baseline');
  git(control, 'checkout', '-qb', 'claude/phase-5');
  await put(control, 'held.ts', 'unrelated preview change\n');
  if (collision) await put(control, feature, 'export const count = 2;\n');
  git(control, 'add', '.');
  git(control, 'commit', '-qm', 'Preview');
  const demo = git(control, 'rev-parse', 'HEAD');
  git(control, 'checkout', '-q', 'main');
  await put(control, 'production.ts', 'production only\n');
  git(control, 'add', '.');
  git(control, 'commit', '-qm', 'Release verified demo ' + demo);
  const main = git(control, 'rev-parse', 'HEAD');
  git(control, 'clone', '--no-hardlinks', '--quiet', control, cwd);
  await put(cwd, feature, 'export const count = 3;\n');
  const proofRoot = join(dir, 'proof');
  await mkdir(proofRoot);
  return {dir, control, cwd, id: randomUUID(), main, demo, proofRoot};
}

test('the candidate has exactly the approved delta and holds unrelated demo changes apart', async t => {
  const ws = await fixture(t);
  const extra = 'shared/layout/mapping.ts';
  await put(ws.cwd, extra, 'export const label = "Bedroom";\n');
  await put(ws.cwd, 'node_modules/example/ignored.ts', 'export const ignore = true;\n');
  const patch = await reviewPatch(ws, {...manifest, files: [feature, extra]});
  assert.equal(git(ws.control, 'diff', '--name-only', ws.main, patch.tree), [extra, feature].sort().join('\n'));
  assert.equal(git(ws.control, 'show', patch.tree + ':production.ts'), 'production only');
  const demoSha = await assemblePreview(ws, patch);
  assert.equal(git(ws.control, 'show', demoSha + ':held.ts'), 'unrelated preview change');
  assert.equal(git(ws.control, 'show', demoSha + ':' + feature), 'export const count = 3;');
  assert.equal(git(ws.control, 'rev-parse', demoSha + '^'), ws.demo);
  assert.equal(git(ws.control, 'rev-parse', 'main'), ws.main);
  assert.equal(git(ws.control, 'rev-parse', 'claude/phase-5'), ws.demo);
  assert.throws(() => git(ws.control, 'show', patch.tree + ':held.ts'));
  const subject = 'Release verified demo ' + demoSha;
  const productionSha = git(ws.control, 'commit-tree', patch.tree, '-p', ws.main, '-m', subject);
  const record = git(ws.control, 'show', '-s', '--format=%H%n%P%n%T%n%s', productionSha);
  const expected = {main: ws.main, demoSha, tree: patch.tree};
  verifyReleaseCommit(expected, productionSha, record);
  for (const field of [ws.main, demoSha, patch.tree, productionSha]) {
    assert.throws(() => verifyReleaseCommit(expected, productionSha, record.replace(field, '0'.repeat(40))));
  }
  assert.throws(() => verifyReleaseCommit(expected, productionSha, record + '-extra'));
});

test('overlapping or unpublished changes never join a push', async t => {
  const ws = await fixture(t, {collision: true});
  const patch = await reviewPatch(ws, manifest);
  await assert.rejects(assemblePreview(ws, patch));
  await assert.rejects(assemblePreview({...ws, demo: ws.main}, patch));
});

test('blocks changes to the worker, CI, access, secrets, migrations, data custody and generated output', async t => {
  const ws = await fixture(t);
  for (const path of ['.github/workflows/release.yml', 'scripts/feedback-codex/workspace.mjs', 'migrations/9999.sql',
    'server/admin/routes.ts', 'client/src/pages/auth.tsx', 'shared/schema/core.ts', 'shared/permissions.ts',
    'server/money/invoices.ts', 'server/projects/project-accounts.ts', 'server/auth/tokens.ts',
    'client/src/pages/a.generated.ts', 'shared/../worker.ts', 'package.json', '.env', 'shared/-13;id.ts']) {
    await assert.rejects(reviewPatch(ws, {...manifest, files: [path]}), /review/);
  }
  await assert.rejects(reviewPatch(ws, {...manifest, files: [feature, feature]}));
  await assert.rejects(reviewPatch(ws, {...manifest, tests: ['tests/server/../../secrets.test.ts']}));
  await put(ws.cwd, 'shared/other.ts', 'undeclared\n');
  await assert.rejects(reviewPatch(ws, manifest));
});

test('holds missing coverage, code with privileged side effects and symlinked files', async t => {
  const ws = await fixture(t);
  await assert.rejects(reviewPatch(ws, {...manifest, tests: []}));
  await assert.rejects(reviewPatch(ws, {...manifest, tests: ['tests/e2e/missing.spec.ts']}));
  git(ws.control, 'read-tree', ws.main);
  await put(ws.cwd, feature, "export const unsafe = process.env.SECRET;\n");
  await assert.rejects(reviewPatch(ws, manifest), /review/);
  git(ws.control, 'read-tree', ws.main);
  await rm(join(ws.cwd, feature));
  await symlink(join(ws.control, 'production.ts'), join(ws.cwd, feature));
  await assert.rejects(reviewPatch(ws, manifest));
});

test('device changes require local fixture views and a browser test', async t => {
  const ws = await fixture(t);
  await put(ws.cwd, device, 'export const options = ["Subwoofer"];\n');
  const files = [feature, device];
  const views = [{route: '/layout', user: 'pm@e2e.test', ready: '[data-testid=input-plan-search]'}];
  const rules = '.tmp/feedback-proof/check.json';
  async function check(tests = [spec]) {
    git(ws.control, 'read-tree', ws.main);
    return reviewPatch(ws, {files, tests});
  }
  await assert.rejects(check([unit]), /phone/);
  await assert.rejects(check(), /phone/);
  for (const bad of [{route: '//example.invalid'}, {route: '/layout?a=private'}, {user: 'viewer@example.invalid'}, {click: ['--user']}]) {
    await put(ws.cwd, rules, JSON.stringify([{...views[0], ...bad}]));
    await assert.rejects(check(), /phone/);
  }
  await put(ws.cwd, rules, JSON.stringify(views));
  assert.deepEqual((await check()).views, views);
});

test('untrusted origins and forged workspace handles cannot start, publish or delete work', async t => {
  const ws = await fixture(t);
  const job = {id: ws.id, kind: 'build'};
  await assert.rejects(prepareWorkspace({repo: ws.cwd, root: ws.dir, job}));
  await assert.rejects(verifyAndRelease(ws, {job, ...manifest, onReleasing: () => assert.fail()}));
  await cleanupWorkspace(ws);
  assert.equal((await readFile(join(ws.cwd, feature), 'utf8')).trim(), 'export const count = 3;');
});

test('health proof rejects stale, absent, redirected, malformed and unhealthy deployments', async () => {
  const main = 'a'.repeat(40), demo = 'b'.repeat(40);
  const headers = {'X-ProTech-Revision': 'c'.repeat(24), 'X-ProTech-Commit': main, 'X-ProTech-Demo': demo};
  const reply = (patch = {}, ok = true) => Response.json({ok}, {headers: {...headers, ...patch}});
  assert.equal(await isDeployed(reply(), main, demo), true);
  assert.equal(await isDeployed(reply(), main, main), false);
  assert.equal(await isDeployed(reply(), demo), false);
  assert.equal(await isDeployed(reply({'X-ProTech-Revision': ''}), main, demo), false);
  assert.equal(await isDeployed(reply({}, false), main, demo), false);
  assert.equal(await isDeployed(Response.redirect('https://example.invalid'), main, demo), false);
  assert.equal(await isDeployed({status: 200, redirected: true}, main), false);
});

test('macOS sandbox keeps the verification user inside its private fixture directory', {skip: process.platform !== 'darwin'}, async t => {
  const ws = await fixture(t);
  const cwd = execFileSync('/bin/pwd', ['-P'], {cwd: ws.cwd, encoding: 'utf8'}).trim();
  const profile = seatbelt(cwd, []);
  const run = path => execFileSync('/usr/bin/sandbox-exec', ['-p', profile, '/bin/cat', path],
    {cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8'});
  assert.match(run(join(cwd, feature)), /count = 3/);
  assert.throws(() => run(join(ws.control, feature)));
});

test('only the canonical preview SSO redirect can use the protected deployment check', async () => {
  const {isProtectedPreview, vercelStatus} = await import('./workspace.mjs');
  const redirect = (host, path, status = 302) => Response.redirect('https://' + host + path, status);
  assert.equal(isProtectedPreview(redirect('vercel.com', '/sso-api?url=private')), true);
  assert.equal(isProtectedPreview(redirect('vercel.com.example.invalid', '/sso-api')), false);
  assert.equal(isProtectedPreview(redirect('vercel.com', '/login')), false);
  assert.equal(isProtectedPreview(redirect('vercel.com', '/sso-api', 307)), false);
  const sha = 'f'.repeat(40);
  const status = {context: 'Vercel', target_url: 'https://vercel.com/pro-tech-audio-video/protech-os/deployment', state: 'success'};
  const data = {sha, statuses: [status]};
  assert.equal(vercelStatus(data, sha), 'verified');
  assert.equal(vercelStatus(data, 'a'.repeat(40)), 'pending');
  assert.equal(vercelStatus({...data, statuses: [{...status, context: 'Other'}]}, sha), 'pending');
  assert.equal(vercelStatus({...data, statuses: [{...status, target_url: status.target_url.replace('os/', 'os-other/')} ]}, sha), 'pending');
  assert.equal(vercelStatus({...data, statuses: [{...status, state: 'failure'}]}, sha), 'failed');
});

test('a changed action cannot vouch for a protected deployment', async t => {
  const ws = await fixture(t);
  const {verifyPinnedWorkflow} = await import('./workspace.mjs');
  for (const file of ['scripts/release-tree.sh', '.github/workflows/release.yml']) {
    await put(ws.control, file, await readFile(join(import.meta.dirname, '../..', file), 'utf8'));
  }
  git(ws.control, 'add', '.');
  git(ws.control, 'commit', '-qm', 'Reviewed checks');
  await verifyPinnedWorkflow(ws.control, git(ws.control, 'rev-parse', 'HEAD'));
  await put(ws.control, '.github/workflows/release.yml', 'Different checks\n');
  git(ws.control, 'commit', '-qam', 'Changed checks');
  await assert.rejects(verifyPinnedWorkflow(ws.control, git(ws.control, 'rev-parse', 'HEAD')), /release checks changed/);
});

test('waits for a concurrent verified promotion and never starts on an unrelated demo', async () => {
  const first = {main:'a'.repeat(40),demo:'b'.repeat(40),subject:'Unverified'};
  const second = {...first,main:'c'.repeat(40),subject:'Release verified demo ' + first.demo};
  let pauses=0;
  const pause = async () => { pauses++; };
  const found = await verifiedBase(async()=>pauses ? second : first,pause,2);
  assert.deepEqual(found,{main:second.main,demo:second.demo});
  assert.equal(pauses,1);
  await assert.rejects(verifiedBase(async()=>first,pause,2),/branch or a shared file changed/);
});

// Commit objects in an isolated local fixture only. No remote or branch write.
const bot = '41898282+github-actions[bot]@users.noreply.github.com';
function fixtureCommit({control}, parent, subject, path, email = bot) {
  git(control, 'read-tree', parent);
  const hash = execFileSync('/usr/bin/git', ['hash-object', '-w', '--stdin'], {
    cwd: control, env: testUser, input: 'Unrelated change ' + parent + '\n', encoding: 'utf8',
  }).trim();
  git(control, 'update-index', '--add', '--cacheinfo', '100644,' + hash + ',' + path);
  const tree = git(control, 'write-tree');
  return execFileSync('/usr/bin/git', ['commit-tree', tree, '-p', parent, '-m', subject], {
    cwd: control, env: {...testUser, GIT_COMMITTER_EMAIL: email}, encoding: 'utf8',
  }).trim();
}

function advance(ws, {mainPath = 'shared/rack.ts', demoPath = mainPath, actor, demoParent, mainParent} = {}) {
  const demo = fixtureCommit(ws, demoParent || ws.demo, 'Rack Builder', demoPath);
  const main = fixtureCommit(ws, mainParent || ws.main, 'Release verified demo ' + demo, mainPath, actor);
  return {main, demo};
}

test('refreshes a reviewed patch on a newer base, reruns both candidates and does not reread model files', async t => {
  const ws = await fixture(t, {pinned: true});
  const extra = 'shared/layout/feature.ts';
  const files = [feature, extra];
  await put(ws.cwd, extra, 'export const code = 20;\n');
  const approved = await reviewPatch(ws, {...manifest, files});
  await put(ws.cwd, feature, 'export const count = 999;\n');
  const next = advance(ws);
  const last = advance({...ws, ...next});
  const checks = [], releases = [];
  let heads = ws, writes = 0;
  const result = await withStableBase({state: ws, patch: approved}, {
    read: () => heads,
    refresh: previous => refreshCandidate(previous, heads, approved, files),
    async check(state, patch) {
      const commit = await assemblePreview(state, patch);
      checks.push(state);
      assert.equal(git(ws.control, 'rev-parse', commit + '^'), state.demo);
      assert.equal(git(ws.control, 'show', commit + ':' + feature), 'export const count = 3;');
      assert.equal(git(ws.control, 'show', patch.tree + ':' + extra), 'export const code = 20;');
      assert.equal(git(ws.control, 'diff', '--name-only', state.main, patch.tree), [...files].sort().join('\n'));
      assert.equal(patch.diff, approved.diff);
      assert.equal(patch.suite, approved.suite);
      if (state.main === ws.main) heads = next; // A push while tests ran.
      return commit;
    },
    async publish(state, commit, reserve) {
      if (state.main === next.main) heads = last; // A push while GitHub prepared objects.
      await reserve(commit);
      writes++;
      return commit;
    },
    onReleasing: commit => releases.push(commit),
  });
  assert.deepEqual(checks.map(s => s.main), [ws.main, next.main, last.main]);
  assert.equal(new Set(checks.map(s => s.dir)).size, 3);
  for (const state of checks.slice(1)) {
    assert.equal(state.proof, join(ws.proofRoot, state.main));
    assert.equal(await readFile(join(state.proof, state.main + '.patch'), 'utf8'), approved.diff);
  }
  assert.equal(writes, 1);
  assert.deepEqual(releases, [result.demoSha]);
  assert.equal(result.state.demo, last.demo);
  assert.notEqual(result.patch.tree, approved.tree);
  assert.equal(git(ws.control, 'rev-parse', result.patch.tree + ':shared/rack.ts'),
    git(ws.control, 'rev-parse', last.main + ':shared/rack.ts'));
});

test('holds rebases across changed files, chosen tests, dependencies, workflows and unrelated histories', async t => {
  const ws = await fixture(t, {pinned: true});
  const approved = await reviewPatch(ws, manifest);
  const ancestor = git(ws.control, 'merge-base', ws.main, ws.demo);
  for (const changes of [
    {mainPath: feature}, {demoPath: feature}, {mainPath: unit}, {mainPath: 'package-lock.json'},
    {demoPath: '.github/workflows/release.yml'}, {mainPath: 'scripts/feedback-codex/workspace.mjs'},
    {actor: 'another@example.invalid'}, {mainParent: ancestor}, {demoParent: ancestor},
  ]) {
    await assert.rejects(refreshCandidate(ws, advance(ws, changes), approved, manifest.files), /branch or a shared file changed/);
  }
  const next = advance(ws);
  await assert.rejects(refreshCandidate(ws, {...next, demo: advance({...ws, ...next}).demo}, approved, manifest.files));
  await assert.rejects(refreshCandidate(ws, next, {...approved, tree: ws.main}, manifest.files));
});

test('caps repeated refreshes and never retries a reserved or ambiguous publication', async () => {
  const sha = 'c'.repeat(40);
  for (const failure of ['busy', 'lease', 'after', 'unknown', 'test']) {
    let sequence = 0, refreshes = 0, claims = 0, writes = 0;
    const read = () => ({main: sequence, demo: sequence});
    await assert.rejects(withStableBase({state: read()}, {
      read,
      refresh() { refreshes++; return {state: read()}; },
      check() {
        if (failure === 'busy') sequence++;
        if (failure === 'test') throw new Error('checks failed');
        return sha;
      },
      async publish(state, commit, reserve) {
        await reserve(commit);
        writes++;
        throw new Error('outcome unknown');
      },
      onReleasing() {
        claims++;
        if (failure === 'lease') throw new Error('lease lost');
        if (failure === 'after') sequence++;
      },
    }));
    assert.equal(refreshes, failure === 'busy' ? 2 : 0);
    assert.equal(claims, ['busy', 'test'].includes(failure) ? 0 : 1);
    assert.equal(writes, failure === 'unknown' ? 1 : 0);
  }
});

test('a newer preview needs the exact published ancestor, pinned workflow, tree and commit-specific Vercel success', async t => {
  const ws = await fixture(t, {pinned: true});
  const patch = await reviewPatch(ws, manifest);
  const published = await assemblePreview(ws, patch);
  const newer = fixtureCommit(ws, published, 'Later demo', 'shared/other.ts');
  const tree = git(ws.control, 'rev-parse', published + '^{tree}');
  await verifyNewerDemo(ws, published, newer, tree);
  await assert.rejects(verifyNewerDemo(ws, published, advance(ws).demo, tree));
  await assert.rejects(verifyNewerDemo(ws, published, newer, patch.tree));
  await assert.rejects(verifyNewerDemo({...ws, id: randomUUID()}, published, newer, tree));
  assert.equal(hasDemoProof('verified', true), true);
  assert.equal(hasDemoProof('unavailable', true), false);
  assert.equal(hasDemoProof('pending', true), false);
  assert.throws(() => hasDemoProof('failed', true));
});

test('one interrupted browser capture can restart, never a completed report or cancelled job', async t => {
  const {dir} = await fixture(t);
  const failure = Object.assign(new Error(), {reason: 'The phone and desktop checks need matching views of the affected screen.'});
  const path = join(dir, 'before.json');
  let calls = 0;
  await inspectScreen(path, async () => { if (++calls === 1) throw failure; });
  assert.equal(calls, 2);
  const fail = async () => { calls++; throw failure; };
  await assert.rejects(inspectScreen(path, fail), failure);
  assert.equal(calls, 4);
  await assert.rejects(inspectScreen(path, fail, AbortSignal.abort()), {name: 'AbortError'});
  assert.equal(calls, 5);
  await writeFile(path, '{"errors":["overflow"]}');
  await assert.rejects(inspectScreen(path, fail), failure);
  assert.equal(calls, 6);
});
