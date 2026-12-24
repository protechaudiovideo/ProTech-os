import { openSection } from './nav';
import { expect, test } from '@playwright/test';

test('Layout exposes New plan and filters the icon key by symbol or name', async ({ page }) => {
  const user = { id: 'reviewer', name: 'Reviewer', email: 'reviewer@example.test', isAdmin: true, access: { layout: 'manage' } };
  await page.route('**/api/**', route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/auth/state') return route.fulfill({ json: { user } });
    if (pathname === '/api/layout/home') return route.fulfill({ json: { jobs: [] } });
    return route.fulfill({ json: [] });
  });
  await page.goto('/layout');
  await expect(page.getByRole('button', { name: 'New plan', exact: true })).toBeVisible();
  await openSection(page, 'tab-layout-icons');
  const find = page.getByRole('searchbox', { name: 'Find an icon' });
  await find.fill('SW');
  await expect(page.getByTestId('icon-wall_sub')).toBeVisible();
  await find.fill('outdoor speaker');
  await expect(page.getByTestId('icon-outdoor_speaker')).toBeVisible();
  await expect(page.getByTestId('icon-wall_sub')).toHaveCount(0);
  await find.fill('no-such-device');
  await expect(page.getByText('No matching icons.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});
