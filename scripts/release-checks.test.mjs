import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkTarget, selectChecks } from './release-checks.mjs';

test('an unrelated delta still exercises the production controls and the phone decision workflow', () => {
  const server = selectChecks('server', 'README.md\0');
  for (const name of ['auth', 'job-controls', 'partner-sync', 'missioncontrol', 'missioncontrol-mcp', 'today-inbox']) {
    assert.ok(server.includes('tests/server/' + name + '.test.ts'));
  }
  const phone = selectChecks('phone', '');
  for (const name of ['inbox-decisions', 'missioncontrol', 'today']) {
    assert.ok(phone.includes('tests/e2e/' + name + '.spec.ts'));
  }
});

test('a changed test joins exactly one suite without dropping or duplicating existing checks', () => {
  const files = [
    'tests/server/partner-sync.test.ts', 'tests/server/task-sources.test.ts', 'shared/nested/new.test.ts',
    'tests/e2e/extra.spec.ts', 'docs/another file.md',
  ].join('\0') + '\0';
  assert.deepEqual(selectChecks('server', files), [
    ...selectChecks('server', ''), 'tests/server/task-sources.test.ts', 'shared/nested/new.test.ts',
  ]);
  assert.deepEqual(selectChecks('phone', files), [...selectChecks('phone', ''), 'tests/e2e/extra.spec.ts']);
  assert.throws(() => selectChecks('phone', 'tests/e2e/missing.spec.ts'));
  assert.throws(() => selectChecks('server', 'tests/server/../outside.test.ts\0'));
  assert.throws(() => selectChecks('other', files));
});

test('the release gate refuses implicit, shared, remote and redirected database targets', () => {
  const local = 'postgres://postgres@127.0.0.1:5432/';
  const env = { TEST_DATABASE_URL: local + 'protech_os_test', E2E_DATABASE_URL: local + 'protech_os_e2e' };
  checkTarget('server', env);
  checkTarget('phone', env);
  assert.throws(() => checkTarget('phone', {}));
  assert.throws(() => checkTarget('phone', { E2E_DATABASE_URL: env.TEST_DATABASE_URL }));
  assert.throws(() => checkTarget('server', { TEST_DATABASE_URL: local + 'protech_os' }));
  assert.throws(() => checkTarget('server', { TEST_DATABASE_URL: 'postgres://example.invalid/protech_os_test' }));
  assert.throws(() => checkTarget('server', { TEST_DATABASE_URL: env.TEST_DATABASE_URL + '?host=example.invalid' }));
});

test('an archive checks an earlier frontend change in the full production delta and ignores preview-only files', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'candidate-layout-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const manifest = join(cwd, 'candidate-files');
  const changed = 'client/src/release-fixture.tsx';
  mkdirSync(join(cwd, 'client/src'), { recursive: true });
  writeFileSync(manifest, changed + '\0server/example.ts\0');
  writeFileSync(join(cwd, 'client/src/preview-only.tsx'), 'export const text = "gap-[15px]";\n');
  const check = () => spawnSync(process.execPath, [fileURLToPath(new URL('./design-lint.mjs', import.meta.url)), 'HEAD'], {
    cwd, encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_WORKSPACE: process.env.GITHUB_WORKSPACE || process.cwd(), PROTECH_CANDIDATE_FILES: manifest },
  });
  assert.match(check().stderr, /Missing candidate file/);
  writeFileSync(join(cwd, changed), 'export const text = "gap-[13px]";\n');
  assert.match(check().stderr, /use a shared token/);
  writeFileSync(join(cwd, changed), 'export const text = "shared-gap";\n');
  const result = check();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Checked 1 frontend files/);
});
