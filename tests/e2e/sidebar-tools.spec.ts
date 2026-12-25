import { expect, test, type Page } from '@playwright/test';
import { MODULES } from '../../shared/modules';

async function openPhoneDrawer(page: Page, iphone = false) {
  const access = Object.fromEntries(MODULES.map(m => [m.key, 'manage']));
  const user = { id: 'review', name: 'Reviewer', role: 'Admin', isAdmin: true, access };
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
    '/api/modules': MODULES.map(m => ({ ...m, level: 'manage' })),
    '/api/inbox/count': { open: 2 },
  };
  await page.route('**/api/**', route => route.fulfill({ json: fixtures[new URL(route.request().url()).pathname] ?? [] }));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/more');
  if (iphone) await page.evaluate(() => {
    document.documentElement.setAttribute('data-iphone-app', '');
    document.documentElement.style.setProperty('--safe-top', '59px');
  });
  await page.getByTestId('button-sidebar-toggle').click();
  const drawer = page.getByTestId('panel-app-directory');
  await expect(drawer.getByTestId('nav-module-sign')).toBeVisible();
  return drawer;
}

test('every app in the phone drawer has a tiny subtitle and an equal tap target', async ({ page }) => {
  const drawer = await openPhoneDrawer(page, true);
  const home = page.getByRole('link', { name: 'ProTech home' });
  const logo = home.locator('img:visible');
  await expect(logo).toBeInViewport();
  await expect.poll(() => logo.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(drawer.getByTestId('panel-inbox-count')).toHaveText('2 open');
  await expect(drawer.getByTestId('nav-inbox')).toContainText('Review requests');
  await expect(drawer.getByTestId('nav-module-sign')).toContainText('Send and track signatures');
  await expect(drawer.getByTestId('nav-accounting')).toBeVisible();
  const links = drawer.getByRole('link');
  // Check the list surface and the leading icon separately from the active row highlight.
  for (const list of await drawer.locator('ul').all()) {
    await expect(list).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(list).toHaveCSS('border-left-width', '0px');
    await expect(list).toHaveCSS('box-shadow', 'none');
  }
  for (const link of await links.all()) {
    const icon = link.locator('span[aria-hidden]:has(svg)');
    await expect(icon).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    // Use the rendered lines so the Inbox badge cannot stand in for a subtitle.
    const [title = '', subtitle = ''] = (await link.innerText()).split('\n').filter(line => line && line !== '2 open');
    expect(subtitle, `Missing subtitle for ${title}`).toMatch(/\S/);
    const name = link.getByText(title, { exact: true });
    await expect(name).toHaveCSS('font-size', '13px');
    await expect(name).toHaveCSS('font-weight', '500');
    const hint = link.getByText(subtitle, { exact: true });
    await expect(hint).toBeVisible();
    await expect(hint).toHaveCSS('font-size', '9px');
  }
  const heights = await links.evaluateAll(links => links.map(link => link.getBoundingClientRect().height));
  expect(new Set(heights).size).toBe(1);
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
  const top = (await drawer.getByTestId('panel-group-top').boundingBox())!;
  const clients = (await drawer.getByTestId('panel-group-customers').boundingBox())!;
  expect(clients.y).toBeGreaterThan(top.y + top.height);
  const start = (await logo.boundingBox())!;
  expect(start.x).toBeCloseTo(top.x, 0);
  expect(start.y).toBeGreaterThanOrEqual(59 + 18);
  expect(start.y + start.height / 2).toBe(99);
  const toggle = (await page.getByTestId('button-sidebar-toggle').boundingBox())!;
  expect(toggle.y + toggle.height / 2).toBe(99);
  await page.getByTestId('apps-panel-list').evaluate(el => { el.scrollTop = el.scrollHeight; });
  expect((await logo.boundingBox())!.y).toBe(start.y);
  await home.click();
  await expect(page).toHaveURL('/');
  await expect(page.getByTestId('apps-panel')).toHaveCount(0);
});

test('phone drawer categories collapse independently and remember their state', async ({ page }) => {
  const drawer = await openPhoneDrawer(page);
  const categories = [['Sales', 'sign'], ['Delivery', 'projects'], ['Operations', 'protrack']].map(([name, key]) => ({
    toggle: drawer.getByRole('button', { name, exact: true }),
    app: drawer.getByTestId(`nav-module-${key}`),
  }));
  for (const { toggle, app } of categories) {
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(app).toBeVisible();
    expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(app).toBeHidden();
  }
  await expect(drawer.getByTestId('nav-home')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await page.getByTestId('button-sidebar-toggle').click();
  for (const { toggle, app } of categories) {
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(app).toBeHidden();
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(app).toBeVisible();
  }
  for (const { app } of categories) await expect(app).toBeVisible();
});

test('drawer search hides the underlying page even when the keyboard resizes both viewports', async ({ page }) => {
  const user = { id: 'review', name: 'Reviewer', role: 'tech', access: { crm: 'view' } };
  await page.route('**/api/**', route => route.fulfill({
    json: new URL(route.request().url()).pathname === '/api/auth/state' ? { user } : [],
  }));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/more');
  const app = page.locator('#root');
  const field = page.getByTestId('input-crm-search');
  const trigger = page.getByTestId('button-crm-search');
  await page.getByTestId('button-sidebar-toggle').click();
  // Reproduce an iPhone retaining the home indicator inset after the keyboard opens.
  await page.locator('[data-apps-panel-root]').evaluate(el => el.style.setProperty('--drawer-bottom-safe', '34px'));
  const credit = page.getByText('© 2026 ProTech Audio & Video', { exact: true });
  await expect(credit).toBeVisible();
  const search = (await trigger.boundingBox())!;
  const line = (await credit.boundingBox())!;
  // The credit fits inside the existing inset without lifting the glass field or icons.
  expect(852 - search.y - search.height).toBeGreaterThanOrEqual(34);
  expect(852 - search.y - search.height).toBeLessThanOrEqual(36);
  expect(line.y).toBeCloseTo(852 - 34 + 9, 0);
  expect(line.y + line.height).toBeLessThanOrEqual(852 - 13);
  await expect(app).toHaveCSS('opacity', '1');
  await trigger.click();
  await expect(field).toBeFocused();
  await expect(credit).toBeHidden();
  await page.setViewportSize({ width: 393, height: 467 });
  await expect(app).toHaveCSS('opacity', '0');
  await expect(field).toBeInViewport();
  await field.press('Escape');
  await page.setViewportSize({ width: 393, height: 852 });
  await expect(app).toHaveCSS('opacity', '1');
  await expect(credit).toBeVisible();
  await expect(trigger).toBeInViewport();
});

test('phone drawer omits client search without CRM access', async ({ page }) => {
  const user = { id: 'limited', name: 'Sam', role: 'tech', access: {} };
  await page.route('**/api/**', route => route.fulfill({
    json: new URL(route.request().url()).pathname === '/api/auth/state' ? { user } : [],
  }));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/more');
  await page.getByTestId('button-sidebar-toggle').click();
  await expect(page.getByTestId('panel-sign-out')).toBeVisible();
  await expect(page.getByTestId('button-crm-search')).toHaveCount(0);
});

test('sidebar search and account settings work in the drawer and the collapsed rail', async ({ page, hasTouch }) => {
  const user = { id: 'review', name: 'Example Reviewer With A Long Name', role: 'tech', access: { crm: 'view' } };
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
    '/api/crm/customers': { items: [{ id: 'first', displayName: 'Example Client', city: 'Boston' }], total: 1 },
    '/api/search': { groups: [{ type: 'job', label: 'Jobs', items: [
      { id: 'first', title: 'Example one', url: '/more' },
      { id: 'second', title: 'Example two', url: '/settings' },
    ] }] },
  };
  await page.route('**/api/**', route => route.fulfill({ json: fixtures[new URL(route.request().url()).pathname] ?? [] }));
  await page.setViewportSize({ width: 320, height: 660 });
  await page.goto('/more');
  const toggle = page.getByTestId('button-sidebar-toggle');
  const drawer = page.getByTestId('apps-panel');
  const field = page.getByRole('combobox', { name: 'Search ProTech OS' });
  const settings = page.getByTestId('nav-settings-hub');
  await expect(toggle).toBeVisible();
  await expect(page.locator('[data-shell-header] input')).toHaveCount(0);
  await toggle.click();
  const trigger = drawer.getByRole('button', { name: 'Search CRM' });
  await expect(trigger).toBeInViewport();
  await expect(drawer.locator('input')).toHaveCount(0);
  await expect(settings).toHaveCount(1);
  await expect(settings).toBeInViewport();
  const footer = drawer.locator('[data-sidebar-search-area]');
  await expect(footer.getByRole('button')).toHaveCount(2);
  await expect(footer.getByText(user.name)).toBeVisible();
  await expect(footer.getByText('ER', { exact: true })).toBeVisible();
  await expect(drawer.getByText(user.role, { exact: true })).toHaveCount(0);
  const signOut = footer.getByRole('button', { name: 'Sign out' });
  await expect(signOut).toBeInViewport();
  const search = (await trigger.boundingBox())!;
  const gear = (await settings.boundingBox())!;
  const logout = (await signOut.boundingBox())!;
  await expect(footer.getByText('© 2026 ProTech Audio & Video')).toBeHidden();
  expect(660 - search.y - search.height).toBeLessThanOrEqual(10);
  expect(search.x + search.width).toBeLessThanOrEqual(gear.x);
  expect(gear.x + gear.width).toBeLessThanOrEqual(logout.x);
  for (const icon of [gear, logout]) {
    expect(Math.abs(search.y + search.height / 2 - icon.y - icon.height / 2)).toBeLessThan(2);
  }
  const crm = page.getByTestId('input-crm-search');
  await trigger.click();
  await expect(crm).toBeFocused();
  await crm.fill('Example');
  const client = page.getByRole('link', { name: /Example Client/ });
  await expect(client).toHaveAttribute('href', '/customers/first');
  await expect(page.getByText('Example one')).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(crm).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await page.keyboard.press('/');
  await expect(crm).toBeFocused();
  await expect(crm).toHaveValue('');
  await crm.press('Escape');
  await expect(drawer).toBeVisible();
  await settings.click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(drawer).toHaveCount(0);

  await page.setViewportSize({ width: 1100, height: 750 });
  const sidebar = page.getByTestId('sidebar');
  if (hasTouch) {
    await expect(sidebar).toHaveCount(0);
    await toggle.click();
    await expect(drawer.getByTestId('nav-settings-hub')).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await page.setViewportSize({ width: 1536, height: 900 });
  }
  await expect(sidebar.getByTestId('nav-settings-hub')).toHaveAttribute('aria-current', 'page');
  await expect(sidebar.getByTestId('input-search')).toBeVisible();
  await toggle.click();
  await page.getByTestId('button-sidebar-search').click();
  await expect(field).toBeFocused();
  await field.fill('Example');
  await expect(page.getByTestId('search-result-job-first')).toBeVisible();
  await field.press('Enter');
  await expect(page).toHaveURL(/\/more$/);
  await toggle.click();
  await expect(page.getByTestId('button-sidebar-search')).toBeVisible();
  await page.keyboard.press('/');
  await expect(field).toBeFocused();
  await field.fill('Example');
  await expect(page.getByTestId('search-result-job-second')).toBeVisible();
  await field.press('ArrowDown');
  await field.press('Enter');
  await expect(page).toHaveURL(/\/settings$/);
});

test('phone drawer releases stale keyboard space after CRM search closes', async ({ page }) => {
  await openPhoneDrawer(page, true);
  const panel = page.getByTestId('apps-panel');
  const trigger = panel.getByTestId('button-crm-search');
  const logo = panel.getByRole('link', { name: 'ProTech home' });
  const safeArea = () => page.locator('[data-apps-panel-root]').evaluate(el => el.style.setProperty('--drawer-bottom-safe', '34px'));
  await safeArea();
  const footer = panel.locator('[data-sidebar-search-area]');
  const ready = () => expect(footer).toHaveCSS('padding-bottom', '34px');
  await ready();
  const original = (await trigger.boundingBox())!;
  const top = (await logo.boundingBox())!.y;
  await trigger.click();
  await expect(page.getByTestId('input-crm-search')).toBeFocused();
  // iOS may leave the last keyboard height and scroll offset after dismissal.
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--vv-height', '475px');
    document.documentElement.style.setProperty('--vv-top', '20px');
  });
  await expect.poll(async () => (await trigger.boundingBox())!.y).toBeLessThan(495);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('input-crm-search')).toBeHidden();
  await expect.poll(async () => (await trigger.boundingBox())!.y).toBe(original.y);
  expect((await logo.boundingBox())!.y).toBe(top);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await page.getByTestId('button-sidebar-toggle').click();
  await safeArea();
  await expect.poll(async () => (await trigger.boundingBox())!.y).toBe(original.y);
});

test('directory highlights the same app, remembers groups and keeps the full icon rail reachable', async ({ page, isMobile }) => {
  const drawer = await openPhoneDrawer(page, true);
  await page.locator('[data-apps-panel-root]').evaluate(el => el.style.setProperty('--drawer-bottom-safe', '34px'));
  const list = page.getByTestId('apps-panel-list');
  const visibleLinks = (box: typeof list) => box.evaluate(root => {
    const { top, bottom } = root.getBoundingClientRect();
    return [...root.querySelectorAll('a')].filter(link => {
      const r = link.getBoundingClientRect();
      return r.height > 0 && r.top >= top - 1 && r.bottom <= bottom + 1;
    }).length;
  });
  await expect.poll(() => visibleLinks(list)).toBeGreaterThanOrEqual(11);
  const close = page.getByRole('button', { name: 'Close menu' });
  await expect(close).toBeInViewport();
  await close.click();
  await expect(drawer).toHaveCount(0);
  await page.route('**/api/inbox', route => route.fulfill({ json: { open: 0, groups: [], items: [] } }));
  await page.goto('/inbox');
  const toggle = page.getByTestId('button-sidebar-toggle');
  await toggle.click();
  await expect(drawer.getByTestId('nav-inbox')).toHaveAttribute('aria-current', 'page');
  await expect(drawer.locator('a[aria-current=page]')).toHaveCount(1);
  await close.click();
  if (isMobile) return;

  await page.setViewportSize({ width: 1440, height: 900 });
  const sidebar = page.getByTestId('sidebar');
  const content = sidebar.locator('[data-sidebar="content"]');
  await expect.poll(() => visibleLinks(content)).toBeGreaterThanOrEqual(17);
  await expect(sidebar.getByTestId('nav-inbox')).toHaveAttribute('aria-current', 'page');
  const sales = sidebar.getByRole('button', { name: 'Sales', exact: true });
  const sign = sidebar.getByTestId('nav-module-sign');
  await sales.press('Enter');
  await expect(sign).toBeHidden();
  await page.reload();
  await expect(sales).toHaveAttribute('aria-expanded', 'false');
  await expect(sign).toBeHidden();

  await page.setViewportSize({ width: 1280, height: 600 });
  await toggle.click();
  await expect(sidebar.getByTestId('button-sidebar-search')).toBeVisible();
  await expect(sign).toBeVisible();
  const last = content.getByRole('link').last();
  await expect(last).not.toBeInViewport();
  await expect(content).toHaveCSS('overflow-y', 'auto');
  await content.hover();
  await page.mouse.wheel(0, 2000);
  await expect(last).toBeInViewport();
  await content.getByRole('link').first().focus();
  await expect(content.getByRole('link').first()).toBeInViewport();
  await last.focus();
  await expect(last).toBeInViewport();
  await expect(sidebar.getByTestId('button-user-menu')).toBeInViewport();
  await toggle.click();
  await expect(sign).toBeHidden();
  await sales.press('Space');
  await expect(sign).toBeVisible();
});
