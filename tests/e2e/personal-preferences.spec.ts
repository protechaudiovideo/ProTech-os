import { expect, test } from '@playwright/test';
import { login } from './login';

// Keep the permission-change fixture on this page's request route.
test.use({ serviceWorkers: 'block' });

test('start page is per user, rechecks permissions and leaves Today and deep links alone', async ({ page, isMobile }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/settings/personal');
  const choice = page.getByRole('combobox', { name: 'Start page' });
  await expect(choice).toHaveValue('today');
  await expect(choice.locator('option[value="accounting"]')).toHaveCount(0);
  await choice.click();
  const menu = page.getByRole('listbox');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(choice).toBeFocused();
  await choice.click();
  await menu.getByRole('option', { name: 'Clients', exact: true }).click();
  await expect(choice).toHaveValue('crm');
  await page.reload();
  await expect(choice).toHaveValue('crm');
  await page.goto('/');
  await expect(page).toHaveURL(/\/customers$/);
  if (isMobile) await page.getByTestId('button-sidebar-toggle').click();
  await page.getByTestId('nav-home').click();
  const today = page.getByTestId('grid-modules');
  await expect(today).toBeVisible();
  await page.reload();
  await expect(today).toBeVisible();
  await page.goto('/settings/personal');
  await expect(choice).toBeVisible();
  await page.goBack();
  await expect(today).toBeVisible();
  await page.goto('/?view=explicit');
  await expect(today).toBeVisible();

  const { user } = await (await page.request.get('/api/auth/state')).json();
  // Keep the browser and storage intact while simulating a different user or a role change.
  let active = { ...user, id: 'other' };
  await page.route('**/api/auth/state', route => route.fulfill({ json: { user: active } }));
  await page.goto('/');
  await expect(today).toBeVisible();
  active = { ...user, access: { ...user.access, crm: 'none' } };
  await page.goto('/');
  await expect(today).toBeVisible();
  await page.goto('/settings/personal');
  await expect(choice).toHaveValue('today');
  await expect(choice.locator('option[value="crm"],option[value="photos"],option[value="my-day"]')).toHaveCount(0);
});

test('reduce transparency applies immediately, survives reload and returns to device defaults', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.evaluate(() => localStorage.setItem('protech-glass', 'on'));
  await page.goto('/settings/personal');
  const toggle = page.getByRole('switch', { name: 'Reduce transparency' });
  const solid = page.locator('html[data-solid-surfaces]');
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(solid).toHaveCount(1);
  await expect(page.locator('[data-glass-host]')).toHaveCount(0);
  await page.reload();
  await expect(toggle).toBeChecked();
  await expect(solid).toHaveCount(1);
  await toggle.click();
  await expect(solid).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('protech-glass'))).toBeNull();
});
