import { expect, test } from '@playwright/test';
import { login } from './login';

test('glass is reserved for navigation and search even on capable devices', async ({ page, isMobile }) => {
  await page.addInitScript(() => localStorage.setItem('protech-glass', 'on'));
  await login(page, 'admin@e2e.test');
  await page.goto('/design');
  const primary = page.getByTestId('design-button-primary');
  await expect(primary).toBeVisible();
  const allowed = page.locator(isMobile ? '[data-tab-bar-pill][data-glass-host]' : '[data-glass-host] > #global-search-input');
  await expect(allowed.first()).toBeAttached();
  const unexpected = page.locator('[data-glass-host]:not([data-tab-bar-pill], [role="tablist"], :has(> input[type="search"]))');
  await expect(unexpected).toHaveCount(0);
  await expect(primary.locator('canvas')).toHaveCount(0);
  for (const [key, role] of [['menu', 'menu'], ['select', 'listbox'], ['dialog', 'dialog']] as const) {
    await page.getByTestId('design-kit-' + key).click();
    const surface = page.getByRole(role).last();
    await expect(surface).toBeVisible();
    await expect(unexpected).toHaveCount(0);
    await expect(surface.locator('canvas')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(surface).toBeHidden();
  }
});

test('directory filters and payment summaries stay reachable without sideways scrolling', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  await page.setViewportSize({ width: isMobile ? 320 : 1440, height: 852 });
  for (const [route, name] of [['customers', 'clients'], ['projects', 'projects'], ['products', 'products']]) {
    await page.goto('/' + route);
    const search = page.getByLabel('Search ' + name, { exact: true }).first();
    await expect(search).toBeVisible();
    await search.fill('Example');
    await search.clear();
    if (route === 'projects') {
      const stage = page.getByTestId('group-project-stage').locator('select');
      await expect(stage).toBeInViewport({ ratio: 0.99 });
      expect((await stage.boundingBox())!.width).toBeGreaterThan(60);
      await stage.selectOption({ index: 1 });
      await stage.selectOption('');
    }
  }
  await page.goto('/payments');
  for (const id of ['stat-pending', 'select-payment-status', 'select-payment-method-filter']) {
    await expect(page.getByTestId(id)).toBeInViewport({ ratio: 0.99 });
  }
});
