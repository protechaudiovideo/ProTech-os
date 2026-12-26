// Check the documented scale against the Tailwind source. The existing
// tests/server/design-system.test.ts validates theme colors and contrast.
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const spec = JSON.parse(read('docs/design-system/tokens.json'));
const css = read('client/src/index.css').replace(/\/\*[\s\S]*?\*\//g, '');
const theme = css.match(/@theme\s+static\s*\{([^}]+)\}/)?.[1];
assert(theme, 'Missing static kit theme in client/src/index.css');
function variables(source) {
  return new Map([...source.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
}
const vars = variables(theme);
const all = variables(css);
function check(name, value, source = vars) {
  assert.equal(source.get(name), String(value), 'Token mismatch for --' + name + ' in index.css and tokens.json');
}
for (const group of [spec.radius, spec.size]) {
  for (const { name, value } of group.tokens) check(name, value);
}
for (const [face, family] of Object.entries(spec.type.families)) check('app-font-' + face, family, all);
for (const group of spec.type.groups) {
  for (const style of group.styles) {
    const name = 'text-' + style.name;
    check(name, style.fontSize);
    check(name + '--line-height', style.lineHeight);
    if (style.letterSpacing) check(name + '--letter-spacing', style.letterSpacing);
    // Tabular numbers add font-medium to the body scale.
    if (group.family !== 'mono' && style.fontWeight !== 400) check(name + '--font-weight', style.fontWeight);
  }
}
// Tailwind uses rem. The published pixel examples assume the browser's 16px default.
const step = vars.get('spacing');
assert(step?.endsWith('rem'), 'Use a rem-based Tailwind spacing unit');
for (const { name, value } of spec.spacing.tokens) {
  const multiple = Number(name.match(/^space-(\d+)$/)?.[1]);
  assert.equal(value, parseFloat(step) * 16 * multiple + 'px', 'Tailwind spacing mismatch for ' + name);
}
const entries = new Set([
  'spacing', ...spec.radius.tokens.map(t => t.name), ...spec.size.tokens.map(t => t.name),
  ...spec.type.groups.flatMap(group => group.styles.map(style => 'text-' + style.name)),
]);
for (const key of vars.keys()) {
  assert(entries.has(key.split('--')[0]), 'Document --' + key + ' in docs/design-system/tokens.json');
}
console.log('Verified ' + entries.size + ' shared design tokens and the spacing scale.');
