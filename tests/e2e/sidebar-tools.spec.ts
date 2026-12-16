import { expect, test } from '@playwright/test';
import { MODULES } from '../../shared/modules';

test('phone drawer keeps small subtitles, full tap targets and space above Clients', async ({ page }) => {
  const user = { id: 'review', name: 'Reviewer', role: 'tech', access: { crm: 'view', sign: 'view', missioncontrol: 'view' } };
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
    '/api/modules': MODULES.filter(m => m.key in user.access).map(m => ({ ...m, level: 'view' })),
    '/api/inbox/count': { open: 2 },
  };
  await page.route('**/api/**', route => route.fulfill({ json: fixtures[new URL(route.request().url()).pathname] ?? [] }));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/more');
  await page.getByTestId('button-sidebar-toggle').click();
  const drawer = page.getByTestId('panel-app-directory');
  for (const [title, subtitle] of [['Inbox', 'Decisions and requests'], ['Sign', 'Send and track signatures']] as const) {
    await expect(drawer.getByText(title, { exact: true })).toHaveCSS('font-size', '14px');
    const hint = drawer.getByText(subtitle, { exact: true });
    await expect(hint).toBeVisible();
    await expect(hint).toHaveCSS('font-size', '12px');
  }
  const heights = await drawer.getByRole('link').evaluateAll(links => links.map(link => link.getBoundingClientRect().height));
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
  const top = (await drawer.getByTestId('panel-group-top').boundingBox())!;
  const clients = (await drawer.getByTestId('panel-group-customers').boundingBox())!;
  expect(clients.y).toBeGreaterThan(top.y + top.height);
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
  const account = (await drawer.getByTestId('panel-account').boundingBox())!;
  const gear = (await settings.boundingBox())!;
  expect(Math.abs(account.y + account.height / 2 - gear.y - gear.height / 2)).toBeLessThan(2);
  await field.fill('Example');
  await page.getByTestId('search-result-job-first').click();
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
