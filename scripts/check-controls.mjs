// Check the actual client tree, including untracked files, unlinked modules and
// release archives without .git. This check is independent from the regenerable
// component inventory. A removed legacy site never grants credit to another file.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { posix as paths } from 'node:path';
import { pathToFileURL } from 'node:url';
import postcss from 'postcss';
import ts from 'typescript';

const root = 'client/src';
const ledgerPath = 'scripts/control-debt.json';
const library = /^components\/(?:ui|ds|liquid-glass)\//;
const native = /^(?:button|input|textarea|select|dialog|table)$/;
const roles = /^(button|combobox|listbox|menu|switch|dialog|alertdialog|slider|checkbox|radio|radiogroup|textbox|tablist|table)$/;
const shared = new Set([
  'Button', 'ButtonLink', 'IconButton', 'IconBtn', 'ActionButton', 'Input', 'TextField', 'Textarea', 'ChoiceField',
  'CheckboxField', 'RadioField', 'FieldStack', 'Select', 'SelectTrigger', 'SelectItem', 'SelectContent', 'Checkbox',
  'Switch', 'Toggle', 'RadioGroup', 'RadioGroupItem', 'DropdownMenu', 'DropdownMenuTrigger', 'DropdownMenuContent',
  'DropdownMenuItem', 'DropdownMenuRadioItem', 'DropdownMenuCheckboxItem', 'CommandInput', 'TabsTrigger', 'Segmented',
  'Badge', 'StatusBadge', 'Card', 'Table', 'DialogContent', 'SheetContent', 'PopoverContent',
]);
// Generic control names and straightforward per-app copies. Domain-specific
// composition (e.g. a customer search dialog) may still use shared controls.
const namesForPrimitives = new Set([
  ...shared, 'Radio', 'Dropdown', 'Menu', 'Dialog', 'Modal', 'CardHeader', 'CardTitle', 'CardContent', 'Pill', 'Chip',
  'Tabs', 'SearchField', 'SearchBar', 'Field', 'Label', 'Popover', 'Sheet', 'Tooltip', 'Slider',
]);
function privatePrimitive(name) {
  return namesForPrimitives.has(name)
    || namesForPrimitives.has(name.replace(/^(?:Local|Private|Custom|Styled|My|Legacy|App|Glass|Kit|Base|New|Small|Compact|Primary|Secondary)/, ''))
    || /^[A-Z]\w*(?:Button|Btn|Input|Textarea|TextField|Checkbox|Dropdown|Switch|Select|SelectTrigger)$/.test(name);
}
const vendor = /^(?:@radix-ui\/react-(?:dialog|select|switch|dropdown-menu|popover|tabs|checkbox|alert-dialog|radio-group|tooltip|slider)|cmdk|vaul|@ui-sdk\/react\/[\w-]+)$/;
const property = /^(?:(?:min-|max-)?(?:height|width|block-size|inline-size)|border(?:-.+)?|font(?:-.+)?|line-height|color|background(?:-.+)?|padding(?:-.+)?|accent-color|outline(?:-.+)?|box-shadow|letter-spacing)$/;
const fingerprint = value => createHash('sha256').update(value).digest('hex').slice(0, 12);

// Positioning and available width belong to the caller. Shape, control height,
// font and paint belong to the variant. Keep conditional and responsive prefixes
// in the key so e.g. md:h-10 does not authorize an unconditional h-10.
function appearance(token, tag) {
  const utility = token.replace(/^(?:[\w@-]*(?:\[[^\]]+\])?:)+/, '').replace(/^!|!$/g, '');
  if (/^w-(?:full|auto|fit|max|min)$/.test(utility) || /^text-(?:start|end|left|right|center|justify|wrap|nowrap|ellipsis|balance|pretty|clip)$/.test(utility)) return false;
  if (/^(?:button|Button|ButtonLink|IconBtn|IconButton|ActionButton|Switch|Checkbox|RadioGroupItem)$/.test(tag) && /^w-/.test(utility)) return true;
  if (/^\[(?:height|width|background|font|color|border|padding|line-height)[\w-]*:/.test(utility)) return true;
  return /^(?:rounded|h|min-h|max-h|size|leading|tracking|font|text|border|bg|ring|outline|shadow|accent|p[xytrblse]?)(?:-|$)/.test(utility);
}

// Bind only local modules. Resolve imported aliases, namespaces, re-exports
// and local constants without loading third-party packages or a second lib.d.ts.
function compiler(files) {
  const options = { jsx: ts.JsxEmit.Preserve, allowJs: true, noLib: true, types: [], target: ts.ScriptTarget.Latest };
  const host = ts.createCompilerHost(options);
  host.getCurrentDirectory = () => '';
  host.getSourceFile = file => files.has(file) ? ts.createSourceFile(file, files.get(file), options.target, true) : undefined;
  host.resolveModuleNames = (modules, from) => modules.map(spec => {
    if (!spec.startsWith('.') && !spec.startsWith('@/')) return;
    const path = spec.startsWith('@/') ? spec.slice(2) : paths.join(paths.dirname(from), spec);
    const file = ['', '.tsx', '.ts', '.jsx', '.js', '/index.tsx', '/index.ts', '/index.jsx', '/index.js']
      .map(s => path + s).find(f => files.has(f));
    return file && !file.endsWith('.css') ? { resolvedFileName: file } : undefined;
  });
  return ts.createProgram([...files.keys()].filter(f => /\.[cm]?[jt]sx?$/.test(f)), options, host);
}

function declaration(checker, node) {
  const symbol = checker.getSymbolAtLocation(node);
  const actual = symbol?.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return actual?.valueDeclaration || actual?.declarations?.[0] || symbol?.declarations?.[0];
}

function unwrap(node) {
  while (node && (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node))) node = node.expression;
  return node;
}

function siteName(node) {
  for (let n = node; n; n = n.parent) {
    if ((ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n) || ts.isClassDeclaration(n)) && /^[A-Z]/.test(n.name?.text || '')) return n.name.text;
  }
  return 'module';
}

function inspect(source, checker, add, cssClasses) {
  const file = source.fileName;

  // Resolve aliased raw elements too (const Control = asChild ? Slot : 'button').
  function names(n, seen = new Set()) {
    n = unwrap(n);
    if (!n || seen.has(n)) return [];
    seen.add(n);
    if (ts.isStringLiteralLike(n)) return [n.text];
    if (ts.isConditionalExpression(n)) return [...names(n.whenTrue, seen), ...names(n.whenFalse, seen)];
    if (!ts.isIdentifier(n) && !ts.isPropertyAccessExpression(n)) return [];
    const dec = declaration(checker, n);
    if (dec && ts.isImportSpecifier(dec)) return [(dec.propertyName ?? dec.name).text];
    if (dec && ts.isVariableDeclaration(dec) && dec.initializer) {
      const more = names(dec.initializer, seen);
      if (more.length && !shared.has(dec.name.getText())) return more;
    }
    return [dec?.name?.text || (ts.isIdentifier(n) ? n.text : n.name.text)];
  }

  // Evaluate only syntax inside style/class props, never arbitrary page text.
  // Follow locally defined and imported constants and statically known spreads.
  function values(expr, visitor, seen = new Set()) {
    expr = unwrap(expr);
    if (!expr || seen.has(expr)) return;
    seen.add(expr);
    const visit = child => values(child, visitor, seen);
    if (ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr)) {
      const d = declaration(checker, expr);
      if (d && library.test(d.getSourceFile().fileName)) return; // The kit owns its own variants.
      if (d && ts.isVariableDeclaration(d)) visit(d.initializer);
      if (d && ts.isPropertyAssignment(d)) visit(d.initializer);
    } else if (ts.isConditionalExpression(expr)) {
      visit(expr.whenTrue);
      visit(expr.whenFalse);
    } else if (ts.isBinaryExpression(expr)) {
      if (expr.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) visit(expr.left);
      visit(expr.right);
    } else if (ts.isCallExpression(expr)) {
      expr.arguments.forEach(visit);
    } else if (ts.isArrayLiteralExpression(expr)) {
      expr.elements.forEach(visit);
    } else if (ts.isTemplateExpression(expr)) {
      visitor(expr.head);
      for (const span of expr.templateSpans) {
        visit(span.expression);
        visitor(span.literal);
      }
    } else if (ts.isObjectLiteralExpression(expr)) {
      for (const p of expr.properties) {
        if (ts.isSpreadAssignment(p)) visit(p.expression);
        else if (p.name) visitor(p);
      }
    } else visitor(expr);
  }

  function element(node, tags, attributes) {
    const props = new Map();
    function collect(p) {
      if (!p.name) return;
      const val = p.initializer;
      const expr = val && ts.isJsxExpression(val) ? val.expression : val;
      if (expr) props.set(p.name.text, expr);
      else if (ts.isShorthandPropertyAssignment(p)) props.set(p.name.text, p.name);
    }
    for (const p of attributes) {
      if (ts.isJsxSpreadAttribute(p)) values(p.expression, collect);
      else collect(p);
    }
    const mark = ['data-testid', 'id', 'name', 'aria-label', 'title', 'htmlFor', 'onClick', 'onChange',
      'aria-labelledby', 'onSelect', 'onCheckedChange', 'onValueChange', 'placeholder', 'value']
      .map(k => props.get(k)?.getText()).find(Boolean);
    const label = ts.isJsxOpeningElement(node) && node.parent.children.find(ts.isJsxText)?.text.trim();
    const keyMark = (mark || label || '').replace(/\s+/g, ' ');
    const role = names(props.get('role')).find(r => roles.test(r));
    for (const tag of new Set(tags)) {
      let key = tag;
      if (native.test(tag) || (/^[a-z]/.test(tag) && role)) {
        key = native.test(tag) ? tag : 'role=' + role;
        const type = tag === 'input' ? props.get('type')?.getText() || 'default' : '';
        add(file, node, 'raw ' + key + (type ? ' ' + type : ''), keyMark);
      } else if (!shared.has(tag)) continue;
      const classes = new Set();
      values(props.get('className'), value => {
        const item = value.name ?? value;
        if (!ts.isStringLiteralLike(item) && !ts.isTemplateLiteralToken(item)) return;
        for (const token of item.text.split(/\s+/).filter(Boolean)) {
          if (appearance(token, tag)) classes.add(token);
          if (/^[\w-]+$/.test(token)) cssClasses.add(token);
        }
      });
      values(props.get('style'), value => {
        if (!value.name?.text) return;
        const prop = value.name.text.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
        if (property.test(prop)) classes.add(prop + '=' + (value.initializer?.getText() || value.name.text));
      });
      if (classes.size) add(file, node, key + ' appearance', keyMark, [...classes].sort());
    }
  }

  function walk(node) {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly && vendor.test(node.moduleSpecifier.text)) {
      add(file, node, 'primitive import ' + node.moduleSpecifier.text);
    }
    if ((ts.isFunctionDeclaration(node) && node.body || ts.isVariableDeclaration(node) && node.initializer || ts.isClassDeclaration(node))
        && node.name?.text && privatePrimitive(node.name.text)) add(file, node, 'local ' + node.name.text);
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = node.tagName;
      element(node, ts.isIdentifier(name) && /^[a-z]/.test(name.text) ? [name.text] : names(name), node.attributes.properties);
    }
    if (ts.isCallExpression(node) && (node.expression.getText().endsWith('.createElement')
        || (ts.isIdentifier(node.expression) && names(node.expression).includes('createElement')))) {
      const [component, props] = node.arguments;
      element(node, names(component), props && ts.isObjectLiteralExpression(props) ? props.properties : []);
    }
    ts.forEachChild(node, walk);
  }
  walk(source);
}

function inspectCSS(file, text, cssClasses, record) {
  postcss.parse(text, { from: file }).walkRules(rule => {
    let selector = rule.selector;
    for (let at = rule.parent; at; at = at.parent) {
      if (at.type === 'rule') selector = at.selector + ' ' + selector;
      if (at.type === 'atrule') selector = '@' + at.name + ' ' + at.params + ' ' + selector;
    }
    const targets = /(?:^|[\s>+~(,])(?:button|select|textarea|input|dialog|table)\b|\[(?:data-(?:clear-control|kit-select|choice-field|kit-choice|action-surface)|role=["']?(?:button|checkbox|combobox|switch))\b/.test(selector)
      || [...selector.matchAll(/\.([\w-]+)/g)].some(([, name]) => cssClasses.has(name));
    if (!targets) return;
    const styles = new Set();
    rule.each(d => {
      if (d.type === 'decl' && property.test(d.prop)) styles.add(d.prop + '=' + d.value + (d.important ? '!' : ''));
      if (d.type === 'atrule' && d.name === 'apply') for (const t of d.params.split(/\s+/)) if (appearance(t, 'Button')) styles.add(t);
    });
    if (styles.size) record(file, rule.source.start.line, 'css ' + selector.replace(/\s+/g, ' '), [...styles].sort());
  });
}

export function scan(files) {
  const program = compiler(files);
  const checker = program.getTypeChecker();
  const sites = [], classes = new Set();
  function record(file, line, key, rules = []) { sites.push({ file, line, key, rules }); }
  function add(file, node, kind, mark, rules) {
    const sf = node.getSourceFile();
    const key = (kind.startsWith('local ') ? '' : siteName(node) + ' ') + kind + (mark ? ' #' + fingerprint(mark) : '');
    record(file, sf.getLineAndCharacterOfPosition(node.getStart()).line + 1, key, rules);
  }
  for (const source of program.getSourceFiles()) if (!library.test(source.fileName)) inspect(source, checker, add, classes);
  for (const [file, text] of files) if (file.endsWith('.css') && !library.test(file)) inspectCSS(file, text, classes, record);
  return sites;
}

// Rows are [owner + finding + optional identity digest, ...style tokens].
// One row can match one occurrence only. A cleaner version may retain a subset.
// A new style, element, owner, filename or identity needs a code review.
export function compare(sites, legacy, reviewed = []) {
  const additions = [], pending = Object.entries(legacy).flatMap(([file, rows]) =>
    rows.map(([key, ...rules]) => ({ file, key, rules })));
  const exceptions = reviewed.map(({ file, site: [key, ...rules], reason }) => {
    if (!reason?.trim()) throw new Error('Missing exception reason for ' + file);
    return { file, key, rules, reason };
  });
  const byScope = new Map();
  const scope = row => row.file + '\0' + row.key;
  for (const row of [...pending, ...exceptions]) {
    if (!byScope.has(scope(row))) byScope.set(scope(row), []);
    byScope.get(scope(row)).push(row);
  }
  // Several anonymous controls in one owner can legitimately share a style.
  // When one gets simpler, reassign prior matches instead of depending on the
  // order of JSX or on the order of lines in the ledger.
  function assign(site, visited) {
    for (const row of byScope.get(scope(site)) || []) {
      if (visited.has(row) || !site.rules.every(rule => row.rules.includes(rule))) continue;
      visited.add(row);
      if (row.used && !assign(row.used, visited)) continue;
      row.used = site;
      return true;
    }
    return false;
  }
  for (const site of sites) if (!assign(site, new Set())) additions.push(site);
  const retained = new Map();
  for (const { used: site } of pending) {
    if (!site) continue;
    if (!retained.has(site.file)) retained.set(site.file, []);
    retained.get(site.file).push([site.key, ...site.rules]);
  }
  const reduced = Object.fromEntries([...retained.keys()].sort().map(f => [f, retained.get(f).sort()]));
  const stale = pending.filter(c => !c.used).length;
  return { additions, reduced, stale };
}

// Keep single rows reviewable, including repeated ones (one credit per site).
function render(ledger) {
  return '{\n' + Object.entries(ledger).map(([file, rows]) =>
    '  ' + JSON.stringify(file) + ': [\n' + rows.map(r => '    ' + JSON.stringify(r)).join(',\n') + '\n  ]'
  ).join(',\n') + '\n}\n';
}

// Deliberate exceptions stay separate from migration debt. Each site is scoped
// to one caller and its literal properties, never a wildcard for the page.
const signingSurface = 'pages/proposals/components/proposal/proposal.css';
const signingReason = 'Keep the authored white proposal signing surface legible in both app themes.';
export const reviewed = [
  {
    file: 'pages/projects-app/components/materials-table.tsx',
    site: ['MaterialsTable ChoiceField appearance #705995fcb03c', 'font-medium', 'px-1'],
    reason: 'Match the fixed pickup overlay to the existing mobile materials row.',
  },
  {
    file: 'pages/rackbuilder/Wiring.tsx', site: ['Panel ChoiceField appearance #706efb69b69e', 'text-white'],
    reason: 'The wiring panel uses a dark surface in both app themes.',
  },
  {
    file: 'pages/purchasing/to-order.tsx',
    site: ['VendorPicker ChoiceField appearance #1705f7857cf2', 'max-sm:h-9', 'text-warn'],
    reason: 'Preserve the mobile row height and missing-vendor warning beside the associated order action.',
  },
  {
    file: signingSurface, reason: signingReason,
    site: ['css .proposal-sign :is(input,[data-testid=button-add-signature])', 'background=white', 'border=1px solid #9d9b95', 'color=#22211f'],
  },
  {
    file: signingSurface, reason: signingReason,
    site: ['css .proposal-sign input[type=checkbox]', 'border-radius=6px'],
  },
  {
    file: signingSurface, reason: signingReason,
    site: ['css .proposal-sign :is(input[type=checkbox][data-state=checked],[data-testid=button-sign-accept])',
      'background=#0a6fbe', 'border-color=#0a6fbe', 'color=white'],
  },
  // Two pre-existing demo sites at bcae656. Neither exists in production.
  {
    file: 'pages/purchasing/more.tsx', site: ['PaymentRunPage raw select #190d32efd9ae'],
    reason: 'Pending demo-only payment run vendor filter requires review with the unreleased workflow.',
  },
  {
    file: 'pages/balances/PayInvoicesDialog.tsx', site: ['PayInvoicesDialog raw input "checkbox" #7667eea77002'],
    reason: 'Pending demo-only external payment confirmation belongs to the unreleased checkout flow.',
  },
];

function main() {
  const files = new Map(readdirSync(root, { recursive: true })
    .filter(file => /\.(?:[cm]?[jt]sx?|css)$/.test(file))
    .map(file => [file.replaceAll('\\', '/'), readFileSync(root + '/' + file, 'utf8')]));
  const sites = scan(files);
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(sites));
    return;
  }
  const saved = readFileSync(ledgerPath, 'utf8');
  const { additions, reduced, stale } = compare(sites, JSON.parse(saved), reviewed);
  console.log('Checked ' + files.size + ' client modules and stylesheets. ' + sites.length + ' control findings, ' + additions.length + ' new.');
  if (additions.length) {
    for (const { file, line, key, rules } of additions) {
      console.error(root + '/' + file + ':' + line + ' · ' + key + (rules.length ? ' · ' + rules.join(', ') : ''));
    }
    console.error('Use a shared control and its semantic variants. Document an unavoidable specialist exception in reviewed with its exact scope and reason.');
    process.exitCode = 1;
  } else if (saved !== render(reduced)) {
    if (process.argv.includes('--prune')) {
      writeFileSync(ledgerPath, render(reduced));
      console.log('Retired ' + stale + ' sites and removed obsolete style allowances.');
    } else {
      console.error('Removed legacy controls or styles. Run npm run controls:prune and commit the reduced inventory.');
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
