// Inspect JSX, not text in examples, comments or strings. Run alongside
// design-lint's per-file comparison so a legacy site can't migrate to a new file.
import ts from 'typescript';

const row = new Set(['flex','items-center','min-w-0','flex-wrap']);
const stack = new Set(['flex','flex-col','min-w-0']);
export function layoutFindings(path, text) {
  if (!path.endsWith('.tsx') || !path.startsWith('client/src/pages/')) return [];
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const issues = [];
  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(file);
      const attrs = node.attributes.properties;
      function literal(name) {
        const init = attrs.find(p => ts.isJsxAttribute(p) && p.name.getText(file) === name)?.initializer;
        const value = init && ts.isJsxExpression(init) ? init.expression : init;
        return value && ts.isStringLiteralLike(value) ? value.text : '';
      }
      const warn = reason => issues.push(['Layout: ' + reason, file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1]);
      const classes = literal('className').split(/\s+/).filter(Boolean);
      if (tag === 'div' && classes.includes('flex') && classes.some(t => /^gap-[1234]$/.test(t))) {
        const other = classes.filter(t => !/^gap-[1234]$/.test(t));
        if (other.includes('flex-col') && other.every(t => stack.has(t))) warn('use LayoutStack');
        if (other.includes('items-center') && other.every(t => row.has(t))) warn('use LayoutRow');
      }
      if (['LayoutRow','LayoutStack'].includes(tag) && classes.some(t => /^!?gap(-[xy])?-/.test(t)))
        warn('choose a space prop instead of overriding the shared gap');
      if (tag === 'DialogFooter' && classes.some(t => /^(?:max-[a-z]+:)?flex-row$/.test(t)))
        warn('choose layout="compact" for a wrapping action row');
      if (tag === 'Input' && literal('type') === 'search') warn('use SearchField for a lookup or directory filter');
      // Check the action slot only. Leave secondary commands, result rows and
      // unrelated plus buttons in dialogs alone.
      if (['PageTools', 'PilotHeader'].includes(tag)) {
        const has = name => attrs.find(a => ts.isJsxAttribute(a) && a.name.getText(file) === name);
        const action = has('action')?.initializer;
        if (has('search') && action && /<(?:Plus|FilePlus2?)\b/.test(action.getText(file)))
          warn('use SearchAddButton for a create action beside search');
      }
      if (tag === 'SearchSurface' && node.parent && ts.isJsxElement(node.parent) &&
          node.parent.children.some(n => ts.isJsxSelfClosingElement(n) && n.tagName.getText(file) === 'SearchField'))
        warn('do not nest search surfaces');
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return issues;
}
