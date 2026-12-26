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
const nativeButton = new Set(['button', 'submit', 'reset', 'image']);
const tags = new Set(['button', 'summary', 'dialog', 'table']);
const nativeFields = new Set(['input', 'select', 'textarea']);
const styleAdapters = new Set(['nativeSelect', 'formSelect', 'pillSelect', 'pillInput', 'pillControl']);
// Require both the exact editor and its host. Refreshing the inventory alone
// must never approve a page's private text box, even if its count is unchanged.
const materialEditor = 'pages/projects-app/components/materials-table.tsx';
const supportedEditors = new Map([
  ['material-pickup', [materialEditor, 'ChoiceField']],
  ['material-name', [materialEditor, 'Textarea']],
  ['material-quantity', [materialEditor, 'Input']],
  ['pdf-text', ['pages/sign/sign.tsx', 'input']],
]);
const localNames = new Set([
  'Button', 'Select', 'Dropdown', 'Menu', 'Badge', 'Pill', 'StatusBadge', 'Chip', 'Switch', 'Toggle', 'Checkbox',
  'Segmented', 'FilterSwitch', 'Tabs', 'TabList', 'SearchBar', 'SearchField', 'Card', 'TextField', 'Input',
  'RadioGroup', 'Dialog', 'Modal', 'Disclosure', 'Table', 'Field', 'Textarea',
]);

function refersToVariant(node) {
  return ts.isIdentifier(node) ? node.text === 'variant' : ts.forEachChild(node, refersToVariant);
}

// ProductPicker switches between radio and checkbox. Keep mixed or unknown
// alternatives visible in the text field review.
function nativeOnly(type) {
  if (!type) return false;
  if (ts.isParenthesizedExpression(type)) return nativeOnly(type.expression);
  if (ts.isConditionalExpression(type)) return nativeOnly(type.whenTrue) && nativeOnly(type.whenFalse);
  return native.has(literal(type));
}

// Only a guaranteed base style counts. A conditional mention of fieldClass
// must not hide a branch that renders a completely unstyled native control.
function hasBase(node, names) {
  if (!node) return false;
  if (ts.isIdentifier(node)) return names.has(node.text);
  if (ts.isParenthesizedExpression(node)) return hasBase(node.expression, names);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return hasBase(node.left, names) || hasBase(node.right, names);
  }
  if (ts.isTemplateExpression(node)) return node.templateSpans.some(s => hasBase(s.expression, names));
  if (ts.isConditionalExpression(node)) return hasBase(node.whenTrue, names) && hasBase(node.whenFalse, names);
  return ts.isCallExpression(node) && ['cn', 'clsx', 'classNames'].includes(node.expression.text)
    && node.arguments.some(arg => hasBase(arg, names));
}

// Inspect only className and style, never the contents of labels, values,
// validation messages or arbitrary page text. Count once per family per field.
function overrides(cls, style) {
  const flags = new Set();
  function classes(expr) {
    if (ts.isConditionalExpression(expr)) {
      classes(expr.whenTrue);
      classes(expr.whenFalse);
    } else if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      classes(expr.right);
    } else if (ts.isStringLiteralLike(expr) || ts.isTemplateLiteralToken(expr)) {
      for (const item of expr.text.split(/\s+/)) {
        if (/\[&|(?:^|:)(?:placeholder|file):/.test(item)) continue;
        // Strip responsive/state variants while keeping colons in arbitrary values.
        const utility = item.replace(/^(?:[\w@-]*(?:\[[^\]]+\])?:)+/, '').replace(/^!|!$/g, '');
        if (/^(?:border-(?:none|0|transparent)|bg-transparent)$/.test(utility)) flags.add('field-bare');
        else if (/^(?:rounded|border)(?:-|$)/.test(utility)) flags.add('field-edge');
        else if (utility.startsWith('bg-')) flags.add('field-fill');
        else if (/^(?:font-|text-(?:xs|lg|\d*xl|\[\d|small|label|heading|title|display|body))/.test(utility)
          && !/^text-\[(?:14|16)px\]$/.test(utility)) flags.add('field-font');
      }
    } else ts.forEachChild(expr, classes);
  }
  if (cls) classes(cls);
  if (style && ts.isObjectLiteralExpression(style)) {
    for (const { name } of style.properties) {
      if (/^border/.test(name?.text)) flags.add('field-edge');
      if (/^background/.test(name?.text)) flags.add('field-fill');
      if (/^font/.test(name?.text)) flags.add('field-font');
    }
  }
  return flags;
}

// Check the element that receives the action. A decorative edit glyph can
// fade in on hover as long as the button itself remains discoverable.
function hasClass(expr, match) {
  if (!expr) return false;
  if (ts.isStringLiteralLike(expr) || ts.isTemplateLiteralToken(expr)) {
    return expr.text.split(/\s+/).some(token => match.test(token));
  }
  return !!ts.forEachChild(expr, child => hasClass(child, match) || undefined);
}

function hoverOnly(expr) {
  if (!hasClass(expr, /^!?(?:opacity-0|invisible|hidden)!?$/)) return false;
  return hasClass(expr, /^(?:group-|peer-)?hover(?:\/[^:]+)?:!?(?:opacity-100|visible|block|flex|inline-flex|grid)!?$/)
    && !hasClass(expr, /^pointer-coarse:!?(?:opacity-100|visible|block|flex|inline-flex|grid)!?$/);
}

// Report only icon-only actions that can be determined from this JSX site.
// An asChild wrapper may name its link, and a spread can carry a name from a
// required prop. Dynamic children and spreads still need a rendered check.
function hasName(node) {
  return node.attributes.properties.some(a => ts.isJsxSpreadAttribute(a)
    || (['aria-label', 'aria-labelledby', 'title'].includes(a.name.text)
      && literal(prop(node, a.name.text))?.trim() !== ''));
}

function iconsOnly(node, icons) {
  if (!node || ts.isJsxText(node) && !node.getText().trim()) return true;
  if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return iconsOnly(node.expression, icons);
  if (ts.isConditionalExpression(node)) return iconsOnly(node.whenTrue, icons) && iconsOnly(node.whenFalse, icons);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    return iconsOnly(node.right, icons);
  }
  if (ts.isJsxSelfClosingElement(node)) return icons.has(node.tagName.getText()) && !hasName(node);
  if (ts.isJsxElement(node) && ['div', 'span', 'svg'].includes(node.openingElement.tagName.getText())) {
    return !hasName(node.openingElement) && node.children.every(child => iconsOnly(child, icons));
  }
  return false;
}

function unnamedIcon(node, icons) {
  if (!ts.isJsxOpeningElement(node) || hasName(node)) return false;
  const element = node.parent;
  const parent = element.parent;
  if (ts.isJsxElement(parent) && hasName(parent.openingElement)
    && parent.openingElement.attributes.properties.some(a => ts.isJsxAttribute(a) && a.name.text === 'asChild')) return false;
  return element.children.some(child => !ts.isJsxText(child)) && element.children.every(child => iconsOnly(child, icons));
}

// Keep ordinary text commands on Button. Composite controls, such as a
// presentation's next-slide control with an icon, need a visual review.
function inlineCommand(node) {
  if (!ts.isJsxOpeningElement(node)) return false;
  const children = node.parent.children.filter(c => !ts.isJsxText(c) || c.text.trim());
  function command(c) {
    if (!c) return false;
    if (ts.isJsxExpression(c) || ts.isParenthesizedExpression(c)) return command(c.expression);
    if (ts.isConditionalExpression(c)) return command(c.whenTrue) && command(c.whenFalse);
    return (ts.isJsxText(c) || ts.isStringLiteralLike(c)) && /^(?:retry|try again|more|less)$/i.test(c.text.trim());
  }
  return children.length === 1 && command(children[0]);
}

function possibleRole(expr, role) {
  if (!expr) return false;
  return ts.isConditionalExpression(expr)
    ? possibleRole(expr.whenTrue, role) || possibleRole(expr.whenFalse, role)
    : literal(expr) === role;
}

// Check the closest group only. Browser radio inputs handle arrow keys
// themselves. Recognize handling on either the custom choice or its group.
function missingRadioKeys(node) {
  if (prop(node, 'onKeyDown') || prop(node, 'onKeyDownCapture')) return false;
  for (let el = node.parent; el; el = el.parent) {
    if (!ts.isJsxElement(el)) continue;
    const tag = el.openingElement;
    if (prop(tag, 'onKeyDown') || prop(tag, 'onKeyDownCapture')) return false;
    if (possibleRole(prop(tag, 'role'), 'radiogroup')) return true;
  }
  return false;
}

// Pick up aliased imports and ignore matching strings in comments or documentation.
export function inspectControls(source) {
  const sites = new Map();
  const searches = new Set();
  const searchImports = new Set();
  const fields = new Map();
  const inputs = new Set();
  const commandPrimitives = new Set();
  const commandFields = new Set();
  const icons = new Set(['EditIcon']);
  const actions = new Set(['button', 'Button', 'a', 'Link']);
  const fieldStyles = new Set();
  const constants = new Map();
  let forwardsVariant = false;
  for (const stmt of source.statements) {
    // Follow direct module-level aliases, e.g. const selectClass = nativeSelectClass + ' w-full'.
    if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & ts.NodeFlags.Const)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) constants.set(decl.name.text, decl.initializer);
      }
    }
    if (!ts.isImportDeclaration(stmt) || stmt.importClause?.isTypeOnly) continue;
    const names = stmt.importClause?.namedBindings;
    if (stmt.moduleSpecifier.text === 'cmdk' && names && ts.isNamespaceImport(names)) {
      commandPrimitives.add(names.name.text + '.Command.Input');
      commandPrimitives.add(names.name.text + '.CommandInput');
    }
    if (!names || !ts.isNamedImports(names)) continue;
    for (const item of names.elements) {
      if (item.isTypeOnly) continue;
      const name = (item.propertyName ?? item.name).text;
      const path = stmt.moduleSpecifier.text;
      if (path === 'cmdk') {
        if (name === 'Command') commandPrimitives.add(item.name.text + '.Input');
        if (name === 'CommandInput') commandPrimitives.add(item.name.text);
      }
      if (path === 'lucide-react') icons.add(item.name.text);
      if (name === 'Button' || name === 'Link') actions.add(item.name.text);
      if (name === 'SearchSurface' && path.endsWith('/design-surface')) searchImports.add(item.name.text);
      if (!path.startsWith('.') && !path.startsWith('@/')) continue;
      if ((['fieldClass', 'nativeSelectClass'].includes(name) && path.endsWith('/kit-styles'))
        || (styleAdapters.has(name) && /\/(common|clean-kit)$/.test(path))) fieldStyles.add(item.name.text);
      if (name === 'Input' && path.endsWith('/input')) inputs.add(item.name.text);
      if (name === 'CommandInput' && path.endsWith('/command')) {
        fields.set(item.name.text, 'kit-field');
        commandFields.add(item.name.text);
      }
      if (['Input', 'Textarea', 'SelectTrigger', 'ChoiceField'].includes(name) && /\/(input|textarea|select|choice-field)$/.test(path)) {
        fields.set(item.name.text, 'kit-field');
      }
      if (['Input', 'Textarea', 'Select'].includes(name) && /\/ui(?:\/index)?$/.test(path)) {
        fields.set(item.name.text, 'adapter-field');
      }
    }
  }

  function resolve(expr) {
    return expr && ts.isIdentifier(expr) ? constants.get(expr.text) ?? expr : expr;
  }

  function count(family, node) {
    if (!sites.has(family)) sites.set(family, []);
    sites.get(family).push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
  }

  // Check shared aliases once at their definition. Their consumers should
  // not need a new allowance for every added instance of a kit select.
  for (const [name, value] of constants) {
    if (!styleAdapters.has(name)) continue;
    if (!hasBase(value, fieldStyles)) count('field-missing-base', value);
    for (const flag of overrides(value)) count(flag, value);
  }

  function field(node, tag, role) {
    const kind = prop(node, 'type');
    const type = literal(kind);
    if (type === 'hidden') return;
    if (roles.has(role)) count(role, node);
    if (fields.has(tag)) count(fields.get(tag), node);
    const editor = literal(prop(node, 'data-native-editor'));
    const host = supportedEditors.get(editor);
    const inline = literal(prop(node, 'variant')) === 'inline-editor';
    const fixedMaterial = editor === 'material-name' || editor === 'material-quantity';
    const expected = host && source.fileName === host[0] && tag === host[1];
    if (inline && (!fixedMaterial || !expected || fields.get(tag) !== 'kit-field')) {
      return count('field-unapproved-inline-editor', node);
    }
    if (expected && (!fixedMaterial || inline)) return count('editor-' + editor, node);
    if (editor && fields.has(tag)) return count('field-unapproved-editor', node);
    const cls = resolve(prop(node, 'className'));
    if (nativeOnly(kind)) {
      count('native', node);
      if (type === 'checkbox' || type === 'radio') {
        const style = resolve(prop(node, 'style'));
        if (hasClass(cls, /^(?:[\w-]+:)*!?accent-/)
          || (style && ts.isObjectLiteralExpression(style) && style.properties.some(p => p.name?.text === 'accentColor'))) {
          count('field-choice-accent', node);
        }
      }
      // A kit date or file input still has the shared field surface.
      if (!fields.has(tag) && !hasBase(cls, fieldStyles)) return;
    } else if (nativeButton.has(type)) return count('button', node);
    else if (nativeFields.has(tag)) {
      const family = hasBase(cls, fieldStyles) ? 'styled-' + tag : tag;
      count(type === 'search' ? 'search' : family, node);
    }
    for (const flag of overrides(cls, resolve(prop(node, 'style')))) count(flag, node);
  }

  // cmdk creates a native input unless it actually delegates to the kit Input.
  // A wrapper alone cannot guarantee the field's type, surface or focus behavior.
  function delegatesToInput(node) {
    if (!ts.isJsxOpeningElement(node)) return false;
    const childMode = node.attributes.properties.some(a => ts.isJsxAttribute(a) && a.name.text === 'asChild'
      && (!a.initializer || prop(node, 'asChild')?.kind === ts.SyntaxKind.TrueKeyword));
    const children = node.parent.children.filter(c => !ts.isJsxText(c) && !(ts.isJsxExpression(c) && !c.expression));
    if (!childMode || children.length !== 1) return false;
    const child = children[0];
    const tag = ts.isJsxElement(child) ? child.openingElement : child;
    return (ts.isJsxSelfClosingElement(tag) || ts.isJsxOpeningElement(tag)) && inputs.has(tag.tagName.getText(source));
  }

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const fn = node.expression;
      if ((ts.isIdentifier(fn) && fn.text === 'prompt') ||
          (ts.isPropertyAccessExpression(fn) && fn.name.text === 'prompt' &&
           ts.isIdentifier(fn.expression) && ['window', 'globalThis'].includes(fn.expression.text))) {
        count('field-browser-prompt', node);
      }
    }
    // A local adapter is often legitimate. Flag its name for inspection separately.
    if ((ts.isFunctionDeclaration(node) && node.body || ts.isVariableDeclaration(node) && node.initializer)
      && node.name && localNames.has(node.name.text) && source.fileName.endsWith('.tsx')) {
      count('local-' + node.name.text, node);
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      if (commandPrimitives.has(tag) && !delegatesToInput(node)) count('field-command-input', node);
      const classes = resolve(prop(node, 'className'));
      if (hasClass(classes, /\[cmdk-input(?:-wrapper)?\]/) ||
          (commandFields.has(tag) && hasClass(classes, /(?:^|:)!?(?:outline|ring)(?:-|!|$)/))) {
        count('field-command-override', node);
      }
      if (searchImports.has(tag)) searches.add(literal(prop(node, 'variant')) ?? 'default');
      const hook = prop(node, 'data-design-search');
      if (hook && refersToVariant(hook)) forwardsVariant = true;
      const role = literal(prop(node, 'role'));
      if (tag === 'button' && inlineCommand(node)) count('private-inline-command', node);
      if (tag !== 'input' && /^[a-z]/.test(tag) && possibleRole(prop(node, 'role'), 'radio')
        && missingRadioKeys(node)) count('unhandled-radio-group', node);
      if (actions.has(tag) || tag.endsWith('.Close') || role === 'button') {
        if (hoverOnly(resolve(prop(node, 'className')))) count('hover-only-action', node);
        if (unnamedIcon(node, icons)) count('unnamed-icon-action', node);
      }
      if (fields.has(tag) || nativeFields.has(tag)) field(node, tag, role);
      else if (roles.has(role)) count(role, node);
      else if (tags.has(tag)) count(tag, node);
      else if (role === 'button' && /^[a-z]/.test(tag)) count('button', node);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { sites, searches, forwardsVariant };
}

const informational = new Set(['native', 'styled-select', 'styled-input', 'styled-textarea', 'kit-field', 'adapter-field']);
const disallowed = /^(?:input|textarea|select|search|hover-only-action|unnamed-icon-action|private-inline-command|unhandled-radio-group)$|^field-/;
export function inventoryFor(controls, graph) {
  const entries = new Map();
  for (const [file, { sites }] of controls) {
    if (!graph.has(file) || !sites.size || file.startsWith('components/liquid-glass/')) continue;
    if (/^components\/(ui|ds)\//.test(file)) {
      // Shared primitives define the look. Higher-level wrappers can still
      // accidentally reintroduce a raw input or override the field shape.
      if (/^components\/ui\/(input|textarea|select|choice-field)\.tsx$/.test(file)) continue;
      const nested = new Map([...sites].filter(([key]) => disallowed.test(key)));
      if (nested.size) entries.set(file, nested);
    } else entries.set(file, sites);
  }
  return entries;
}

/** Run before every inventory write so a known defect cannot become the new baseline. */
export function unapprovedControls(entries) {
  const issues = [];
  for (const [file, sites] of entries) {
    for (const [family, lines] of sites) {
      if (disallowed.test(family) ||
          (family.startsWith('editor-') && lines.length > 1)) {
        issues.push(file + ' · ' + family + ' · lines ' + lines.join(', '));
      }
    }
  }
  return issues;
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
    '- Count reachable JSX sites. Outside the three field primitives, the shared ui and ds directories are checked for raw fields, field overrides, unnamed icons and actions that require hovering. Exclude vendored liquid-glass controls and hidden inputs. Count a field’s explicit widget role alongside the field itself.',
    '- Informational counts include `kit-field` for imported Input, Textarea, ChoiceField and SelectTrigger, `adapter-field` for fields imported from a local UI index, `styled-*` for native elements using a shared field class, and `native` for browser pickers, ranges, checkboxes, radio buttons and files. Test native keyboard and picker behavior separately.',
    '- Check `field-edge` for private borders and corners, `field-fill` for backgrounds, `field-font` for typography and `field-bare` for removed edges or transparent fills. Each family counts once per field, even inside class helpers. A field may appear in several families. Use `--list-controls` to find the source lines and confirm any intentional inline editor treatment.',
    '- Check legacy aliases and filter controls once at the source. Their imports count as shared styles. A `field-missing-base` flag means a definition no longer carries a recognized field class.',
    '- Names starting with `local-` indicate possible adapters by declaration name. A domain component can share a name with a kit control. Treat these as informational leads and inspect the implementation before proposing any replacement.',
    '- Picker searches use CommandInput and the shared embedded Input. Keep cmdk selection logic and give Command a descriptive label. Browser text prompts must use TextActionDialog so Cancel can never submit a blank answer.',
    '- The native PDF text editor and three shared material controls are named explicitly. The Project materials name, quantity and pickup controls must retain their fixed mobile slots. Signing uses PDF coordinates. An editor marker is valid only for the expected file and element, once. The check rejects private text fields and field appearance overrides even during inventory regeneration.',
    '- Keep controls discoverable without a mouse. An unnamed icon action, a button that is invisible until hover or a native choice with a private accent utility fails review even after inventory regeneration. Check wrapper visibility and computed colors in the browser too.',
    '- Use Button for text-only Retry, Try again, More and Less commands. Give custom radio groups keyboard handling. The check covers literal command labels and same-file group markup. Exercise dynamic labels, composed groups and actual arrow-key behavior in the browser.',
    '- Specialist interactions such as canvas controls, inventory scanning, package actions and printed tables can require native primitives. Keep their surrounding toolbars, dialogs and labels consistent. No app gets a blanket exemption.',
    '- The scan reads literal classes and inline styles, including direct references to module constants. It can miss dynamic values, CSS rules, wrapper props and replacements with the same counts. Follow the [surface inventory](surface-coverage.md) and inspect rendered controls, motion and alignment in the browser.',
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
