import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('only a byte-identical restoration from the preceding verified release may recover an old measurement', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'protech-measurements-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd });
  const check = () => spawnSync(process.execPath, [fileURLToPath(new URL('./design-lint.mjs', import.meta.url))],
    { cwd, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.name', 'Local test');
  git('config', 'user.email', 'test@example.test');
  git('config', 'commit.gpgsign', 'false');
  const dir = join(cwd, 'client/src');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'row.tsx');
  const old = 'export const row = "text-[14px]";\n';
  const current = 'export const row = "text-small";\n';
  const save = (contents, subject) => {
    writeFileSync(path, contents);
    git('add', '.');
    git('commit', '-qm', subject);
  };
  save(old, 'Release verified demo ' + 'a'.repeat(40));
  save(current, 'Release verified demo ' + 'b'.repeat(40));
  writeFileSync(path, old);
  assert.match(check().stdout, /Identical to preceding verified release/);
  assert.equal(check().status, 0);
  for (const changed of [old + '\n', old.replace('14px', '15px'), old + 'export const more = "gap-[13px]";\n']) {
    writeFileSync(path, changed);
    assert.equal(check().status, 1);
    assert.match(check().stderr, /use a shared token/);
  }
  save(old, 'Normal change');
  save(current, 'Release verified demo ' + 'c'.repeat(40));
  writeFileSync(path, old);
  assert.equal(check().status, 1);
});
