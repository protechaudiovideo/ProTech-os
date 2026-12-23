// The design system's phone navigation and showcase (D-45, docs/features/design-system.md UI-041..UI-047): the bottom
// tab bar on phones (not on desktop), tabs by role, the More screen, the /design page, and content that is never
// hidden behind the bar. Runs on both projects; phone-only checks skip on desktop.
//
// DS_SCREENSHOTS=1 also saves the screenshots for Ben (docs/design-system/screens/).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { DEFAULT_ROLES, MODULES } from '../../shared/modules';
import { login } from './login';

const require = createRequire(import.meta.url);

/** The module entries a role sees (Origin and KGEAR are one calculator entry), as in shell.spec.ts. */
function expectedModules(roleKey: string): string[] {
  const role = DEFAULT_ROLES.find((r) => r.key === roleKey)!;
  const keys = role.isAdmin ? MODULES.map((m) => m.key) : MODULES.filter((m) => (role.permissions[m.key as keyof typeof role.permissions] ?? 'none') !== 'none').map((m) => m.key);
  // Mission Control supplies the Inbox shortcut, never a second module row.
  const merged = keys.filter((k) => k !== 'origin' && k !== 'kgear' && k !== 'missioncontrol');
  if (keys.includes('origin') || keys.includes('kgear')) merged.push('calculator');
  return merged.sort();
}

const tabKeys = (page: Page) => page.getByTestId('bottom-tab-bar').locator('[data-testid^="tabbar-"]:not([data-testid^="tabbar-count-"])')
  .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('tabbar-', '')));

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
    const bar = document.querySelector('[data-testid="bottom-tab-bar"]')!.getBoundingClientRect();
    const fab = document.querySelector('[data-testid="fab-outlet"]')?.getBoundingClientRect();
    const overlapsFab = fab && el.right > fab.left && el.left < fab.right;
    const limit = overlapsFab ? Math.min(bar.top, fab.top) : bar.top;
    return { gap: limit - el.bottom, top: el.top, bottom: el.bottom, barTop: bar.top, viewport: window.innerHeight };
  }, testId);
}

test('the tab bar is the phone navigation; desktop keeps the sidebar', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  if (isMobile) {
    const bar = page.getByTestId('bottom-tab-bar');
    await expect(bar).toBeVisible();
    // Fixed to the bottom edge of the screen, 56px tall (plus the home-bar strip, 0 in a browser).
    const box = (await bar.boundingBox())!;
    const vh = page.viewportSize()!.height;
    expect(Math.round(box.y + box.height)).toBe(vh);
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(56);
    // The side panel (every app, D-51) opens from the header's menu button too.
    await page.getByTestId('button-sidebar-toggle').click();
    await expect(page.getByTestId('apps-panel').getByTestId('nav-home')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('apps-panel')).toHaveCount(0);
    // Tapping a tab goes there. Time Clock is an app, so the bar turns into its sections (D-50), the current one
    // marked, with no grid button in front (D-51): the side panel is the way to another app, and the OS tabs come back.
    await page.getByTestId('tabbar-clock').click();
    await expect(page).toHaveURL(/\/timeclock/);
    await expect(bar.getByTestId('nav-clock-in')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('tabbar-clock')).toHaveCount(0);
    await expect(page.getByTestId('tabbar-home')).toHaveCount(0);
    await page.getByTestId('button-sidebar-toggle').click();
    await page.getByTestId('apps-panel').getByTestId('nav-home').click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId('tabbar-today')).toHaveAttribute('aria-current', 'page');
    await expect(bar.getByTestId('tabbar-apps')).toHaveCount(0);
  } else {
    await expect(page.getByTestId('bottom-tab-bar')).toBeHidden();
    await expect(page.getByTestId('nav-home')).toBeVisible();
    await expect(page.getByTestId('nav-settings-hub')).toBeVisible();
  }
});

test('tabs follow the role and open Track for admins and technicians', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  expect(await tabKeys(page)).toEqual(['today', 'jobs', 'packages', 'clock']);
  const track = page.getByTestId('tabbar-packages');
  await expect(track).toHaveAccessibleName('Track');
  await expect(track.locator('svg.lucide-package')).toBeVisible();
  await track.click();
  await expect(page).toHaveURL(/\/protrack\/?$/);
  await expect(page.getByRole('navigation', { name: 'Package Track sections' })).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('tabbar-today')).toHaveAttribute('aria-current', 'page');
  await page.getByTestId('tabbar-jobs').click();
  await expect(page).toHaveURL(/\/jobs/);
  // Packages is on the Apps page and in the side panel for admins (the panel is the way out of Projects, D-51).
  await page.getByTestId('button-sidebar-toggle').click();
  await expect(page.getByTestId('apps-panel').getByTestId('nav-module-protrack')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('apps-panel')).toHaveCount(0);

  await page.request.post('/api/auth/logout', { headers: { Origin: new URL(page.url()).origin } });
  await page.context().clearCookies();
  await login(page, 'tech@e2e.test');
  expect(await tabKeys(page)).toEqual(['today', 'jobs', 'packages', 'clock']);
  await expect(track).toHaveText('Track');
  await track.click();
  await expect(page).toHaveURL(/\/protrack/);
  // ProTrack keeps its sections above the packages and leaves the bottom for package actions.
  await expect(page.getByRole('navigation', { name: 'Package Track sections' }).getByTestId('tab-packages')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
  // The panel still has the app directory, with no Inbox for a technician.
  await page.getByTestId('button-sidebar-toggle').click();
  const panel = page.getByTestId('apps-panel');
  await expect(panel.getByTestId('nav-home')).toBeVisible();
  await expect(panel.getByTestId('nav-inbox')).toHaveCount(0);
});

test('the inbox tab shows a red count only while something needs action', async ({ page, isMobile }, info) => {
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
  await expect(page.getByTestId('tabbar-packages')).toHaveAccessibleName('Track');
  await page.getByTestId('button-sidebar-toggle').click();
  await expect(page.getByTestId('panel-inbox-count')).toHaveText(`${open} open`);
  // Users without Package Track keep Inbox and its badge in the bar.
  await page.route('**/api/auth/state', async route => {
    const response = await route.fetch();
    const state = await response.json();
    state.user.access.protrack = 'none';
    await route.fulfill({ response, json: state });
  });
  await page.reload();
  await expect(page.getByTestId('tabbar-count-inbox')).toHaveText(open > 99 ? '99+' : String(open));
  await expect(page.getByTestId('tabbar-inbox')).toHaveAccessibleName(/need/);
});

test('Apps lists every module the person can open, grouped like the sidebar', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  for (const [email, role] of [['tech@e2e.test', 'technician'], ['admin@e2e.test', 'admin']] as const) {
    await page.context().clearCookies();
    await login(page, email);
    await page.goto('/more');
    await expect(page.getByTestId('tabbar-apps')).toHaveCount(0);
    await expect(page.getByTestId('bottom-tab-bar').locator('[aria-current="page"]')).toHaveCount(0);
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
    // A row opens its module, and the bar shows that app's sections (D-50), with nothing in front of them (D-51).
    await page.getByTestId('more-module-crm').click();
    await expect(page).toHaveURL(/\/customers/);
    const bar = page.getByTestId('bottom-tab-bar');
    await expect(bar.getByTestId('tab-crm-customers')).toHaveAttribute('aria-current', 'page');
    await expect(bar.getByTestId('tabbar-home')).toHaveCount(0);
    await expect(page.getByTestId('text-app-title')).toHaveText('Clients');
  }
});

test('app bars keep at most four tabs and open secondary sections under More', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  const bar = page.getByTestId('bottom-tab-bar');
  // Purchasing has six sections for an admin. Its first three stay in place when a secondary page opens.
  await page.goto('/purchasing');
  await expect(bar.getByTestId('tab-purchasing-to-order')).toHaveAttribute('aria-current', 'page');
  await expect(bar.getByRole('tab')).toHaveCount(4);
  await expect(page.locator('[data-module-tabs]')).toHaveCount(0);
  // No grid button in front (D-51). The pill fills the column, with a 4px edge around the row.
  await expect(bar.getByTestId('tabbar-home')).toHaveCount(0);
  const column = await bar.evaluate((nav) => nav.firstElementChild!.getBoundingClientRect().width);
  const fit = () => bar.evaluate((nav) => {
    const pill = nav.querySelector('[data-tab-bar-pill]')!.getBoundingClientRect().width;
    const row = nav.querySelector('[data-bar-row]')!.getBoundingClientRect().width;
    return Math.round(pill - row);
  });
  await expect.poll(fit).toBe(8);
  expect((await bar.locator('[data-tab-bar-pill]').boundingBox())!.width).toBeCloseTo(column, 1);
  // Fixed destinations stay put on secondary pages too.
  const visibleLabels = bar.locator('[data-app-bar] [data-bar-label]');
  await page.goto('/customers');
  const clientOrder = ['Clients', 'Pipeline', 'Follow-ups', 'More'];
  await expect(visibleLabels).toHaveText(clientOrder);
  await bar.getByTestId('tab-more').click();
  await page.getByTestId('tab-crm-products').click();
  await expect(bar.getByTestId('tab-more').locator('..')).toHaveAttribute('aria-selected', 'true');
  await expect(visibleLabels).toHaveText(clientOrder);
  expect(await cutBarLabels(page)).toEqual([]);
  await page.goto('/purchasing');
  const purchasingOrder = ['To order', 'Orders', 'Ledger', 'More'];
  await expect(visibleLabels).toHaveText(purchasingOrder);
  await bar.getByTestId('tab-more').click();
  await page.getByTestId('tab-purchasing-payment-run').click();
  await expect(page).toHaveURL(/\/purchasing\/payment-run/);
  await expect(visibleLabels).toHaveText(purchasingOrder);
  await expect(bar.getByTestId('tab-more').locator('..')).toHaveAttribute('aria-selected', 'true');
  await expect(bar.getByRole('tab')).toHaveCount(4);
  // Moving between sections keeps the app's bar.
  await bar.getByTestId('tab-purchasing-orders').click();
  await expect(page).toHaveURL(/\/purchasing\/orders/);
  await expect(bar.getByTestId('tab-purchasing-orders')).toHaveAttribute('aria-current', 'page');
  // The Inbox is an OS page: the OS tabs stay, and its Waiting | Answered tabs stay in the page. From inside an app
  // it is in the side panel.
  await page.getByTestId('button-sidebar-toggle').click();
  await page.getByTestId('apps-panel').getByTestId('nav-inbox').click();
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByTestId('tabbar-packages')).toHaveAccessibleName('Track');
  await expect(bar.locator('[aria-current="page"]')).toHaveCount(0);
  await expect(page.getByTestId('tab-inbox-answered')).toBeVisible();
  await expect(bar.getByTestId('tab-inbox-answered')).toHaveCount(0);
  // Proposals runs its own router: its sections in the bar still go where they should.
  await page.goto('/proposals/overview');
  const labels = bar.locator('[data-app-bar] [data-bar-label]');
  const order = ['Overview', 'Opps', 'Projects', 'More'];
  for (const width of [412, 320, 390]) {
    await page.setViewportSize({ width, height: 924 });
    await expect(labels).toHaveText(order);
    expect(await cutBarLabels(page)).toEqual([]);
  }
  for (const tab of ['opportunities', 'projects', 'overview']) {
    await bar.getByTestId(`tab-${tab}`).click();
    await expect(bar.getByTestId(`tab-${tab}`)).toHaveAttribute('aria-current', 'page');
    await expect(labels).toHaveText(order);
  }
  for (const tab of ['studio', 'clients', 'catalog', 'consultations']) {
    await bar.getByTestId('tab-more').click();
    await expect(page.getByTestId('tab-proposals')).toHaveCount(0);
    await page.getByTestId(`tab-${tab}`).click();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/proposals/${tab}`));
    await expect(bar.getByTestId('tab-more').locator('..')).toHaveAttribute('aria-selected', 'true');
    await expect(labels).toHaveText(order);
  }
});

test('Settings searches locally and links directly to the shared Projects controls', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  if (isMobile) await page.getByTestId('button-sidebar-toggle').click();
  await page.getByTestId('nav-settings-hub').click();
  const hub = page.getByTestId('settings-hub');
  await expect(hub).toBeVisible();
  const search = hub.getByRole('searchbox');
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
  await hub.getByRole('button', { name: 'Clear search' }).click();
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
  await hub.getByRole('searchbox').fill('roles');
  await expect(hub.getByRole('status')).toContainText('No matching settings');
  await hub.getByRole('searchbox').fill('tracking');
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
  const sections = page.getByRole('navigation', { name: 'Inventory sections' });
  const actions = page.getByRole('navigation', { name: 'Inventory actions' });
  await expect(sections.getByTestId('nav-search')).toHaveAttribute('aria-current', 'page');
  await expect(actions.getByTestId('input-mobile-search')).toBeVisible();
  await expect(actions.getByTestId('button-add-new')).toBeVisible();
  await expect(actions.getByTestId('button-select-mode')).toBeVisible();
  await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
  const last = page.getByTestId('row-item-part-47');
  await expect(last).toBeAttached();
  for (const width of [320, 393, 412]) {
    await page.setViewportSize({ width, height: 924 });
    expect(await sections.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.evaluate(() => window.scrollTo(0, 400));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(400);
    expect(await page.locator('[data-testid^="row-item-"]').evaluateAll(rows => rows.some(row => {
      const box = row.getBoundingClientRect();
      return box.top < innerHeight && box.bottom >= innerHeight - 2;
    }))).toBe(true);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    expect(await last.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThan((await actions.boundingBox())!.y);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await sections.getByTestId('nav-low stock').click();
  await expect(page).toHaveURL(/\/inventory\/low-stock$/);
  await sections.getByTestId('tab-more').click();
  await page.getByTestId('nav-logs').click();
  await expect(page).toHaveURL(/\/inventory\/logs$/);
  await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
  await actions.getByTestId('input-mobile-search').click();
  await expect(sections.getByTestId('nav-search')).toHaveAttribute('aria-current', 'page');
  await page.getByTestId('button-sidebar-toggle').click();
  await page.getByTestId('apps-panel').getByTestId('nav-home').click();
  await expect(page.getByTestId('tabbar-today')).toBeVisible();
});

test('Today and Time Clock give four tabs the same width, including on narrow phones', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  const bar = page.getByTestId('bottom-tab-bar');
  const pill = bar.locator('[data-tab-bar-pill]');
  for (const width of [320, 393, 412]) {
    await page.setViewportSize({ width, height: 924 });
    await page.goto('/');
    for (const target of ['tabbar-today', 'nav-clock-in']) {
      await expect(bar.getByTestId(target)).toBeVisible();
      await expect(pill).toHaveCSS('width', (width - 32) + 'px');
      await expect(pill).toHaveCSS('height', '56px');
      expect(await cutBarLabels(page)).toEqual([]);
      if (target === 'tabbar-today') await bar.getByTestId('tabbar-clock').click();
    }
  }
});

test('two to four phone tabs share the same gutters and fill the pill evenly', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await page.setViewportSize({ width: 480, height: 924 });
  await login(page, 'admin@e2e.test');
  const bar = page.getByTestId('bottom-tab-bar');
  for (const [path, label, count] of [
    ['/photos', 'Photos', 2],
    ['/parking-tickets', 'Parking Tickets sections', 3],
    ['/service', 'Service Tickets sections', 4],
    ['/timeclock', 'Timeclock sections', 4],
    ['/sign', 'Sign sections', 4],
  ] as const) {
    await page.goto(path);
    const tabs = bar.getByRole('tablist', { name: label }).getByRole('tab');
    await expect(tabs).toHaveCount(count);
    if (path === '/service') {
      await expect(bar.locator('[data-app-bar] [data-bar-label]')).toHaveText(['Overview', 'Contracts', 'Tickets', 'More']);
    }
    const pill = (await bar.locator('[data-tab-bar-pill]').boundingBox())!;
    expect(pill.x).toBe(16);
    expect(pill.width).toBe(448);
    expect(pill.height).toBe(56);
    const column = (pill.width - 8) / count;
    for (let i = 0; i < count; i++) {
      const tab = (await tabs.nth(i).boundingBox())!;
      expect(tab.x).toBeCloseTo(pill.x + 4 + i * column, 1);
      expect(tab.width).toBeCloseTo(column, 1);
      expect(tab.y).toBe(pill.y + 4);
      expect(tab.height).toBe(48);
    }
    expect(await cutBarLabels(page)).toEqual([]);
  }
});

test('Projects keeps sections above the page without the phone bar, including Settings and Audit log', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  await page.getByTestId('tabbar-jobs').click();
  const sections = page.getByRole('navigation', { name: 'Projects sections' });
  const check = async () => {
    await expect(sections.locator(':scope > a, :scope > button')).toHaveText(['Projects', 'Reports', 'Manuals', 'Settings']);
    await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0);
    expect(await sections.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  };
  for (const width of [320, 393, 412]) {
    await page.setViewportSize({ width, height: 924 });
    await check();
  }
  // A short dashboard should exercise the same scroll reset as a long list of jobs.
  await page.getByTestId('text-page-title').evaluate(el => { el.style.minHeight = '200vh'; });
  await page.evaluate(() => window.scrollTo(0, 650));
  expect(await page.evaluate(() => scrollY)).toBe(650);
  for (const target of ['nav-reports', 'nav-product-manuals', 'nav-projects']) {
    await sections.getByTestId(target).click();
    await expect(sections.getByTestId(target)).toHaveAttribute('aria-current', 'page');
    if (target === 'nav-reports') await expect(page.getByTestId('select-project')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await check();
  }
  for (const [target, path] of [['nav-settings', '/jobs/settings'], ['nav-audit-log', '/jobs/admin/audit']]) {
    await sections.getByTestId('tab-more').click();
    await page.getByTestId(target).click();
    await expect(page).toHaveURL(new RegExp(path + '$'));
    await check();
  }
  await page.getByTestId('button-sidebar-toggle').click();
  await page.getByTestId('apps-panel').getByTestId('nav-home').click();
  await expect(page.getByTestId('tabbar-today')).toHaveAttribute('aria-current', 'page');
});

test('only the Layout editor trades the phone bar for drawing tools', async ({ page, isMobile }) => {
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
  await expect(page.getByTestId('bottom-tab-bar').getByTestId('tab-layout-plans')).toHaveAttribute('aria-current', 'page');
});

test('Time Clock keeps Clock in, Timesheets, Reports and More in place through resize and navigation', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  await page.goto('/timeclock');
  const bar = page.getByTestId('bottom-tab-bar');
  const check = async () => {
    await expect(bar.locator('[data-app-bar] [data-bar-label]')).toHaveText(['Clock in', 'Timesheets', 'Reports', 'More']);
    expect(await cutBarLabels(page)).toEqual([]);
  };
  await check();
  for (const [width, height, target] of [[320, 568, 'nav-timesheets'], [640, 360, 'nav-reports'], [412, 924, 'nav-clock-in']] as const) {
    await page.setViewportSize({ width, height });
    await check();
    await bar.getByTestId(target).tap();
    await expect(bar.getByTestId(target)).toHaveAttribute('aria-current', 'page');
    if (target === 'nav-reports') {
      await page.getByRole('dialog', { name: 'Choose a worker' }).getByRole('button', { name: 'All workers' }).tap();
      await expect(page.getByTestId('reports-page')).toBeVisible();
    }
    await check();
  }
  await bar.getByTestId('button-user-menu').tap();
  await page.getByTestId('menu-item-settings').tap();
  await expect(page).toHaveURL(/\/timeclock\/settings$/);
  await expect(bar.getByTestId('button-user-menu').locator('..')).toHaveAttribute('aria-selected', 'true');
  await page.setViewportSize({ width: 320, height: 568 });
  await check();
});

test('the bar sits in exactly the same place on every page, OS and app (Ben, Dec 14)', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await page.setViewportSize({ width: 393, height: 852 });
  await login(page, 'admin@e2e.test');
  const pages = ['/', '/inbox', '/more', '/projects', '/timeclock', '/proposals/overview', '/customers', '/purchasing', '/service', '/photos', '/sign', '/admin/users', '/layout', '/onboarding'];
  const boxes: Record<string, { top: number; height: number; bottom: number; pillTop: number; pillBottom: number }> = {};
  for (const path of pages) {
    await page.goto(path);
    const bar = page.getByTestId('bottom-tab-bar');
    // (A moment for the shell to draw it after the page loads.)
    if (!(await bar.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false))) continue;
    await page.waitForTimeout(450); // allow any app handover to settle
    boxes[path] = await bar.evaluate((nav) => {
      const b = nav.getBoundingClientRect();
      const p = nav.querySelector('[data-tab-bar-pill]')!.getBoundingClientRect();
      return { top: b.top, height: b.height, bottom: b.bottom, pillTop: p.top, pillBottom: p.bottom };
    });
  }
  const first = boxes['/'];
  expect(first).toBeTruthy();
  expect(Object.keys(boxes).length).toBeGreaterThan(8);
  for (const [path, b] of Object.entries(boxes)) {
    for (const k of ['top', 'height', 'bottom', 'pillTop', 'pillBottom'] as const) {
      expect(Math.abs(b[k] - first[k]), `${path} ${k}`).toBeLessThanOrEqual(0.5);
    }
  }
});

/** Samples the bar every 30ms for `ms`: the pill's width, whether the OS tabs showed, and outgoing bars. */
async function sampleBar(page: Page, ms = 1000) {
  return page.evaluate((ms) => new Promise<{ widths: number[]; os: boolean; fades: number }>((resolve) => {
    const widths = new Set<number>();
    let os = false;
    let fades = 0;
    // Navigation has already started. Count a fade visible on the very first sample too.
    let fading = false;
    const t0 = performance.now();
    const tick = () => {
      const nav = document.querySelector('[data-testid="bottom-tab-bar"]')!;
      widths.add(Math.round(nav.querySelector('[data-tab-bar-pill]')!.getBoundingClientRect().width));
      os ||= !!nav.querySelector('[data-testid^="tabbar-"]');
      const now = !!document.querySelector('[data-bar-ghost]');
      if (now && !fading) fades++;
      fading = now;
      if (performance.now() - t0 < ms) setTimeout(tick, 30);
      else resolve({ widths: [...widths], os, fades });
    };
    tick();
  }), ms);
}

test('the bar changes only between apps: an app\'s sections keep its width and places, equal and evenly padded (Ben, Dec 14)', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await page.setViewportSize({ width: 393, height: 852 });
  await login(page, 'admin@e2e.test');
  const bar = page.getByTestId('bottom-tab-bar');
  const go = (path: string) => page.evaluate((p) => { history.pushState(null, '', p); dispatchEvent(new PopStateEvent('popstate')); }, path);
  const open = async (testId: string) => {
    if (!(await bar.getByTestId(testId).isVisible())) {
      await bar.locator('[aria-haspopup="menu"]').click();
      await page.getByRole('menu').getByTestId(testId).click();
    } else await bar.getByTestId(testId).click();
  };
  // Every place in a bar is the same width, and the pill's edge is the same 4px at the sides as at the top and bottom.
  const evenness = () => bar.evaluate((nav) => {
    const pill = nav.querySelector('[data-tab-bar-pill]')!.getBoundingClientRect();
    const items = [...nav.querySelectorAll('[data-bar-row] [role="tablist"] > :is(a, div[role="tab"])')].map((e) => e.getBoundingClientRect());
    const widths = items.map((r) => r.width);
    return {
      spread: Math.max(...widths) - Math.min(...widths),
      sides: [items[0].left - pill.left, pill.right - items[items.length - 1].right, items[0].top - pill.top, pill.bottom - items[0].bottom].map((n) => Math.round(n * 2) / 2),
    };
  });
  await expect.poll(async () => (await evenness()).sides).toEqual([4, 4, 4, 4]);
  expect((await evenness()).spread).toBeLessThan(0.5);
  // The OS tabs to an app, and one app to another: the bar morphs.
  await bar.getByTestId('tabbar-clock').click();
  await expect(bar.getByTestId('nav-clock-in')).toHaveAttribute('aria-current', 'page');
  await page.waitForTimeout(800);
  await go('/customers');
  const toApp = await sampleBar(page);
  expect(toApp.fades, 'app to app slides once').toBe(1);
  expect(toApp.os, 'straight from one app to the other').toBe(false);
  await expect(bar.getByTestId('tab-crm-customers')).toHaveAttribute('aria-current', 'page');
  await expect.poll(async () => (await evenness()).sides).toEqual([4, 4, 4, 4]);
  expect((await evenness()).spread).toBeLessThan(0.5);
  // Within one app (sections whose code loads on demand, pages that remount): only the highlight moves.
  const within: Array<[string, string, string]> = [
    ['/customers', 'tab-crm-follow-ups', '/follow-ups'],
    ['/purchasing', 'tab-purchasing-inbox', '/purchasing/inbox'],
    ['/timeclock', 'nav-timesheets', '/timeclock/timesheet'],
    ['/projects', 'tab-crm-pipeline', '/pipeline'],
  ];
  for (const [app, testId, url] of within) {
    if (!page.url().includes(app)) {
      await go(app);
      await expect(bar.locator('[data-app-bar]')).toBeVisible();
      await page.waitForTimeout(800);
    }
    const primary = await bar.getByTestId(testId).isVisible();
    const order = await bar.locator('[data-app-bar] [data-bar-label]').allTextContents();
    await open(testId);
    const s = await sampleBar(page);
    await expect(page).toHaveURL(new RegExp(`${url}$`));
    expect(s.widths, `${testId}: the pill keeps its width`).toHaveLength(1);
    expect(s.os, `${testId}: no OS tabs in between`).toBe(false);
    expect(s.fades, `${testId}: no morph`).toBe(0);
    await expect(bar.locator('[data-app-bar] [data-bar-label]')).toHaveText(order);
    if (primary) await expect(bar.getByTestId(testId)).toHaveAttribute('aria-current', 'page');
    else await expect(bar.locator('[aria-haspopup="menu"]').locator('..')).toHaveAttribute('aria-selected', 'true');
  }
  // Back to an OS page: the OS tabs, with a morph.
  await page.getByTestId('button-sidebar-toggle').click();
  await page.getByTestId('apps-panel').getByTestId('nav-inbox').click();
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByTestId('tabbar-packages')).toHaveAccessibleName('Track');
  await expect(bar.locator('[aria-current="page"]')).toHaveCount(0);
});

/** A one-finger swipe on a touch screen, from one point to another in `steps` moves (Chrome's touch events). */
async function swipe(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, { steps = 10, release = true } = {}) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }] });
  }
  if (release) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  return cdp;
}

/** Whether the floating bar can be seen and tapped: not hidden, and what is drawn at its middle is the bar. */
async function barOnTop(page: Page) {
  return page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>('[data-testid="bottom-tab-bar"]');
    const pill = bar?.querySelector<HTMLElement>('[data-tab-bar-pill]');
    if (!bar || !pill || getComputedStyle(bar).visibility === 'hidden') return false;
    const r = pill.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && bar.contains(hit);
  });
}

/** App labels may wrap onto a second line. Check both dimensions to catch clipped or clamped text. */
async function cutBarLabels(page: Page) {
  return page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-testid="bottom-tab-bar"] [data-bar-label]')].flatMap((el) => {
    const box = el.getBoundingClientRect();
    const probe = el.cloneNode(true) as HTMLElement;
    probe.style.cssText = `position:absolute;visibility:hidden;display:block;max-width:none;width:${box.width}px;height:auto;overflow:visible;-webkit-line-clamp:unset`;
    el.after(probe);
    // Compare the unclamped line boxes. Tall font metrics can extend beyond a line without adding a line.
    const cut = probe.scrollWidth > el.clientWidth + 1 || probe.clientHeight > el.clientHeight + 1;
    probe.remove();
    return cut ? [el.textContent] : [];
  }));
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

test('the side panel swipes in from the left edge, covers the whole screen and the bar, and swipes away', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'admin@e2e.test');
  await page.goto('/purchasing');
  await expect(page.getByTestId('bottom-tab-bar').locator('[data-app-bar]')).toBeVisible();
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

  // From the left edge: the panel follows the finger (the bar steps aside at once), and opens when let go.
  const cdp = await swipe(page, { x: 4, y }, { x: 184, y }, { release: false });
  expect(await barOnTop(page)).toBe(false);
  const mid = (await panel.boundingBox())!;
  const right = mid.x + mid.width;
  expect(Math.round(right)).toBeGreaterThan(120);
  expect(Math.round(right)).toBeLessThan(mid.width - 20);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await expect(panel).toHaveAttribute('data-state', 'open');
  // Slid all the way in on the left, the full height of the screen, over the bar.
  await expect.poll(async () => { const b = (await panel.boundingBox())!; return [Math.round(b.x), Math.round(b.y), Math.round(b.height)]; }).toEqual([0, 0, vh]);
  expect(await barOnTop(page)).toBe(false);
  await expect(panel.getByTestId('nav-home')).toBeVisible();
  const search = (await panel.getByTestId('button-crm-search').boundingBox())!;
  expect(search.y + search.height).toBeGreaterThan(vh - 80);

  // A swipe to the left closes it; the bar is back.
  await (await swipe(page, { x: 250, y }, { x: 20, y })).detach();
  await expect(panel).toHaveCount(0);
  await expect.poll(() => barOnTop(page)).toBe(true);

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

test('a sheet or dialog covers the floating bar while it is open', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  await login(page, 'tech@e2e.test');
  await page.goto('/design');
  await expect.poll(() => barOnTop(page)).toBe(true);
  await page.getByTestId('design-open-sheet').click();
  await expect(page.getByTestId('design-sheet')).toBeVisible();
  expect(await barOnTop(page)).toBe(false);
  await expect(page.getByTestId('fab-outlet')).toBeHidden();
  await page.getByTestId('design-sheet-confirm').click();
  await expect(page.getByTestId('design-sheet')).toBeHidden();
  await expect.poll(() => barOnTop(page)).toBe(true);
});

test('bar labels are never cut short, even in a wider font that arrives after the first layout', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone navigation');
  // iOS draws the bar in SF, wider than Linux's fallback, and a font can arrive after the bar is first measured. Stand
  // in for it: a font 35% wider than usual that loads a second and a half late.
  const font = readFileSync(require.resolve('pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf'));
  await page.route('**/__e2e-wide-font.ttf', async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.fulfill({ body: font, contentType: 'font/ttf' });
  });
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = '@font-face{font-family:"E2E Wide";src:url("/__e2e-wide-font.ttf") format("truetype");size-adjust:135%;font-display:swap}'
        + ':root{--app-font-sans:"E2E Wide",sans-serif !important}';
      document.head.appendChild(style);
    });
  });
  await login(page, 'admin@e2e.test');
  const bar = page.getByTestId('bottom-tab-bar');
  for (const path of ['/timeclock', '/purchasing', '/customers', '/proposals/overview']) {
    await page.goto(path);
    const labels = bar.locator('[data-app-bar] [data-bar-label]');
    await expect(labels).toHaveCount(4);
    const order = await labels.allTextContents();
    if (path === '/timeclock') expect(order).toEqual(['Clock in', 'Timesheets', 'Reports', 'More']);
    await page.evaluate(() => document.fonts.ready);
    await expect.poll(() => page.evaluate(() => document.fonts.check('11px "E2E Wide"'))).toBe(true);
    await page.waitForTimeout(300);
    expect(await cutBarLabels(page), path).toEqual([]);
    await expect(labels).toHaveText(order);
    const more = bar.locator('[data-app-bar] [aria-haspopup="menu"]');
    if (await more.count()) await expect(more.locator('[data-bar-label]')).toHaveText('More');
  }
  // The OS tabs too.
  await page.goto('/');
  await expect(page.getByTestId('tabbar-today')).toBeVisible();
  expect(await cutBarLabels(page)).toEqual([]);
});

test('the /design page shows every design-system component', async ({ page, isMobile }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/design');
  await expect(page.getByTestId('text-page-title')).toHaveText('Design System');
  for (const id of ['colour', 'type', 'buttons', 'edit', 'badges', 'page-header', 'segmented', 'list', 'job', 'timeline', 'empty', 'sheet', 'navigation', 'writing']) {
    await expect(page.getByTestId(`design-section-${id}`)).toBeAttached();
  }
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
  // The page's + button: above the tab bar on phones, none on desktop.
  if (isMobile) {
    const fab = (await page.getByTestId('button-fab-design').boundingBox())!;
    const bar = (await page.getByTestId('bottom-tab-bar').boundingBox())!;
    expect(fab.y + fab.height).toBeLessThanOrEqual(bar.y);
    expect(Math.round(fab.width)).toBe(56);
  } else {
    await expect(page.getByTestId('button-fab-design')).toBeHidden();
  }
  // Leaving the page takes its + button away.
  await page.goto('/');
  await expect(page.getByTestId('grid-modules')).toBeVisible();
  await expect(page.getByTestId('fab-outlet')).toHaveCount(0);
});

test('content is never hidden behind the tab bar: the end of a long page scrolls fully above it', async ({ page, isMobile }) => {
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

  test('D-51 phone navigation: Projects inline tabs and the side panel from the left (nav3-*)', async ({ browser }, info) => {
    test.skip(info.project.name !== 'desktop', 'one run makes the phone size');
    test.setTimeout(240_000);
    for (const theme of ['light', 'dark'] as const) {
      const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: theme });
      await ctx.addInitScript((t) => localStorage.setItem('protech-theme', t), theme);
      const page = await ctx.newPage();
      await login(page, 'admin@e2e.test');
      const shot = (what: string) => page.screenshot({ path: `docs/design-system/screens/nav3-${what}-${theme}.png` });
      // Projects: a job with inline sections and the search and edit controls at the bottom.
      const made = await page.evaluate(async () => {
        const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
        const p = await post('/api/projects/projects', { name: `Garcia residence ${Date.now().toString(36)}`, clientName: 'Maria Garcia' }) as { id: string };
        for (const [itemName, location, system] of [['Sonos Amp', 'Living room', 'Audio & Video'], ['Ubiquiti switch', 'Rack', 'Network'], ['Ring doorbell', 'Front door', 'Security'], ['Samsung 75" TV', 'Living room', 'Audio & Video'], ['Access point', 'Hallway', 'Network']]) {
          await post(`/api/projects/projects/${p.id}/items`, { itemName, location, system, qtyRequired: 1 });
        }
        return p;
      });
      await page.goto(`/jobs/projects/${made.id}`);
      await expect(page.getByTestId('project-accessory')).toBeVisible();
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(600);
      await shot('projects');
      // Purchasing: the first three destinations and More.
      await page.goto('/purchasing');
      await expect(page.getByTestId('bottom-tab-bar').getByTestId('tab-purchasing-to-order')).toHaveAttribute('aria-current', 'page');
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(600);
      await shot('purchasing');
      await page.goBack();
      await expect(page.getByTestId('project-accessory')).toBeVisible();
      await page.waitForTimeout(600);
      // The side panel, half pulled in from the left edge (the bar steps aside), then open.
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

  test('D-51 phone navigation: the photo viewer over the bar (nav2-*)', async ({ browser }, info) => {
    test.skip(info.project.name !== 'desktop', 'one run makes the phone size');
    test.setTimeout(240_000);
    const photo = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: { r: 40, g: 96, b: 150 } } }).jpeg({ quality: 85 }).toBuffer();
    for (const theme of ['light', 'dark'] as const) {
      const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: theme });
      await ctx.addInitScript((t) => localStorage.setItem('protech-theme', t), theme);
      const page = await ctx.newPage();
      await login(page, 'admin@e2e.test');
      const shot = (what: string) => page.screenshot({ path: `docs/design-system/screens/nav2-${what}-${theme}.png` });
      // Photos: one photo on the Theater job, open in the viewer over the bar.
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
