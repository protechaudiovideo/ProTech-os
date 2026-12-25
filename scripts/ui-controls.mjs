// Counts source sites, not DOM instances. Reuse the router scan's TypeScript tree.
import ts from 'typescript';

function prop(node, key) {
  const attr = node.attributes.properties.find(a => ts.isJsxAttribute(a) && a.name.text === key);
  const value = attr?.initializer;
  return value && ts.isJsxExpression(value) ? value.expression : value;
}

function literal(node) {
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

const roles = new Set(['switch', 'tablist', 'listbox', 'combobox', 'menu', 'menubar', 'dialog', 'alertdialog', 'radiogroup', 'slider']);
const native = new Set(['file', 'color', 'date', 'time', 'datetime-local', 'month', 'week', 'range', 'checkbox', 'radio']);
const tags = new Set(['button', 'select', 'textarea', 'summary', 'dialog', 'table']);
const localNames = new Set([
  'Button', 'Select', 'Dropdown', 'Menu', 'Badge', 'Pill', 'StatusBadge', 'Chip', 'Switch', 'Toggle', 'Checkbox',
  'Segmented', 'FilterSwitch', 'Tabs', 'TabList', 'SearchBar', 'SearchField', 'Card', 'TextField', 'Input',
  'RadioGroup', 'Dialog', 'Modal', 'Disclosure', 'Table', 'Field', 'Textarea',
]);

function refersToVariant(node) {
  return ts.isIdentifier(node) ? node.text === 'variant' : ts.forEachChild(node, refersToVariant);
}

// Pick up aliased imports and ignore matching strings in comments or documentation.
export function inspectControls(source) {
  const sites = new Map();
  const searches = new Set();
  const searchImports = new Set();
  const selectStyles = new Set();
  let forwardsVariant = false;
  for (const stmt of source.statements) {
    if (!ts.isImportDeclaration(stmt) || stmt.importClause?.isTypeOnly) continue;
    const names = stmt.importClause?.namedBindings;
    if (!names || !ts.isNamedImports(names)) continue;
    for (const item of names.elements) {
      if (item.isTypeOnly) continue;
      const name = (item.propertyName ?? item.name).text;
      if (name === 'SearchSurface' && stmt.moduleSpecifier.text.endsWith('/design-surface')) searchImports.add(item.name.text);
      if (name === 'fieldClass' || name === 'nativeSelect') selectStyles.add(item.name.text);
    }
  }

  function count(family, node) {
    if (!sites.has(family)) sites.set(family, []);
    sites.get(family).push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
  }

  function visit(node) {
    // A local adapter is often legitimate. Flag its name for inspection separately.
    if ((ts.isFunctionDeclaration(node) && node.body || ts.isVariableDeclaration(node) && node.initializer)
      && node.name && localNames.has(node.name.text) && source.fileName.endsWith('.tsx')) {
      count('local-' + node.name.text, node);
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      if (searchImports.has(tag)) searches.add(literal(prop(node, 'variant')) ?? 'default');
      const hook = prop(node, 'data-design-search');
      if (hook && refersToVariant(hook)) forwardsVariant = true;
      const family = classify(node, tag, selectStyles);
      if (family) count(family, node);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { sites, searches, forwardsVariant };
}

function classify(node, tag, selectStyles) {
  const role = literal(prop(node, 'role'));
  if (roles.has(role)) return role;
  if (tag === 'input') {
    const type = literal(prop(node, 'type'));
    if (type === 'hidden') return;
    if (native.has(type)) return 'native';
    if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
    return type === 'search' ? 'search' : 'input';
  }
  if (tag === 'select') {
    const style = prop(node, 'className');
    if (style && ts.isIdentifier(style) && selectStyles.has(style.text)) return 'styled-select';
  }
  if (tags.has(tag)) return tag;
  if (role === 'button' && /^[a-z]/.test(tag)) return 'button';
}

const informational = new Set(['native', 'styled-select']);
export function inventoryFor(controls, graph) {
  const entries = new Map();
  for (const [file, { sites }] of controls) {
    if (graph.has(file) && sites.size && !/^components\/(ui|ds|liquid-glass)\//.test(file)) entries.set(file, sites);
  }
  return entries;
}

export function renderControls(entries) {
  const rows = [];
  const totals = new Map();
  for (const [file, sites] of entries) {
    const kinds = [];
    for (const family of [...sites.keys()].sort()) {
      const size = sites.get(family).length;
      totals.set(family, (totals.get(family) ?? 0) + size);
      kinds.push(family + ' ' + size);
    }
    rows.push('| [' + file + '](../../client/src/' + file + ') | ' + kinds.join(', ') + ' |');
  }
  return [
    '# Component inventory', '',
    'Use the live /design catalog and the [design guide](README.md) to choose a shared control. This list flags places to inspect. A source site may serve many screens or repeat for every record.',
    '',
    'Run `node scripts/ui-surface-coverage.mjs` from the app root. Use `--list-controls` for locations. If a family grows in one file, inspect the change and reuse the shared control where possible. For a necessary exception, explain the interaction beside the implementation and test it at phone and desktop widths. After review, run `node scripts/ui-surface-coverage.mjs --write-components` and inspect the diff. Route regeneration with `--write` leaves this baseline alone.',
    '',
    '## Reading the results', '',
    '- Count reachable JSX sites outside the shared ui, ds and liquid-glass directories. A literal widget role takes priority over its underlying tag. Menus and tab bars count once per container. Hidden inputs are excluded.',
    '- Native pickers, ranges, checkboxes, radio buttons and files appear under `native`. Selects using a directly imported fieldClass or nativeSelect as their entire class name appear under `styled-select`. Changes to these two categories are informational. Check their appearance, keyboard handling and platform picker separately.',
    '- Names starting with `local-` indicate possible adapters by declaration name. A domain component can share a name with a kit control. Treat these as informational leads and inspect the implementation before proposing any replacement.',
    '- Specialist interactions such as canvas controls, inventory scanning, package actions and printed tables can require native primitives. Keep their surrounding toolbars, dialogs and labels consistent. No app gets a blanket exemption.',
    '- This scan cannot identify every wrapper or class override, detect a same-count replacement, or verify runtime behavior. Follow the [surface inventory](surface-coverage.md) and inspect open controls, motion and alignment in the browser.',
    '',
    '## Summary', '', '| Family | JSX sites |', '| --- | ---: |',
    ...[...totals.keys()].sort().map(key => '| ' + key + ' | ' + totals.get(key) + ' |'),
    '', '## Source locations', '', '| Client source | Sites by family |', '| --- | --- |', ...rows, '',
  ].join('\n');
}

export function additions(entries, baseline) {
  const limits = new Map();
  for (const row of baseline.split('\n')) {
    const match = row.match(/^\| \[(.+?)\]\(.*?\) \| (.+) \|$/);
    if (!match) continue;
    for (const spec of match[2].split(', ')) {
      const [family, count] = spec.split(' ');
      limits.set(match[1] + ':' + family, Number(count));
    }
  }
  const changes = [];
  for (const [file, sites] of entries) {
    for (const [family, lines] of sites) {
      const previous = limits.get(file + ':' + family) || 0;
      if (lines.length > previous && !informational.has(family) && !family.startsWith('local-')) {
        changes.push(file + ' · ' + family + ' ' + previous + ' → ' + lines.length + ' · lines ' + lines.join(', '));
      }
    }
  }
  return changes;
}
