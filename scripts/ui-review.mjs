// Read-only inventory for the UI review. Resolve both endpoints to immutable
// commits, including when the caller runs in a checkout with local edits.
import { execFileSync } from 'node:child_process';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const resolve = ref => git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();
const [, , cursor, ref = 'origin/main'] = process.argv;
const head = resolve(ref);
const base = cursor ? resolve(cursor) : git('rev-list', '-1', '--before=24 hours ago', head).trim();
if (!base) throw new Error('Fetch more production history or provide a reviewed revision.');
git('merge-base', '--is-ancestor', base, head);
const paths = ['client', 'shared/modules.ts'];
const changes = git('diff', '--no-renames', '--name-status', '-z', base, head, '--', ...paths).split('\0');
const files = [];
for (let i = 0; i + 1 < changes.length; i += 2) {
  const path = changes[i + 1];
  const scope = path.startsWith('client/src/pages/') ? 'page' : 'shared or routing';
  files.push({ status: changes[i], path, scope });
}
// Include inline and nested route changes, not just newly added page files.
const routes = git('diff', '--no-renames', '-U0', base, head, '--', ...paths)
  .split('\n').filter(line => /^[+-][^+-]/.test(line) && /<Route\b|\bpath\s*[:=]|\blazy\(|\bimport\(/.test(line));
console.log(JSON.stringify({ base, head, files, routes }, null, 2));
