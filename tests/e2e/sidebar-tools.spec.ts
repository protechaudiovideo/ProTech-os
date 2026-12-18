import { expect, test, type Page } from '@playwright/test';
import { MODULES } from '../../shared/modules';

async function openPhoneDrawer(page: Page) {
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
  await page.getByTestId('button-sidebar-toggle').click();
  const drawer = page.getByTestId('panel-app-directory');
  await expect(drawer.getByTestId('nav-module-sign')).toBeVisible();
  return drawer;
}

test('every app in the phone drawer has a tiny subtitle and an equal tap target', async ({ page }) => {
  const drawer = await openPhoneDrawer(page);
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
  await page.locator('[data-apps-panel-root]').evaluate(el => el.style.setProperty('--drawer-top-safe', '59px'));
  const start = (await logo.boundingBox())!;
  expect(start.x).toBeCloseTo(top.x, 0);
  expect(start.y).toBeGreaterThanOrEqual(59 + 20);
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
  const user = { id: 'review', name: 'Reviewer', role: 'tech', access: {} };
  await page.route('**/api/**', route => route.fulfill({
    json: new URL(route.request().url()).pathname === '/api/auth/state' ? { user } : [],
  }));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/more');
  const app = page.locator('#root');
  const field = page.getByTestId('input-search');
  await page.getByTestId('button-sidebar-toggle').click();
  // Reproduce an iPhone retaining the home indicator inset after the keyboard opens.
  await page.locator('[data-apps-panel-root]').evaluate(el => el.style.setProperty('--drawer-bottom-safe', '34px'));
  const credit = page.getByText('© 2026 ProTech Audio & Video', { exact: true });
  await expect(credit).toBeVisible();
  const search = (await field.boundingBox())!;
  const line = (await credit.boundingBox())!;
  // The credit fits inside the existing inset without lifting the glass field or icons.
  expect(852 - search.y - search.height).toBeGreaterThanOrEqual(34);
  expect(852 - search.y - search.height).toBeLessThanOrEqual(36);
  expect(line.y).toBeGreaterThan(search.y + search.height);
  expect(line.y + line.height).toBeLessThanOrEqual(852 - 16);
  await expect(app).toHaveCSS('opacity', '1');
  await field.focus();
  await expect(credit).toBeHidden();
  await page.setViewportSize({ width: 393, height: 467 });
  await expect(app).toHaveCSS('opacity', '0');
  await expect(field).toBeInViewport();
  await expect.poll(async () => {
    const box = (await field.boundingBox())!;
    return 467 - box.y - box.height;
  }).toBeLessThanOrEqual(10);
  await field.press('Escape');
  await page.setViewportSize({ width: 393, height: 852 });
  await expect(app).toHaveCSS('opacity', '1');
  await expect(credit).toBeVisible();
  await expect.poll(async () => {
    const box = (await field.boundingBox())!;
    return 852 - box.y - box.height;
  }).toBeGreaterThanOrEqual(34);
});

test('sidebar search and account settings work in the drawer and the collapsed rail', async ({ page }) => {
  const user = { id: 'review', name: 'Example Reviewer With A Long Name', role: 'tech', access: {} };
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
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
  await expect(field).toBeInViewport();
  await expect(field).not.toBeFocused();
  await expect(settings).toHaveCount(1);
  await expect(settings).toBeInViewport();
  const footer = drawer.locator('[data-sidebar-search-area]');
  await expect(footer.getByRole('button')).toHaveCount(1);
  await expect(drawer.getByText(user.name)).toHaveCount(0);
  await expect(drawer.getByText(user.role, { exact: true })).toHaveCount(0);
  const signOut = footer.getByRole('button', { name: 'Sign out' });
  await expect(signOut).toBeInViewport();
  const search = (await field.boundingBox())!;
  const gear = (await settings.boundingBox())!;
  const logout = (await signOut.boundingBox())!;
  await expect(footer.getByText('© 2026 ProTech Audio & Video')).toBeHidden();
  expect(660 - search.y - search.height).toBeLessThanOrEqual(10);
  expect(search.x + search.width).toBeLessThanOrEqual(gear.x);
  expect(gear.x + gear.width).toBeLessThanOrEqual(logout.x);
  for (const icon of [gear, logout]) {
    expect(Math.abs(search.y + search.height / 2 - icon.y - icon.height / 2)).toBeLessThan(2);
  }
  await field.fill('Example');
  await expect(footer.getByRole('status')).toHaveText('2 search results');
  await expect(footer.getByRole('button', { name: 'Clear search' })).toHaveText('Clear');
  await expect(field).toHaveCSS('outline-style', 'none');
  const glass = await field.evaluate(el => !!el.closest('[data-glass-host]'));
  await expect(field).toHaveCSS('box-shadow', glass ? 'none' : /inset/);
  // iOS pans the visible viewport and can reveal the page through its keyboard toolbar.
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--vv-height', '320px');
    document.documentElement.style.setProperty('--vv-top', '40px');
  });
  await expect(page.getByTestId('search-result-job-first')).toBeVisible();
  const results = (await page.getByTestId('search-results').boundingBox())!;
  const raised = (await field.boundingBox())!;
  const keyboardTop = 40 + 320;
  const surface = (await footer.boundingBox())!;
  expect(surface.y + surface.height).toBeCloseTo(660, 0);
  expect(keyboardTop - raised.y - raised.height).toBeCloseTo(660 - search.y - search.height, 0);
  const backing = page.getByTestId('apps-panel-scrim').locator('div');
  expect((await backing.boundingBox())!.y).toBeCloseTo(keyboardTop, 0);
  expect(results.y).toBeGreaterThanOrEqual(40);
  expect(results.y + results.height).toBeLessThanOrEqual(raised.y);
  await page.getByTestId('search-result-job-first').click();
  await page.evaluate(() => {
    document.documentElement.style.removeProperty('--vv-height');
    document.documentElement.style.removeProperty('--vv-top');
  });
  await expect(drawer).toHaveCount(0);
  await page.keyboard.press('/');
  await expect(field).toBeFocused();
  await field.fill('Example');
  await expect(page.getByTestId('search-result-job-second')).toBeVisible();
  await field.press('Escape');
  await expect(drawer).toBeVisible();
  await expect(page.getByTestId('search-results')).toHaveCount(0);
  await settings.click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(drawer).toHaveCount(0);

  await page.setViewportSize({ width: 1100, height: 750 });
  const sidebar = page.getByTestId('sidebar');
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
