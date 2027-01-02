// Run from the project root against the isolated Playwright fixture server.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, devices, webkit } from '@playwright/test';
import { checkLayout } from './check-layout.mjs';

const string = { type: 'string' };
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { user: string, ready: string, theme: { ...string, default: 'light' }, focus: string, click: { ...string, multiple: true } },
});
const [route, phase, out] = positionals;
const { user, ready, theme, focus, click = [] } = values;
if (positionals.length !== 3 || !route.startsWith('/') || !['before', 'after', 'new'].includes(phase)
    || !ready || !['light', 'dark'].includes(theme)) {
  throw Error('Usage: inspect.mjs /route before|after|new OUTPUT --ready "selector" [--user admin@e2e.test] [--theme dark] [--click "selector"] [--focus "selector"]');
}
const baseURL = new URL('http://127.0.0.1:' + Number(process.env.E2E_PORT ?? 5179)).origin;
const target = new URL(route, baseURL);
if (target.origin !== baseURL) throw Error('Only local fixture routes are allowed');
let login;
if (user) {
  const db = new URL(process.env.E2E_DATABASE_URL || 'postgres://postgres@127.0.0.1:54329/protech_os_e2e');
  if (!['postgres:', 'postgresql:'].includes(db.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(db.hostname)
      || !/^\/[\w-]+_e2e$/.test(db.pathname) || db.search || db.hash) throw Error('Expected an isolated local *_e2e database');
  await import('tsx/esm');
  const { E2E_USERS } = await import('../../../../tests/e2e/users.ts');
  if (!E2E_USERS.some(u => u.email === user)) throw Error('Unseeded test account');
  ({ login } = await import('../../../../tests/e2e/login.ts'));
}

// The feedback worker reads the second phone under its original 'narrow' file key.
// Label screenshots with the device and dimensions, never the storage key.
const views = [
  ['phone', webkit, 'iPhone 17', 402, 874],
  ['narrow', chromium, 'Pixel 8', 412, 915],
  ['tablet', webkit, 'iPad Mini', 820, 1180],
  ['desktop', chromium, 'Desktop Chrome', 1440, 900],
];
const state = { route, theme, user, ready, click, focus };
let baseline;
if (phase === 'after') {
  baseline = JSON.parse(await readFile(join(out, 'before.json'), 'utf8'));
  if (JSON.stringify(baseline.state) !== JSON.stringify(state)) throw Error('Match the before route, role, theme and interaction state');
}
await mkdir(out, { recursive: true });
const report = { state, views: {} };
for (const [name, engine, profile, width, height] of views) {
  const previous = baseline?.views[name];
  if (baseline && (previous?.profile !== profile || previous.width !== width || previous.height !== height)) {
    throw Error('Capture a fresh before screenshot for ' + profile + ' at ' + width + ' × ' + height);
  }
  const browser = await engine.launch(engine === chromium && process.env.PW_CHROMIUM_PATH
    ? { executablePath: process.env.PW_CHROMIUM_PATH } : {});
  try {
    const page = await browser.newPage({
      ...devices[profile], viewport: { width, height }, baseURL, colorScheme: theme, serviceWorkers: 'block',
    });
    page.setDefaultTimeout(15000);
    await page.context().route('**/*', r => new URL(r.request().url()).origin === baseURL ? r.continue() : r.abort());
    await page.context().routeWebSocket('**/*', socket => socket.close());
    await page.addInitScript(t => localStorage.setItem('protech-theme', t), theme);
    if (user) await login(page, user);
    const response = await page.goto(target.href);
    if (!response?.ok()) throw Error('Unexpected page status ' + response?.status());
    await page.locator(ready).waitFor({ state: 'visible' });
    for (const selector of click) await page.locator(selector).click();
    if (focus) await page.locator(focus).scrollIntoViewIfNeeded();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.allSettled(document.getAnimations().filter(a => a.effect?.getComputedTiming().endTime < 1500).map(a => a.finished));
    });
    if (new URL(page.url()).pathname !== target.pathname) throw Error('Unexpected redirect to ' + page.url());
    const view = await page.evaluate(measure);
    const layout = await page.evaluate(checkLayout);
    view.errors.push(...layout.errors);
    view.review = [...new Set([...view.review, ...layout.review])];
    if (view.width !== width) view.errors.push('Viewport differs from requested width ' + width);
    if (view.height !== height) view.errors.push('Viewport differs from requested height ' + height);
    if (previous && view.rows < previous.rows) view.review.push('Fewer visible rows than before (' + previous.rows + ')');
    report.views[name] = { ...view, profile, engine: engine.name() };
    await page.screenshot({ path: join(out, phase + '-' + name + '.png'), scale: 'css', animations: 'disabled' });
    console.log(profile, width + '×' + height, view.rows, 'visible rows', view.errors, view.review);
  } finally {
    await browser.close();
  }
}
await writeFile(join(out, phase + '.json'), JSON.stringify(report, null, 2) + '\n');
if (Object.values(report.views).some(view => view.errors.length)) process.exitCode = 1;

// Evidence for human review. A scrollable region or deliberately dense group can be valid.
function measure() {
  const errors = [], review = [];
  const box = e => e.getBoundingClientRect();
  const visible = e => {
    const { width, height, top, left, bottom, right } = box(e);
    return width && height && top < innerHeight && left < innerWidth && bottom > 0 && right > 0 && getComputedStyle(e).visibility === 'visible';
  };
  const shown = selector => [...document.querySelectorAll(selector)].filter(visible);
  const label = e => e.dataset.testid || e.id || e.getAttribute('aria-label') || e.tagName + '@' + Math.round(box(e).x) + ',' + Math.round(box(e).y);
  const excess = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  if (excess > 1) errors.push('Document overflow ' + excess + 'px');
  for (const el of shown('button,a[href],label,[role=button],h1,h2,h3')) {
    if (!el.clientWidth) continue;
    const style = getComputedStyle(el);
    if ((el.scrollWidth > el.clientWidth + 1 && ['hidden','clip'].includes(style.overflowX)) ||
        (el.scrollHeight > el.clientHeight + 1 && ['hidden','clip'].includes(style.overflowY))) {
      review.push('Check clipped content in ' + label(el));
    }
    if (excess > 1 && box(el).right > innerWidth + 1) review.push('Check right edge of ' + label(el));
  }
  for (const group of shown('[role=toolbar],[role=group],[role=tablist],[data-tool-captions]')) {
    const items = [...group.querySelectorAll(':scope > :is(button,a,[role=tab])')].filter(visible);
    const gaps = [];
    items.sort((a,b) => box(a).left - box(b).left);
    for (let i = 1; i < items.length; i++) {
      const a = box(items[i-1]), b = box(items[i]);
      if (Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) < 2) continue;
      const gap = Math.round(b.left - a.right);
      if (gap < -1) review.push('Overlapping targets in ' + label(group));
      if (Math.abs((a.top+a.bottom-b.top-b.bottom)/2) > 1) review.push('Check vertical alignment in ' + label(group));
      gaps.push(gap);
    }
    if (Math.max(...gaps) - Math.min(...gaps) > 1) review.push('Check gaps in ' + label(group) + ' ' + gaps.join(','));
    if (group.hasAttribute('data-tool-captions') && new Set(items.map(el => {
      const style = getComputedStyle(el), icon = el.querySelector('svg');
      return [style.fontSize, style.lineHeight, style.fontWeight, icon && box(icon).width,
        icon && box(icon).height, icon && Math.round(box(icon).top - box(el).top)].join('/');
    })).size > 1) errors.push('Mixed toolbar typography or icons in ' + label(group));
  }
  // A detached action can obscure the last visible value even without page overflow.
  for (const overlay of shown('[data-testid=fab-outlet] button')) {
    const a = box(overlay);
    for (const value of shown('main .tabular-nums,main [data-status],main [role=combobox],main input')) {
      const b = box(value);
      if (b.right > a.left && b.left < a.right && b.bottom > a.top && b.top < a.bottom)
        review.push('Check floating action over ' + label(value));
    }
  }
  const headings = shown('h1,h2,h3,[role=heading]').map(el => ({
    element: label(el), size: getComputedStyle(el).fontSize, weight: getComputedStyle(el).fontWeight, x: box(el).x, y: box(el).y,
  }));
  return { width: innerWidth, height: innerHeight, rows: shown('li,tr,[role=row],[role=listitem]').length,
    headings, errors, review: [...new Set(review)] };
}
