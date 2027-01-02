// The shared title picker, desktop links, sidebar, route permissions and component showcase.
import { openSection } from './nav';
//
// DS_SCREENSHOTS=1 also saves the screenshots for Ben (docs/design-system/screens/).
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { DEFAULT_ROLES, MODULES } from '../../shared/modules';
import { login } from './login';

/** The module entries a role sees (Origin and KGEAR are one calculator entry), as in shell.spec.ts. */
function expectedModules(roleKey: string): string[] {
  const role = DEFAULT_ROLES.find((r) => r.key === roleKey)!;
  const keys = role.isAdmin ? MODULES.map((m) => m.key) : MODULES.filter((m) => (role.permissions[m.key as keyof typeof role.permissions] ?? 'none') !== 'none').map((m) => m.key);
  // Mission Control supplies the Inbox shortcut, never a second module row.
  const merged = keys.filter((k) => k !== 'origin' && k !== 'kgear' && k !== 'missioncontrol');
  if (keys.includes('origin') || keys.includes('kgear')) merged.push('calculator');
  if (keys.includes('projects')) merged.push('conduit');
  return merged.sort();
}

/** Scrolls to the very end and returns how far the element's bottom is above the top of the bar (and the + button). */
async function clearanceAtEnd(page: Page, testId: string) {
  await page.waitForLoadState('networkidle').catch(() => {});
  // Twice: late content (lists that load) can make the page longer after the first scroll.
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(200);
  }
  return page.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
    const bar = document.querySelector('.pilot-dock input')?.getBoundingClientRect() ?? { top: innerHeight };
    const fab = document.querySelector('[data-testid="fab-outlet"]')?.getBoundingClientRect();
    const overlapsFab = fab && el.right > fab.left && el.left < fab.right;
    const limit = overlapsFab ? Math.min(bar.top, fab.top) : bar.top;
    return { gap: limit - el.bottom, top: el.top, bottom: el.bottom, barTop: bar.top, viewport: window.innerHeight };
  }, testId);
}

const picker = (page: Page) => page.getByTestId('section-picker');
async function currentSection(page: Page, testId: string) {
  await expect(picker(page)).toBeVisible();
  await picker(page).click();
  const menu = page.getByRole('menu');
  await expect(menu.getByTestId(testId)).toHaveAttribute('aria-current', 'page');
  await expect(menu.locator('[aria-current="page"]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(picker(page)).toBeFocused();
}

test('switching from Today to Time Clock has exactly one section navigator', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
  if (isMobile) await page.getByTestId('button-sidebar-toggle').click();
  await page.getByTestId('nav-module-timeclock').click();
  await expect(page).toHaveURL(/\/timeclock/);
  if (isMobile) {
    await currentSection(page, 'nav-clock-in');
    await page.getByTestId('button-sidebar-toggle').click();
  } else {
    await expect(page.locator('.pilot-sections').getByTestId('nav-clock-in')).toHaveAttribute('aria-current', 'page');
    await expect(picker(page)).toBeHidden();
    await expect(page.getByTestId('nav-settings-hub')).toBeVisible();
  }
  await page.getByTestId('nav-home').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
  await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
});

test('admins and technicians can open Track, with Inbox only for permitted roles', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  for (const email of ['admin@e2e.test', 'tech@e2e.test']) {
    await page.context().clearCookies();
    await login(page, email);
    await page.getByTestId('button-sidebar-toggle').click();
    const panel = page.getByTestId('apps-panel');
    await expect(panel.getByTestId('nav-inbox')).toHaveCount(email.startsWith('admin') ? 1 : 0);
    await panel.getByTestId('nav-module-protrack').click();
    await expect(page).toHaveURL(/\/protrack/);
    await currentSection(page, 'tab-packages');
    await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
  }
});

test('the drawer shows the current inbox count', async ({ page, isMobile }, info) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  const origin = new URL(page.url()).origin;
  const users = await (await page.request.get('/api/admin/users')).json() as { users?: Array<{ id: string; email: string }> } | Array<{ id: string; email: string }>;
  const admin = (Array.isArray(users) ? users : users.users ?? []).find((u) => u.email === 'admin@e2e.test')!;
  const tok = await page.request.post('/api/admin/tokens', { headers: { Origin: origin }, data: { name: `GrokBot ds ${Date.now()}`, userId: admin.id, scopes: ['missioncontrol:write'] } });
  expect(tok.status()).toBe(201);
  const token = (await tok.json()).token as string;
  const res = await page.request.post('/api/inbox', {
    headers: { Authorization: `Bearer ${token}` },
    data: { type: 'decision', dedupeKey: `e2e:ds:${info.project.name}:${Date.now()}`, title: 'Move the Garcia install to Friday?', options: ['Yes', 'No'] },
  });
  expect(res.status()).toBe(201);
  const open = (await (await page.request.get('/api/inbox/count')).json()).open as number;
  expect(open).toBeGreaterThan(0);
  await page.reload();

  await page.getByTestId('button-sidebar-toggle').click();
  await expect(page.getByTestId('panel-inbox-count')).toHaveText(`${open} open`);
  await page.getByTestId('nav-inbox').click();
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
});

test('Apps lists every module the person can open, grouped like the sidebar', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  for (const [email, role] of [['tech@e2e.test', 'technician'], ['admin@e2e.test', 'admin']] as const) {
    await page.context().clearCookies();
    await login(page, email);
    await page.goto('/more');
    await expect(page.getByTestId('tabbar-apps')).toHaveCount(0);
    await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
    await expect(page.getByTestId('text-page-title')).toHaveText('Apps');
    await expect(page.getByTestId('page-more')).toBeVisible();
    const rows = await page.locator('[data-testid^="more-module-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('more-module-', '')));
    expect(rows.sort()).toEqual(expectedModules(role));
    await expect(page.getByTestId('more-inbox')).toHaveCount(role === 'admin' ? 1 : 0);
    await expect(page.getByTestId('more-design')).toBeVisible();
    await expect(page.getByTestId('more-sign-out')).toBeVisible();
    await expect(page.getByTestId('more-settings-hub')).toBeVisible();
    await expect(page.getByTestId('more-group-admin')).toHaveCount(0);
    if (role === 'admin') await expect(page.getByTestId('more-invoices')).toBeVisible();

    await page.getByTestId('more-module-crm').click();
    await expect(page).toHaveURL(/\/customers/);
    await currentSection(page, 'tab-crm-customers');
    await expect(page.getByTestId('text-app-title')).toHaveText('Clients');
  }
});

test('primary and secondary destinations stay reachable from the same navigation', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  for (const [root, testId, path] of [
    ['/customers', 'tab-crm-products', '/products'],
    ['/purchasing', 'tab-purchasing-payment-run', '/purchasing/payment-run'],
    ['/purchasing/payment-run', 'tab-purchasing-orders', '/purchasing/orders'],
    ['/inbox', 'tab-inbox-answered', '/inbox/answered'],
  ]) {
    await page.goto(root);
    await openSection(page, testId);
    await expect.poll(() => new URL(page.url()).pathname).toBe(path);
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
  }
  // Proposals owns a separate router. Its nested links must still resolve under /proposals.
  for (const tab of ['opportunities', 'projects', 'studio', 'clients', 'catalog', 'consultations']) {
    await page.goto('/proposals/overview');
    await openSection(page, 'tab-' + tab);
    await expect.poll(() => new URL(page.url()).pathname).toBe('/proposals/' + tab);
  }
});

test('shared proposal titles and status badges never collide at compact widths', async ({ page, isMobile }) => {
  const token = 'x'.repeat(43);
  const title = 'GardenRoomNetworkUpgrade-RevB';
  await page.route('**/api/public/customer-link/' + token, route => route.fulfill({ json: {
    customerName: 'Avery Park', proposals: [], signatures: [],
    sharedProposals: [{ id: 'sample', title, state: 'signing', number: 'Q-101', version: 2,
      totalCents: 14475000, sharedAt: '2026-12-21T13:00:00Z' }],
  } }));
  await page.goto('/c/' + token);
  const row = page.getByTestId('button-open-proposal-sample');
  await expect(row).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(row).toBeFocused();
  for (const width of isMobile ? [320, 375, 393] : [820, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    const label = row.getByText(title, { exact: true });
    const badge = row.locator('[data-slot=badge]');
    await expect(badge).toBeVisible();
    const a = (await label.boundingBox())!;
    const b = (await badge.boundingBox())!;
    expect(a.y + a.height <= b.y || a.x + a.width <= b.x).toBe(true);
    expect(await label.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await row.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (width < 375) expect(b.height).toBeLessThanOrEqual(24);
  }
});

test('Settings searches locally and links directly to the shared Projects controls', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  if (isMobile) await page.getByTestId('button-sidebar-toggle').click();
  await page.getByTestId('nav-settings-hub').click();
  const hub = page.getByTestId('settings-hub');
  await expect(hub).toBeVisible();
  const search = page.getByTestId('search-settings');
  await search.fill('admin');
  for (const href of ['/admin/users', '/admin/roles', '/admin/tokens', '/admin/automations', '/admin/business-rules',
    '/admin/integrations', '/job-settings', '/admin/data-move', '/design']) {
    await expect(hub.locator(`a[href="${href}"]`)).toBeVisible();
  }
  await search.fill('package tracking');
  const shared = hub.locator('a[href="/jobs/settings?section=materials"]');
  await expect(shared).toBeVisible();
  await shared.click();
  await expect(page.getByTestId('switch-feature-package_sync')).toBeVisible();
  await page.goBack();
  await expect(hub).toBeVisible();
  await search.fill('does-not-exist');
  await expect(hub.getByRole('status')).toContainText('No matching settings');
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(hub.getByTestId('settings-jobs')).toBeVisible();
});

test('Settings hides unavailable groups and never opens an operational screen during search', async ({ page }) => {
  const requests: string[] = [];
  await page.route('**/api/auth/state', route => route.fulfill({ json: {
    user: { id: 'viewer', name: 'Viewer', role: 'viewer', email: 'viewer@example.test', isAdmin: false, access: { projects: 'view' } },
  } }));
  await page.route('**/api/modules', route => route.fulfill({ json: [] }));
  await page.route(/\/api\/(admin|projects|protrack|inventory|integrations)\//, route => {
    requests.push(route.request().url());
    return route.abort();
  });
  await page.goto('/settings/access');
  const hub = page.getByTestId('settings-hub');
  await expect(hub.getByTestId('settings-jobs')).toBeVisible();
  await expect(hub.getByTestId('settings-access')).toHaveCount(0);
  await page.getByTestId('search-settings').fill('roles');
  await expect(hub.getByRole('status')).toContainText('No matching settings');
  await page.getByTestId('search-settings').fill('tracking');
  await expect(hub.locator('a[href="/jobs/settings?section=materials"]')).toBeVisible();
  await expect(hub.locator('a[href="/protrack/settings"]')).toHaveCount(0);
  expect(requests).toEqual([]);
});

test('Inventory scrolls under one search toolbar with its sections at the top', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  const items = Array.from({ length: 48 }, (_, i) => ({
    id: 'part-' + i, name: 'Cable ' + String(i).padStart(2, '0'), category: 'equipment', quantity: 4,
    locationId: 'store', locationName: 'Warehouse', locationSlug: 'warehouse',
    folderId: 'parts', folderName: 'Parts', folderSlug: 'parts', updatedAt: '2026-12-14T12:00:00Z',
  }));

  await page.route('**/api/inventory/items/search*', route => route.fulfill({ json: items }));
  await page.goto('/inventory');
  await currentSection(page, 'nav-search');
  const search = page.getByTestId('input-mobile-search');
  await expect(search).toBeVisible();
  await expect(page.getByTestId('button-add-new')).toBeVisible();
  await expect(page.getByTestId('button-select-mode')).toBeVisible();
  await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
  const last = page.getByTestId('row-item-part-47');
  await expect(last).toBeAttached();
  for (const width of [320, 393, 412]) {
    await page.setViewportSize({ width, height: 924 });
    await expect(search).toBeInViewport({ ratio: .99 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(async () => last.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThan((await search.boundingBox())!.y);
  }
  await openSection(page, 'nav-low stock');
  await expect(page).toHaveURL(/\/inventory\/low-stock$/);
  await openSection(page, 'nav-logs');
  await expect(page).toHaveURL(/\/inventory\/logs$/);
  await openSection(page, 'nav-search');
  await expect(page).toHaveURL(/\/inventory\/?$/);
});

test('Projects keeps primary and secondary sections reachable at every phone width', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  await page.goto('/jobs');
  for (const width of [320, 393, 412]) {
    await page.setViewportSize({ width, height: 924 });
    await currentSection(page, 'nav-projects');
    await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
  }
  await page.locator('[data-shell-main]').evaluate(el => { el.style.minHeight = '200vh'; });
  await page.evaluate(() => window.scrollTo(0, 650));
  expect(await page.evaluate(() => scrollY)).toBe(650);
  for (const target of ['nav-reports', 'nav-product-manuals', 'nav-projects']) {
    await openSection(page, target);
    if (target === 'nav-reports') await expect(page.getByTestId('field-report-results')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await currentSection(page, target);
  }
  for (const [target, path] of [['nav-settings', '/jobs/settings'], ['nav-audit-log', '/jobs/admin/audit']]) {
    await openSection(page, target);
    await expect(page).toHaveURL(new RegExp(path + '$'));
    await currentSection(page, target);
  }
});

test('the Layout editor keeps drawing tools accessible', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  await page.route('**/api/layout/plans/nav-test', route => route.fulfill({ json: {
    id: 'nav-test', name: 'Plan', version: 1, files: [], job: null,
    doc: { schema: 1, address: '', designer: '', iconScale: 1, floors: [], rooms: [], devices: [], cables: [] },
  } }));
  await page.goto('/layout/plans/nav-test');
  await expect(page.getByTestId('phone-toolbar')).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
  await page.getByTestId('link-editor-back').click();

  await currentSection(page, 'tab-layout-plans');
});

test('Time Clock remains navigable after rotation and on narrow phones', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  await page.goto('/timeclock');
  await currentSection(page, 'nav-clock-in');
  for (const [width, height, target] of [[320, 568, 'nav-timesheets'], [640, 360, 'nav-reports'], [412, 924, 'nav-clock-in']] as const) {
    await page.setViewportSize({ width, height });
    await openSection(page, target);
    if (target === 'nav-reports') {
      await page.getByRole('dialog', { name: 'Choose a worker' }).getByRole('button', { name: 'All workers' }).tap();
      await expect(page.getByTestId('reports-page')).toBeVisible();
    }
    await currentSection(page, target);
  }
  await openSection(page, 'menu-item-settings');
  await expect(page).toHaveURL(/\/timeclock\/settings$/);
  await currentSection(page, 'menu-item-settings');
});

test('app switcher and section menu keep a consistent position across applications', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  for (const width of [320, 393]) {
    await page.setViewportSize({ width, height: 852 });
    const positions: number[] = [];
    for (const path of ['/customers', '/sign', '/proposals/overview', '/purchasing', '/proposals/projects', '/proposals/opportunities', '/invoices', '/timeclock']) {
      await page.goto(path);
      await expect(picker(page)).toBeVisible();
      await expect(page.locator('[data-testid="bottom-tab-bar"],[data-app-bar],[data-bar-ghost]')).toHaveCount(0);
      const control = (await page.locator('.pilot-row h1').boundingBox())!;
      const toggle = (await page.getByTestId('button-sidebar-toggle').boundingBox())!;
      expect(control.y).toBeGreaterThan(toggle.y + toggle.height);
      expect(control.x).toBeLessThan(52);
      positions.push(control.y + control.height / 2);
      await picker(page).click();
      const menu = page.getByRole('menu');
      await expect(menu).toBeInViewport({ratio: .98});
      // Check the open popup, including pages with a Back control.
      await expect.poll(async () => Math.round((await menu.boundingBox())!.x)).toBe(width === 320 ? 12 : 16);
      await expect(menu.locator('[aria-current="page"]')).toHaveCount(1);
      expect(await menu.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await page.keyboard.press('Escape');
    }
    expect(Math.max(...positions) - Math.min(...positions)).toBeLessThanOrEqual(2);
  }
});

async function swipe(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, { steps = 10, release = true } = {}) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }] });
  }
  if (release) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  return cdp;
}

/** A sheet or open drawer must block interaction with the header. */
async function headerOnTop(page: Page) {
  return page.getByTestId('button-sidebar-toggle').evaluate(el => {
    const b = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
  });
}

test('the bookmarked Apps page and side panel show the same directory', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  // The bookmarked Apps page uses short labels. The drawer adds subtitles.
  await page.goto('/more');
  await expect(page).toHaveURL(/\/more$/);
  await expect(page.getByTestId('more-module-crm')).toBeVisible();
  const pageRows = await page.getByTestId('more-app-directory').locator('[data-testid^="more-"]:not([data-testid^="more-group-"]):not([data-testid="more-inbox-count"])')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace(/^more-/, '')));
  expect(pageRows).toEqual(expect.arrayContaining(['home', 'inbox', 'invoices', 'payments', 'accounting', 'settings-hub', 'notifications', 'design']));
  await expect(page.getByTestId('more-invoices')).toHaveText('Invoices');
  await expect(page.getByTestId('more-home')).toContainText('Today');

  // The side panel (header's menu button): the same rows, Today first, with search at the bottom. From inside
  // an app it is the way to the others (D-51).
  await page.goto('/purchasing');
  await page.getByTestId('button-sidebar-toggle').click();
  const panel = page.getByTestId('apps-panel');
  await expect(panel).toHaveAttribute('data-state', 'open');
  const panelRows = await panel.getByTestId('panel-app-directory').locator('a[data-testid], button[data-testid]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace(/^nav-/, '')));
  expect(panelRows[0]).toBe('home');
  await expect(panel.getByTestId('nav-invoices')).toContainText('Client invoices and balances');
  // Settings and Sign out sit beside search. My account is under Settings.
  expect(panelRows).toEqual(pageRows.filter((r) => !['account', 'settings-hub', 'sign-out'].includes(r)));
  await expect(panel.getByRole('link', { name: 'Settings', exact: true })).toHaveCount(1);
  await expect(panel.getByRole('link', { name: 'My Profile' })).toHaveCount(0);
  await expect(panel.getByTestId('button-crm-search')).toBeVisible();
  await expect(panel.getByTestId('panel-sign-out')).toBeVisible();
  // A row opens its app and the panel closes.
  await panel.getByTestId('nav-module-protrack').click();
  await expect(page).toHaveURL(/\/protrack/);
  await expect(page.getByTestId('apps-panel')).toHaveCount(0);
});

test('the side panel swipes in from the left edge, covers the whole screen and the header, and swipes away', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  await page.goto('/purchasing');
  await expect(picker(page)).toBeVisible();
  const { width: vw, height: vh } = page.viewportSize()!;
  const panel = page.getByTestId('apps-panel');
  const y = Math.round(vh / 2);

  // Not from the middle of the screen, not from the right edge (where it used to be), and not up or down the edge.
  await (await swipe(page, { x: 90, y }, { x: 300, y })).detach();
  await page.waitForTimeout(150);
  await expect(panel).toHaveCount(0);
  await (await swipe(page, { x: vw - 4, y }, { x: vw - 200, y })).detach();
  await page.waitForTimeout(150);
  await expect(panel).toHaveCount(0);
  await (await swipe(page, { x: 4, y: y - 100 }, { x: 14, y: y + 150 })).detach();
  await page.waitForTimeout(150);
  await expect(panel).toHaveCount(0);

  // The panel follows the finger but only becomes interactive on release.
  const cdp = await swipe(page, { x: 4, y }, { x: 184, y }, { release: false });
  await expect(page.locator('[data-apps-panel-root]')).toHaveAttribute('inert', '');
  const mid = (await panel.boundingBox())!;
  const right = mid.x + mid.width;
  expect(Math.round(right)).toBeGreaterThan(120);
  expect(Math.round(right)).toBeLessThan(mid.width - 20);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await expect(panel).toHaveAttribute('data-state', 'open');
  // Slid all the way in on the left, the full height of the screen, over the header.
  await expect.poll(async () => { const b = (await panel.boundingBox())!; return [Math.round(b.x), Math.round(b.y), Math.round(b.height)]; }).toEqual([0, 0, vh]);
  expect(await headerOnTop(page)).toBe(false);
  await expect(panel.getByTestId('nav-home')).toBeVisible();
  const search = (await panel.getByTestId('button-crm-search').boundingBox())!;
  expect(search.y + search.height).toBeGreaterThan(vh - 80);

  // A swipe to the left closes it; the header is back.
  await (await swipe(page, { x: 250, y }, { x: 20, y })).detach();
  await expect(panel).toHaveCount(0);
  await expect.poll(() => headerOnTop(page)).toBe(true);

  // Open again, and a tap on the dimmed page (right of the panel) closes it.
  await (await swipe(page, { x: 3, y }, { x: 200, y })).detach();
  await expect(panel).toHaveAttribute('data-state', 'open');
  await page.getByTestId('apps-panel-scrim').click({ position: { x: vw - 10, y: 200 } });
  await expect(panel).toHaveCount(0);

  // The header's menu button (top left, the panel's side) opens it too.
  const menu = (await page.getByTestId('button-sidebar-toggle').boundingBox())!;
  expect(menu.x).toBeLessThan(vw / 2);
  await page.getByTestId('button-sidebar-toggle').click();
  await expect(panel).toHaveAttribute('data-state', 'open');
  await expect.poll(async () => Math.round((await panel.boundingBox())!.x)).toBe(0);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
});

test('a sheet or dialog covers the header while it is open', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'tech@e2e.test');
  await page.goto('/design');
  await expect.poll(() => headerOnTop(page)).toBe(true);
  await page.getByTestId('design-open-sheet').click();
  await expect(page.getByTestId('design-sheet')).toBeVisible();
  expect(await headerOnTop(page)).toBe(false);
  await expect(page.getByTestId('fab-outlet')).toBeHidden();
  await page.getByTestId('design-sheet-confirm').click();
  await expect(page.getByTestId('design-sheet')).toBeHidden();
  await expect.poll(() => headerOnTop(page)).toBe(true);
});

test('section menu labels fit narrow screens with a wider font', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  await page.setViewportSize({ width: 320, height: 740 });
  for (const path of ['/purchasing', '/customers', '/proposals/overview', '/timeclock']) {
    await page.goto(path);
    await picker(page).click();
    await page.addStyleTag({ content: '[role="menuitem"] { font-family: Verdana, sans-serif !important; letter-spacing: .4px; }' });
    const entries = page.getByRole('menuitem');
    await expect(entries.first()).toBeVisible();
    expect(await entries.evaluateAll(items => items.filter(item => item.scrollWidth > item.clientWidth + 1).map(item => item.textContent))).toEqual([]);
    await page.keyboard.press('Escape');
  }
});

test('the /design page shows every design-system component', async ({ page, isMobile }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/design');
  await expect(page.getByTestId('text-page-title')).toHaveText('Design System');
  for (const id of ['colour', 'type', 'buttons', 'edit', 'badges', 'page-header', 'segmented', 'list', 'job', 'timeline', 'empty', 'sheet', 'navigation', 'writing']) {
    await expect(page.getByTestId(`design-section-${id}`)).toBeAttached();
  }
  const navigation = page.getByTestId('design-section-navigation');
  await navigation.getByRole('button', { name: /Packages/ }).click();
  await expect(page.getByRole('menuitem', { name: 'Packages' })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('menuitem', { name: 'Returns' }).click();
  await expect(navigation.getByRole('button', { name: /Returns/ })).toBeVisible();
  await expect(navigation.getByRole('searchbox')).toBeVisible();
  await expect(navigation.getByRole('button', { name: 'Add package' })).toBeVisible();
  const edit = page.getByTestId('design-section-edit');
  for (const name of ['Edit package', 'Rename Sonos Amp']) {
    const button = edit.getByRole('button', { name });
    const icon = button.locator('svg');
    await expect(icon).toHaveCSS('width', '12px');
    await expect(icon).toHaveCSS('height', '12px');
    await expect(icon).toHaveAttribute('aria-hidden', 'true');
    const target = await button.boundingBox();
    expect(Math.min(target!.width, target!.height)).toBeGreaterThanOrEqual(32);
  }
  for (const tone of ['ok', 'warn', 'danger', 'info', 'neutral']) await expect(page.getByTestId(`design-badge-${tone}`)).toHaveAttribute('data-tone', tone);
  await expect(page.getByTestId('job-header')).toContainText('Smith residence theater');
  await expect(page.getByTestId('link-directions')).toHaveAttribute('href', /maps/);
  // Nothing pushes the page sideways (UI-037).
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  // Headline numbers are filters; segments switch.
  await page.getByTestId('design-stat-transit').click();
  await expect(page.getByTestId('design-stat-transit')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('design-seg-delivered').click();
  await expect(page.getByTestId('design-seg-delivered')).toHaveAttribute('aria-pressed', 'true');
  // The timeline shows the last five steps until "Show all".
  await expect(page.getByTestId('design-timeline').locator('li')).toHaveCount(5);
  await page.getByTestId('design-timeline-show-all').click();
  await expect(page.getByTestId('design-timeline').locator('li')).toHaveCount(7);
  // The sheet: a bottom sheet on a phone, a dialog on desktop; the confirm closes it.
  await page.getByTestId('design-open-sheet').click();
  const sheet = page.getByTestId('design-sheet');
  await expect(sheet).toBeVisible();
  if (isMobile) {
    // Sits on the bottom edge once it has slid up.
    await expect.poll(async () => { const b = (await sheet.boundingBox())!; return Math.round(b.y + b.height); }).toBe(page.viewportSize()!.height);
  }
  await page.getByTestId('design-sheet-confirm').click();
  await expect(sheet).toBeHidden();
  // Light and dark preview without changing the app's theme.
  await page.getByTestId('design-preview-dark').click();
  await expect(page.getByTestId('design-preview-pane')).toHaveClass(/\bdark\b/);
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  // The page's + button: inside the viewport on phones, none on desktop.
  if (isMobile) {
    const fab = (await page.getByTestId('button-fab-design').boundingBox())!;
    expect(fab.y + fab.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    expect(Math.round(fab.width)).toBe(56);
  } else {
    await expect(page.getByTestId('button-fab-design')).toBeHidden();
  }
  // Leaving the page takes its + button away.
  await page.goto('/');
  await expect(page.getByTestId('grid-modules')).toBeVisible();
  await expect(page.getByTestId('fab-outlet')).toHaveCount(0);
});

test('the end of a long page clears floating controls', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  // Today: the last app in the grid.
  const last = await page.locator('[data-testid^="card-module-"]').last().getAttribute('data-testid');
  let r = await clearanceAtEnd(page, last!);
  expect(r.gap, JSON.stringify(r)).toBeGreaterThanOrEqual(0);
  // More: the last row.
  await page.goto('/more');
  await expect(page.getByTestId('more-module-crm')).toBeVisible();
  r = await clearanceAtEnd(page, 'more-sign-out');
  expect(r.gap, JSON.stringify(r)).toBeGreaterThanOrEqual(0);
  // /design is long and has a + button: its last line clears both.
  await page.goto('/design');
  await expect(page.getByTestId('design-end')).toBeAttached();
  r = await clearanceAtEnd(page, 'design-end');
  expect(r.gap, JSON.stringify(r)).toBeGreaterThanOrEqual(0);
  expect(r.bottom).toBeLessThanOrEqual(r.viewport);
});

test.describe('screenshots for Ben', () => {
  test.skip(!process.env.DS_SCREENSHOTS, 'set DS_SCREENSHOTS=1 to save docs/design-system/screens');
  test('Today, More and /design, phone and desktop, light and dark', async ({ browser }, info) => {
    test.skip(info.project.name !== 'desktop', 'one run makes both sizes');
    test.setTimeout(240_000);
    const sizes = [
      { name: 'phone', viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
      { name: 'desktop', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
    ];
    for (const size of sizes) {
      for (const theme of ['light', 'dark'] as const) {
        const ctx = await browser.newContext({ viewport: size.viewport, deviceScaleFactor: size.deviceScaleFactor, isMobile: size.isMobile, hasTouch: size.hasTouch, colorScheme: theme });
        await ctx.addInitScript((t) => localStorage.setItem('protech-theme', t), theme);
        const page = await ctx.newPage();
        await login(page, 'admin@e2e.test');
        await page.waitForLoadState('networkidle').catch(() => {});
        const shot = (what: string) => page.screenshot({ path: `docs/design-system/screens/${what}-${size.name}-${theme}.png` });
        await shot('today');
        await page.goto('/more');
        await expect(page.getByTestId('page-more')).toBeVisible();
        await page.waitForLoadState('networkidle').catch(() => {});
        await shot('more');
        await page.goto('/design');
        await expect(page.getByTestId('design-section-writing')).toBeVisible();
        await page.waitForLoadState('networkidle').catch(() => {});
        await shot('design');
        // The job header and section bands, and the list rows, as they sit on the screen.
        await page.getByTestId('design-section-job').scrollIntoViewIfNeeded();
        await page.evaluate(() => document.querySelector('[data-testid="design-section-job"]')!.scrollIntoView({ block: 'start' }));
        await shot('design-job');
        await page.evaluate(() => document.querySelector('[data-testid="design-section-list"]')!.scrollIntoView({ block: 'start' }));
        await shot('design-list');
        await ctx.close();
      }
    }
  });

  test('D-51 phone navigation: Projects title menu and the side panel from the left (nav3-*)', async ({ browser }, info) => {
    test.skip(info.project.name !== 'desktop', 'one run makes the phone size');
    test.setTimeout(240_000);
    for (const theme of ['light', 'dark'] as const) {
      const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: theme });
      await ctx.addInitScript((t) => localStorage.setItem('protech-theme', t), theme);
      const page = await ctx.newPage();
      await login(page, 'admin@e2e.test');
      const shot = (what: string) => page.screenshot({ path: `docs/design-system/screens/nav3-${what}-${theme}.png` });
      // Projects: a job with a section menu and the search and edit controls at the bottom.
      const made = await page.evaluate(async () => {
        const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
        const p = await post('/api/projects/projects', { name: `Garcia residence ${Date.now().toString(36)}`, clientName: 'Maria Garcia' }) as { id: string };
        for (const [itemName, location, system] of [['Sonos Amp', 'Living room', 'Audio & Video'], ['Ubiquiti switch', 'Rack', 'Network'], ['Ring doorbell', 'Front door', 'Security'], ['Samsung 75" TV', 'Living room', 'Audio & Video'], ['Access point', 'Hallway', 'Network']]) {
          await post(`/api/projects/projects/${p.id}/items`, { itemName, location, system, qtyRequired: 1 });
        }
        return p;
      });
      await page.goto(`/jobs/projects/${made.id}`);
      await expect(page.getByTestId('input-search-items-mobile')).toBeVisible();
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(600);
      await shot('projects');
      // Purchasing: the title picker and the active To order section.
      await page.goto('/purchasing');
      await currentSection(page, 'tab-purchasing-to-order');
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(600);
      await shot('purchasing');
      await page.goto('/jobs');
      await expect(picker(page)).toBeVisible();
      await page.waitForTimeout(600);
      // The side panel, half pulled in from the left edge, then open.
      const cdp = await swipe(page, { x: 3, y: 420 }, { x: 170, y: 420 }, { release: false });
      await page.waitForTimeout(200);
      await shot('panel-drag');
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
      await expect(page.getByTestId('apps-panel')).toHaveAttribute('data-state', 'open');
      await page.waitForTimeout(500);
      await shot('panel');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('apps-panel')).toHaveCount(0);
      await ctx.close();
    }
  });

  test('D-51 phone navigation: the full-screen photo viewer (nav2-*)', async ({ browser }, info) => {
    test.skip(info.project.name !== 'desktop', 'one run makes the phone size');
    test.setTimeout(240_000);
    const photo = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: { r: 40, g: 96, b: 150 } } }).jpeg({ quality: 85 }).toBuffer();
    for (const theme of ['light', 'dark'] as const) {
      const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: theme });
      await ctx.addInitScript((t) => localStorage.setItem('protech-theme', t), theme);
      const page = await ctx.newPage();
      await login(page, 'admin@e2e.test');
      const shot = (what: string) => page.screenshot({ path: `docs/design-system/screens/nav2-${what}-${theme}.png` });
      // Photos: one photo on the Theater job, open in the full-screen viewer.
      const job = await page.evaluate(async () => ((await (await fetch('/api/crm/projects?q=Theater&status=all')).json()).items as Array<{ id: string; name: string }>).find((x) => x.name === 'Theater')!);
      await page.goto(`/projects/${job.id}?tab=photos`);
      await expect(page.getByTestId('tab-content-photos')).toBeVisible();
      if (!(await page.locator('[data-testid^="photo-tile-"]').count())) {
        await page.getByTestId('tab-content-photos').getByTestId('input-photo-camera').setInputFiles({ name: 'IMG_0100.jpg', mimeType: 'image/jpeg', buffer: photo });
        await expect(page.locator('[data-testid^="photo-tile-"]').first()).toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId('upload-dock')).toHaveCount(0, { timeout: 30_000 });
        await expect(page.getByText(/photos? uploading/)).toHaveCount(0, { timeout: 30_000 });
      }
      await page.locator('[data-testid^="photo-tile-"]').first().click();
      await expect(page.getByTestId('photo-viewer')).toBeVisible();
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(500);
      await shot('photo-viewer');
      await ctx.close();
    }
  });
});
