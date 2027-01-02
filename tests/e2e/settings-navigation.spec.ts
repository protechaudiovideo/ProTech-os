import { test, expect } from '@playwright/test';
import { login } from './login';

test.use({ serviceWorkers: 'block' });

test('Settings keeps categories and the selected editor together on desktop', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Wide navigation');
  await login(page, 'admin@e2e.test');
  await page.goto('/settings');
  const nav = page.getByRole('navigation', { name: 'Settings categories' });
  const content = page.locator('[data-settings-content]');
  const search = page.getByTestId('search-settings');
  await nav.getByTestId('settings-jobs').click();
  await expect(nav.getByTestId('settings-jobs')).toHaveAttribute('aria-current', 'page');
  await content.getByRole('link', { name: /Materials and tracking/ }).click();
  await expect(page.getByTestId('switch-feature-package_sync')).toBeVisible();
  await expect(nav.getByText('Materials and tracking')).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByTestId('settings-personal')).toBeInViewport();
  await expect(content.getByRole('heading', { name: 'Materials and tracking' })).toBeVisible();
  for (const width of [1440, 1024, 820]) {
    await page.setViewportSize({ width, height: 780 });
    const box = (await nav.boundingBox())!;
    const heading = (await content.getByRole('heading', { name: 'Materials and tracking' }).boundingBox())!;
    expect(heading.x).toBeGreaterThan(box.x + box.width);
  }
  await nav.getByTestId('settings-access').click();
  await content.locator('a[href="/admin/users"]').click();
  await expect(nav.getByText('Users', { exact: true })).toHaveAttribute('aria-current', 'page');
  await nav.getByText('Roles', { exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/roles$/);
  await page.goBack();
  await expect(nav.getByText('Users', { exact: true })).toHaveAttribute('aria-current', 'page');
  await search.fill('google calendar');
  await nav.getByRole('link', { name: 'Google Calendar' }).click();
  await expect(page.getByTestId('card-integration-google_calendar')).toBeVisible();
  await expect(nav.getByText('Google Calendar')).toHaveAttribute('aria-current', 'page');
  await nav.getByTestId('settings-notifications').click();
  await page.getByTestId('open-notification-app-inventory').click();
  await expect(nav.getByTestId('settings-notifications')).toHaveAttribute('aria-current', 'page');
  await nav.getByTestId('settings-finance').click();
  await content.getByRole('link', { name: /QuickBooks/ }).click();
  await expect(nav.getByText('QuickBooks')).toHaveAttribute('aria-current', 'page');
  await page.reload();
  await expect(nav.getByText('QuickBooks')).toHaveAttribute('aria-current', 'page');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId('nav-accounting').click();
  await expect(page.getByRole('heading', { name: 'Accounting', exact: true })).toBeVisible();
  await expect(nav).toHaveCount(0);
});

test('billing links open the specific controls with a working return path', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/settings');
  await page.getByTestId('settings-finance').click();
  const content = page.locator('[data-settings-content]');
  for (const [name, id] of [['Invoice reminders', 'card-reminder-settings'], ['Payments and receipts', 'section-payment-settings']]) {
    await content.getByRole('link', { name: new RegExp(name) }).click();
    await expect(page.getByTestId(id)).toBeVisible();
    if (!isMobile) await expect(page.getByTestId('settings-finance')).toBeVisible();
    await page.getByRole('button', { name: 'Go back', exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/finance$/);
  }
  await page.goto('/settings/personal');
  await page.getByTestId('search-settings').fill('start page');
  await content.getByRole('link', { name: /Start page/ }).click();
  await expect(page.getByRole('combobox', { name: 'Start page' })).toBeVisible();
  await expect(page.getByTestId('search-settings')).toHaveValue('');
});

test('restricted staff cannot open billing controls from a saved settings link', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  const requests: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/money/')) requests.push(request.url()); });
  await page.goto('/settings/finance?section=payments');
  await expect(page.getByTestId('settings-hub')).toBeVisible();
  await expect(page.getByTestId('section-payment-settings')).toHaveCount(0);
  await page.getByTestId('search-settings').fill('stripe');
  await expect(page.getByTestId('settings-hub').getByRole('status')).toContainText('No matching settings');
  expect(requests).toEqual([]);
});
