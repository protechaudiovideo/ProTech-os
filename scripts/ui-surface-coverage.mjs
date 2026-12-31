// Static audit of the client router and its lazy-loaded screens.
// Run from the app root. --write updates the reviewable inventory.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname, normalize } from 'node:path';
import ts from 'typescript';
import { inspectControls, inventoryFor, renderControls, additions, unapprovedControls } from './ui-controls.mjs';

const root = 'client/src';
const target = 'docs/design-system/surface-coverage.md';
const files = readdirSync(root, { recursive: true }).map(f => f.replaceAll('\\', '/')).filter(f => /\.tsx?$/.test(f)).sort();
const sources = new Map(files.map(f => [f, readFileSync(join(root, f), 'utf8')]));
const imports = new Map();
const inventory = new Map();
const controls = new Map();
function add(file, path, screen, mode) {
  if (!inventory.has(file)) inventory.set(file, []);
  inventory.get(file).push({ path, screen, mode });
}

// Guards evaluated before the staff <Switch>, plus subrouters using URL
// parsing rather than <Route>. Keep these tied to the actual entry symbols.
const exceptional = {
  'App.tsx': [
    ['/c/:token', 'CustomerLinkPage'], ['/i/:token', 'IntakeClientPage'],
    ['/service-access/sample', 'MembershipSample'], ['/service-access/:token', 'ServicePortal'], ['/job-access', 'PrivateJobAccess'],
    ['/pay/:token', 'PayPage'], ['/pay/:token/receipt/:paymentId', 'ReceiptPage'],
    ['/pay/:token/invoice', 'PrintableInvoice'], ['/portal/:token/*?', 'PortalApp', 'Mount'], ['/origin/shared/:token', 'OriginSharedApp'],
    ['/mission-control/device', 'MissionControlDeviceLink'], ['/mission-control', 'MissionControlScreen'],
    ['/account/:token', 'AccountLinkPage'], ['/setup', 'SetupPage'], ['/login', 'LoginPage'],
    ['(authentication challenge)', 'MfaPage'], ['(loading)', 'AppOpening'], ['(unavailable)', 'text-unavailable'],
  ],
  'pages/portal/PortalApp.tsx': [
    ['/portal/:token', 'PortalHome', 'Portal'],
    ['/portal/:token/change-orders/:id', 'ChangeOrderPage', 'Portal'],
    ['/portal/:token/proposals/:id', 'ProposalPage'],
  ],
  'pages/drive/DriveApp.tsx': [
    ['/files', 'DriveBrowser'], ['/files/customers', 'DriveBrowser'], ['/files/trash', 'TrashView'],
    ...['folder', 'job', 'customer'].map(key => ['/files/' + key + '/:id', 'DriveBrowser']),
  ],
  'pages/photos/PhotosPage.tsx': [
    ['/photos', 'PhotosPage'], ['/photos/all', 'PhotosPage'], ['/photos/:projectKey', 'PhotosPage'],
  ],
  'pages/calculator/CalculatorApp.tsx': [
    ['/calculator', 'Redirect', 'Redirect'], ['/calculator/kgear', 'KgearCalculator'],
    ['/calculator/origin/*?', 'OriginApp', 'Mount'],
  ],
};
for (const [file, routes] of Object.entries(exceptional)) {
  for (const [path, screen, mode] of routes) {
    if (!sources.get(file)?.includes(screen)) throw new Error('Review ' + file + ' for ' + path);
    add(file, path, screen, mode ?? (file === 'App.tsx' || file.includes('portal/') ? 'Standalone' : 'Staff'));
  }
}
const bases = new Map();
const guardScreens = new Set([
  ...exceptional['App.tsx'].map(([, screen]) => screen),
  'Route', 'SignedInRoutes', 'ProposalsApp', 'Suspense', 'BrandLogo', 'Button', 'Redirect',
]);
for (const text of sources.values()) {
  for (const [, name, value] of text.matchAll(/export const (\w+_BASE) = ['"](\/[^'"]*)['"]/g)) bases.set(name, value);
}
function routePath(attr) {
  if (!attr) return '*';
  if (ts.isStringLiteral(attr)) return attr.text;
  if (ts.isJsxExpression(attr)) {
    const call = attr.expression;
    if (call && ts.isCallExpression(call) && call.expression.getText() === 'originPath') {
      const arg = call.arguments[0];
      if (!arg || ts.isStringLiteral(arg)) return bases.get('ORIGIN_BASE') + (arg ? '/' + arg.text : '');
    }
  }
  throw new Error('Classify dynamic route ' + attr.getText());
}
function fullPath(base, path) {
  return base ? base + (path === '/' ? '' : '/' + path.replace(/^\//, '')) : path;
}
function record(file, path, screen) {
  const mode = /^(Redirect|Navigate)$/.test(screen) ? 'Redirect'
    : path.endsWith('/*?') ? 'Mount'
    : ['/sign/:token', '/proposals/proposal/:publicationId', '/proposals/quotes/:quoteId/preview'].includes(path) ? 'Standalone'
    : path === '/layout/plans/:planId' ? 'Editor'
    : 'Staff';
  add(file, path, screen, mode);
}

for (const [file, text] of sources) {
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  controls.set(file, inspectControls(src));
  const deps = new Set();
  imports.set(file, deps);
  function resolve(specifier) {
    if (!specifier || !ts.isStringLiteralLike(specifier)) return;
    const name = specifier.text;
    if (!name.startsWith('.') && !name.startsWith('@/')) return;
    const rel = normalize(name.startsWith('@/') ? name.slice(2) : join(dirname(file), name)).replaceAll('\\', '/');
    const found = [rel, rel + '.tsx', rel + '.ts', rel + '/index.tsx', rel + '/index.ts'].find(f => sources.has(f));
    if (found) deps.add(found);
  }
  const mount = text.match(/<(?:Router|WouterRouter)\s+base=\{(\w+)\}/)?.[1];
  if (mount && !bases.has(mount)) throw new Error('Unknown router base ' + mount);
  const base = bases.get(mount);
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText() === 'createRoot' && file !== 'main.tsx') {
      throw new Error('Check provider coverage for additional entry in ' + file);
    }
    if (file === 'App.tsx' && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
      && node.pos > text.indexOf('function Routes(') && node.getStart() < text.indexOf('<AppShell>')) {
      const tag = node.tagName.getText();
      if (/^[A-Z]/.test(tag) && !guardScreens.has(tag)) throw new Error('Classify standalone entry ' + tag);
    }
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) resolve(node.moduleSpecifier);
    if (ts.isExportDeclaration(node) && !node.isTypeOnly) resolve(node.moduleSpecifier);
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) resolve(node.arguments[0]);
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText() === 'Route') {
      const attr = name => node.attributes.properties.find(a => ts.isJsxAttribute(a) && a.name.getText() === name)?.initializer;
      const path = routePath(attr('path'));
      const component = attr('component')?.expression?.getText();
      const children = ts.isJsxOpeningElement(node) ? node.parent.children.map(n => n.getText()).join('') : '';
      const tags = [...children.matchAll(/<([A-Z]\w*)\b/g)].map(m => m[1]).filter(t => !['Suspense', 'AppOpening', 'Redirect'].includes(t));
      const screen = component || tags.filter(t => t !== 'NotFoundPage').at(-1) || tags.at(-1)
        || (children.includes('<Redirect') && 'Redirect')
        || (children.includes('text-origin-not-found') && 'text-origin-not-found');
      if (!screen) throw new Error('Missing component ' + file + ' ' + path);
      // Absolute-path child switches inherit their parent's wildcard boundary.
      const first = inventory.get(file)?.[0].path;
      const prefix = path === '*' && !base && file !== 'App.tsx'
        ? file === 'pages/origin/OriginApp.tsx' ? bases.get('ORIGIN_BASE') : first?.match(/^\/[^/]+/)?.[0]
        : base;
      if (!prefix && file !== 'App.tsx' && !path.startsWith('/')) throw new Error('Missing route base ' + file);
      record(file, fullPath(prefix, path), screen);
    }
    if (ts.isObjectLiteralExpression(node)) {
      const prop = name => node.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText() === name)?.initializer;
      const path = prop('path');
      const element = prop('element');
      if (path && element) {
        if (file !== 'pages/proposals/App.tsx') throw new Error('Review new router in ' + file);
        record(file, fullPath(bases.get('PROPOSALS_BASE'), routePath(path)), element.tagName.getText());
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(src);
}

const graph = new Set(['main.tsx']);
for (const file of graph) for (const next of imports.get(file)) graph.add(next);
const provider = 'components/ui/design-surface.tsx';
const css = readFileSync(join(root, 'components/ui/design-surface.css'), 'utf8');
if (!graph.has(provider) || !/<DesignSurfaceProvider>\s*<App\s*\/>\s*<\/DesignSurfaceProvider>/.test(sources.get('main.tsx'))
    || !/import\s+['"]\.\/design-surface\.css['"]/.test(sources.get(provider))) {
  throw new Error('Verify the shared design provider and stylesheet cover App before regenerating.');
}
for (const [file, hook] of [
  ['shell/AppShell.tsx', 'data-shell-header'],
  ['pages/portal/PortalApp.tsx', 'data-portal-header'],
  ['pages/proposals/components/proposal/DocFrame.tsx', 'docframe-bar'],
  [provider, 'data-design-search'],
]) {
  if (!graph.has(file) || !sources.get(file).includes(hook) || !css.includes(hook)) {
    throw new Error('Missing shared surface hook ' + hook + ' in ' + file + ' or design-surface.css');
  }
}
if (!controls.get(provider).forwardsVariant) throw new Error('Check SearchSurface variant forwarding');
const dock = 'components/ds/search-dock.tsx';
for (const file of ['shell/PageTools.tsx', 'shell/PilotHeader.tsx']) {
  if (!graph.has(file) || !imports.get(file)?.has(dock) || !sources.get(file)?.includes('<SearchDock ')) {
    throw new Error('Route toolbar search through SearchDock in ' + file);
  }
}
for (const file of ['shell/DrawerCrmSearch.tsx', dock, 'shell/SidebarTools.tsx']) {
  const searches = controls.get(file)?.searches;
  if (!graph.has(file) || !searches?.size || (file === 'shell/DrawerCrmSearch.tsx' && !searches.has('crm'))) {
    throw new Error('Review shared search surface in ' + file);
  }
}
const pages = files.filter(f => f.startsWith('pages/') && f.endsWith('.tsx'));
const outside = pages.filter(f => !graph.has(f));
for (const file of inventory.keys()) if (!graph.has(file)) throw new Error('Unreachable router ' + file);
const rows = [...inventory.values()].flat();
const count = mode => rows.filter(r => r.mode === mode).length;
const report = [
  '# Design surface coverage',
  '',
  'Run `node scripts/ui-surface-coverage.mjs` to check this inventory. After reviewing route changes, regenerate it with `--write`. Check URL guards and path parsers in the exceptional routes list manually when adding non-declarative routing.',
  '',
  'The route scan reads Wouter declarations, the nested Proposals router, explicit link guards and the Files, Photos and Calculator path parsers. Each path represents a family including its parameter values, query strings and permission variants. A wildcard also covers a module fallback. The same URL can lead to different destinations depending on role or sign-in state.',
  '',
  'See the [component inventory](component-inventory.md) for local controls and the separate review step for changing that baseline.',
  '',
  '## Design policy',
  '',
  'The [client entry](../../client/src/main.tsx) wraps the application with [DesignSurfaceProvider](../../client/src/components/ui/design-surface.tsx). Its [stylesheet](../../client/src/components/ui/design-surface.css) and document tokens reach lazy-loaded screens and portalled elements. Shared page and sidebar search use `SearchSurface`. The classes describe the intended treatment. Verify layout, contrast, scrolling, focus and fallback behavior in the browser separately.',
  '',
  'Server-generated files, emails, third-party frames and manual download error responses (`/os-manuals/:objectPath(*)` and `/api/manuals/download-zip`) live outside the client entry. Preserve their independent formatting.',
  '',
  '| Class | Entries | Surface |',
  '| --- | ---: | --- |',
  ...Object.entries({
    Staff: 'AppShell navigation and eligible search surfaces. Content and actions stay solid.',
    Editor: 'Staff shell with a tablet immersive mode. Drawing tools and canvas remain unobstructed.',
    Portal: 'Private portal navigation. Keep transaction controls and customer data solid.',
    Standalone: 'Entry, device, private link or document view. Style DocFrame navigation where present. Preserve solid content, printing and independent branding.',
    Mount: 'Nested route family. See the child router for individual destinations.',
    Redirect: 'No independent visual surface. Check its destination.',
  }).map(([mode, policy]) => '| ' + mode + ' | ' + count(mode) + ' | ' + policy + ' |'),
  '',
  '## Source reachability',
  '',
  'Following local static and literal dynamic imports and re-exports from `main.tsx` reaches ' +
    (pages.length - outside.length) + ' of ' + pages.length + ' TSX modules under `client/src/pages`, including supporting components. Tree shaking and runtime execution can narrow this set. Unlinked modules below have no detected import path from this entry.',
  ...outside.map(f => '- Outside the entry graph — `' + f + '`'),
];
for (const file of [...inventory.keys()].sort()) {
  report.push('', '## [' + file + '](../../client/src/' + file + ')', '', '| Path or state | Component or marker | Class |', '| --- | --- | --- |');
  for (const { path, screen, mode } of inventory.get(file)) report.push('| `' + path + '` | `' + screen + '` | ' + mode + ' |');
}
const markdown = report.join('\n') + '\n';
if (process.argv.includes('--write')) writeFileSync(target, markdown);
if (readFileSync(target, 'utf8') !== markdown) throw new Error('Design surface inventory changed. Review the affected pages before updating ' + target);
console.log('Checked ' + rows.length + ' route, mount and state declarations in ' + inventory.size + ' sources. ' + outside.length + ' unlinked page modules.');

const components = 'docs/design-system/component-inventory.md';
const entries = inventoryFor(controls, graph);
if (process.argv.includes('--list-controls')) {
  for (const [file, sites] of entries) {
    for (const [family, lines] of sites) console.log(file, family, lines.join(', '));
  }
}
const controlIssues = unapprovedControls(entries);
if (controlIssues.length) {
  throw new Error('Use a shared field, preserve the common choice accent, name icon actions and keep them reachable without hover.\n' + controlIssues.join('\n'));
}
const snapshot = renderControls(entries);
if (process.argv.includes('--write-components')) writeFileSync(components, snapshot);
const baseline = readFileSync(components, 'utf8');
const added = additions(entries, baseline);
if (added.length) throw new Error('Review these local controls against /design before updating ' + components + ':\n' + added.join('\n'));
if (snapshot !== baseline) console.warn('Removed or informational sites changed. You can refresh the counts with --write-components at the next review.');
console.log('Checked component usage in ' + entries.size + ' files.');
