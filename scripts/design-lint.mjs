// Compare per-file occurrences so surrounding edits don't flag pre-existing measurements.
// Explicit base recommended in CI. Local checks include staged, unstaged and new files.
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
// Release checks run in a git archive next to a full Actions checkout.
const archive = !existsSync('.git') && process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_WORKSPACE;
const git = (...args) => execFileSync('git', archive ? ['-C', archive, ...args] : args, { encoding: 'utf8', maxBuffer: 32e6 }).trimEnd();
const base = process.argv[2] || (archive ? 'origin/main' : 'HEAD');
if (!archive && !existsSync('.git') && !process.argv[2]) {
  console.warn('No Git metadata. Run design:lint against the pre-change commit before release.');
  process.exit(0);
}
const ref = git('rev-parse', '--verify', '--end-of-options', base + '^{commit}');
const files = new Set(archive ? git('diff', '--name-only', '-z', '--diff-filter=AM', 'HEAD^', 'HEAD', '--', 'client/src').split('\0') : [
  ...git('diff', '--no-renames', '--name-only', '-z', '--diff-filter=AM', ref, '--', 'client/src').split('\0'),
  ...git('ls-files', '-zo', '--exclude-standard', '--', 'client/src').split('\0'),
]);
const utility = /(?:^|[\s"'\x60:])((?:-?(?:[mp][xytrblse]?|gap(?:-[xy])?|space-[xy]|size|(?:min-|max-)?[wh]|rounded(?:-\w+)?|text|leading))-\[(?:length:)?-?[.\d]+(?:px|rem|em)\])/g;
const declaration = /(?<![-\w])((?:padding|margin|gap|column-gap|row-gap|font-size|line-height|border-radius|(?:min-|max-)?(?:height|width))(?:-(?:inline|block|left|right|top|bottom))?\s*:\s*-?[.\d]+(?:px|rem|em)\b)/g;
const inline = /\b((?:fontSize|lineHeight|borderRadius|gap|rowGap|columnGap|padding\w*|margin\w*|(?:min|max)?[hH]eight|(?:min|max)?[wW]idth)\s*:\s*(?:['"]-?[.\d]+(?:px|rem|em)['"]|-?[1-9]\d*(?:\.\d+)?(?=\s*[,}])))/g;
function measurements(text, css) {
  const result = [];
  for (const [i, line] of text.split('\n').entries()) {
    if (/^\s*(?:\/\/|\*|\/\*)/.test(line)) continue;
    for (const pattern of css ? [declaration, utility] : [utility, inline]) {
      for (const [, value] of line.matchAll(pattern)) result.push([value.replace(/\s+/g, ''), i + 1]);
    }
  }
  return result;
}
let checked = 0;
const tracked = new Set(git('ls-tree', '-rz', '--name-only', ref, '--', 'client/src').split('\0'));
for (const path of files) {
  if (!/\.(?:[jt]sx?|css)$/.test(path) || !existsSync(path)) continue;
  checked++;
  const css = path.endsWith('.css');
  const old = new Map();
  if (tracked.has(path)) {
    for (const [key] of measurements(git('show', ref + ':' + path), css)) old.set(key, (old.get(key) ?? 0) + 1);
  }
  const lines = readFileSync(path, 'utf8');
  const source = lines.split('\n');
  for (const [key, line] of measurements(lines, css)) {
    if (old.get(key)) old.set(key, old.get(key) - 1);
    else if (!/design-exception: .{12,}/.test(source[line - 1])) {
      console.error(path + ':' + line + ' ' + key + ' — use a shared token or document necessary geometry on this line.');
      process.exitCode = 1;
    }
  }
}
console.log('Checked ' + checked + ' frontend files for new literal measurements against ' + ref.slice(0, 9));
